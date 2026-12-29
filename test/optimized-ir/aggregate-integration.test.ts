import { factsOf } from '@/src/optimized-ir/facts.ts';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    checkSource,
    compileLibrary,
    compileLinear,
    compileProgram,
    compileTs,
} from '../backend/checked-source.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { goTarget } from '@/src/backend/target.ts';
import { lowerOptimizedTs } from '@/src/backends/ts/lower.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { expandNativeProgram } from '@/src/optimized-ir/expand.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from '@/src/optimized-ir/verify.ts';
import { printOptimizedProgram } from '@/src/optimized-ir/print.ts';
import { inspectSource } from '@/web/inspect.ts';
import { checkPlaygroundSource } from '@/web/platform.ts';
import { aggregateNames, exampleSource } from './aggregate-fixtures.ts';
import { decomposedMetrics } from './aggregate-metrics.ts';
import { formatted } from './capture-aggregate.ts';

const historical = (stage: number) =>
    JSON.parse(readFileSync(join(import.meta.dir, `aggregate-stage${stage}.json`), 'utf8'));
const final = historical(6);
// Per-example API program ceilings, excluding TS runtime imports. Retained immutable
// reconstruction and real log cleanup are included, rather than hidden in helpers.
const ceilings: Record<string, Record<string, [number, number]>> = {
    bump: { ts: [150, 5600], go: [92, 1750], native: [150, 4650] },
    'deep-update': { ts: [375, 15500], go: [158, 3300], native: [220, 7200] },
    errors: { ts: [610, 24000], go: [820, 27800], native: [1280, 58500] },
};

test('final live output meets individual size ceilings and retains proof-linked structure', () => {
    const baseline = historical(0);
    for (const name of aggregateNames) {
        const source = exampleSource(name),
            program = checkSource(source),
            prepared = prepareProgram(program);
        verifyOptimizedProgram(prepared);
        const ts = formatted(lowerOptimizedTs(prepared).code);
        const current = decomposedMetrics(ts, source);
        const recorded = final.metrics
            .find((m: { name: string }) => m.name === name)
            .modes.find((m: { optimize: boolean }) => m.optimize).targets.ts;
        expect<unknown>(current).toEqual(
            Object.fromEntries(Object.entries(recorded).filter(([k]) => k !== 'sha256')),
        );
        if (!ceilings[name]) {
            const original = baseline.metrics
                .find((m: { name: string }) => m.name === name)
                .modes.find((m: { optimize: boolean }) => m.optimize).targets.ts;
            // The `=` in `2-little-lens` drops the old number in a block of its own, which leaves
            // the read and the sum in names of their own.
            const grown =
                name === '2-little-lens' ? { bytes: 69, lines: 2 } : { bytes: 0, lines: 0 };
            expect(current.bytes).toBe(original.bytes + grown.bytes);
            expect(current.lines).toBe(original.lines + grown.lines);
            expect(current.casts).toBe(0);
            continue;
        }
        for (const target of ['ts', 'go', 'native']) {
            const code =
                target === 'ts'
                    ? ts
                    : compileProgram(program, source, {
                          target: target === 'go' ? goTarget('baseline') : detectTarget('native'),
                      }).code;
            const metrics = decomposedMetrics(code, source),
                [lines, bytes] = ceilings[name]![target]!;
            expect(metrics.lines).toBeLessThanOrEqual(lines);
            expect(metrics.bytes).toBeLessThanOrEqual(bytes);
        }
        expect(current.observations.focusCells).toBe(0);
        if (name !== 'errors') {
            const arms = factsOf(prepared).instructions.flatMap((f) => f.focus ?? []);
            expect(arms.some((a) => a.identityShaped)).toBe(true);
            expect(
                arms.some(
                    (a) =>
                        Array.isArray(a.view.completion) &&
                        a.view.completion.some((o) => o.kind === 'reconstruct'),
                ),
            ).toBe(true);
            const before = baseline.metrics
                .find((m: { name: string }) => m.name === name)
                .modes.find((m: { optimize: boolean }) => m.optimize).targets.ts;
            for (const fn of current.functions.filter((f) =>
                ['bump', 'replace', 'find'].includes(f.name),
            ))
                expect(fn.bytes).toBeLessThan(
                    before.functions.find((f: { name: string }) => f.name === fn.name).bytes,
                );
            // An arm that points into what it matched leaves nothing to do after a tail call.
            expect(current.observations.pendingEntries).toBe(0);
        } else {
            expect(
                factsOf(prepared).instructions.some((f) => f.instruction.op === 'copy-read'),
            ).toBe(true);
            expect(factsOf(prepared).checked.edges.flatMap((e) => e.release)).toHaveLength(1);
            expect(ts).not.toContain('rt.dispose(');
            expect(ts).toContain('type ParseError =');
            expect(ts).toContain('throw new LaminarThrow(');
            expect(ts).not.toMatch(/\(\(\)\s*=>\s*\{\s*throw /);
            expect(current.observations.catches).toBe(8);
            expect(current.observations.rebuilds).toBe(1); // Actual deferred log cleanup.
        }
    }
}, 120_000);

for (const name of ['bump', 'deep-update', 'errors'])
    test(`${name}: all entry boundaries preserve original metadata, verified facts and disabled execution`, () => {
        const source = exampleSource(name),
            program = checkSource(source),
            original = structuredClone(program);
        for (const optimize of [false, true]) {
            const prepared = prepareProgram(program, { optimize });
            verifyOptimizedProgram(prepared);
            expect(compileTs(program, { optimization: { optimize } }).optimized.passesEnabled).toBe(
                optimize,
            );
            verifyTypedProgram(expandNativeProgram(prepared.body));
            expect(compileLinear(source, { optimization: { optimize } })).toBeDefined();
            const run = (suspending: boolean) => {
                let stdout = '';
                const embedded = compileTsJavaScript(program, {
                    suspending,
                    optimization: { optimize },
                });
                verifyOptimizedProgram(embedded.optimized);
                const host = {
                    stdout: (s: string) => {
                        stdout += s;
                    },
                };
                if (!suspending) return { value: embedded.program.main(host), stdout };
                const iterator = embedded.program.startProgram(host);
                let next = iterator.next();
                while (!next.done) next = iterator.next();
                return { value: next.value, stdout };
            };
            expect(run(true)).toEqual(run(false));
            for (const target of [detectTarget('native'), goTarget('integration')]) {
                let calls = 0;
                const compiled = compileProgram(program, source, {
                    target,
                    optimization: { optimize },
                    onOptimized: (p) => {
                        calls++;
                        verifyOptimizedProgram(p);
                    },
                });
                expect(calls).toBe(1);
                expect(compiled.optimized.passesEnabled).toBe(optimize);
            }
        }
        // `errors` is a platform application now; the playground reports that (Stage 3), while
        // this fixture is the pre-migration platformless body. The compiler paths above still
        // exercise its IR, and the other aggregate examples exercise the web inspection path.
        if (name !== 'errors') {
            const checked = checkPlaygroundSource(source, {}, false).program;
            const optimized = printOptimizedProgram(prepareProgram(checked));
            for (const target of ['ts', 'c'] as const) {
                const inspected = inspectSource(source, target, false);
                expect(inspected.error).toBeUndefined();
                expect(inspected.optimized).toBe(optimized);
                expect(inspected.linear).toBe('');
            }
        }
        expect(program).toEqual(original);
    }, 120_000);

test('C host library boundary accepts optimized copy/error bodies; Go preserves its explicit host ABI limitation', () => {
    const source =
        'fn guarded(x: Int) {try {if x == 0 { throw Empty } else { x + 1 }} catch {Empty -> 9}}';
    for (const optimize of [false, true]) {
        const options = { exports: [{ name: 'guarded' }], optimization: { optimize } };
        const library = compileLibrary(source, { ...options, target: detectTarget('native') });
        verifyOptimizedProgram(library.optimized);
        expect(library.optimized.passesEnabled).toBe(optimize);
        expect(library.header).toContain('guarded');
        expect(() =>
            compileLibrary(source, { ...options, target: goTarget('integration') }),
        ).toThrow('Host exports use the C ABI');
    }
});
