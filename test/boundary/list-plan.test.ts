// Platform unions 03 stage 2: the shared marshalling plan and generated API spellings for wire
// lists. Acceptance stays gated (`allowBoundaryLists`), so these tests build plans directly and
// pin the data C, Go and TypeScript consume: one `list` plan per wire list, the per-signature
// container (`List` or `Vector`) kept outside the fingerprint, declaration order and dedupe.
import { describe, expect, it } from 'bun:test';
import {
    emitBoundary,
    validateBoundary,
    type BoundarySpec,
    type HostedOperationInput,
    type ValidatedBoundary,
} from '../../src/boundary/index.ts';
import { compileBoundary, planTsBoundary } from '../../src/boundary/emit/plan.ts';
import { generateC } from '../../src/boundary/emit/c.ts';
import { generateGo } from '../../src/boundary/emit/go.ts';
import type {
    WireAggregatePlan,
    WireListPlan,
    WireValuePlan,
} from '../../src/backend/boundary-plan.ts';
import { tsWireType } from '../../src/backend/boundary-wire.ts';
import type { SemanticFlow, SemanticType } from '../../src/frontend/elaborated.ts';
import { bindingFile, buildFixture, validateFixture } from './helpers.ts';

const con = (name: string, ...args: SemanticType[]): SemanticType => ({ tag: 'con', name, args });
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
const tuple = (...items: SemanticType[]): SemanticType => ({ tag: 'tuple', items });
const item = record({ id: con('Int'), name: con('String') });

function boundaryOf(signatures: Record<string, SemanticType>): ValidatedBoundary {
    const base = buildFixture({ operations: [] });
    const file = bindingFile(base);
    if (file.kind !== 'parsed') throw Error('parsed bindings expected');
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
        allowBoundaryLists: true,
        bindings: {
            kind: 'parsed',
            file: {
                schemaVersion: 1,
                abiVersion: 1,
                hosted: operations.map((operation) => ({
                    operation: operation.id,
                    symbol: `host_${operation.id.slice(3)}`,
                })),
                exports: file.file.exports,
            },
        },
    };
    const result = validateBoundary(base.program, spec);
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
    return result.value;
}

const listsOf = (aggregates: readonly WireAggregatePlan[]): WireListPlan[] =>
    aggregates.filter((entry): entry is WireListPlan => entry.kind === 'list');

const host = (compiled: ReturnType<typeof compileBoundary>, symbol: string) =>
    compiled.c.hosts.find((entry) => entry.symbol === symbol)!.signature;

describe('list marshalling plan', () => {
    it('plans lists of records, byte vectors and nested lists with their containers', () => {
        const compiled = compileBoundary(
            boundaryOf({
                search: fnType([plain(con('String'))], plain(list(item))),
                bytes: fnType([plain(list(vector(con('U8'))))], plain(vector(vector(con('U8'))))),
                nested: fnType([], plain(list(list(con('Int'))))),
            }),
            {},
        );
        const search = host(compiled, 'host_search').result as WireListPlan;
        expect(search.kind).toBe('list');
        expect(search.container).toBe('list');
        expect(search.element.kind).toBe('record');
        const bytes = host(compiled, 'host_bytes');
        expect((bytes.parameters[0] as WireListPlan).element.kind).toBe('bytes');
        expect((bytes.parameters[0] as WireListPlan).container).toBe('list');
        expect((bytes.result as WireListPlan).container).toBe('vector');
        const nested = host(compiled, 'host_nested').result as WireListPlan;
        expect(nested.element.kind).toBe('list');
        expect((nested.element as WireListPlan).element.kind).toBe('int');
    });

    it('shares one fingerprint across List and Vector but keeps each position container', () => {
        const compiled = compileBoundary(
            boundaryOf({
                asList: fnType([], plain(list(con('Float')))),
                asVector: fnType([plain(vector(con('Float')))], plain(vector(con('Float')))),
            }),
            {},
        );
        const a = host(compiled, 'host_asList').result as WireListPlan;
        const parameter = host(compiled, 'host_asVector').parameters[0] as WireListPlan;
        const result = host(compiled, 'host_asVector').result as WireListPlan;
        expect(parameter.fingerprint).toBe(a.fingerprint);
        expect([a.container, parameter.container, result.container]).toEqual([
            'list',
            'vector',
            'vector',
        ]);
        // One declaration, regardless of how many containers reach it.
        expect(listsOf(compiled.c.aggregates).map((entry) => entry.fingerprint)).toEqual([
            a.fingerprint,
        ]);
        // Element type changes the identity.
        const other = compileBoundary(boundaryOf({ a: fnType([], plain(list(con('Int')))) }), {});
        expect((host(other, 'host_a').result as WireListPlan).fingerprint).not.toBe(a.fingerprint);
    });

    it('takes the container from the position inside records, unions and error payloads', () => {
        const compiled = compileBoundary(
            boundaryOf({
                a: fnType(
                    [plain(record({ xs: vector(con('Int')), ys: list(con('Int')) }))],
                    plain(union({ Found: [vector(con('String'))], Missing: [] })),
                    record({ Bad: tuple(vector(con('Int'))), Worse: tuple(list(con('Int'))) }),
                ),
                b: fnType([plain(record({ xs: list(con('Int')) }))], plain(con('Int'))),
            }),
            {},
        );
        const signature = host(compiled, 'host_a');
        const fields = (signature.parameters[0] as Extract<WireValuePlan, { kind: 'record' }>)
            .fields;
        const container = (plan: WireValuePlan) => (plan as WireListPlan).container;
        // Fields are in canonical (wire) order; look them up by name.
        expect(container(fields.find((f) => f.name === 'xs')!.plan)).toBe('vector');
        expect(container(fields.find((f) => f.name === 'ys')!.plan)).toBe('list');
        const found = (signature.result as Extract<WireValuePlan, { kind: 'union' }>).cases.find(
            (entry) => entry.name === 'Found',
        )!;
        expect(container(found.payload[0]!)).toBe('vector');
        const bad = signature.errors.cases.find((entry) => entry.name === 'Bad')!;
        const worse = signature.errors.cases.find((entry) => entry.name === 'Worse')!;
        expect(container(bad.payload[0]!)).toBe('vector');
        expect(container(worse.payload[0]!)).toBe('list');
        // The same record wire type in another signature keeps its own container.
        const other = (
            host(compiled, 'host_b').parameters[0] as Extract<WireValuePlan, { kind: 'record' }>
        ).fields[0]!.plan;
        expect(container(other)).toBe('list');
        // Error rows are identified by fingerprint, which ignores containers.
        expect(compiled.c.errors.filter((row) => row.cases.length)).toHaveLength(1);
    });

    it('orders element declarations before lists and lists before containing aggregates', () => {
        const compiled = compileBoundary(
            boundaryOf({
                a: fnType(
                    [plain(record({ items: list(item) }))],
                    plain(list(union({ Found: [list(con('String'))], Missing: [] }))),
                ),
            }),
            {},
        );
        const { aggregates } = compiled.c;
        const position = (fingerprint: string) =>
            aggregates.findIndex((entry) => entry.fingerprint === fingerprint);
        const contains = (entry: WireAggregatePlan): WireValuePlan[] =>
            entry.kind === 'record'
                ? entry.fields.map((f) => f.plan)
                : entry.kind === 'list'
                  ? [entry.element]
                  : entry.cases.flatMap((c) => [...c.payload]);
        expect(aggregates.map((entry) => entry.kind).sort()).toEqual([
            'list',
            'list',
            'list',
            'record',
            'record',
            'union',
        ]);
        aggregates.forEach((entry, index) => {
            for (const inner of contains(entry)) {
                if (inner.kind !== 'record' && inner.kind !== 'union' && inner.kind !== 'list')
                    continue;
                expect(position(inner.fingerprint)).toBeGreaterThanOrEqual(0);
                expect(position(inner.fingerprint)).toBeLessThan(index);
            }
        });
        expect(compiled.go.aggregates).toEqual(aggregates);
        const ts = planTsBoundary(boundaryOf({ a: fnType([], plain(list(item))) }));
        expect(ts.aggregates.map((entry) => entry.kind)).toEqual(['record', 'list']);
        expect(ts.unions).toEqual([]);
    });

    it('finds a byte vector layout through a List or Vector element', () => {
        const compile = (parameters: string) => {
            const fixture = buildFixture({
                modules: { '/app/main.lm': `fn main(${parameters}) { () }\n()` },
                operations: [],
            });
            fixture.spec.allowBoundaryLists = true;
            const result = validateFixture(fixture);
            if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
            return compileBoundary(result.value, {});
        };
        const direct = compileBoundary(
            (() => {
                const fixture = buildFixture({
                    modules: { '/app/main.lm': 'fn main(bytes: Vector(U8)) { () }\n()' },
                    operations: [],
                });
                const result = validateFixture(fixture);
                if (!result.ok) throw Error('direct bytes fixture is invalid');
                return result.value;
            })(),
            {},
        );
        expect(direct.c.bytesLayout).toBeDefined();
        // Bytes only appear inside a `List` (first parameter) ...
        const inList = compile('a: List(Vector(U8)), b: List(Int)');
        expect(inList.c.bytesLayout).toBe(direct.c.bytesLayout);
        expect(inList.go.bytesLayout).toBe(direct.go.bytesLayout);
        // ... or inside a `Vector` of them, nested one level deeper.
        const inVector = compile('a: Vector(Vector(U8)), b: List(List(Int))');
        expect(inVector.c.bytesLayout).toBe(direct.c.bytesLayout);
        expect(compile('a: List(List(Vector(U8))), b: List(Int)').c.bytesLayout).toBe(
            direct.c.bytesLayout,
        );
        // A list of numbers carries no byte vector.
        expect(compile('a: List(U8), b: Vector(Int)').c.bytesLayout).toBeUndefined();
    });
});

describe('list generated API spellings', () => {
    const boundary = () =>
        boundaryOf({
            search: fnType([plain(con('String'))], plain(list(item))),
            score: fnType(
                [plain(vector(con('Float')))],
                plain(union({ Found: [list(con('String'))], Missing: [] })),
            ),
        });

    it('declares a C view struct per list, after its element and before its users', () => {
        const b = boundary();
        const compiled = compileBoundary(b, {});
        const header = generateC(b, compiled.c).header;
        const search = host(compiled, 'host_search').result as WireListPlan;
        const element = (search.element as Extract<WireValuePlan, { kind: 'record' }>).fingerprint;
        const decl = `typedef struct lm_l_${search.fingerprint} { const lm_t_${element} *data; uint64_t length; } lm_l_${search.fingerprint};`;
        expect(header).toContain(decl);
        expect(header.indexOf(`lm_t_${element} {`)).toBeLessThan(header.indexOf(decl));
        // A list of strings views `lm_view` elements; a union payload may hold the list struct.
        expect(header).toMatch(/const lm_view \*data; uint64_t length; \} lm_l_/);
        const score = host(compiled, 'host_score');
        const found = (score.result as Extract<WireValuePlan, { kind: 'union' }>).cases.find(
            (entry) => entry.name === 'Found',
        )!;
        const inner = found.payload[0] as WireListPlan;
        expect(header.indexOf(`} lm_l_${inner.fingerprint};`)).toBeLessThan(
            header.indexOf('typedef struct lm_u_'),
        );
        // The Vector(Float) parameter is passed by value like a view.
        expect((score.parameters[0] as WireListPlan).container).toBe('vector');
        expect(header).toContain('const double *data; uint64_t length;');
        expect(header).toMatch(/lm_l_[0-9a-f]+ a0/);
        expect(header).not.toMatch(/const lm_l_[0-9a-f]+ \*a0/);
    });

    it('spells a Go list as a slice and declares nothing for it', () => {
        const b = boundary();
        const compiled = compileBoundary(b, {});
        const source = generateGo(compiled.go);
        const search = host(compiled, 'host_search').result as WireListPlan;
        const element = (search.element as Extract<WireValuePlan, { kind: 'record' }>).fingerprint;
        expect(source).toContain(`[]Lm_${element}`);
        expect(source).toContain('[]string');
        expect(source).toContain('[]float64');
        expect(source).not.toContain(`type Lm_${search.fingerprint}`);
        expect(compiled.go.hosts.find((h) => h.symbol === 'host_search')!.resultType).toBe(
            `[]Lm_${element}`,
        );
    });

    it('spells TypeScript parameters readonly and results mutable', () => {
        const compiled = compileBoundary(boundary(), {});
        const score = host(compiled, 'host_score');
        expect(tsWireType(score.parameters[0]!, true)).toBe('readonly number[]');
        expect(tsWireType(score.parameters[0]!)).toBe('number[]');
        const search = host(compiled, 'host_search');
        expect(tsWireType(search.result)).toBe('{ readonly id: number; readonly name: string }[]');
        const nested = compileBoundary(
            boundaryOf({
                a: fnType([plain(list(list(con('String'))))], plain(list(vector(con('U8'))))),
            }),
            {},
        );
        const a = host(nested, 'host_a');
        expect(tsWireType(a.parameters[0]!, true)).toBe('readonly (readonly string[])[]');
        expect(tsWireType(a.parameters[0]!)).toBe('string[][]');
        expect(tsWireType(a.result)).toBe('Uint8Array[]');
    });
});

describe('list gate', () => {
    it('still refuses to emit a boundary containing a list for Go and TypeScript', () => {
        const boundary = boundaryOf({ a: fnType([], plain(list(con('Int')))) });
        for (const profile of ['go-native', 'ts-node', 'ts-browser'] as const)
            expect(() => emitBoundary({ ...boundary, profile })).toThrow(/not yet implemented/);
    });
});
