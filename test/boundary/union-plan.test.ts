// Platform unions stage 2: the shared marshalling plan and generated-API naming for wire unions.
// These tests pin the plan data every backend (C, Go, TypeScript) consumes.
import { describe, expect, it } from 'bun:test';
import {
    validateBoundary,
    type BoundarySpec,
    type HostedOperationInput,
    type ValidatedBoundary,
} from '@/src/boundary/index.ts';
import { compileBoundary } from '@/src/boundary-targets.ts';
import { planTsBoundary } from '@/src/backends/ts/boundary-plan.ts';
import type {
    WireAggregatePlan,
    WireUnionPlan,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    cUnionNames,
    decodeCaseIdentifier,
    encodeCaseIdentifier,
    goUnionNames,
    mapConcreteCase,
    tsUnionNames,
    tsUnionTypeText,
} from '@/src/backend/boundary-wire.ts';
import type { ConcreteLayout } from '@/src/concrete-ir/concrete-ir.ts';
import type { SemanticFlow, SemanticType } from '@/src/frontend/elaborated.ts';
import { bindingFile, buildFixture, validateFixture } from './helpers.ts';

const con = (name: string, ...args: SemanticType[]): SemanticType => ({ tag: 'con', name, args });
const plain = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value });
const fnType = (args: SemanticFlow[], result: SemanticFlow, throws?: SemanticType): SemanticType =>
    ({ tag: 'fn', args, result, ...(throws ? { throws } : {}) }) as SemanticType;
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
const record = (fields: Record<string, SemanticType>): SemanticType => ({
    tag: 'record',
    fields: Object.entries(fields).map(([name, type]) => ({ name, type })),
});
const tuple = (...items: SemanticType[]): SemanticType => ({ tag: 'tuple', items });

const parsedExports = (fixture: ReturnType<typeof buildFixture>) => {
    const file = bindingFile(fixture);
    if (file.kind !== 'parsed') throw Error('parsed bindings expected');
    return file.file.exports;
};

/** A manual spec: one hosted operation per signature, symbols `host_<id>`, unions enabled. */
function boundaryOf(signatures: Record<string, SemanticType>): ValidatedBoundary {
    const base = buildFixture({ operations: [] });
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
        // The fixture's own `main` wrapper keeps compilation rooted; every operation is unused.
        bindings: {
            kind: 'parsed',
            file: {
                schemaVersion: 1,
                abiVersion: 1,
                hosted: operations.map((operation) => ({
                    operation: operation.id,
                    symbol: `host_${operation.id.slice(3)}`,
                })),
                exports: parsedExports(base),
            },
        },
    };
    const result = validateBoundary(base.program, spec);
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
    return result.value;
}

const unionsOf = (aggregates: readonly WireAggregatePlan[]): WireUnionPlan[] =>
    aggregates.filter((entry): entry is WireUnionPlan => entry.kind === 'union');

const found = (payload: SemanticType = con('String')) => union({ Found: [payload], Missing: [] });

describe('union case identifiers', () => {
    it('keeps alphanumerics, escapes everything else and round-trips', () => {
        expect(encodeCaseIdentifier('Found')).toBe('Found');
        expect(encodeCaseIdentifier('Not_Found')).toBe('Not_00005fFound');
        expect(encodeCaseIdentifier('é✓')).toBe('_0000e9_002713');
        expect(encodeCaseIdentifier('😀')).toBe('_01f600');
        for (const name of ['', 'a', 'a__b', '_', 'Not_Found', 'é✓', '😀 x', 'x"y', 'a-b'])
            expect(decodeCaseIdentifier(encodeCaseIdentifier(name))).toBe(name);
    });

    it('is injective and never produces a double underscore', () => {
        const names = ['a_b', 'a__b', 'a_00005fb', 'a b', 'a_000020b', 'a-b', 'ab', '_a', '__a'];
        const encoded = names.map(encodeCaseIdentifier);
        expect(new Set(encoded).size).toBe(names.length);
        for (const ident of encoded) expect(ident).not.toContain('__');
        for (const ident of encoded) expect(ident).toMatch(/^[A-Za-z0-9_]*$/);
    });
});

describe('union naming helpers', () => {
    // Names chosen to collide if helper families shared a separator or ignored escapes.
    const tricky = ['X', 'is_X', 'get_X', 'is', 'get', 'u21_X', 'is!', 'TAG_X', 'tag', 'Zed'];
    const plan = (): WireUnionPlan => ({
        kind: 'union',
        fingerprint: 'f'.repeat(64),
        cases: [...tricky]
            .sort((a, b) => (a < b ? -1 : 1))
            .map((name, index) => ({
                name,
                discriminator: index + 1,
                ident: encodeCaseIdentifier(name),
                payload: name === 'Zed' ? [] : [{ kind: 'string', fingerprint: 's' }],
            })),
    });

    it('spells the C family with distinct constructor, tag, is and get identifiers', () => {
        const names = cUnionNames(plan());
        const fp = 'f'.repeat(64);
        expect(names.type).toBe(`lm_u_${fp}`);
        const all = [
            names.type,
            ...names.cases.flatMap((c) => [c.tag, c.constructor, c.is, c.get]),
        ];
        expect(new Set(all).size).toBe(all.length);
        const x = names.cases.find((c) => c.name === 'X')!;
        expect(x).toMatchObject({
            tag: `LM_U_${fp.toUpperCase()}_TAG_X`,
            constructor: `lm_u_${fp}_X`,
            is: `lm_u_${fp}__is_X`,
            get: `lm_u_${fp}__get_X`,
            member: `c${x.discriminator}`,
            items: ['v0'],
        });
        // A case literally named `is_X` never shadows the `is` helper of `X`.
        expect(names.cases.find((c) => c.name === 'is_X')!.constructor).toBe(
            `lm_u_${fp}_is_00005fX`,
        );
    });

    it('spells the Go family the same way, with exported identifiers', () => {
        const names = goUnionNames(plan());
        const fp = 'f'.repeat(64);
        expect(names.type).toBe(`LmU_${fp}`);
        expect(names.discriminatorField).toBe('Case');
        const all = [
            names.type,
            ...names.cases.flatMap((c) => [c.tag, c.constructor, c.is, c.get]),
        ];
        expect(new Set(all).size).toBe(all.length);
        const x = names.cases.find((c) => c.name === 'X')!;
        expect(x).toMatchObject({
            tag: `LmU_${fp}__Tag_X`,
            constructor: `LmU_${fp}_X`,
            is: `LmU_${fp}__Is_X`,
            get: `LmU_${fp}__Get_X`,
            fields: [`C${x.discriminator}V0`],
        });
    });

    it('spells TypeScript with original names as keys and `__` sibling exports', () => {
        const names = tsUnionNames(plan());
        expect(names).toMatchObject({
            name: `LmU_${'f'.repeat(64)}`,
            is: `LmU_${'f'.repeat(64)}__is`,
            tags: `LmU_${'f'.repeat(64)}__tags`,
        });
        // `is` and `tags` are siblings, so a case named `is` or `tags` cannot shadow them.
        expect(names.cases.map((c) => c.key)).toContain('is');
        const quoted = tsUnionNames({
            kind: 'union',
            fingerprint: 'a',
            cases: [
                { name: 'a-b', discriminator: 1, ident: encodeCaseIdentifier('a-b'), payload: [] },
            ],
        });
        expect(quoted.cases[0]!.key).toBe('"a-b"');
        expect(quoted.cases[0]!.objectType).toBe('{ readonly tag: "a-b" }');
    });

    it('renders discriminated TS types: items omitted for nullary, tuple otherwise', () => {
        const text = tsUnionTypeText({
            kind: 'union',
            fingerprint: 'a',
            cases: [
                {
                    name: 'Found',
                    discriminator: 1,
                    ident: 'Found',
                    payload: [
                        { kind: 'string', fingerprint: 's' },
                        { kind: 'u64', fingerprint: 'u' },
                        { kind: 'bytes', fingerprint: 'b' },
                    ],
                },
                { name: 'Missing', discriminator: 2, ident: 'Missing', payload: [] },
            ],
        });
        expect(text).toBe(
            '{ readonly tag: "Found"; readonly items: readonly [string, bigint, Uint8Array] } | { readonly tag: "Missing" }',
        );
    });
});

describe('concrete case mapping by name', () => {
    const layout = (id: string, kind: ConcreteLayout['kind'], fields: ConcreteLayout['fields']) =>
        ({ id, key: id, kind, fields }) as ConcreteLayout;
    const layouts = new Map<string, ConcreteLayout>([
        [
            'U',
            // Concrete order deliberately differs from the public (code point) order.
            layout('U', 'union', [
                { name: 'Zed', kind: 'tag', layout: 'T' },
                { name: 'Found', kind: 'value', layout: 'P' },
                { name: 'Boxed', kind: 'pointer', layout: 'S' },
                { name: 'Empty', kind: 'value', layout: 'E' },
            ]),
        ],
        [
            'P',
            layout('P', 'record', [
                { name: 'item0', kind: 'value', layout: 'L0' },
                { name: 'item1', kind: 'value', layout: 'L1' },
            ]),
        ],
        ['E', layout('E', 'record', [])],
    ]);
    const lookup = (id: string) => layouts.get(id);
    const entry = (name: string, arity: number) => ({
        name,
        payload: Array.from({ length: arity }, () => 'x'),
    });

    it('finds each case by name, never by position', () => {
        expect(mapConcreteCase(lookup, 'U', entry('Found', 2))).toMatchObject({
            index: 1,
            storage: 'inline',
            payloadLayout: 'P',
            items: ['L0', 'L1'],
        });
        expect(mapConcreteCase(lookup, 'U', entry('Zed', 0))).toMatchObject({
            index: 0,
            storage: 'none',
            items: [],
        });
        expect(mapConcreteCase(lookup, 'U', entry('Boxed', 1))).toMatchObject({
            index: 2,
            storage: 'boxed',
            payloadLayout: 'S',
            items: ['S'],
        });
        // A nullary case that still owns an empty tuple has no public payload.
        expect(mapConcreteCase(lookup, 'U', entry('Empty', 0))).toMatchObject({
            index: 3,
            storage: 'none',
            items: [],
        });
    });

    it('refuses missing cases, arity mismatches and non-union layouts', () => {
        expect(mapConcreteCase(lookup, 'U', entry('Nope', 0))).toBeUndefined();
        expect(mapConcreteCase(lookup, 'U', entry('Zed', 1))).toBeUndefined();
        expect(mapConcreteCase(lookup, 'P', entry('Found', 0))).toBeUndefined();
        expect(mapConcreteCase(lookup, 'missing', entry('Found', 0))).toBeUndefined();
    });
});

describe('marshalling plan: unions', () => {
    it('plans a union with its fingerprint and cases in public discriminator order', () => {
        const boundary = boundaryOf({
            lookup: fnType([plain(con('String'))], plain(found())),
        });
        const compiled = compileBoundary(boundary, {});
        const [host] = compiled.c.hosts;
        const result = host!.signature.result;
        expect(result.kind).toBe('union');
        if (result.kind !== 'union') return;
        expect(result.fingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(
            result.cases.map((c) => [
                c.name,
                c.discriminator,
                c.ident,
                c.payload.map((p) => p.kind),
            ]),
        ).toEqual([
            ['Found', 1, 'Found', ['string']],
            ['Missing', 2, 'Missing', []],
        ]);
        expect(compiled.c.aggregates).toEqual([result]);
        expect(compiled.go.aggregates).toEqual([result]);
    });

    it('orders records and unions as one dependency sequence, containers last', () => {
        const status = union({ On: [], Off: [] });
        const boundary = boundaryOf({
            // A record containing a union, and a union containing a record that contains a union.
            a: fnType(
                [plain(record({ status, name: con('String') }))],
                plain(
                    union({
                        Boxed: [record({ n: con('U32'), inner: status })],
                        Plain: [status],
                    }),
                ),
            ),
        });
        const { aggregates } = compileBoundary(boundary, {}).c;
        const position = (fingerprint: string) =>
            aggregates.findIndex((entry) => entry.fingerprint === fingerprint);
        const contains = (entry: WireAggregatePlan): WireValuePlan[] =>
            entry.kind === 'record'
                ? entry.fields.map((f) => f.plan)
                : entry.kind === 'list'
                  ? [entry.element]
                  : entry.cases.flatMap((c) => [...c.payload]);
        expect(aggregates.map((entry) => entry.kind).sort()).toEqual([
            'record',
            'record',
            'union',
            'union',
        ]);
        aggregates.forEach((entry, index) => {
            for (const inner of contains(entry)) {
                if (inner.kind !== 'record' && inner.kind !== 'union') continue;
                expect(position(inner.fingerprint)).toBeGreaterThanOrEqual(0);
                expect(position(inner.fingerprint)).toBeLessThan(index);
            }
        });
        // The shared inner union is declared exactly once.
        expect(unionsOf(aggregates).filter((u) => u.cases[0]!.name === 'Off')).toHaveLength(1);
    });

    it('declares checked-error rows after aggregates and plans their union payloads', () => {
        const boundary = boundaryOf({
            a: fnType(
                [],
                plain(found()),
                record({ Failed: tuple(found(con('U32'))), Other: tuple() }),
            ),
        });
        const compiled = compileBoundary(boundary, {});
        expect(unionsOf(compiled.c.aggregates)).toHaveLength(2);
        const row = compiled.c.errors.find((entry) => entry.cases.length);
        const payload = row!.cases[0]!.payload[0]!;
        expect(payload.kind).toBe('union');
        // The error payload's union is among the aggregates, ahead of every error declaration.
        expect(compiled.c.aggregates.map((entry) => entry.fingerprint)).toContain(
            payload.fingerprint,
        );
        // Distinct union values yield distinct error-row fingerprints.
        const other = compileBoundary(
            boundaryOf({
                a: fnType(
                    [],
                    plain(found()),
                    record({ Failed: tuple(found(con('Int'))), Other: tuple() }),
                ),
            }),
            {},
        );
        expect(other.c.errors.map((e) => e.fingerprint)).not.toContain(row!.fingerprint);
    });

    it('keeps record-only boundaries identical: no aliases, records only', () => {
        const compiled = compileBoundary(
            boundaryOf({ a: fnType([plain(record({ x: con('U32') }))], plain(con('String'))) }),
            {},
        );
        expect(compiled.c.aggregates.map((entry) => entry.kind)).toEqual(['record']);
        expect(compiled.c.unionAliases).toEqual([]);
        expect(compiled.go.unionAliases).toEqual([]);
    });
});

describe('marshalling plan: readable aliases', () => {
    it('names signature-local aliases per parameter and result', () => {
        const boundary = boundaryOf({
            lookup: fnType([plain(union({ A: [], B: [] }))], plain(found())),
        });
        const compiled = compileBoundary(boundary, {});
        const fingerprints = unionsOf(compiled.c.aggregates).map((u) => u.fingerprint);
        expect(compiled.c.unionAliases).toEqual([
            {
                symbol: 'host_lookup',
                role: 'parameter',
                index: 0,
                fingerprint: fingerprints[0],
                name: 'lm_host_lookup_arg0',
            },
            {
                symbol: 'host_lookup',
                role: 'result',
                fingerprint: fingerprints[1],
                name: 'lm_host_lookup_result',
            },
        ]);
        expect(compiled.go.unionAliases.map((alias) => alias.name)).toEqual([
            'LmHostLookupArg0',
            'LmHostLookupResult',
        ]);
        const ts = planTsBoundary(boundary);
        expect(ts.unionAliases.map((alias) => [alias.name, alias.target])).toEqual([
            ['LmHostLookupArg0', `LmU_${fingerprints[0]}`],
            ['LmHostLookupResult', `LmU_${fingerprints[1]}`],
        ]);
    });

    it('avoids names an unrelated call or derived helper already uses', () => {
        // `lookup_result` has base `lm_host_lookup_result`; `a_result_outcome` has a type that the
        // alias `lm_host_a_result` would reach through the constructor of its `outcome` case.
        const boundary = boundaryOf({
            lookup: fnType([], plain(found())),
            lookup_result: fnType([], plain(con('String'))),
            a: fnType([], plain(union({ outcome: [] }))),
            a_result_outcome: fnType([], plain(con('String'))),
        });
        const compiled = compileBoundary(boundary, {});
        const names = compiled.c.unionAliases.map((alias) => alias.name);
        expect(names).toContain('lm_host_lookup_result_2');
        expect(names).not.toContain('lm_host_lookup_result');
        expect(names).toContain('lm_host_a_result_2');
        expect(compiled.go.unionAliases.map((alias) => alias.name)).toContain(
            'LmHostLookupResult2',
        );
        expect(planTsBoundary(boundary).unionAliases.map((alias) => alias.name)).toContain(
            'LmHostLookupResult2',
        );
    });
});

describe('marshalling plan: TypeScript metadata', () => {
    it('publishes type text, names and per-case keys for each union in dependency order', () => {
        const boundary = boundaryOf({
            a: fnType(
                [],
                plain(
                    union({
                        Boxed: [record({ n: con('U32'), inner: union({ On: [], Off: [] }) })],
                    }),
                ),
            ),
        });
        const ts = planTsBoundary(boundary);
        expect(ts.aggregates.map((entry) => entry.kind)).toEqual(['union', 'record', 'union']);
        const [inner, outer] = ts.unions;
        expect(inner!.typeText).toBe('{ readonly tag: "Off" } | { readonly tag: "On" }');
        expect(outer!.cases.map((c) => [c.name, c.key])).toEqual([['Boxed', 'Boxed']]);
        // The record payload is spelled inline and references the inner union by exported name.
        expect(outer!.typeText).toBe(
            `{ readonly tag: "Boxed"; readonly items: readonly [{ readonly n: number; readonly inner: ${inner!.name} }] }`,
        );
        expect(outer!.is).toBe(`${outer!.name}__is`);
        expect(outer!.tags).toBe(`${outer!.name}__tags`);
        expect(ts.hosts.map((host) => host.symbol)).toEqual(['host_a']);
    });
});

describe('bytes inside unions', () => {
    const source = (signature: string, body: string, error = '') =>
        buildFixture({
            modules: {
                '/app/Blob.lm': `type Blob = {}
impl Blob {
${error}    get :: ${signature}
    fn get(key) { ${body} }
}`,
                '/app/main.lm': `import Blob
fn main() {
    let result = Blob.get("a")
    ()
}
()`,
            },
            operations: [{ module: '/app/Blob.lm', name: 'Blob.get', ownerId: 'cli' }],
        });
    /** Bytes as a top-level exported-wrapper parameter: the layout every union case must match. */
    const direct = () =>
        bytesLayoutOf(
            buildFixture({
                modules: { '/app/main.lm': 'fn main(bytes: Vector(U8)) { () }\n()' },
                operations: [],
            }),
        );
    const bytesLayoutOf = (fixture: ReturnType<typeof source>) => {
        const result = validateFixture(fixture);
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
        return compileBoundary(result.value, {});
    };

    it('discovers the same concrete bytes layout as a top-level byte value', () => {
        const directLayout = direct();
        const inUnion = bytesLayoutOf(
            source('(String) ={!Stdout}> [Found(String, Vector(U8)), Missing]', 'Missing'),
        );
        expect(directLayout.c.bytesLayout).toBeDefined();
        expect(inUnion.c.bytesLayout).toBe(directLayout.c.bytesLayout);
        expect(inUnion.go.bytesLayout).toBe(directLayout.go.bytesLayout);
    });

    it('discovers bytes in a single-payload case and in a nested union', () => {
        const directLayout = direct();
        const nested = bytesLayoutOf(
            source('(String) ={!Stdout}> [Outer([Inner(Vector(U8)), None]), Gone]', 'Gone'),
        );
        expect(nested.c.bytesLayout).toBe(directLayout.c.bytesLayout);
    });

    it('discovers bytes that only appear in a union inside a checked-error payload', () => {
        const directLayout = direct();
        const inError = bytesLayoutOf(
            source(
                '(String) ={Error, !Stdout}> ()',
                '()',
                '    alias Error = [Failed([Blob(Vector(U8)), Nil])]\n',
            ),
        );
        expect(inError.c.bytesLayout).toBe(directLayout.c.bytesLayout);
    });
});
