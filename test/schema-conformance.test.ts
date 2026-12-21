// Phase 1 fixture corpus check (docs/plans/schema-spec-unification.md).
//
// This verifies the shared fixture module compiles/parses as data and that the current codecs
// agree with its recorded goldens:
// - every fixture's Laminar modules derive and analyze, and the published scheme generates an
//   artifact with an explicit descriptor;
// - JS artifact accept cases decode and encodeInput to the exact golden bytes, rejects report
//   the recorded codes/paths, and validator-only cases report their recorded expected text;
// - the Laminar codec decodes the same external values (as Schema.Input) and the golden bytes
//   (through Schema.decodeBytes), re-encodes to the canonical Input, and reports the same
//   rejection codes/paths;
// - derivation-time compilation cases report their recorded diagnostic codes.
//
// The full differential harness (descriptors, fingerprints, parity across backends and changed
// test selection) is Phase 2 of the plan.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { CompileError } from './backend/checked-source.ts';
import { collectSchemaShapes, schemaTransportVersion } from '../src/schema-shapes.ts';
import {
    compilationCases,
    fixtures,
    type RejectCase,
    type SchemaFixture,
} from './support/schema-conformance/fixtures.ts';
import { deliberateGaps, ruleCoverage } from './support/schema-conformance/inventory.ts';
import {
    analyzeFixture,
    artifactOf,
    collectRecursiveRefs,
    expectedErrorsText,
    externalToLaminarInput,
    identityOf,
    jsErrorsText,
    LAMINAR_PRELUDE,
    rootAccessor,
    rootImport,
    type FixtureShape,
} from './support/schema-conformance/harness.ts';

setDefaultTimeout(120_000);

type JsError = { path: string[]; code: string; expected: string };
type JsResult = { ok: boolean; value?: unknown; bytes?: Uint8Array; errors?: JsError[] };
type JsRuntime = {
    decode: (value: unknown) => JsResult;
    encodeInput: (value: unknown) => JsResult;
};
type Prepared = {
    fixture: SchemaFixture;
    analysis: ReturnType<typeof analyzeFixture>;
    shapes: ReturnType<typeof collectSchemaShapes>;
    artifact: ReturnType<typeof artifactOf>;
    runtime: JsRuntime;
    shape: FixtureShape;
    refs: Map<string, FixtureShape>;
};

const prepared = new Map<string, Prepared>();
const runtimeOf = (artifact: ReturnType<typeof artifactOf>): JsRuntime =>
    (
        new Function(
            `${artifact.runtime}\nreturn { decode: ${artifact.decode}, encodeInput: ${artifact.encodeInput} };`,
        ) as () => JsRuntime
    )();
const prepare = (fixture: SchemaFixture): Prepared => {
    const cached = prepared.get(fixture.name);
    if (cached) return cached;
    const analysis = analyzeFixture(fixture);
    const artifact = artifactOf(fixture, analysis);
    const shape = artifact.descriptor as FixtureShape;
    const entry: Prepared = {
        fixture,
        analysis,
        shapes: collectSchemaShapes(analysis.interfaces.values()),
        artifact,
        runtime: runtimeOf(artifact),
        shape,
        refs: collectRecursiveRefs(shape),
    };
    prepared.set(fixture.name, entry);
    return entry;
};

const sameValue = (a: unknown, b: unknown): boolean => {
    if (Object.is(a, b)) return true;
    if (Array.isArray(a) && Array.isArray(b))
        return a.length === b.length && a.every((one, index) => sameValue(one, b[index]));
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        const ak = Object.keys(a);
        const bk = Object.keys(b);
        return (
            ak.length === bk.length &&
            ak.every(
                (key, index) =>
                    key === bk[index] &&
                    sameValue(
                        (a as Record<string, unknown>)[key],
                        (b as Record<string, unknown>)[key],
                    ),
            )
        );
    }
    return false;
};
const expectSame = (actual: unknown, expected: unknown): void => {
    if (!sameValue(actual, expected)) expect(actual).toEqual(expected);
    expect(sameValue(actual, expected)).toBe(true);
};

const codecsOf = (rejected: RejectCase): readonly ('js' | 'laminar')[] =>
    rejected.codecs ?? (rejected.input.kind === 'value' ? ['js', 'laminar'] : ['laminar']);

const errorLines = (errors: readonly { code: string; path: readonly string[] }[]): string =>
    errors.map((one) => `${one.code}:${one.path.join('.')}`).join('~');

const bytesLiteral = (bytes: readonly number[]): string =>
    `[:${bytes.map((byte) => `U8.fromInteger(${byte})`).join(', ')}:]`;

/**
 * One Laminar program per fixture: checks every accept through decode(Input) -> encode and
 * decodeBytes(golden bytes) -> encode, and every Laminar-expressible reject through decode.
 * Returns a flat list: [viaInput, viaBytes, expectedInputText, ...] per accept, then one
 * detail string per reject.
 */
function laminarProgram(fixture: SchemaFixture, prepared: Prepared): string {
    const accessor = rootAccessor(fixture);
    const statements: string[] = [];
    const results: string[] = [];
    let bytesIndex = 0;
    fixture.accept.forEach((accepted, index) => {
        const raw =
            accepted.laminarInput ??
            externalToLaminarInput(accepted.value, prepared.shape, prepared.refs);
        const canonicalValue = accepted.decoded !== undefined ? accepted.decoded : accepted.value;
        const canonical =
            accepted.laminarCanonical ??
            accepted.laminarInput ??
            externalToLaminarInput(canonicalValue, prepared.shape, prepared.refs);
        statements.push(`    let mut b${bytesIndex} = ${bytesLiteral(accepted.bytes)}`);
        statements.push(`    let a${index}In = encodeAfterDecode(schema, ${raw})`);
        statements.push(`    let a${index}Bytes = encodeAfterBytes(schema, ~b${bytesIndex})`);
        statements.push(`    let a${index}Expected = "ok:\${showInput(${canonical})}"`);
        results.push(`a${index}In`, `a${index}Bytes`, `a${index}Expected`);
        bytesIndex++;
    });
    let rejectIndex = 0;
    for (const rejected of fixture.reject) {
        if (!codecsOf(rejected).includes('laminar') || rejected.operation === 'encodeInput')
            continue;
        const input =
            rejected.input.kind === 'input'
                ? rejected.input.source
                : externalToLaminarInput(rejected.input.value, prepared.shape, prepared.refs);
        statements.push(`    let r${rejectIndex} = decodeDetail(schema, ${input})`);
        results.push(`r${rejectIndex}`);
        rejectIndex++;
    }
    return `import ${rootImport(fixture)}
${LAMINAR_PRELUDE}${fixture.laminarHelpers ? `\n${fixture.laminarHelpers}\n` : ''}
fn encodeAfterDecode(schema: Schema(t), raw: Schema.Input): String {
    match Schema.decode(schema, raw) {
        Schema.Result.Ok(value) -> match Schema.encode(schema, value) {
            Schema.Result.Ok(encoded) -> "ok:\${showInput(encoded)}"
            Schema.Result.Err(errors) -> "encode:\${detail(errors)}"
        }
        Schema.Result.Err(errors) -> "decode:\${detail(errors)}"
    }
}
fn encodeAfterBytes(schema: Schema(t), ~bytes: ~Vector(U8)): String {
    match Schema.decodeBytes(schema, ~bytes) {
        Schema.Result.Ok(value) -> match Schema.encode(schema, value) {
            Schema.Result.Ok(encoded) -> "ok:\${showInput(encoded)}"
            Schema.Result.Err(errors) -> "encode:\${detail(errors)}"
        }
        Schema.Result.Err(errors) -> "decode-bytes:\${detail(errors)}"
    }
}
fn decodeDetail(schema: Schema(t), raw: Schema.Input): String {
    match Schema.decode(schema, raw) {
        Schema.Result.Ok(_) -> "ok"
        Schema.Result.Err(errors) -> detail(errors)
    }
}
{
    let schema = ${accessor}.schema()
${statements.join('\n')}
    [${results.join(', ')}]
}
`;
}

describe('schema conformance fixtures: corpus and inventory', () => {
    it('is well-typed data whose modules analyze and whose root schemas derive', () => {
        expect(schemaTransportVersion).toBe(3);
        const names = new Set<string>();
        for (const fixture of fixtures) {
            expect(names.has(fixture.name)).toBe(false);
            names.add(fixture.name);
            expect(fixture.description.length).toBeGreaterThan(0);
            expect(Object.hasOwn(fixture.modules, fixture.root.path)).toBe(true);
            expect(fixture.modules[fixture.root.path]).toContain('derive schema');
            expect(fixture.accept.length).toBeGreaterThan(0);
            expect(Array.isArray(fixture.reject)).toBe(true);
            const state = prepare(fixture);
            expect(state.shapes.has(identityOf(fixture))).toBe(true);
            expect(state.artifact.transportVersion).toBe(schemaTransportVersion);
            expect(state.artifact.runtime.length).toBeGreaterThan(0);
            expect((state.artifact.descriptor as { kind?: unknown }).kind).toBeDefined();
            const acceptNames = new Set<string>();
            for (const accepted of fixture.accept) {
                expect(acceptNames.has(accepted.name)).toBe(false);
                acceptNames.add(accepted.name);
                expect(accepted.name.length).toBeGreaterThan(0);
                expect(accepted.value !== undefined).toBe(true);
                expect(accepted.bytes.length).toBeGreaterThan(0);
                expect(
                    accepted.bytes.every(
                        (byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255,
                    ),
                ).toBe(true);
            }
            const rejectNames = new Set<string>();
            for (const rejected of fixture.reject) {
                expect(rejectNames.has(rejected.name)).toBe(false);
                rejectNames.add(rejected.name);
                expect(rejected.errors.length).toBeGreaterThan(0);
                for (const error of rejected.errors) {
                    expect(typeof error.code).toBe('string');
                    expect(Array.isArray(error.path)).toBe(true);
                }
                if (rejected.input.kind === 'input') {
                    expect(rejected.input.source).toContain('Schema.Input.');
                    expect(codecsOf(rejected)).toEqual(['laminar']);
                }
            }
            for (const one of fixture.validatorOnly ?? []) {
                expect(one.name.length).toBeGreaterThan(0);
                if (one.accept) expect(one.errors).toBeUndefined();
                else expect(one.errors?.length ?? 0).toBeGreaterThan(0);
            }
        }
        const compilationNames = new Set<string>();
        for (const one of compilationCases) {
            expect(compilationNames.has(one.name)).toBe(false);
            compilationNames.add(one.name);
            expect(one.source.length).toBeGreaterThan(0);
            if (one.requiredCodes.length === 0) expect(one.messageContains).toBeUndefined();
        }
        const knownFixtures = new Set([...fixtures.map((one) => one.name), 'compilationCases']);
        for (const entry of ruleCoverage) {
            expect(entry.rule.length).toBeGreaterThan(0);
            if (entry.status === 'covered') {
                expect(entry.fixtures?.length ?? 0).toBeGreaterThan(0);
                for (const name of entry.fixtures ?? []) expect(knownFixtures.has(name)).toBe(true);
            } else {
                expect(entry.note?.length ?? 0).toBeGreaterThan(0);
            }
        }
        expect(deliberateGaps.length).toBeGreaterThan(0);
        for (const gap of deliberateGaps) {
            expect(gap.rule.length).toBeGreaterThan(0);
            expect(gap.note.length).toBeGreaterThan(0);
        }
    });
});

describe('schema conformance fixtures: JS artifact codec', () => {
    it('decodes accepted values, matches canonical bytes and reports rejected errors', () => {
        for (const fixture of fixtures) {
            const { artifact, runtime } = prepare(fixture);
            for (const accepted of fixture.accept) {
                const decoded = runtime.decode(accepted.value);
                expect([fixture.name, accepted.name, decoded.ok]).toEqual([
                    fixture.name,
                    accepted.name,
                    true,
                ]);
                expectSame(
                    decoded.value,
                    accepted.decoded !== undefined ? accepted.decoded : accepted.value,
                );
                const encoded = runtime.encodeInput(accepted.value);
                expect([fixture.name, accepted.name, encoded.ok]).toEqual([
                    fixture.name,
                    accepted.name,
                    true,
                ]);
                expect([fixture.name, accepted.name, [...encoded.bytes!]]).toEqual([
                    fixture.name,
                    accepted.name,
                    [...accepted.bytes],
                ]);
                // The canonical decoded value encodes to the same bytes.
                const again = runtime.encodeInput(decoded.value);
                expect([fixture.name, accepted.name, again.ok]).toEqual([
                    fixture.name,
                    accepted.name,
                    true,
                ]);
                expect([...again.bytes!]).toEqual([...accepted.bytes]);
            }
            for (const rejected of fixture.reject) {
                if (!codecsOf(rejected).includes('js')) continue;
                if (rejected.input.kind !== 'value')
                    throw Error(
                        `${fixture.name}/${rejected.name}: JS fixture needs an external value`,
                    );
                const result =
                    rejected.operation === 'encodeInput'
                        ? runtime.encodeInput(rejected.input.value)
                        : runtime.decode(rejected.input.value);
                expect([fixture.name, rejected.name, result.ok]).toEqual([
                    fixture.name,
                    rejected.name,
                    false,
                ]);
                expect([fixture.name, rejected.name, errorLines(result.errors ?? [])]).toEqual([
                    fixture.name,
                    rejected.name,
                    errorLines(rejected.errors),
                ]);
                for (const [index, expected] of rejected.errors.entries()) {
                    if (expected.expected !== undefined)
                        expect(result.errors?.[index]?.expected).toBe(expected.expected);
                }
            }
            for (const one of fixture.validatorOnly ?? []) {
                const result = runtime.decode(one.build());
                if (one.accept) {
                    expect([fixture.name, one.name, result.ok]).toEqual([
                        fixture.name,
                        one.name,
                        true,
                    ]);
                } else {
                    expect([fixture.name, one.name, result.ok]).toEqual([
                        fixture.name,
                        one.name,
                        false,
                    ]);
                    expect([fixture.name, one.name, errorLines(result.errors ?? [])]).toEqual([
                        fixture.name,
                        one.name,
                        errorLines(one.errors ?? []),
                    ]);
                    expect([fixture.name, one.name, jsErrorsText(result.errors ?? [])]).toEqual([
                        fixture.name,
                        one.name,
                        jsErrorsText(
                            (one.errors ?? []).map((error) => ({
                                code: error.code,
                                path: error.path,
                                expected: error.expected ?? '',
                            })),
                        ),
                    ]);
                }
            }
            expect(artifact.transportVersion).toBe(schemaTransportVersion);
        }
    });
});

describe('schema conformance fixtures: Laminar codec', () => {
    it('round trips accepted Input and golden bytes and reports rejected error paths', () => {
        for (const fixture of fixtures) {
            const state = prepare(fixture);
            const program = checkProgram(
                { id: '/app/main.lm', path: '/app/main.lm', text: laminarProgram(fixture, state) },
                {
                    host: new MemoryModuleHost(fixture.modules as Record<string, string>),
                    mode: 'dual',
                    ...(fixture.ints ? { ints: fixture.ints } : {}),
                },
            );
            const results = executeTypedProgram(program, { maxSteps: 200_000_000 }) as string[];
            let at = 0;
            for (const accepted of fixture.accept) {
                const viaInput = results[at++]!;
                const viaBytes = results[at++]!;
                const expected = results[at++]!;
                expect([fixture.name, accepted.name, viaInput, viaBytes]).toEqual([
                    fixture.name,
                    accepted.name,
                    expected,
                    expected,
                ]);
            }
            for (const rejected of fixture.reject) {
                if (!codecsOf(rejected).includes('laminar') || rejected.operation === 'encodeInput')
                    continue;
                const actual = results[at++]!;
                expect([fixture.name, rejected.name, actual]).toEqual([
                    fixture.name,
                    rejected.name,
                    expectedErrorsText(rejected.errors),
                ]);
            }
            expect([fixture.name, at]).toEqual([fixture.name, results.length]);
        }
    });
});

describe('schema conformance fixtures: derivation compilation cases', () => {
    it('reports the recorded diagnostics and accepts productive recursive shapes', () => {
        for (const one of compilationCases) {
            let diagnostics: { code: string; message: string }[] = [];
            try {
                checkProgram(
                    { id: '/app/main.lm', path: '/app/main.lm', text: one.source },
                    {
                        host: new MemoryModuleHost((one.modules ?? {}) as Record<string, string>),
                        mode: one.mode ?? 'dual',
                        ...(one.ints ? { ints: one.ints } : {}),
                    },
                );
            } catch (error) {
                if (!(error instanceof CompileError)) throw error;
                diagnostics = error.diagnostics.map((diagnostic) => ({
                    code: diagnostic.code,
                    message: diagnostic.message,
                }));
            }
            const found = diagnostics.map((diagnostic) => diagnostic.code);
            if (one.requiredCodes.length === 0) {
                expect([one.name, found]).toEqual([one.name, []]);
            } else {
                for (const code of one.requiredCodes)
                    expect([one.name, found.includes(code)]).toEqual([one.name, true]);
            }
            for (const text of one.messageContains ?? []) {
                const messages = diagnostics.map((diagnostic) => diagnostic.message).join('\n');
                expect([one.name, messages.includes(text)]).toEqual([one.name, true]);
            }
        }
    });
});
