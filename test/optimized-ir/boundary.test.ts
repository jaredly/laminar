import { factsOf } from '@/src/optimized-ir/facts.ts';
import { expect, test } from 'bun:test';
import { testPlatformDirectory } from '../platforms/test-platform.ts';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    checkProgram,
    MemoryModuleHost,
    checkSource,
    compileTs,
    compileProgram,
    compileLibrary,
    compileLinear,
} from '../backend/checked-source.ts';
import { lowerTs, lowerOptimizedTs } from '@/src/backends/ts/lower.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import {
    compileConcreteProgram,
    compileOptimizedConcreteProgram,
} from '@/src/concrete-ir/lower-concrete.ts';
import { goTarget } from '@/src/backend/target.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { isInterned } from '@/src/core/intern.ts';
import { prepareProgram, optimizeTypedProgram } from '@/src/optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from '@/src/optimized-ir/verify.ts';
import { printOptimizedProgram } from '@/src/optimized-ir/print.ts';
import { graphNodes, walkProgram } from '@/src/optimized-ir/walk.ts';
import type { OptimizedProgram } from '@/src/optimized-ir/optimized-ir.ts';
import { printTypedProgram } from '@/src/typed-ir/print-typed.ts';
import { inspectSource } from '@/web/inspect.ts';
import { checkPlaygroundSource } from '@/web/platform.ts';
import { differential } from './observations.ts';
import { witnesses } from './fixtures.ts';

const freeze = <T extends object>(input: T): T => {
    graphNodes(input).reverse().forEach(Object.freeze);
    return input;
};

for (const witness of witnesses) {
    test(`${witness.name}: verified independent immutable graph and deterministic optimization`, () => {
        const original = checkSource(witness.source);
        const before = structuredClone(original);
        const output = optimizeTypedProgram(original);
        verifyOptimizedProgram(output);
        // Passes may rewrite the body; disabling them keeps the independent no-op clone.
        expect(optimizeTypedProgram(original, { optimize: false }).body).toEqual(original);
        // Equal types are one frozen object everywhere (`src/core/intern.ts`). Nothing else is shared.
        const originals = new Set(graphNodes(original, isInterned));
        expect(originals.size).toBeGreaterThan(0);
        expect(graphNodes(output.body, isInterned).every((node) => !originals.has(node))).toBe(
            true,
        );
        expect(graphNodes(output).every(Object.isFrozen)).toBe(true);
        expect(() => output.body.units.pop()).toThrow();
        expect(() => Array.prototype.pop.call(factsOf(output).instructions)).toThrow();
        expect(() => {
            output.body.units[0]!.id = 'changed';
        }).toThrow();
        expect(printOptimizedProgram(optimizeTypedProgram(output.body))).toBe(
            printOptimizedProgram(output),
        );
        expect(printOptimizedProgram(optimizeTypedProgram(original))).toBe(
            printOptimizedProgram(output),
        );
        expect(original).toEqual(before);
        const comparison = differential(original, (body) => optimizeTypedProgram(body).body);
        expect(comparison.after).toEqual(comparison.before);
    });
}

test('reject invalid versions, mutable envelopes and malformed bodies', () => {
    const a = prepareProgram(checkSource('42'));
    expect(() => verifyOptimizedProgram({ ...a })).toThrow('immutable');
    expect(() =>
        verifyOptimizedProgram({ ...a, version: 2 } as unknown as OptimizedProgram),
    ).toThrow('format/version');
    const malformed = structuredClone(a.body);
    const first = malformed.units[0]!.entry.instructions[0]!;
    if (first.op !== 'constant') throw new Error('Expected constant witness');
    first.out.type = { tag: 'plain', value: { tag: 'con', name: 'Bool', args: [] } };
    expect(() => optimizeTypedProgram(malformed)).toThrow();
    expect(() => verifyOptimizedProgram(freeze({ ...a, body: malformed }))).toThrow();
    // Collection extensions cannot slip past freezing through DTO metadata.
    expect(() =>
        optimizeTypedProgram(Object.assign(structuredClone(a.body), { extra: new Map() })),
    ).toThrow('plain DTO');
});

test('facts are computed once for a frozen body, and only ever from that body', () => {
    const source = 'fn inc(mut ~x) {x := x + 1}\n{let mut x = 2\ninc(~x)\nx}';
    const a = prepareProgram(checkSource(source));
    const b = prepareProgram(checkSource(source));
    const names = ['instructions', 'checked', 'storage', 'completions', 'blocks', 'uses'] as const;
    for (const name of names) {
        const fact = factsOf(a)[name];
        expect(factsOf({ ...a })[name]).toBe(fact as never);
        expect(factsOf(b)[name]).not.toBe(fact as never);
        expect(graphNodes(fact).every(Object.isFrozen)).toBe(true);
        expect(() => Object.assign(factsOf(a), { [name]: [] })).toThrow();
    }
    // A body that can still change is read again each time, and is left mutable.
    const mutable = structuredClone(a.body);
    const before = factsOf({ body: mutable }).instructions.length;
    expect(graphNodes(mutable).some(Object.isFrozen)).toBe(false);
    mutable.units.pop();
    expect(factsOf({ body: mutable }).instructions.length).toBeLessThan(before);
});

test('full index retains cleanup, captures, arm metadata and exceptional edges', () => {
    const body = checkSource(
        'fn first(mut ~x) ~{let (a,b) = ~x\na}\n{let mut x = (1,2)\ntry {first(~x) := 9\nthrow Boom(1)} catch {Boom(_) -> ()}\nx}',
    );
    const optimized = prepareProgram(body);
    const walked: unknown[] = [];
    walkProgram(optimized.body, (instruction) => walked.push(instruction));
    expect(walked).toEqual(factsOf(optimized).instructions.map((fact) => fact.instruction));
    expect(walked).toContainEqual(expect.objectContaining({ op: 'scope' }));
    expect(walked).toContainEqual(expect.objectContaining({ op: 'try' }));
    const comparison = differential(body, (input) => prepareProgram(input).body);
    expect(comparison.after).toEqual(comparison.before);
});

for (const ints of ['default', 'exact'] as const) {
    for (const debug of [false, true]) {
        test(`TS entry paths and disabled passes: ${ints}, debug=${debug}`, () => {
            const body = checkSource(witnesses[0]!.source);
            const options = { ints, debug };
            const enabled = lowerTs(body, options);
            const disabled = lowerTs(body, { ...options, optimization: { optimize: false } });
            expect(enabled.optimized.passesEnabled).toBe(true);
            expect(disabled.optimized.passesEnabled).toBe(false);
            expect(lowerOptimizedTs(enabled.optimized, options).optimized).toBe(enabled.optimized);
            // Stage 2 spells supported natives directly, so the enabled body is structurally
            // different while the disabled body keeps the original global/call pairs.
            expect(enabled.code).not.toBe(disabled.code);
            expect(lowerOptimizedTs(disabled.optimized, options).code).toBe(disabled.code);
            const js = compileTsJavaScript(body, options);
            const noPass = compileTsJavaScript(body, {
                ...options,
                optimization: { optimize: false },
            });
            const expected = ints === 'exact' ? [25n, 15n] : [25, 15];
            expect(js.program.main()).toEqual(expected);
            expect(noPass.program.main()).toEqual(expected);
            expect(compileTs(body, options).program).toBe(body);
        });
    }
}

test('native/concrete/library paths and root metadata survive the same boundary', () => {
    const source = 'fn identity(mut x) x\nidentity(42)';
    const body = checkSource(source);
    const original = structuredClone(body);
    for (const target of [cTestTarget('test'), goTarget('test')]) {
        let seen: OptimizedProgram | undefined;
        const compiled = compileProgram(body, source, {
            target,
            onOptimized: (value) => {
                expect(seen).toBeUndefined();
                seen = value;
            },
        });
        expect(compiled.program).toBe(body);
        expect(compiled.optimized).toBe(seen!);
        const disabled = compileProgram(body, source, {
            target,
            optimization: { optimize: false },
        });
        expect(compiled.code).toBe(disabled.code);
        expect(disabled.optimized.passesEnabled).toBe(false);
        const roots = [{ unit: body.units.at(-1)!.id, arguments: [] }];
        expect(compileConcreteProgram(body, target, roots)).toEqual(
            compileOptimizedConcreteProgram(compiled.optimized, target, roots),
        );
    }
    const librarySource = 'fn id(mut x) x';
    const libraryOptions = {
        target: cTestTarget('test'),
        exports: [{ name: 'id', typeArguments: [{ tag: 'con' as const, name: 'Int', args: [] }] }],
    };
    const library = compileLibrary(librarySource, libraryOptions);
    const disabledLibrary = compileLibrary(librarySource, {
        ...libraryOptions,
        optimization: { optimize: false },
    });
    expect(library.optimized.body).toEqual(library.program);
    expect(library.code).toBe(disabledLibrary.code);
    expect(library.header).toBe(disabledLibrary.header);
    expect(compileLinear('42')).toEqual(compileLinear('42', { optimization: { optimize: false } }));
    expect(body).toEqual(original);
});

test('inspection adds optimized IR while retaining typed/linear/concrete views', () => {
    const checked = checkPlaygroundSource('42', {}, false).program;
    for (const backend of ['ts', 'c'] as const) {
        const inspection = inspectSource('42', backend, false);
        expect(inspection.error).toBeUndefined();
        expect(inspection.typed).toBe(printTypedProgram(checked));
        expect(inspection.optimized).toBe(printOptimizedProgram(prepareProgram(checked)));
        expect(inspection.linear).toBe('');
        if (backend === 'c') expect(inspection.concrete).not.toBe('');
    }
});

test('external-runtime CLI artifacts remain byte-identical for both baseline examples', () => {
    for (const name of ['1-plain-fns', '2-little-lens']) {
        const result = spawnSync(
            'bun',
            [
                'cli/laminar.ts',
                'emit',
                `test/optimized-ir/fixtures/${name}.lm`,
                '--platform',
                testPlatformDirectory,
                '--target',
                'ts',
                '--runtime',
                '../src/backends/ts/',
            ],
            { cwd: join(import.meta.dir, '../..'), encoding: 'utf8' },
        );
        expect(result.status).toBe(0);
        expect(result.stdout).toBe(
            readFileSync(join(import.meta.dir, `../../examples/${name}.lm.ts`), 'utf8'),
        );
    }
});

test('module identities, nominal registries, quantifiers, bindings and origins are preserved', () => {
    const body = checkProgram(
        {
            id: '/app/main.lm',
            path: '/app/main.lm',
            text: 'import Api exposing [Count]\nfn f(mut x: Count) { Api.make(x) }\nf(4)',
        },
        {
            host: new MemoryModuleHost({
                '/app/Api.lm':
                    'type Api := Int\ntype Hidden := Int\nfn helper(mut x) { x + 1 }\nimpl Api { type Count = Int\n fn make(mut x: Count) { helper(x) } }',
            }),
        },
    );
    const original = structuredClone(body);
    const output = prepareProgram(body);
    expect(prepareProgram(body, { optimize: false }).body).toEqual(body);
    expect(output.body.nominalTypes!.length).toBeGreaterThan(0);
    expect(
        output.body.units.some((unit) =>
            unit.origins.some((origin) => origin.sourceId === '/app/Api.lm'),
        ),
    ).toBe(true);
    expect(output.body.units.length).toBe(body.units.length);
    expect(differential(body, (input) => prepareProgram(input).body).after).toEqual(
        differential(body, structuredClone).before,
    );
    lowerOptimizedTs(output);
    expect(body).toEqual(original);
});

test('cleanup bodies, captures, arm setup/restoration and unwind references are indexed', () => {
    for (const source of [
        '{let mut seen = 0\n {let f = ~{lens v <- 1\n seen := v}\n f := 4}\n seen}',
        '{let x = 3\nlet f = fn () x\n()}',
        'fn bump(mut ~xs) {match ~xs {[] -> (); [h, ...t] -> {h := h + 1\nbump(~t)}}}\n{let mut x = [1, 2]\nbump(~x)\nx}',
    ]) {
        const original = checkSource(source);
        const output = prepareProgram(original);
        const walked: unknown[] = [];
        walkProgram(output.body, (instruction) => walked.push(instruction));
        expect(walked).toEqual(factsOf(output).instructions.map((fact) => fact.instruction));
        const comparison = differential(original, (input) => prepareProgram(input).body);
        expect(comparison.after).toEqual(comparison.before);
    }
});

test('printer exposes version, unchanged semantic body, conservative facts and policy', () => {
    const body = checkSource('42');
    const output = prepareProgram(body);
    expect(printOptimizedProgram(output)).toMatchSnapshot();
    const reordered = Object.fromEntries(Object.entries(body).reverse()) as typeof body;
    expect(printOptimizedProgram(prepareProgram(reordered))).toBe(printOptimizedProgram(output));
    expect(printOptimizedProgram(prepareProgram(body, { optimize: false }))).toContain(
        'passes=disabled',
    );
});

for (const source of [
    'try {print("first")\nprint("second")} catch {IoError(_) -> ()}\n42',
    'try {throw Boom(7)} catch {Boom(n) -> n}',
    'try {print("before")} catch {IoError(_) -> ()}\ntry {1 / 0} catch {DivisionByZero -> 9}',
    '{let x = 3\nlet f = fn () x\n()}',
]) {
    test(`optimized body preserves ordered effects and checked error/disposal observations: ${source.split('\n')[0]}`, () => {
        const comparison = differential(checkSource(source), (input) => prepareProgram(input).body);
        expect(comparison.after).toEqual(comparison.before);
    });
}
