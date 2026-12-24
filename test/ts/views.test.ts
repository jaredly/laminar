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

test('functional update plans shrink the aggregate function bodies against Stage 0', () => {
    const before = JSON.parse(
        readFileSync(new URL('../optimized-ir/aggregate-stage0.json', import.meta.url), 'utf8'),
    ) as {
        metrics: {
            name: string;
            modes: { targets: { ts: ReturnType<typeof decomposedMetrics> } }[];
        }[];
    };
    for (const name of ['bump', 'deep-update']) {
        const source = exampleSource(name);
        const current = decomposedMetrics(formatted(lowerTs(checkSource(source)).code), source);
        const original = before.metrics.find((m) => m.name === name)!.modes.find((_, k) => k === 1)!
            .targets.ts;
        for (const fn of name === 'bump' ? ['bump'] : ['replace', 'find']) {
            expect(current.functions.find((f) => f.name === fn)!.bytes).toBeLessThan(
                original.functions.find((f) => f.name === fn)!.bytes,
            );
        }
    }
});

test('functional focus permission consumes verified shapes and preserves the disabled/debug paths', () => {
    for (const name of ['bump', 'deep-update']) {
        const program = checkSource(exampleSource(name));
        const emitted = lowerTs(program);
        const facts = factsOf(emitted.optimized).instructions.flatMap((i) => i.focus ?? []);
        expect(facts.length).toBeGreaterThan(0);
        for (const fact of facts) {
            expect(focusBacking(fact, false)).toBe(fact.identityShaped ? 'functional' : 'runtime');
            expect(focusBacking(fact, true)).toBe('runtime');
        }
        expect(focusBacking(undefined, false)).toBe('runtime');
        expect(emitted.code).not.toContain('const held=rt.cell');
        // The payload that the arm built is written in place, except where a task may suspend.
        expect(emitted.code).toContain('as unknown as unknown[])[');
        // `deep-update` also gives views away, and those payloads are still rebuilt.
        expect(emitted.code.includes('rt.setPath')).toBe(name === 'deep-update');
        expect(lowerTs(program, { suspending: true }).code).toContain('rt.setPath');
        expect(lowerTs(program, { optimization: { optimize: false } }).code).toContain(
            'const held=rt.cell',
        );
        expect(lowerTs(program, { debug: true }).code).toContain('const held=rt.cell');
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

test('immutable focus backing preserves host replacement/finish effects, snapshots and long traversal', () => {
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
                    1,
                    'replace;finish;',
                    debug ? 128 : 10000,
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

test('a trap partway through traversal bypasses pending restoration and preserves the incoming snapshot', () => {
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
    return [current===snapshot,code,events,countPending];
}`,
            expected: { result: [true, 'int-range', 'finish;', 255] },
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
