import { factsOf } from '@/src/optimized-ir/facts.ts';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkSource, compileTs } from '../backend/checked-source.ts';
import { lowerTs } from '@/src/backends/ts/lower.ts';
import { focusBacking } from '@/src/backends/ts/views.ts';
import { buildTs } from '@/src/backends/ts/build.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { exampleSource, aggregateSamples } from '../optimized-ir/aggregate-fixtures.ts';
import { gate } from './phase6-gate.ts';
import { phase3Families } from './phase3-families.ts';
import { lensResultSamples } from '../backend/lens-result-samples.ts';
import { capturedCleanupSamples } from '../backend/captured-cleanup-samples.ts';
import { deferredStorageSamples } from '../backend/deferred-storage-samples.ts';
import { formatted } from '../optimized-ir/capture-aggregate.ts';
import { decomposedMetrics } from '../optimized-ir/aggregate-metrics.ts';

test('matches that point shrink the aggregate function bodies against Stage 0', () => {
    const before = JSON.parse(
        readFileSync(new URL('../optimized-ir/aggregate-stage0.json', import.meta.url), 'utf8'),
    ) as {
        metrics: {
            name: string;
            modes: { targets: { ts: ReturnType<typeof decomposedMetrics> } }[];
        }[];
    };
    // Formatted bytes of each function after phase 6, when the lens-passing proofs were removed. A
    // growth past these fails the test, so the shrink from Stage 0 is kept as the function sizes move.
    const ceilings: Record<string, Record<string, number>> = {
        bump: { bump: 1235 },
        'deep-update': { replace: 2449, find: 2435 },
    };
    for (const name of ['bump', 'deep-update']) {
        const source = exampleSource(name);
        const current = decomposedMetrics(formatted(lowerTs(checkSource(source)).code), source);
        const original = before.metrics.find((m) => m.name === name)!.modes.find((_, k) => k === 1)!
            .targets.ts;
        for (const fn of name === 'bump' ? ['bump'] : ['replace', 'find']) {
            const bytes = current.functions.find((f) => f.name === fn)!.bytes;
            expect(bytes).toBeLessThan(original.functions.find((f) => f.name === fn)!.bytes);
            expect(bytes).toBeLessThanOrEqual(ceilings[name]![fn]!);
        }
    }
});

test('arms point into what they matched where the verified shapes agree, in every build', () => {
    for (const name of ['bump', 'deep-update']) {
        const program = checkSource(exampleSource(name));
        const emitted = lowerTs(program);
        const facts = factsOf(emitted.optimized).instructions.flatMap((i) => i.focus ?? []);
        expect(facts.length).toBeGreaterThan(0);
        for (const fact of facts) {
            expect(focusBacking(fact)).toBe(fact.identityShaped ? 'pointer' : 'rebuilt');
        }
        expect(focusBacking(undefined)).toBe('rebuilt');
        for (const { code } of [
            emitted,
            lowerTs(program, { optimization: { optimize: false } }),
            lowerTs(program, { debug: true }),
        ]) {
            expect(code).not.toContain('const held=rt.cell');
            expect(code).toContain('rt.slot');
        }
    }
});

test('release symbolic views execute borrowed, nominal, returned and deferred ownership witnesses', () => {
    gate(
        [
            ...phase3Families.borrowedPatternSamples,
            ...phase3Families.borrowedNominalSamples,
            ...phase3Families.lensStorageJoinSamples,
            ...lensResultSamples,
            ...capturedCleanupSamples,
            ...deferredStorageSamples,
        ],
        'views_release',
        [false],
    );
}, 180_000);

test('symbolic view completions retain their generator behavior', () => {
    for (const sample of aggregateSamples) {
        const program = checkSource(sample.source);
        const runs = [false, true].map((suspending) => {
            let stdout = '';
            const result = compileTsJavaScript(program, { suspending }).program.main({
                stdout: (s: string) => {
                    stdout += s;
                },
            });
            return { result, stdout };
        });
        expect(runs[1]).toEqual(runs[0]);
    }
});

test('a match writes into the value that a host lends, and neither replaces it nor finishes the lens', () => {
    const entries = [false, true].flatMap((optimize) =>
        [false, true].map((debug) => ({
            name: `views_${optimize}_${debug}`,
            source:
                compileTs(checkSource(exampleSource('bump')), {
                    debug,
                    optimization: { optimize },
                })
                    .code.replace('export function main(', 'export function programMain(')
                    .replaceAll('pending.push({', 'countPending++;pending.push({') +
                `
let countPending=0;
export function main() {
    let initial: List<number> = {tag:'nil',items:[]};
    for(let n=${debug ? 128 : 10000};n>0;n--) initial={tag:'cons',items:[n,initial]};
    const snapshot=initial;
    let current: List<number> | Empty=initial;
    let events='';
    const incoming: Lens<List<number>>={
        peek:()=>current,
        replace(value){events+='replace;';const old=current;current=value;return old;},
        finish(){events+='finish;';}
    };
    bump(incoming);
    incoming.finish();
    let count=0,sum=0;
    let result=current as List<number>;
    while(result.tag==='cons'){count++;sum+=result.items[0];result=result.items[1];}
    return [count,sum,snapshot.tag==='cons'?snapshot.items[0]:-1,events,countPending];
}`,
            expected: {
                result: [
                    debug ? 128 : 10000,
                    debug ? 8384 : 50015000,
                    // The host's own reference is to the value that was updated in place.
                    2,
                    'finish;',
                    // Only a debug build still has checks to make after each tail call.
                    debug ? 128 : 0,
                ],
            },
            stdout: '',
        })),
    );
    const build = buildTs(entries);
    try {
        for (const run of build.runs)
            expect(run.result).toEqual(entries.find((e) => e.name === run.name)!.expected);
    } finally {
        build.cleanup();
    }
}, 120_000);

test('selected views preserve generic copies, returned find restoration and checked cleanup', () => {
    const example = exampleSource('deep-update');
    const definitions = example.slice(0, example.lastIndexOf('\n{'));
    gate(
        [
            ...aggregateSamples.map(({ name, source }) => ({ name, source })),
            {
                name: 'copy-isolation-and-selected-find',
                source:
                    definitions +
                    `\n{
                let mut x = [1,2,3]
                let mut saved = dup(~x)
                replace(1,8,~x)
                replace(10,8,~x)
                match ~find(2,~x) {
                    Some(one) -> {
                        one := 9
                        ()
                    }
                    None -> ()
                }
                match ~find(10,~x) {
                    Some(one) -> {
                        one := 7
                        ()
                    }
                    None -> ()
                }
                (saved,x)
            }`,
            },
            { name: 'empty', source: exampleSource('bump').replace('[1,2,3]', '[]') },
            { name: 'singleton', source: exampleSource('bump').replace('[1,2,3]', '[1]') },
            {
                name: 'checked-failure-during-focus-traversal',
                source: `fn step(mut ~xs) {
                    match ~xs {
                        [] -> ()
                        [head, ...tail] -> {
                            if dup(~head) == 4 { throw Stopped } else { () }
                            head := head + 1
                            step(~tail)
                        }
                    }
                }
                {
                    let mut x = [1,2,3,4,5]
                    let mut stopped = try {
                        step(~x)
                        false
                    } catch {Stopped -> true}
                    (stopped,x)
                }`,
            },
        ],
        'views',
        [false, true],
    );
}, 120_000);

test('a trap partway through traversal leaves the writes before it, and the lens as it was', () => {
    const entries = [false, true].flatMap((optimize) =>
        [false, true].map((debug) => ({
            name: `views_trap_${optimize}_${debug}`,
            source:
                compileTs(checkSource(exampleSource('bump')), { debug, optimization: { optimize } })
                    .code.replace('export function main(', 'export function programMain(')
                    .replaceAll('pending.push({', 'countPending++;pending.push({') +
                `
let countPending=0;
export function main(){
    let initial:List<number>={tag:'nil',items:[]};
    for(let n=512;n>0;n--)initial={tag:'cons',items:[n===256?Number.MAX_SAFE_INTEGER:n,initial]};
    const snapshot=initial;
    let current:List<number>|Empty=initial;
    let events='',code='';
    const incoming:Lens<List<number>>={peek:()=>current,replace(value){events+='replace;';const old=current;current=value;return old;},finish(){events+='finish;';}};
    try{bump(incoming);}catch(error){if(!(error instanceof LaminarTrap))throw error;code=error.code;}
    incoming.finish();
    return [current===snapshot,snapshot.tag==='cons'?snapshot.items[0]:-1,code,events,countPending];
}`,
            expected: { result: [true, 2, 'int-range', 'finish;', debug ? 255 : 0] },
            stdout: '',
        })),
    );
    const build = buildTs(entries);
    try {
        for (const run of build.runs)
            expect(run.result).toEqual(entries.find((e) => e.name === run.name)!.expected);
    } finally {
        build.cleanup();
    }
}, 120_000);
