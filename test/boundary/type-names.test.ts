// The shared source-name table: which source names reach a boundary plan, and how each backend
// spells them.
import { describe, expect, it } from 'bun:test';
import { compileBoundary } from '@/src/boundary-targets.ts';
import type {
    BoundaryErrorPlan,
    WireAggregatePlan,
    WireUnionPlan,
} from '@/src/backend/boundary-plan.ts';
import {
    claimTypeNames,
    sourceTypeIdentifier,
    type ClaimedTypeName,
} from '@/src/backend/boundary-wire.ts';
import type { SourceName, ValidatedBoundary } from '@/src/boundary/types.ts';
import { buildFixture, validateFixture } from './helpers.ts';
import { generateC } from '@/src/backends/c/boundary-bindings.ts';
import { generateTsBindings } from '@/src/backends/ts/boundary-bindings.ts';
import { planTsBoundary } from '@/src/backends/ts/boundary-plan.ts';

/** A boundary with one hosted `(mut T) => mut T` operation per entry of `operations`. */
function boundaryOf(
    declarations: string,
    operations: Record<string, string>,
    errors: Record<string, string> = {},
): ValidatedBoundary {
    const hosted = Object.entries(operations)
        .map(
            ([name, type]) => `    ${name} :: (mut ${type}) ${
                errors[name] ? `={${errors[name]}}>` : '=>'
            } mut ${type}
    fn ${name}(mut value) { value }`,
        )
        .join('\n');
    const fixture = buildFixture({
        modules: {
            '/app/Db.lm': `type Db = {}\nimpl Db {\n${declarations}\n${hosted}\n}`,
            '/app/main.lm': 'import Db\nfn main() { () }\n()',
        },
        operations: Object.keys(operations).map((name) => ({
            module: '/app/Db.lm',
            name: `Db.${name}`,
            ownerId: 'fixture',
        })),
    });
    const result = validateFixture(fixture);
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
    return result.value;
}

const plansOf = (boundary: ValidatedBoundary) =>
    compileBoundary(boundary, { optimization: { optimize: false } }).go;

const namesOf = (boundary: ValidatedBoundary) => claimTypeNames('go', plansOf(boundary), new Set());

const spelled = (table: ReadonlyMap<string, ClaimedTypeName>): string[] =>
    [...table.values()].map((entry) => [entry.name, ...entry.aliases].join(' = ')).sort();

describe('source names in boundary plans', () => {
    it('names nested records and unions and the alias of a structural shape', () => {
        const boundary = boundaryOf(
            `    alias Value = [Null, Integer(Int), Text(String)]
    type Member = {key: String, value: List(Value)}
    alias NamedRows = {columns: List(String), rows: List(List(Value))}`,
            { members: 'List(Db.Member)', rows: 'Db.NamedRows' },
        );
        const names = namesOf(boundary);
        expect(spelled(names.records)).toEqual(['DbMember', 'DbNamedRows']);
        expect(spelled(names.unions)).toEqual(['DbValue']);
    });

    it('carries the names on record, union and error plans', () => {
        const plans = plansOf(
            boundaryOf(
                `    alias Value = [Null, Text(String)]
    alias Error = [Constraint(String), Failed(String)]
    type Row = {cell: Value}`,
                { row: 'Db.Row' },
                { row: 'Db.Error' },
            ),
        );
        const canonical = plans.aggregates.flatMap((plan) =>
            plan.kind === 'list' ? [] : [plan.sourceNames?.[0]],
        );
        expect(canonical).toEqual([
            { name: 'Db.Value', sourceId: '/app/Db.lm', declaration: 'alias' },
            { name: 'Db.Row', sourceId: '/app/Db.lm', declaration: 'nominal' },
        ]);
        expect(plans.errors.map((row) => row.sourceNames?.[0]?.name)).toEqual(['Db.Error']);
        expect(spelled(claimTypeNames('go', plans, new Set()).errors)).toEqual(['DbError']);
    });

    it('names recursive types', () => {
        const names = namesOf(
            boundaryOf(
                `    type Tree = [Leaf, Node(List(Member))]
    type Member = {key: String, value: Tree}`,
                { tree: 'Db.Tree' },
            ),
        );
        expect(spelled(names.records)).toEqual(['DbMember']);
        expect(spelled(names.unions)).toEqual(['DbTree']);
    });

    it('declares one type per shape and aliases the other names', () => {
        const names = namesOf(
            boundaryOf(
                `    alias Second = {a: Int}
    alias First = {a: Int}
    type Named = {b: Int}
    alias Again = Named
    alias Cell = [Null, Text(String)]
    alias Atom = [Null, Text(String)]`,
                { first: 'Db.First', named: 'Db.Named', cell: 'Db.Cell' },
            ),
        );
        expect(spelled(names.records)).toEqual(['DbFirst = DbSecond', 'DbNamed = DbAgain']);
        expect(spelled(names.unions)).toEqual(['DbAtom = DbCell']);
    });

    it('leaves unnamed shapes, generic instantiations and unused aliases alone', () => {
        const names = namesOf(
            boundaryOf(
                `    alias Unused = {unused: Int}
    type Box(a) = {value: a}`,
                { box: 'Db.Box(Int)', plain: '{a: Int}', option: 'Option([Yes, No])' },
            ),
        );
        expect(names.records.size).toBe(0);
        expect(names.unions.size).toBe(0);
    });

    it('names an instantiation through its alias', () => {
        const names = namesOf(
            boundaryOf(
                `    type Box(a) = {value: a}
    alias IntBox = Box(Int)
    alias MaybeText = Option(String)`,
                { box: 'Db.IntBox', maybe: 'Db.MaybeText' },
            ),
        );
        expect(spelled(names.records)).toEqual(['DbIntBox']);
        expect(spelled(names.unions)).toEqual(['DbMaybeText']);
    });

    it('does not reach the ABI fingerprint', () => {
        const unnamed = boundaryOf('', { row: '{a: Int}' });
        const named = boundaryOf('    alias Row = {a: Int}', { row: 'Db.Row' });
        expect(named.sourceNames.types.size).toBe(1);
        expect(unnamed.sourceNames.types.size).toBe(0);
        expect(named.abiFingerprint).toBe(unnamed.abiFingerprint);
    });
});

const alias = (name: string, sourceId = '/app/Db.lm'): SourceName => ({
    name,
    sourceId,
    declaration: 'alias',
});
const record = (fingerprint: string, ...sourceNames: SourceName[]): WireAggregatePlan => ({
    kind: 'record',
    fingerprint,
    fields: [],
    sourceNames,
});
const union = (fingerprint: string, ...sourceNames: SourceName[]): WireUnionPlan => ({
    kind: 'union',
    fingerprint,
    cases: [{ name: 'On', discriminator: 1, ident: 'On', payload: [] }],
    sourceNames,
});
const errorRow = (fingerprint: string, ...sourceNames: SourceName[]): BoundaryErrorPlan => ({
    fingerprint,
    cases: [{ name: 'On', discriminator: 1, payload: [] }],
    sourceNames,
});
const claim = (
    backend: 'c' | 'go' | 'ts',
    aggregates: WireAggregatePlan[],
    errors: BoundaryErrorPlan[] = [],
    reserved: string[] = [],
) => claimTypeNames(backend, { aggregates, errors }, new Set(reserved));

describe('type name claiming', () => {
    it('spells qualified names per backend', () => {
        expect(sourceTypeIdentifier('Json.Member')).toBe('JsonMember');
        expect(sourceTypeIdentifier('json.read_result')).toBe('JsonReadResult');
        expect(sourceTypeIdentifier('_1')).toBe('T1');
        expect(sourceTypeIdentifier('Café')).toBe('CafUe9');
        const plans = [record('r', alias('Json.Member')), union('u', alias('Db.Value'))];
        const rows = [errorRow('e', alias('Db.Error'))];
        const c = claim('c', plans, rows);
        expect(c.records.get('r')!.name).toBe('lm_t_JsonMember');
        expect(c.unions.get('u')!.name).toBe('lm_u_DbValue');
        expect(c.errors.get('e')!.name).toBe('lm_e_DbError');
    });

    it('qualifies every module that wants one name, whatever the plan order', () => {
        const plans = [
            record('a', alias('Shape', '/app/Geometry.lm')),
            record('b', alias('Shape', '/app/Draw.lm')),
        ];
        for (const ordered of [plans, [...plans].reverse()]) {
            const names = claim('go', ordered);
            expect(names.records.get('a')!.name).toBe('ShapeGeometry');
            expect(names.records.get('b')!.name).toBe('ShapeDraw');
        }
    });

    it('numbers names that the module does not separate', () => {
        const names = claim('go', [
            record('a', alias('Shape', '/one/Draw.lm')),
            record('b', alias('Shape', '/two/Draw.lm')),
        ]);
        expect(names.records.get('a')!.name).toBe('ShapeDraw');
        expect(names.records.get('b')!.name).toBe('ShapeDraw2');
    });

    it('declares a name once when two modules give it to one shape', () => {
        const names = claim('go', [
            record('a', alias('Shape', '/app/A.lm'), alias('Shape', '/app/B.lm')),
        ]);
        expect(names.records.get('a')).toEqual({ name: 'Shape', aliases: [] });
    });

    it('avoids reserved names and reserved helper names', () => {
        expect(claim('go', [record('a', alias('Host'))]).records.get('a')!.name).toBe('HostDb');
        expect(claim('ts', [record('a', alias('Error'))]).records.get('a')!.name).toBe('ErrorDb');
        const go = claim('go', [union('u', alias('Switch'))], [], ['Switch_On']);
        expect(go.unions.get('u')!.name).toBe('SwitchDb');
        const ts = claim('ts', [union('u', alias('Switch'))], [], ['Switch__tags']);
        expect(ts.unions.get('u')!.name).toBe('SwitchDb');
    });

    it('keeps C tag constants apart when names differ only in case', () => {
        const names = claim('c', [union('a', alias('DbValue')), union('b', alias('DBValue'))]);
        expect([names.unions.get('a')!.name, names.unions.get('b')!.name].sort()).toEqual([
            'lm_u_DBValue',
            'lm_u_DbValueDb',
        ]);
    });

    it('keeps the plain name on the type when an error row shares it', () => {
        const names = claim(
            'go',
            [union('u', alias('Db.Error'))],
            [errorRow('e', alias('Db.Error'))],
        );
        expect(names.unions.get('u')!.name).toBe('DbError');
        expect(names.errors.get('e')!.name).toBe('DbErrorRow');
    });

    it('records the names it claims in the reserved set', () => {
        const reserved = new Set<string>();
        claimTypeNames('go', { aggregates: [union('u', alias('Switch'))], errors: [] }, reserved);
        expect(reserved.has('Switch')).toBe(true);
        expect(reserved.has('Switch_On')).toBe(true);
    });
});

describe('C and TypeScript declarations', () => {
    const fixture = () => {
        const module = (name: string, field: string) =>
            `type ${name} = {}\nimpl ${name} {\n    alias Error = {${field}: Int}\n    get :: (Error) => Error\n    fn get(value) { value }\n}`;
        const built = buildFixture({
            modules: {
                '/app/A.lm': module('A', 'a'),
                '/app/B.lm': module('B', 'b'),
                '/app/main.lm': 'import A\nimport B\nfn main() { () }\n()',
            },
            operations: ['A', 'B'].map((name) => ({
                module: `/app/${name}.lm`,
                name: `${name}.get`,
                ownerId: 'fixture',
            })),
        });
        const result = validateFixture(built);
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
        return result.value;
    };

    it('qualifies one short name from two modules, with no fingerprint names', () => {
        const boundary = fixture();
        const plans = compileBoundary(boundary, { optimization: { optimize: false } });
        const header = generateC(boundary, plans.c).header;
        expect(header).toContain('lm_t_AError');
        expect(header).toContain('lm_t_BError');
        expect(header).not.toMatch(/lm_t_[0-9a-f]{16}/);
        const ts = generateTsBindings(planTsBoundary(boundary))!;
        expect(ts).toContain('export type AError =');
        expect(ts).toContain('export type BError =');
        expect(ts).not.toMatch(/LmT_[0-9a-f]{16}/);
    });

    it('suffixes a TypeScript name that the runtime already uses', () => {
        const boundary = boundaryOf('    alias Channel = {a: Int}', { row: 'Db.Channel' });
        const names = claimTypeNames('ts', plansOf(boundary), new Set());
        expect(spelled(names.records)).toEqual(['DbChannel']);
        const ts = generateTsBindings(planTsBoundary(boundary))!;
        expect(ts).toContain('export type DbChannel =');
        expect(ts).not.toContain('export type Channel =');
    });
});
