// Platform unions 03 stage 1: `List(t)` and `Vector(t)` in the wire graph, validation and ABI
// fingerprints. Acceptance is gated behind `BoundarySpec.allowBoundaryLists` until every emitter
// converts lists (stage 5), so these tests turn the gate on explicitly.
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
const con = (name: string, ...args: SemanticType[]): SemanticType => ({
    tag: 'con',
    name,
    args,
});
const plain = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value });
const fnType = (args: SemanticFlow[], result: SemanticFlow, throws?: SemanticType): SemanticType =>
    ({ tag: 'fn', args, result, ...(throws ? { throws } : {}) }) as SemanticType;
const list = (element: SemanticType) => con('List', element);
const vector = (element: SemanticType) => con('Vector', element);
const record = (fields: Record<string, SemanticType>): SemanticType => ({
    tag: 'record',
    fields: Object.entries(fields).map(([name, type]) => ({ name, type })),
});
const union = (cases: Record<string, SemanticType[]>): SemanticType => ({
    tag: 'union',
    row: {
        tag: 'record',
        fields: Object.entries(cases).map(([name, items]) => ({
            name,
            type: { tag: 'tuple', items },
        })),
    },
});
const tuple = (...items: SemanticType[]): SemanticType => ({
    tag: 'tuple',
    items,
});
const item = record({ id: con('Int'), name: con('String') });

type Options = { nominals?: unknown[]; lists?: boolean };

function check(signatures: Record<string, SemanticType>, options: Options = {}) {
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
        ...(options.lists === false ? {} : { allowBoundaryLists: true }),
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
    };
    return validateBoundary(base.program, spec);
}

const accepted = (
    signatures: Record<string, SemanticType>,
    options?: Options,
): ValidatedBoundary => {
    const result = check(signatures, options);
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
    return result.value;
};

const rejected = (signatures: Record<string, SemanticType>, options?: Options) => {
    const result = check(signatures, options);
    expect(result.ok).toBe(false);
    return result.ok ? [] : result.diagnostics;
};

type ListNode = { id: string; shape: Extract<WireShape, { tag: 'list' }> };
const listNodes = (boundary: ValidatedBoundary) =>
    [...boundary.wireTypes.nodes.values()].filter(
        (node): node is ListNode => node.shape.tag === 'list',
    );

const result = (type: SemanticType, options?: Options) =>
    accepted({ a: fnType([], plain(type)) }, options);

describe('lists: gate', () => {
    it('is rejected with the historical diagnostics while the gate is off', () => {
        const off = { lists: false };
        expect(
            rejected({ a: fnType([], plain(list(con('Int')))) }, off).map((d) => d.code),
        ).toEqual(['boundary/unsupported-nominal']);
        expect(
            rejected({ a: fnType([], plain(vector(con('Int')))) }, off).map((d) => d.code),
        ).toEqual(['boundary/unsupported-collection']);
        // Vector(U8) is bytes either way.
        const boundary = accepted({ a: fnType([], plain(vector(con('U8')))) }, off);
        expect(boundary.wireTypes.nodes.has('bytes')).toBe(true);
    });

    it('refuses to emit a boundary that carries a list until the emitters land', () => {
        const boundary = result(list(con('Int')));
        for (const profile of [
            'c-native',
            'emscripten-node',
            'wasm-browser',
            'go-native',
            'ts-node',
            'ts-browser',
        ] as const)
            expect(() => emitBoundary({ ...boundary, profile })).toThrow(/not yet implemented/);
    });
});

describe('lists: validation', () => {
    it('accepts List and Vector of scalars as parameters and results', () => {
        for (const make of [list, vector]) {
            for (const element of ['Int', 'U32', 'U64', 'Float', 'String', 'Bool', 'U8'] as const) {
                // Vector(U8) is bytes, not a list.
                if (make === vector && element === 'U8') continue;
                const boundary = accepted({
                    a: fnType([plain(make(con(element)))], plain(make(con(element)))),
                });
                const [node] = listNodes(boundary);
                expect(node!.shape.element).toBe(element.toLowerCase());
                expect(boundary.operations[0]!.wire.parameters).toEqual([node!.id]);
                expect(boundary.operations[0]!.wire.result).toBe(node!.id);
            }
        }
    });

    it('accepts the unit element', () => {
        expect(listNodes(result(list(unitType())))[0]!.shape.element).toBe('unit');
    });

    it('accepts lists of records, bytes, unions and lists', () => {
        const boundary = accepted({
            a: fnType(
                [
                    plain(list(item)),
                    plain(list(vector(con('U8')))),
                    plain(vector(list(con('Int')))),
                ],
                plain(list(union({ Found: [con('String')], Missing: [] }))),
            ),
        });
        const nodes = listNodes(boundary);
        const kinds = (node: ListNode) => boundary.wireTypes.nodes.get(node.shape.element)!.shape;
        expect(nodes.map((node) => kinds(node).tag).sort()).toEqual([
            'bytes',
            'int',
            'list',
            'record',
            'union',
        ]);
        const [records, bytes, nested] = boundary.operations[0]!.wire.parameters.map(
            (id) => boundary.wireTypes.nodes.get(id)!.shape as ListNode['shape'],
        );
        expect(boundary.wireTypes.nodes.get(records!.element)!.shape.tag).toBe('record');
        expect(boundary.wireTypes.nodes.get(bytes!.element)!.shape.tag).toBe('bytes');
        expect(boundary.wireTypes.nodes.get(nested!.element)!.shape.tag).toBe('list');
    });

    it('accepts the documented declarations from checked source', () => {
        const fixture = buildFixture({
            modules: {
                '/app/Host.lm': `type Host := {}
impl Host {
    search :: (String) => List({id: Int, name: String})
    fn search(q) { [] }
    score :: (Vector(Float)) => [Found(List(String)), Missing]
    fn score(v) { Missing }
}`,
                '/app/main.lm': `import Host
fn main() { () }
()`,
            },
            operations: [
                { module: '/app/Host.lm', name: 'Host.search', ownerId: 'cli' },
                { module: '/app/Host.lm', name: 'Host.score', ownerId: 'cli' },
            ],
        });
        fixture.spec.allowBoundaryLists = true;
        const validated = validateFixture(fixture);
        if (!validated.ok) throw Error(JSON.stringify(validated.diagnostics.map((d) => d.message)));
        const boundary = validated.value;
        const [search, score] = boundary.operations;
        const searchResult = boundary.wireTypes.nodes.get(search!.wire.result)!
            .shape as ListNode['shape'];
        expect(searchResult.tag).toBe('list');
        expect(boundary.wireTypes.nodes.get(searchResult.element)!.shape.tag).toBe('record');
        const scoreParameter = boundary.wireTypes.nodes.get(score!.wire.parameters[0]!)!.shape;
        expect(scoreParameter).toEqual({ tag: 'list', element: 'float' });
        expect(boundary.wireTypes.nodes.get(score!.wire.result)!.shape.tag).toBe('union');
    });

    it('accepts lists in record fields, union payloads and checked-error payloads', () => {
        const boundary = accepted({
            a: fnType(
                [plain(record({ items: list(con('Int')) }))],
                plain(union({ Got: [list(con('String'))], Empty: [] })),
                record({ Failed: tuple(list(con('U32'))), Other: tuple() }),
            ),
        });
        expect(listNodes(boundary).map((node) => node.shape.element)).toEqual([
            'int',
            'string',
            'u32',
        ]);
        const [failed] = boundary.operations[0]!.errors.cases;
        expect(boundary.wireTypes.nodes.get(failed!.payload[0]!)!.shape.tag).toBe('list');
    });

    it('accepts nested lists without tripping the recursive-nominal check', () => {
        const deep = list(list(list(list(con('Int')))));
        const boundary = result(deep);
        const nodes = listNodes(boundary);
        expect(nodes).toHaveLength(4);
        expect(boundary.operations[0]!.wire.result).toBe(nodes[3]!.id);
    });

    it('keeps Vector(U8) as bytes and treats List(U8) as a list of u8', () => {
        const boundary = accepted({
            a: fnType([plain(vector(con('U8')))], plain(list(con('U8')))),
        });
        const op = boundary.operations[0]!;
        expect(op.wire.parameters).toEqual(['bytes']);
        expect(boundary.wireTypes.nodes.get(op.wire.result)!.shape).toEqual({
            tag: 'list',
            element: 'u8',
        });
    });

    it('requires exactly one type argument', () => {
        for (const name of ['List', 'Vector'])
            for (const args of [[], [con('Int'), con('Int')]]) {
                const diagnostics = rejected({
                    a: fnType([], plain(con(name, ...args))),
                });
                expect(diagnostics.map((d) => [d.code, d.message])).toEqual([
                    [
                        'boundary/unsupported-type',
                        `result: ${name} takes exactly one type argument, found ${args.length}`,
                    ],
                ]);
            }
    });

    it('reports an unsupported element at the element path with no extra list diagnostic', () => {
        const diagnostics = rejected({
            a: fnType(
                [plain(list(con('Chan', con('Int'))))],
                plain(list(record({ f: fnType([], plain(unitType())) }))),
            ),
            b: fnType([plain(list({ tag: 'variable', id: 'a', rigid: false }))], plain(unitType())),
            c: fnType([], plain(list(vector(con('Char'))))),
        });
        expect(diagnostics.map((d) => [d.code, d.message])).toEqual([
            [
                'boundary/resource',
                'parameter 0[element]: channel/handle resources cannot cross the foreign boundary',
            ],
            [
                'boundary/function-field',
                'result[element].field "f": function values cannot cross the foreign boundary',
            ],
            [
                'boundary/unresolved-parameter',
                'parameter 0[element]: type parameter was not discharged to a concrete type',
            ],
            [
                'boundary/unsupported-type',
                'result[element][element]: Char is not in the version-1 transfer subset',
            ],
        ]);
        expect(diagnostics[0]!.path).toEqual(['parameter 0', 'element']);
    });

    it('rejects a function, open-record and resource element', () => {
        const codes = (type: SemanticType, options?: Options) =>
            rejected({ a: fnType([], plain(type)) }, options).map((d) => d.code);
        expect(codes(list(fnType([], plain(unitType()))))).toEqual(['boundary/function-field']);
        expect(
            codes(
                list({
                    tag: 'record',
                    fields: [],
                    rest: { tag: 'variable', id: 'r', rigid: false },
                }),
            ),
        ).toEqual(['boundary/open-record']);
        expect(
            codes(list(con('Handle')), {
                nominals: [
                    {
                        name: 'Handle',
                        cases: ['Handle'],
                        opaque: false,
                        linear: false,
                        resource: true,
                    },
                ],
            }),
        ).toEqual(['boundary/resource-placement']);
    });

    it('leaves Option on a nominal diagnostic that no longer reads like any other nominal', () => {
        for (const options of [{ lists: false }, {}]) {
            const diagnostics = rejected(
                { a: fnType([], plain(con('Option', con('Int')))) },
                options,
            );
            expect(diagnostics.map((d) => [d.code, d.message])).toEqual([
                [
                    'boundary/unsupported-nominal',
                    'result: Option is not transferable yet; it is handled separately from lists',
                ],
            ]);
        }
        // A list of Option reports Option at the element path.
        expect(
            rejected({ a: fnType([], plain(list(con('Option', con('Int'))))) })[0]!.message,
        ).toStartWith('result[element]: Option is not transferable yet');
    });

    it('still rejects tuples and structural unions elements that are not closed', () => {
        expect(
            rejected({
                a: fnType([], plain(list(tuple(con('Int'), con('Int'))))),
            }).map((d) => d.code),
        ).toEqual(['boundary/unsupported-tuple']);
    });
});

describe('lists: wire identity and fingerprints', () => {
    it('gives List(t) and Vector(t) one wire id and one ABI fingerprint', () => {
        const withList = accepted({
            a: fnType([plain(list(item))], plain(list(con('Int')))),
        });
        const withVector = accepted({
            a: fnType([plain(vector(item))], plain(vector(con('Int')))),
        });
        expect(withList.operations[0]!.wire).toEqual(withVector.operations[0]!.wire);
        expect(withList.abiFingerprint).toBe(withVector.abiFingerprint);
        expect([...withList.wireTypes.nodes.keys()]).toEqual([
            ...withVector.wireTypes.nodes.keys(),
        ]);
    });

    it('identifies a list by its element only, with the element first in dependency order', () => {
        const boundary = result(list(item));
        const [node] = listNodes(boundary);
        expect(node!.id).toBe(JSON.stringify(['list', node!.shape.element]));
        const order = boundary.wireTypes.order;
        expect(order.indexOf(node!.shape.element)).toBeLessThan(order.indexOf(node!.id));
    });

    it('changes with the element type and differs from the bare element', () => {
        const seen = new Set<string>();
        for (const signature of [
            fnType([], plain(con('Int'))),
            fnType([], plain(list(con('Int')))),
            fnType([], plain(list(con('U32')))),
            fnType([], plain(list(list(con('Int'))))),
            fnType([], plain(list(item))),
            fnType([], plain(vector(con('U8')))),
            fnType([], plain(list(con('U8')))),
        ]) {
            const fingerprint = accepted({ a: signature }).abiFingerprint;
            expect(seen.has(fingerprint)).toBe(false);
            seen.add(fingerprint);
        }
    });

    it('deduplicates lists across signatures, positions and containers', () => {
        const boundary = accepted({
            a: fnType([plain(list(item))], plain(vector(item))),
            b: fnType([plain(record({ rows: list(item) }))], plain(list(item))),
        });
        expect(listNodes(boundary)).toHaveLength(1);
        const [a, b] = boundary.operations;
        expect(a!.wire.parameters[0]).toBe(a!.wire.result);
        expect(b!.wire.result).toBe(a!.wire.result);
    });

    it('does not change the identity of pre-existing shapes', () => {
        const signature = fnType(
            [plain(record({ a: con('String'), b: con('U32') }))],
            plain(vector(con('U8'))),
            record({ Bad: tuple(con('Int')), Empty: tuple() }),
        );
        const withGate = accepted({ a: signature });
        const withoutGate = accepted({ a: signature }, { lists: false });
        expect([...withGate.wireTypes.nodes.keys()]).toEqual([
            'string',
            'u32',
            '["record",null,[["a","string"],["b","u32"]]]',
            'bytes',
            'int',
        ]);
        expect(withGate.abiFingerprint).toBe(withoutGate.abiFingerprint);
    });
});
