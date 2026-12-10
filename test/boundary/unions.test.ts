// Platform unions stage 1: closed structural unions in the wire graph, validation and ABI
// fingerprints. Unions are accepted only behind `BoundarySpec.allowStructuralUnions`; the
// emitters do not support them yet, so the last block checks that emission refuses them clearly.
import { describe, expect, it } from 'bun:test';
import {
    emitBoundary,
    validateBoundary,
    type BoundarySpec,
    type HostedOperationInput,
    type ValidatedBoundary,
    type WireShape,
} from '../../src/boundary/index.ts';
import type { SemanticFlow, SemanticType } from '../../src/frontend/elaborated.ts';
import { buildFixture, validateFixture } from './helpers.ts';

const unitType = (): SemanticType => ({ tag: 'tuple', items: [] });
const con = (name: string, ...args: SemanticType[]): SemanticType => ({ tag: 'con', name, args });
const plain = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value });
const fnType = (args: SemanticFlow[], result: SemanticFlow, throws?: SemanticType): SemanticType =>
    ({ tag: 'fn', args, result, ...(throws ? { throws } : {}) }) as SemanticType;

type Cases = Record<string, SemanticType[]>;
const union = (cases: Cases, rest?: SemanticType): SemanticType => ({
    tag: 'union',
    row: {
        tag: 'record',
        fields: Object.entries(cases).map(([name, items]) => ({
            name,
            type: { tag: 'tuple', items },
        })),
        ...(rest ? { rest } : {}),
    },
});
const record = (fields: Record<string, SemanticType>): SemanticType => ({
    tag: 'record',
    fields: Object.entries(fields).map(([name, type]) => ({ name, type })),
});

const found = (payload: SemanticType = con('String')) => union({ Found: [payload], Missing: [] });

/** A manual one-operation-per-signature spec with the unions gate set as requested. */
function check(
    signatures: Record<string, SemanticType>,
    options: { unions?: boolean; nominals?: unknown[] } = {},
) {
    const base = buildFixture({ operations: [] });
    if (options.nominals)
        base.program.nominalTypes = [
            ...(base.program.nominalTypes ?? []),
            ...(options.nominals as never[]),
        ];
    const operations: HostedOperationInput[] = Object.entries(signatures).map(
        ([id, signature]) => ({ id: `op:${id}`, ownerId: 'owner', signature }),
    );
    base.program.hostedDeclarations = operations.map((operation) => ({
        definition: operation.id,
        quantified: [],
        type: operation.signature,
    }));
    const spec: BoundarySpec = {
        ...base.spec,
        operations,
        exports: [],
        bindings: {
            kind: 'parsed',
            file: {
                schemaVersion: 1,
                abiVersion: 1,
                hosted: operations.map((operation, index) => ({
                    operation: operation.id,
                    symbol: `host_${index}`,
                })),
                exports: [],
            },
        },
        ...(options.unions === false ? {} : { allowStructuralUnions: true }),
    };
    return validateBoundary(base.program, spec);
}

const accepted = (
    signatures: Record<string, SemanticType>,
    options?: Parameters<typeof check>[1],
): ValidatedBoundary => {
    const result = check(signatures, options);
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
    return result.value;
};

const rejected = (
    signatures: Record<string, SemanticType>,
    options?: Parameters<typeof check>[1],
) => {
    const result = check(signatures, options);
    expect(result.ok).toBe(false);
    return result.ok ? [] : result.diagnostics;
};

const unionNodes = (boundary: ValidatedBoundary) =>
    [...boundary.wireTypes.nodes.values()].filter(
        (node): node is { id: string; shape: Extract<WireShape, { tag: 'union' }> } =>
            node.shape.tag === 'union',
    );

describe('structural unions: gate', () => {
    it('keeps the historical rejection unless the internal flag is set', () => {
        const diagnostics = rejected({ a: fnType([], plain(found())) }, { unions: false });
        expect(diagnostics.map((d) => d.code)).toEqual(['boundary/unsupported-type']);
        expect(diagnostics[0]!.message).toBe(
            'result: structural unions are not transferable; use a closed record',
        );
    });

    it('is refused by emission on profiles whose emitters are not ready, allowed on C and Go', () => {
        const boundary = accepted({ a: fnType([], plain(found())) });
        // The C backend (and the profiles that generate the same C) publish unions: stage 3;
        // the Go backend does too: stage 4.
        expect(boundary.profile).toBe('c-native');
        // (This spec has no exported wrapper, so emission may fail later for an unrelated reason.)
        expect(() => emitBoundary(boundary)).not.toThrow(/not yet implemented/);
        for (const profile of ['emscripten-node', 'wasm-browser', 'go-native'] as const)
            expect(() => emitBoundary({ ...boundary, profile })).not.toThrow(/not yet implemented/);
        // TypeScript stays gated until stage 5.
        for (const profile of ['ts-node', 'ts-browser'] as const)
            expect(() => emitBoundary({ ...boundary, profile })).toThrow(/not yet implemented/);
    });
});

describe('structural unions: validation', () => {
    it('accepts the walkthrough declaration from checked source', () => {
        const fixture = buildFixture({
            modules: {
                '/app/Lookup.lm': `type Lookup := {}
impl Lookup {
    lookup :: (String) => [Found(String), Missing]
    fn lookup(key) { Missing }
}`,
                '/app/main.lm': `import Lookup
fn main() { () }
()`,
            },
            operations: [{ module: '/app/Lookup.lm', name: 'Lookup.lookup', ownerId: 'cli' }],
        });
        fixture.spec.allowStructuralUnions = true;
        const result = validateFixture(fixture);
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
        const [node] = unionNodes(result.value);
        expect(node!.shape.cases).toEqual([
            { name: 'Found', discriminator: 1, payload: ['string'] },
            { name: 'Missing', discriminator: 2, payload: [] },
        ]);
        expect(result.value.operations[0]!.wire.result).toBe(node!.id);
        // And without the flag the same fixture is refused.
        fixture.spec.allowStructuralUnions = false;
        expect(validateFixture(fixture).ok).toBe(false);
    });

    it('accepts union parameters and results, numbering cases in code point order', () => {
        const boundary = accepted({
            a: fnType([plain(union({ Zed: [], Alpha: [con('Int')], Mid: [] }))], plain(found())),
        });
        const [parameter, result] = unionNodes(boundary);
        expect(parameter!.shape.cases.map((c) => [c.name, c.discriminator])).toEqual([
            ['Alpha', 1],
            ['Mid', 2],
            ['Zed', 3],
        ]);
        expect(boundary.operations[0]!.wire.parameters).toEqual([parameter!.id]);
        expect(boundary.operations[0]!.wire.result).toBe(result!.id);
    });

    it('accepts all-nullary unions and multi-payload cases', () => {
        const boundary = accepted({
            a: fnType(
                [plain(union({ Off: [], On: [] }))],
                plain(union({ Pair: [con('U32'), con('String'), con('Bool')], None: [] })),
            ),
        });
        const [nullary, multi] = unionNodes(boundary);
        expect(nullary!.shape.cases.every((c) => c.payload.length === 0)).toBe(true);
        expect(multi!.shape.cases.find((c) => c.name === 'Pair')!.payload).toEqual([
            'u32',
            'string',
            'bool',
        ]);
    });

    it('accepts unions nested in records, records in payloads and unions in unions', () => {
        const inner = union({ Leaf: [con('U8')], Empty: [] });
        const boundary = accepted({
            a: fnType(
                [plain(record({ status: inner, name: con('String') }))],
                plain(
                    union({
                        Boxed: [record({ n: con('U32'), tail: con('Vector', con('U8')) })],
                        Nested: [inner],
                    }),
                ),
            ),
        });
        const nodes = [...boundary.wireTypes.nodes.values()];
        const order = boundary.wireTypes.order;
        // The inner union exists once, and every container follows what it contains.
        expect(unionNodes(boundary).filter((n) => n.shape.cases[0]!.name === 'Empty')).toHaveLength(
            1,
        );
        for (const node of nodes) {
            const deps =
                node.shape.tag === 'record'
                    ? node.shape.fields.map((f) => f.type)
                    : node.shape.tag === 'union'
                      ? node.shape.cases.flatMap((c) => [...c.payload])
                      : [];
            for (const dep of deps) expect(order.indexOf(dep)).toBeLessThan(order.indexOf(node.id));
        }
    });

    it('accepts union payloads in checked-error rows and keeps the two channels distinct', () => {
        const boundary = accepted({
            a: fnType(
                [],
                plain(found()),
                record({ Failed: unionTuple(found(con('U32'))), Other: unionTuple() }),
            ),
        });
        const op = boundary.operations[0]!;
        expect(op.errors.cases.map((c) => [c.name, c.discriminator])).toEqual([
            ['Failed', 1],
            ['Other', 2],
        ]);
        const failedPayload = boundary.wireTypes.nodes.get(op.errors.cases[0]!.payload[0]!)!;
        expect(failedPayload.shape.tag).toBe('union');
        expect(op.wire.result).not.toBe(failedPayload.id);
    });

    it('accepts a transparent nominal record inside a payload', () => {
        const result = validateFixture(
            sourceFixture(`type Host := {}
impl Host {
    type Point := { x: U32 }
    at :: (U32) => [At(Point), Nowhere]
    fn at(n) { Nowhere }
}`),
        );
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
        const [only] = unionNodes(result.value);
        const payload = result.value.wireTypes.nodes.get(only!.shape.cases[0]!.payload[0]!)!;
        expect(payload.shape).toMatchObject({ tag: 'record', nominalId: expect.any(String) });
    });

    it('rejects empty, open, unresolved and malformed rows with qualified diagnostics', () => {
        const row = (signature: SemanticType) => rejected({ a: signature });
        expect(row(fnType([], plain({ tag: 'union', row: record({}) })))[0]).toMatchObject({
            code: 'boundary/empty-union',
            message: 'result: a union with no cases is not transferable',
        });
        expect(
            row(fnType([], plain(union({ A: [] }, { tag: 'variable', id: 'r', rigid: false }))))[0],
        ).toMatchObject({ code: 'boundary/open-union' });
        expect(
            row(
                fnType(
                    [plain({ tag: 'union', row: { tag: 'variable', id: 'r', rigid: false } })],
                    plain(unitType()),
                ),
            )[0],
        ).toMatchObject({
            code: 'boundary/unresolved-parameter',
            message: expect.stringContaining('parameter 0:'),
        });
        expect(
            row(fnType([], plain({ tag: 'union', row: con('Int') }))).map((d) => d.code),
        ).toEqual(['boundary/unsupported-union-row']);
        const malformed: SemanticType = {
            tag: 'union',
            row: { tag: 'record', fields: [{ name: 'Bad', type: con('Int') }] },
        };
        expect(row(fnType([], plain(malformed)))[0]).toMatchObject({
            code: 'boundary/unsupported-union-row',
            message: 'result.case "Bad": each union case must be a tuple of payload types',
        });
    });

    it('qualifies unsupported payloads by case and position and reports every independent failure', () => {
        const diagnostics = rejected({
            a: fnType(
                [],
                plain(
                    union({
                        Found: [con('String'), con('Vector', con('Int'))],
                        Both: [con('Char')],
                        Fine: [con('U8')],
                    }),
                ),
            ),
        });
        expect(diagnostics.map((d) => [d.code, d.message])).toEqual([
            [
                'boundary/unsupported-type',
                'result.case "Both".payload 0: Char is not in the version-1 transfer subset',
            ],
            [
                'boundary/unsupported-collection',
                'result.case "Found".payload 1: only Vector(U8) is transferable; other collections are unsupported',
            ],
        ]);
    });

    it('rejects payloads that unions never permit', () => {
        const noResource = rejected(
            { a: fnType([], plain(union({ Got: [con('Handle')] }))) },
            { nominals: [pointNominal('Handle')] },
        );
        expect(noResource.map((d) => d.code)).toEqual(['boundary/resource-placement']);
        const recursive = validateFixture(
            sourceFixture(`type Host := {}
impl Host {
    type Loop := { next: [Next(Loop), Stop] }
    at :: (U32) => [Got(Loop), Nothing]
    fn at(n) { Nothing }
}`),
        );
        expect(recursive.ok).toBe(false);
        if (!recursive.ok)
            expect(recursive.diagnostics.map((d) => d.code)).toContain('boundary/recursive-type');
        for (const payload of [con('Option', con('String')), con('List', con('Int'))])
            expect(
                rejected({ a: fnType([], plain(union({ P: [payload] }))) }).map((d) => d.code),
            ).toEqual(['boundary/unsupported-nominal']);
        expect(
            rejected({ a: fnType([], plain(union({ P: [con('Vector', con('Int'))] }))) }).map(
                (d) => d.code,
            ),
        ).toEqual(['boundary/unsupported-collection']);
    });

    it('does not accept a union where a resource may appear or a function field', () => {
        expect(
            rejected({
                a: fnType([], plain(union({ P: [fnType([], plain(unitType()))] }))),
            }).map((d) => d.code),
        ).toEqual(['boundary/function-field']);
    });
});

describe('structural unions: wire identity and fingerprints', () => {
    const fingerprint = (signatures: Record<string, SemanticType>) =>
        accepted(signatures).abiFingerprint;
    const resultOf = (cases: Cases) =>
        accepted({ a: fnType([], plain(union(cases))) }).operations[0]!.wire.result;

    it('is independent of case source order', () => {
        expect(fingerprint({ a: fnType([], plain(union({ B: [], A: [con('Int')] }))) })).toBe(
            fingerprint({ a: fnType([], plain(union({ A: [con('Int')], B: [] }))) }),
        );
        expect(resultOf({ B: [], A: [con('Int')] })).toBe(resultOf({ A: [con('Int')], B: [] }));
    });

    it('changes with case spelling, arity, payload order and payload types', () => {
        const base = { Found: [con('String'), con('U32')], Missing: [] };
        const variants: Cases[] = [
            { Found: [con('String'), con('U32')], Absent: [] },
            { Found: [con('String'), con('U32')], Missing: [con('U8')] },
            { Found: [con('U32'), con('String')], Missing: [] },
            { Found: [con('String'), con('U64')], Missing: [] },
            { Found: [con('String')], Missing: [] },
        ];
        const baseline = fingerprint({ a: fnType([], plain(union(base))) });
        const seen = new Set([baseline]);
        for (const variant of variants) {
            const next = fingerprint({ a: fnType([], plain(union(variant))) });
            expect(seen.has(next)).toBe(false);
            seen.add(next);
        }
    });

    it('deduplicates identical unions across signatures and positions', () => {
        const boundary = accepted({
            a: fnType([plain(found())], plain(found())),
            b: fnType([plain(record({ inner: found() }))], plain(found())),
        });
        expect(unionNodes(boundary)).toHaveLength(1);
        const [a, b] = boundary.operations;
        expect(a!.wire.parameters[0]).toBe(a!.wire.result);
        expect(b!.wire.result).toBe(a!.wire.result);
    });

    it('orders case names by Unicode scalar value, not UTF-16 code unit', () => {
        // U+FFFD is one UTF-16 unit above the surrogate range; U+1F600 is a surrogate pair.
        const boundary = accepted({
            a: fnType([], plain(union({ '\u{1F600}': [], '�': [], Z: [] }))),
        });
        expect(unionNodes(boundary)[0]!.shape.cases.map((c) => c.name)).toEqual([
            'Z',
            '�',
            '\u{1F600}',
        ]);
    });

    it('does not change the identity of existing scalar, record and error shapes', () => {
        const signature = fnType(
            [plain(record({ a: con('String'), b: con('U32') }))],
            plain(con('Vector', con('U8'))),
            record({ Bad: unionTuple(con('Int')), Empty: unionTuple() }),
        );
        const boundary = accepted({ a: signature });
        expect([...boundary.wireTypes.nodes.keys()]).toEqual([
            'string',
            'u32',
            '["record",null,[["a","string"],["b","u32"]]]',
            'bytes',
            'int',
        ]);
        expect(boundary.operations[0]!.errors.cases.map((c) => [c.name, c.discriminator])).toEqual([
            ['Bad', 1],
            ['Empty', 2],
        ]);
        expect(boundary.abiFingerprint).toBe(EXISTING_SHAPES_FINGERPRINT);
    });
});

/** A tuple row entry: `[...payload]` for a checked-error case. */
function unionTuple(...items: SemanticType[]): SemanticType {
    return { tag: 'tuple', items };
}

function pointNominal(name: string) {
    return { name, cases: [name], opaque: false, linear: false, resource: true };
}

/** A real checked fixture with one hosted operation `Host.at`, unions enabled. */
function sourceFixture(host: string) {
    const fixture = buildFixture({
        modules: {
            '/app/Host.lm': host,
            '/app/main.lm': `import Host
fn main() { () }
()`,
        },
        operations: [{ module: '/app/Host.lm', name: 'Host.at', ownerId: 'cli' }],
    });
    fixture.spec.allowStructuralUnions = true;
    return fixture;
}

// Computed with the pre-union implementation (commit before platform unions stage 1); it must
// not move.
const EXISTING_SHAPES_FINGERPRINT =
    'sha256:152d46814f81b6b1835a124bc53dac5b79f959461bd221f895b454818cfc53a9';
