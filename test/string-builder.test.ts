import { describe, expect, it } from 'bun:test';
import { checkSignature } from '../src/boundary/transfer.ts';
import type { SemanticType } from '../src/core/semantic.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { requirements } from '../src/frontend/constraints.ts';
import { builtinInfoByName } from '../src/frontend/builtin-docs.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { emitGo } from '../src/backends/go/emit.ts';
import { compileTsJavaScript } from '../src/backends/ts/javascript.ts';
import { LaminarUncaught, resultProtocol, StringBuilder } from '../src/backends/ts/runtime.ts';
import { tsValueToReplValue } from '../src/backends/ts/repl-value.ts';
import { emitWasm } from '../src/backends/wasm/emit.ts';
import { goTarget, wasmTarget, type TargetConfig } from '../src/backend/target.ts';
import { optimizeTypedProgram } from '../src/optimized-ir/optimize.ts';
import { formatReplValue, runReplCell } from '../src/repl.ts';
import {
    backendAvailable,
    canonical,
    executionEnabled,
    expectRun,
    type BackendName,
} from './backend/backends.ts';
import { checkedEntry, returned } from './backend/checked-entry.ts';
import { checkSource, CompileError, compileLinear, firstCode } from './backend/checked-source.ts';
import {
    builderSamples,
    displayable,
    interpolationSample,
    reportedBuilder,
} from './backend/string-builder-samples.ts';

const builder: SemanticType = { tag: 'con', name: 'StringBuilder', args: [] };
/** A block over a builder `out` that holds `a`. */
const withBuilder = (binding: 'let' | 'let mut', body: string) => `{
    let mut made = StringBuilder.empty()
    StringBuilder.append(~made, "a")
    ${binding} out = dup(~made)
    ${body}
}`;

/** The backends that implement the natives. */
const backends: readonly BackendName[] = ['reference', 'ts', 'native'];
/** C runs where it is selected, and the others always. */
const runs = (name: BackendName) =>
    name === 'native' ? executionEnabled(name) : backendAvailable(name);

for (const backend of backends)
    describe.skipIf(!runs(backend))(`string builders on ${backend}`, () => {
        it.each(displayable)('appends %s as interpolation shows it', (_, value) =>
            expectRun(backend, interpolationSample(value), { expected: [true, true, true] }),
        );

        it.each([...builderSamples, reportedBuilder])('%s', (_, source, expected) =>
            expectRun(backend, source, { expected }),
        );
    });

describe('string builders in TypeScript for a browser page', () => {
    it.each([
        ...displayable.map(
            ([name, value]) => [name, interpolationSample(value), [true, true, true]] as const,
        ),
        ...builderSamples,
        reportedBuilder,
    ])('%s', (_, source, expected) => {
        const program = checkSource(checkedEntry(source));
        for (const ints of ['default', 'exact'] as const) {
            const compiled = compileTsJavaScript(program, { debug: true, ints });
            expect(canonical(resultProtocol(compiled.program.main()))).toEqual(
                canonical(returned(expected)),
            );
        }
    });

    it('gives the REPL its text', () => {
        const value = new StringBuilder();
        value.append('a"');
        expect(tsValueToReplValue(value, builder)).toBe('a"');
        expect(() => tsValueToReplValue('a', builder)).toThrow('StringBuilder');
    });

    it('describes one in an error that nothing catches', () => {
        const value = new StringBuilder();
        value.append('a"');
        expect(new LaminarUncaught({ tag: 'Full', items: [value] }).message).toBe(
            String.raw`Full(StringBuilder("a\""))`,
        );
    });
});

it('means the same once optimized', () => {
    for (const [, source, expected] of builderSamples)
        expect(
            executeTypedProgram(optimizeTypedProgram(checkSource(checkedEntry(source))).body),
        ).toMatchObject(returned(expected) as object);
});

describe('what a string builder refuses', () => {
    it.each([
        ['an append to a shared binding', 'let', 'StringBuilder.append(~out, 1)', 'plain-lens'],
        ['a take from a shared binding', 'let', 'StringBuilder.take(~out)', 'plain-lens'],
        ['equality', 'let mut', 'dup(~out) == out', 'not-comparable'],
        [
            'assertEqual',
            'let mut',
            'try { assertEqual(dup(~out), out) } catch { _ -> () }',
            'not-comparable',
        ],
        ['interpolation', 'let mut', '"${out}"', 'not-displayable'],
        [
            'appending a builder',
            'let mut',
            'StringBuilder.append(~out, StringBuilder.empty())',
            'not-displayable',
        ],
        ['appending a List', 'let mut', 'StringBuilder.append(~out, [1])', 'not-displayable'],
        [
            'hashing',
            'let mut',
            '{ let mut keys = Set.empty()\n Set.insert(~keys, out) }',
            'not-hashable',
        ],
        ['a use after a move', 'let mut', 'let b = out\n (out, b)', 'use-after-move'],
    ] as const)('%s', (_, binding, body, code) => {
        expect(firstCode(withBuilder(binding, body))).toBe(code);
    });

    it('an append through a read-only lens', () => {
        expect(
            firstCode(
                'fn add(~out: ~StringBuilder) { StringBuilder.append(~out, 1) }\nadd(~StringBuilder.empty())',
            ),
        ).toBe('lens-access-mismatch');
    });

    it('a generic append of what is not displayable', () => {
        expect(
            firstCode(`fn add(mut ~out, x) { StringBuilder.append(~out, x) }
{ let mut out = StringBuilder.empty()
  add(~out, {n: 1}) }`),
        ).toBe('not-displayable');
    });

    it('a declaration with its name, and an argument to its type', () => {
        expect(firstCode('type StringBuilder = Int\n()')).toBe('duplicate-type');
        expect(firstCode('impl StringBuilder { fn extra() { () } }\n()')).toBe('impl-without-type');
        expect(firstCode('fn f(b: StringBuilder(Int)) { () }\n()')).toBe('type-arity');
    });
});

it('is copyable and droppable, and nothing else', () => {
    const needs = (predicate: Parameters<typeof requirements>[0]) =>
        requirements(predicate, builder, new Map(), () => false);
    expect(needs('Copyable')).toEqual([]);
    expect(needs('Droppable')).toEqual([]);
    for (const predicate of ['Comparable', 'Display', 'Hashable', 'Numeric', 'Ordered'] as const)
        expect(needs(predicate)).toBeUndefined();
});

it('describes the type and its members', () => {
    expect(builtinInfoByName('StringBuilder')).toMatchObject({
        signature: 'type StringBuilder',
        description: expect.any(String),
    });
    expect(builtinInfoByName('StringBuilder.append')).toMatchObject({
        signature: expect.stringContaining('where Display(a)'),
        description: expect.any(String),
    });
});

it('is shown in the REPL as a builder of its text', () => {
    expect(formatReplValue(['a"b', 'c'], { tag: 'tuple', items: [builder, builder] }).text).toBe(
        String.raw`(StringBuilder("a\"b"), StringBuilder("c"))`,
    );
    const outcome = runReplCell([], {
        id: 'cell-1',
        text: withBuilder('let mut', 'StringBuilder.append(~out, 1)\n out'),
    });
    expect(outcome).toMatchObject({
        kind: 'value',
        value: 'StringBuilder("a1")',
        type: 'StringBuilder',
    });
});

it('cannot cross a host boundary in any ABI', () => {
    const program = { ...checkSource('()'), hostedDeclarations: [] };
    for (const abiVersion of [1, 2, 3]) {
        const { diagnostics } = checkSignature(
            program,
            {
                tag: 'fn',
                args: [],
                result: {
                    tag: 'plain',
                    value: { tag: 'record', fields: [{ name: 'text', type: builder }] },
                },
            },
            { id: 'read', role: 'wrapper' },
            {
                abiVersion,
                reference: abiVersion === 3,
                authorizedOpaqueTypes: new Set(),
                authorizedResources: new Set(),
                allowNominalSums: true,
            },
        );
        expect(diagnostics).toEqual([
            expect.objectContaining({
                code: 'boundary/unsupported-type',
                message: expect.stringContaining('StringBuilder cannot cross the foreign boundary'),
            }),
        ]);
    }
});

it('has no schema', () => {
    for (const field of ['StringBuilder', 'Option(StringBuilder)', 'List(StringBuilder)']) {
        let error: unknown;
        try {
            checkSource(`type Page = {text: ${field}}\nimpl Page { derive schema }\n()`);
        } catch (thrown) {
            error = thrown;
        }
        expect(error).toBeInstanceOf(CompileError);
        expect((error as CompileError).diagnostics).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    code: 'schema-unsupported',
                    message: expect.stringContaining('the built-in type `StringBuilder`'),
                }),
            ]),
        );
    }
});

describe('a backend without string builders refuses them', () => {
    const source = checkedEntry('{ let mut out = StringBuilder.empty()\n out }');
    const concrete = (target: TargetConfig) => {
        const program = checkSource(source);
        return compileConcreteProgram(program, target, [
            { unit: program.units.at(-1)!.id, arguments: [] },
        ]);
    };
    it.each([
        ['go', 'unsupported-import', () => emitGo(concrete(goTarget('test')))],
        ['wasm', 'unsupported-import', () => emitWasm(concrete(wasmTarget({})))],
        ['linear', 'unsupported-linear', () => compileLinear(source)],
    ] as const)('%s', (_, code, compile) => {
        expect(compile).toThrow(
            expect.objectContaining({ code, message: expect.stringMatching(/stringBuilder/i) }),
        );
    });
});
