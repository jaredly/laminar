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
        const originals = new Set(graphNodes(original));
        expect(graphNodes(output.body).every((node) => !originals.has(node))).toBe(true);
        expect(graphNodes(output).every(Object.isFrozen)).toBe(true);
        expect(() => output.body.units.pop()).toThrow();
        expect(() => Array.prototype.pop.call(output.facts.instructions)).toThrow();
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

test('reject foreign/stale facts, invalid versions, mutable envelopes and fabricated permissions', () => {
    const a = prepareProgram(checkSource('42'));
    const b = prepareProgram(checkSource('42'));
    expect(() => verifyOptimizedProgram(freeze({ ...a, facts: b.facts }))).toThrow(
        'Foreign or stale',
    );
    expect(() => verifyOptimizedProgram(freeze({ ...a, body: structuredClone(a.body) }))).toThrow(
        'Foreign or stale',
    );
    expect(() => verifyOptimizedProgram({ ...a })).toThrow('immutable');
    expect(() =>
        verifyOptimizedProgram({ ...a, version: 2 } as unknown as OptimizedProgram),
    ).toThrow('format/version');
    const wrongNode = freeze({ ...a, facts: { ...a.facts, nodes: b.facts.nodes } });
    expect(() => verifyOptimizedProgram(wrongNode)).toThrow('Foreign or stale');
    const sparseNodes = freeze({
        ...a,
        facts: { ...a.facts, nodes: new Array(a.facts.nodes.length) },
    });
    expect(() => verifyOptimizedProgram(sparseNodes)).toThrow('Foreign or stale');
    const sparseInstructions = freeze({
        ...a,
        facts: { ...a.facts, instructions: new Array(a.facts.instructions.length) },
    });
    expect(() => verifyOptimizedProgram(sparseInstructions)).toThrow('instruction facts');
    const missingInstruction = freeze({ ...a, facts: { ...a.facts, instructions: [] } });
    expect(() => verifyOptimizedProgram(missingInstruction)).toThrow('instruction facts');
    const invented = freeze({
        ...a,
        facts: {
            ...a.facts,
            instructions: a.facts.instructions.map((f) => ({ ...f, effects: 'pure' })),
        },
    });
    expect(() => verifyOptimizedProgram(invented as unknown as OptimizedProgram)).toThrow(
        'instruction facts',
    );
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

test('full index retains cleanup, captures, arm metadata and exceptional edges', () => {
    const body = checkSource(
        'fn first(mut ~x) ~{let (a,b) = ~x\na}\n{let mut x = (1,2)\ntry {first(~x) := 9\nthrow Boom(1)} catch {Boom(_) -> ()}\nx}',
    );
    const optimized = prepareProgram(body);
    const walked: unknown[] = [];
    walkProgram(optimized.body, (instruction) => walked.push(instruction));
    expect(walked).toEqual(optimized.facts.instructions.map((fact) => fact.instruction));
    expect(walked).toContainEqual(expect.objectContaining({ op: 'scope' }));
    expect(walked).toContainEqual(expect.objectContaining({ op: 'try' }));
    const nodes = new Set(optimized.facts.nodes);
    expect(graphNodes(optimized.body).every((node) => nodes.has(node))).toBe(true);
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
        const indexed = new Set(output.facts.nodes);
        expect(graphNodes(output.body).every((node) => indexed.has(node))).toBe(true);
        const comparison = differential(original, (input) => prepareProgram(input).body);
        expect(comparison.after).toEqual(comparison.before);
        // Replacing only a deeply nested identity invalidates the entire graph-bound table.
        const oldNodes = [...output.facts.nodes];
        oldNodes[oldNodes.length - 1] = {};
        expect(() =>
            verifyOptimizedProgram(
                freeze({ ...output, facts: { ...output.facts, nodes: oldNodes } }),
            ),
        ).toThrow('stale optimized nodes');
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
