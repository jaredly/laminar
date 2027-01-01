// Platform unions 04 stage 3: the shared marshalling plan and the generated API spellings for
// recursive types. These tests build plans and declarations directly (emission stays refused until
// the conversions land) and pin the data C, Go and TypeScript consume:
//   - a `ref` plan for every edge into a recursive nominal of the same component, which no walk
//     descends through, so every plan walk terminates;
//   - aggregates in component order, a recursive component ordered by its by-value edges, with
//     the first expansion (and its list containers) of each recursive nominal as its entry;
//   - the spellings frozen against a compiled host example: a C forward typedef plus a pointer
//     field, a Go pointer field, a named TypeScript alias.
// Fixtures never alias `List(...)`.
import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { emitBoundary, type ValidatedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { compileBoundary } from '@/src/boundary-targets.ts';
import { planTsBoundary } from '@/src/backends/ts/boundary-plan.ts';
import { cAggregateDeclarations, generateC } from '@/src/backends/c/boundary-bindings.ts';
import { generateGo, goAggregateDeclarations } from '@/src/backends/go/boundary-bindings.ts';
import { generateTsBindings } from '@/src/backends/ts/boundary-bindings.ts';
import type {
    BoundarySignaturePlan,
    WireAggregatePlan,
    WireListPlan,
    WireRecordPlan,
    WireRefPlan,
    WireUnionPlan,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import { goDeclaredType, tsWireType, type ClaimedTypeNames } from '@/src/backend/boundary-wire.ts';
import { needsAdapter, recursiveRecordsIn, toPublic, unionsIn } from '@/src/backends/ts/wire.ts';
import { buildFixture, validateFixture } from './helpers.ts';

function boundaryOf(body: string, ops: readonly string[] = ['at']): ValidatedBoundary {
    const fixture = buildFixture({
        modules: {
            '/app/Host.lm': `type Host = {}\nimpl Host {\n${body}\n}`,
            '/app/main.lm': `import Host\nfn main() { () }\n()`,
        },
        operations: ops.map((name) => ({
            module: '/app/Host.lm',
            name: `Host.${name}`,
            ownerId: 'cli',
        })),
    });
    fixture.spec.allowNominalSums = true;
    const result = validateFixture(fixture);
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
    return result.value;
}

/** An exported `main` taking `parameters` (the concrete wrapper the byte-layout search needs). */
function mainBoundaryOf(types: string, parameters: string): ValidatedBoundary {
    const fixture = buildFixture({
        modules: { '/app/main.lm': `${types}\nfn main(${parameters}) { () }\n()` },
        operations: [],
    });
    fixture.spec.allowNominalSums = true;
    const result = validateFixture(fixture);
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
    return result.value;
}

const planBoundary = (boundary: ValidatedBoundary) => ({
    boundary,
    compiled: compileBoundary(boundary, {}),
    ts: planTsBoundary(boundary),
});
const plansOf = (body: string, ops?: readonly string[]) => planBoundary(boundaryOf(body, ops));

/** The readable name a backend declares a type under, or its fingerprint name when it has none. */
const declaredName = (
    names: ClaimedTypeNames,
    kind: 'records' | 'unions' | 'errors',
    fingerprint: string,
    fallback: string,
): string => names[kind].get(fingerprint)?.name ?? fallback;
type Planned = ReturnType<typeof plansOf>;

const signature = (planned: Planned, index = 0): BoundarySignaturePlan =>
    planned.compiled.c.hosts[index]!.signature;
const union = (plan: WireValuePlan): WireUnionPlan => {
    expect(plan.kind).toBe('union');
    return plan as WireUnionPlan;
};
const caseOf = (plan: WireUnionPlan, name: string) =>
    plan.cases.find((entry) => entry.name === name)!;
const ref = (plan: WireValuePlan): WireRefPlan => {
    expect(plan.kind).toBe('ref');
    return plan as WireRefPlan;
};
/** The aggregate with this case set (`Branch|Leaf`), unions only. */
const unionByCases = (aggregates: readonly WireAggregatePlan[], cases: string) =>
    aggregates.find(
        (entry): entry is WireUnionPlan =>
            entry.kind === 'union' && entry.cases.map((c) => c.name).join('|') === cases,
    )!;

const TREE = `    type Tree = [Leaf(Int), Branch(List(Tree))]
    at :: (Tree) => Tree
    fn at(t) { t }`;

/** Every plan reachable from a signature, as a flat list. Terminates because no walk enters a ref. */
function walk(plan: WireValuePlan, out: WireValuePlan[] = []): WireValuePlan[] {
    out.push(plan);
    if (plan.kind === 'record') plan.fields.forEach((field) => walk(field.plan, out));
    else if (plan.kind === 'union')
        plan.cases.forEach((entry) => entry.payload.forEach((item) => walk(item, out)));
    else if (plan.kind === 'list') walk(plan.element, out);
    return out;
}

describe('recursive marshalling plan', () => {
    it('plans a union through a list: one expansion, then a ref to itself as the element', () => {
        const planned = plansOf(TREE);
        const tree = union(signature(planned).parameters[0]!);
        expect(tree.recursive).toBe(true);
        const branch = caseOf(tree, 'Branch').payload[0] as WireListPlan;
        expect(branch.kind).toBe('list');
        expect(branch.container).toBe('list');
        expect(ref(branch.element)).toEqual({
            kind: 'ref',
            fingerprint: tree.fingerprint,
            target: 'union',
        });
        expect(caseOf(tree, 'Leaf').payload.map((item) => item.kind)).toEqual(['int']);
        // The result is the same type: the same fingerprint, expanded the same way.
        expect(signature(planned).result).toEqual(tree);
        // The aggregates are the list (first: a union holds it by value) and the union.
        expect(planned.compiled.c.aggregates.map((entry) => entry.kind)).toEqual(['list', 'union']);
        expect(planned.compiled.go.aggregates).toEqual(planned.compiled.c.aggregates);
        expect(planned.ts.aggregates).toEqual(planned.compiled.c.aggregates);
        expect(planned.compiled.c.aggregates[1]).toEqual(tree);
    });

    it('plans direct recursion as a ref payload', () => {
        const planned = plansOf(`    type Chain = [End, Link(Int, Chain)]
    at :: (Chain) => Chain
    fn at(c) { c }`);
        const chain = union(signature(planned).parameters[0]!);
        expect(chain.recursive).toBe(true);
        const link = caseOf(chain, 'Link');
        expect(link.payload[0]!.kind).toBe('int');
        expect(ref(link.payload[1]!).fingerprint).toBe(chain.fingerprint);
        expect(planned.compiled.c.aggregates).toEqual([chain]);
    });

    it('makes mutually recursive nominals refs of each other, each defined once', () => {
        const planned = plansOf(`    type A = [X, Y(B)]
    type B = [Z, W(A)]
    at :: (A) => B
    fn at(a) { Z }`);
        const a = union(signature(planned).parameters[0]!);
        const bRef = ref(caseOf(a, 'Y').payload[0]!);
        const b = union(signature(planned).result);
        // The signature expands only its own type; the other member is a ref, defined as an aggregate.
        expect(bRef.fingerprint).toBe(b.fingerprint);
        expect(ref(caseOf(b, 'W').payload[0]!).fingerprint).toBe(a.fingerprint);
        const { aggregates } = planned.compiled.c;
        expect(aggregates.map((entry) => entry.fingerprint).sort()).toEqual(
            [a.fingerprint, b.fingerprint].sort(),
        );
        expect(aggregates.every((entry) => entry.kind === 'union' && entry.recursive)).toBe(true);
        // Every case of either union is a pointer or a scalar: no member holds the other by value.
        for (const aggregate of aggregates)
            for (const plan of walk(aggregate).slice(1))
                expect(['ref', 'unit', 'int']).toContain(plan.kind);
    });

    it('plans a generic recursive sum with a concrete argument (Node(Msg))', () => {
        const planned = plansOf(`    type Msg = [Add(String), Clear]
    type Node(m) = [Text(String), Column(List(Node(m))), Button(String, m)]
    at :: (Node(Msg)) => Node(Msg)
    fn at(n) { n }`);
        const node = union(signature(planned).parameters[0]!);
        const column = caseOf(node, 'Column').payload[0] as WireListPlan;
        expect(ref(column.element).fingerprint).toBe(node.fingerprint);
        // `Msg` is not on a cycle: it is expanded in place and carries no `recursive` mark.
        const msg = union(caseOf(node, 'Button').payload[1]!);
        expect(msg.recursive).toBeUndefined();
        expect(msg.cases.map((entry) => entry.name)).toEqual(['Add', 'Clear']);
        // Node(Msg) and Node(Int) are different recursive types, with different fingerprints.
        const other =
            plansOf(`    type Node(m) = [Text(String), Column(List(Node(m))), Button(String, m)]
    at :: (Node(Int)) => Int
    fn at(n) { 1 }`);
        expect(union(signature(other).parameters[0]!).fingerprint).not.toBe(node.fingerprint);
        // The aggregate list holds Msg before Node (Node holds it by value), plus the list.
        const kinds = planned.compiled.c.aggregates.map(
            (entry) => `${entry.kind}${'recursive' in entry && entry.recursive ? '*' : ''}`,
        );
        expect(kinds.sort()).toEqual(['list', 'union', 'union*']);
    });

    it('plans a recursive record through a list', () => {
        const planned = plansOf(`    type Rose = {value: Int, kids: List(Rose)}
    at :: (Rose) => Rose
    fn at(r) { r }`);
        const rose = signature(planned).parameters[0] as WireRecordPlan;
        expect(rose.kind).toBe('record');
        expect(rose.recursive).toBe(true);
        const kids = rose.fields.find((field) => field.name === 'kids')!.plan as WireListPlan;
        expect(ref(kids.element)).toEqual({
            kind: 'ref',
            fingerprint: rose.fingerprint,
            target: 'record',
        });
        const roseName = declaredName(
            planned.ts.typeNames,
            'records',
            rose.fingerprint,
            `LmT_${rose.fingerprint}`,
        );
        expect(tsWireType(rose, false, planned.ts.typeNames)).toBe(roseName);
        expect(tsWireType(kids.element, false, planned.ts.typeNames)).toBe(roseName);
        expect(tsWireType(kids, false, planned.ts.typeNames)).toBe(`${roseName}[]`);
    });

    it('expands a recursive nominal reached from outside its component, once', () => {
        const planned = plansOf(`    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Wrap = {tree: Tree, count: Int}
    at :: (Wrap) => List(Tree)
    fn at(w) { [] }`);
        const wrap = signature(planned).parameters[0] as WireRecordPlan;
        expect(wrap.recursive).toBeUndefined();
        const tree = union(wrap.fields.find((field) => field.name === 'tree')!.plan);
        expect(tree.recursive).toBe(true);
        expect(ref((caseOf(tree, 'Branch').payload[0] as WireListPlan).element).fingerprint).toBe(
            tree.fingerprint,
        );
        // A list of the recursive type: the list is the position, its element a ref to the union.
        const result = signature(planned).result as WireListPlan;
        expect(result.kind).toBe('list');
        expect(ref(result.element).fingerprint).toBe(tree.fingerprint);
        const { aggregates } = planned.compiled.c;
        const position = (fingerprint: string) =>
            aggregates.findIndex((entry) => entry.fingerprint === fingerprint);
        expect(position(tree.fingerprint)).toBeGreaterThanOrEqual(0);
        expect(position(tree.fingerprint)).toBeLessThan(position(wrap.fingerprint));
        expect(planned.boundary.wireTypes.cyclic.size).toBe(2);
    });

    it('defines a recursive nominal reached only through a ref, with its own list containers', () => {
        // `A` holds `B` by ref; `B` (never a signature position) holds a `Vector` of `A`.
        const planned = plansOf(`    type A = [X, Y(B)]
    type B = [Z, W(Vector(A))]
    at :: (A) => ()
    fn at(a) { () }`);
        const a = union(signature(planned).parameters[0]!);
        const b = unionByCases(planned.compiled.c.aggregates, 'W|Z');
        expect(ref(caseOf(a, 'Y').payload[0]!).fingerprint).toBe(b.fingerprint);
        const w = caseOf(b, 'W').payload[0] as WireListPlan;
        expect(w.container).toBe('vector');
        expect(ref(w.element).fingerprint).toBe(a.fingerprint);
        // The definition is the entry in every aggregate table.
        expect(planned.compiled.go.aggregates).toContain(b);
        expect(planned.ts.aggregates.find((entry) => entry.fingerprint === b.fingerprint)).toEqual(
            b,
        );
    });

    it('takes the definition from the first signature position that reaches the nominal', () => {
        const planned = plansOf(
            `    type T = [Leaf, Branch(List(T), Vector(T))]
    one :: (T) => ()
    fn one(t) { () }
    two :: (List(T), Vector(T)) => Vector(T)
    fn two(xs, ys) { ys }`,
            ['one', 'two'],
        );
        const tree = union(signature(planned, 0).parameters[0]!);
        const [list, vector] = caseOf(tree, 'Branch').payload as WireListPlan[];
        expect([list!.container, vector!.container]).toEqual(['list', 'vector']);
        // A signature whose own position is a list leaves the element a ref, with the root's container.
        const second = signature(planned, 1);
        expect((second.parameters[0] as WireListPlan).container).toBe('list');
        expect((second.parameters[1] as WireListPlan).container).toBe('vector');
        expect((second.result as WireListPlan).container).toBe('vector');
        expect(ref((second.result as WireListPlan).element).fingerprint).toBe(tree.fingerprint);
        // The one definition keeps the containers of the declaration.
        const definition = unionByCases(planned.compiled.c.aggregates, 'Branch|Leaf');
        expect(
            (caseOf(definition, 'Branch').payload as WireListPlan[]).map((item) => item.container),
        ).toEqual(['list', 'vector']);
    });

    it('keeps every plan walk finite: the ref has no children', () => {
        const planned = plansOf(`    type Tree = [Leaf(Int), Branch(List(Tree))]
    type A = [X, Y(B), Q(Rose)]
    type B = [Z, W(Vector(A))]
    type Rose = {value: Int, kids: List(A), more: List(Rose)}
    at :: (Tree, A, B, Rose) => {tree: Tree, many: List(A)}
    fn at(t, a, b, r) { {tree: t, many: []} }`);
        const every = [
            ...signature(planned).parameters,
            signature(planned).result,
            ...planned.compiled.c.aggregates,
        ];
        for (const plan of every) {
            // Every walk below terminates (a plan is a finite tree) and the helpers agree.
            expect(walk(plan).length).toBeGreaterThan(0);
            expect(needsAdapter(plan)).toBe(true);
            unionsIn(plan);
            recursiveRecordsIn(plan);
        }
        // A union reached only by ref is still named for the public type import.
        const root = signature(planned).parameters[2]!;
        expect(unionsIn(root).size).toBeGreaterThanOrEqual(2);
        // A ref converts by calling the target's named adapter one level deeper (stage 4).
        const inside = walk(signature(planned).parameters[0]!).find((plan) => plan.kind === 'ref')!;
        expect(toPublic(inside, 'v')).toBe(`__lm_pub_${inside.fingerprint}(v, 1)`);
        expect(toPublic(inside, 'v', 'd')).toBe(`__lm_pub_${inside.fingerprint}(v, d + 1)`);
    });

    it('orders a recursive component by by-value edges, independent of the entry', () => {
        const body = (
            first: string,
            second: string,
        ) => `    type Tree = [Leaf(Int), Branch(List(Tree))]
    type A = [X, Y(B), Q(Pair)]
    type B = [Z, W(Vector(A))]
    type Pair = {left: Mid, right: Int}
    type Mid = {c: Chain, a: A}
    type Chain = [End, Link(Int, Chain)]
    ${first} :: (Tree, A) => Chain
    fn ${first}(t, a) { End }
    ${second} :: (B, Mid) => Pair
    fn ${second}(b, m) { { left: m, right: 1 } }`;
        const forward = plansOf(body('one', 'two'), ['one', 'two']);
        const backward = plansOf(body('one', 'two'), ['two', 'one']);
        const sorted = (planned: Planned) =>
            [...planned.compiled.c.aggregates].sort((a, b) =>
                a.fingerprint < b.fingerprint ? -1 : 1,
            );
        // The same aggregates with the same expansions, whichever signature was planned first.
        expect(sorted(forward)).toEqual(sorted(backward));
        // And generated declarations that only differ in the order of independent components.
        const declarations = (planned: Planned) =>
            cAggregateDeclarations(planned.compiled.c.aggregates).join('\n');
        expect(declarations(forward).split('\n').sort()).toEqual(
            declarations(backward).split('\n').sort(),
        );
        // Within every aggregate sequence a by-value child (everything except a list element and a
        // ref) is declared before the aggregate that holds it.
        for (const planned of [forward, backward]) {
            const { aggregates } = planned.compiled.c;
            const position = (fingerprint: string) =>
                aggregates.findIndex((entry) => entry.fingerprint === fingerprint);
            aggregates.forEach((entry, index) => {
                const children =
                    entry.kind === 'record'
                        ? entry.fields.map((field) => field.plan)
                        : entry.kind === 'union'
                          ? entry.cases.flatMap((c) => [...c.payload])
                          : [];
                for (const child of children) {
                    if (child.kind === 'ref') continue;
                    if (child.kind !== 'record' && child.kind !== 'union' && child.kind !== 'list')
                        continue;
                    expect(position(child.fingerprint)).toBeGreaterThanOrEqual(0);
                    expect(position(child.fingerprint)).toBeLessThan(index);
                }
            });
            // A list's element is only declared (forward), never defined first.
            for (const list of aggregates.filter((entry) => entry.kind === 'list'))
                expect(position((list as WireListPlan).element.fingerprint)).toBeGreaterThanOrEqual(
                    0,
                );
        }
    });

    it('finds a byte vector layout that only a ref reaches, and terminates on a cycle', () => {
        const direct = planBoundary(
            mainBoundaryOf('type Blob = [Data(Vector(U8)), More(List(Blob))]', 'b: Blob'),
        );
        expect(direct.compiled.c.bytesLayout).toBeDefined();
        // Bytes sit in `B`, which `A` reaches only through a ref; the program never names `Vector(U8)` elsewhere.
        const indirect = planBoundary(
            mainBoundaryOf('type A = [Stop, Go(B)]\ntype B = [Done(Vector(U8)), Back(A)]', 'a: A'),
        );
        expect(indirect.compiled.c.bytesLayout).toBeDefined();
        expect(indirect.compiled.go.bytesLayout).toBe(indirect.compiled.c.bytesLayout);
        // A recursive type without bytes has none.
        expect(
            planBoundary(mainBoundaryOf('type Tree = [Leaf(Int), Branch(List(Tree))]', 't: Tree'))
                .compiled.c.bytesLayout,
        ).toBeUndefined();
    });

    it('plans a recursive value in a checked-error payload', () => {
        const planned = plansOf(`    type Tree = [Leaf(Int), Branch(List(Tree))]
    alias HostError = [Bad(Tree), Other]
    at :: (Int) ={HostError}> ()
    fn at(n) { () }`);
        const bad = signature(planned).errors.cases.find((entry) => entry.name === 'Bad')!;
        const tree = union(bad.payload[0]!);
        expect(tree.recursive).toBe(true);
        expect(ref((caseOf(tree, 'Branch').payload[0] as WireListPlan).element).fingerprint).toBe(
            tree.fingerprint,
        );
    });

    it('leaves every boundary without recursion untouched', () => {
        const planned = plansOf(`    type Maybe = [Nothing, Just(Int)]
    at :: (Maybe) => List(Maybe)
    fn at(m) { [m] }`);
        for (const plan of walk(signature(planned).result)) expect(plan.kind).not.toBe('ref');
        for (const entry of planned.compiled.c.aggregates) expect('recursive' in entry).toBe(false);
        expect(planned.ts.records).toEqual([]);
        expect(cAggregateDeclarations(planned.compiled.c.aggregates).join('\n')).not.toContain(
            'forward declarations',
        );
    });

    it('emits a recursive boundary on the Go profile', () => {
        const boundary = boundaryOf(TREE);
        expect(() =>
            emitBoundary({ ...boundary, profile: 'go-native' }, defaultBoundaryTargets),
        ).not.toThrow();
    });
});

describe('recursive generated API spellings', () => {
    const SPELLING = `    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Chain = [End, Link(Int, Chain)]
    type A = [X, Y(B)]
    type B = [Z, W(Vector(A))]
    type Rose = {value: Int, kids: List(Rose)}
    at :: (Tree, Chain, A, Rose) => Tree
    fn at(t, c, a, r) { t }`;
    const fixture = () => plansOf(SPELLING);

    it('forward-declares recursive structs, points at a ref slot and not at a list element', () => {
        const planned = fixture();
        const header = generateC(planned.boundary, planned.compiled.c).header;
        const tree = union(signature(planned).parameters[0]!);
        const chain = union(signature(planned).parameters[1]!);
        const rose = signature(planned).parameters[3] as WireRecordPlan;
        const names = planned.compiled.c.typeNames;
        const T = declaredName(names, 'unions', tree.fingerprint, `lm_u_${tree.fingerprint}`);
        const C = declaredName(names, 'unions', chain.fingerprint, `lm_u_${chain.fingerprint}`);
        const R = declaredName(names, 'records', rose.fingerprint, `lm_t_${rose.fingerprint}`);
        // One forward typedef per recursive record or union, before the first definition.
        for (const name of [T, C, R]) {
            expect(header).toContain(`typedef struct ${name} ${name};`);
            expect(header.indexOf(`typedef struct ${name} ${name};`)).toBeLessThan(
                header.indexOf(`struct ${name} {`),
            );
            // The definition is a bare struct, not a second typedef.
            expect(header).not.toContain(`typedef struct ${name} {`);
        }
        expect(header.match(/typedef struct (lm_[ut]_\w+) \1;/g)).toHaveLength(5);
        // A direct ref is a const pointer in the member, the constructor and the getter.
        expect(header).toContain(`struct { int64_t v0; const ${C} *v1; } c2;`);
        expect(header).toContain(`${C}_Link(int64_t v0, const ${C} *v1)`);
        expect(header).toContain(`int64_t *out0, const ${C} **out1)`);
        // A list element is the plain type: the list view already points at its elements.
        const listOfTree = (caseOf(tree, 'Branch').payload[0] as WireListPlan).fingerprint;
        expect(header).toContain(
            `typedef struct lm_l_${listOfTree} { const ${T} *data; uint64_t length; } lm_l_${listOfTree};`,
        );
        const roseKids = (rose.fields.find((field) => field.name === 'kids')!.plan as WireListPlan)
            .fingerprint;
        expect(header).toContain(`const ${R} *data; uint64_t length; } lm_l_${roseKids};`);
        // A non-recursive aggregate keeps the old typedef form.
        expect(header).not.toMatch(/forward declarations[^]*typedef struct lm_t_\w+ \{/);
    });

    it('spells a Go ref as a pointer slot and a slice element as itself', () => {
        const planned = fixture();
        const source = generateGo(planned.compiled.go);
        const chain = union(signature(planned).parameters[1]!);
        const tree = union(signature(planned).parameters[0]!);
        const names = planned.compiled.go.typeNames;
        const C = goDeclaredType(names, 'union', chain.fingerprint);
        const T = goDeclaredType(names, 'union', tree.fingerprint);
        expect(source).toContain(`C2V1 *${C} // Link`);
        expect(source).toContain(`func ${C}_Link(v0 int64, v1 *${C}) ${C}`);
        expect(source).toContain(`func ${C}__Get_Link(value ${C}) (v0 int64, v1 *${C}, ok bool)`);
        expect(source).toContain(`C1V0 []${T} // Branch`);
        const rose = signature(planned).parameters[3] as WireRecordPlan;
        expect(source).toContain(`[]${goDeclaredType(names, 'record', rose.fingerprint)} // kids`);
    });

    it('spells TypeScript recursive types as named aliases', () => {
        const planned = fixture();
        const bindings = generateTsBindings(planned.ts)!;
        const tree = union(signature(planned).parameters[0]!);
        const chain = union(signature(planned).parameters[1]!);
        const rose = signature(planned).parameters[3] as WireRecordPlan;
        const tsNames = planned.ts.typeNames;
        const roseName = declaredName(
            tsNames,
            'records',
            rose.fingerprint,
            `LmT_${rose.fingerprint}`,
        );
        const treeName = declaredName(
            tsNames,
            'unions',
            tree.fingerprint,
            `LmU_${tree.fingerprint}`,
        );
        const chainName = declaredName(
            tsNames,
            'unions',
            chain.fingerprint,
            `LmU_${chain.fingerprint}`,
        );
        expect(bindings).toContain(
            `export type ${roseName} = { readonly kids: ${roseName}[]; readonly value: number };`,
        );
        expect(bindings).toContain(
            `{ readonly tag: "Branch"; readonly items: readonly [${treeName}[]] }`,
        );
        expect(bindings).toContain(
            `{ readonly tag: "Link"; readonly items: readonly [number, ${chainName}] }`,
        );
        expect(planned.ts.records.map((entry) => entry.name)).toEqual([roseName]);
        expect(planned.ts.unions.filter((entry) => entry.plan.recursive)).toHaveLength(4);
    });

    it('matches the declaration snapshots', () => {
        const planned = fixture();
        expect(cAggregateDeclarations(planned.compiled.c.aggregates).join('\n')).toMatchSnapshot(
            'c',
        );
        expect(
            goAggregateDeclarations(
                planned.compiled.go.aggregates,
                planned.compiled.go.typeNames,
            ).join('\n'),
        ).toMatchSnapshot('go');
        expect(generateTsBindings(planned.ts)).toMatchSnapshot('typescript');
    });
});

// The declarations compile with the real toolchains. A missing toolchain skips its check; the
// declarations are also pinned textually above.
const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const scratch = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'recursive-plan-'));
    roots.push(root);
    return root;
};
const available = (command: string, args: string[]): boolean =>
    spawnSync(command, args, { encoding: 'utf8' }).status === 0;
const run = (command: string, args: string[], cwd: string, env = process.env) => {
    const out = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
    if (out.status !== 0) throw Error(`${command} ${args.join(' ')}\n${out.stdout}\n${out.stderr}`);
    return out.stdout;
};

describe('recursive declarations compile', () => {
    const body = `    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Chain = [End, Link(Int, Chain)]
    type A = [X, Y(B)]
    type B = [Z, W(Vector(A))]
    type Rose = {value: Int, kids: List(Rose)}
    type Holder = {next: Chain, tree: Tree, rose: Rose}
    at :: (Tree, Chain, A, Holder) => Rose
    fn at(t, c, a, h) { h.rose }`;
    const fixtureNames = () => {
        const planned = plansOf(body);
        const [tree, chain, a, holder] = signature(planned).parameters as [
            WireUnionPlan,
            WireUnionPlan,
            WireUnionPlan,
            WireRecordPlan,
        ];
        return {
            planned,
            tree,
            chain,
            a,
            holder,
            rose: signature(planned).result as WireRecordPlan,
        };
    };

    it.skipIf(!available('clang', ['--version']))(
        'builds and runs a C host that links a chain through pointers (ASan, UBSan)',
        () => {
            const { planned, tree, chain, rose } = fixtureNames();
            const root = scratch();
            mkdirSync(join(root, 'laminar_generated'));
            writeFileSync(
                join(root, 'laminar_generated/bindings.h'),
                generateC(planned.boundary, planned.compiled.c).header,
            );
            const cNames = planned.compiled.c.typeNames;
            const C = declaredName(
                cNames,
                'unions',
                chain.fingerprint,
                `lm_u_${chain.fingerprint}`,
            );
            const T = declaredName(cNames, 'unions', tree.fingerprint, `lm_u_${tree.fingerprint}`);
            const listOfTree = (caseOf(tree, 'Branch').payload[0] as WireListPlan).fingerprint;
            const R = declaredName(cNames, 'records', rose.fingerprint, `lm_t_${rose.fingerprint}`);
            const roseKids = (rose.fields.find((f) => f.name === 'kids')!.plan as WireListPlan)
                .fingerprint;
            writeFileSync(
                join(root, 'main.c'),
                `#include "./laminar_generated/bindings.h"
#include <stdio.h>
int main(void) {
    ${C} end = ${C}_End();
    ${C} one = ${C}_Link(1, &end);
    ${C} two = ${C}_Link(2, &one);
    int64_t n = 0;
    const ${C} *rest = NULL;
    if (!${C}__get_Link(&two, &n, &rest) || n != 2 || rest != &one) return 1;
    if (!${C}__is_End(&end)) return 2;
    ${T} leaf = ${T}_Leaf(7);
    ${T} branch = ${T}_Branch((lm_l_${listOfTree}){&leaf, 1});
    lm_l_${listOfTree} kids;
    if (!${T}__get_Branch(&branch, &kids) || kids.length != 1 || kids.data[0].as.c2.v0 != 7) return 3;
    ${R} child = { { NULL, 0 }, 1 };
    ${R} parent = { { &child, 1 }, 2 };
    lm_l_${roseKids} view = parent.f_6b696473;
    if (view.length != 1 || view.data[0].f_76616c7565 != 1) return 4;
    printf("ok\\n");
    return 0;
}
`,
            );
            const flags = ['-std=c11', '-Wall', '-Wextra', '-pedantic', '-Werror'];
            run('clang', [...flags, '-fsanitize=address,undefined', 'main.c', '-o', 'main'], root);
            expect(run(join(root, 'main'), [], root).trim()).toBe('ok');
            // The header also compiles as C99 (no C11-only typedef redefinition).
            run(
                'clang',
                ['-std=c99', '-Wall', '-Wextra', '-pedantic', '-Werror', '-fsyntax-only', 'main.c'],
                root,
            );
        },
        60_000,
    );

    it.skipIf(!available('go', ['version']))(
        'builds a Go host that links a chain through pointers',
        () => {
            const { planned, tree, chain, rose } = fixtureNames();
            const root = scratch();
            const bindings = join(root, 'bindings');
            mkdirSync(bindings);
            writeFileSync(join(root, 'go.mod'), 'module host\n\ngo 1.24\n');
            writeFileSync(
                join(bindings, 'bindings.go'),
                `package bindings\n\n${goAggregateDeclarations(
                    planned.compiled.go.aggregates,
                    planned.compiled.go.typeNames,
                ).join('\n')}\n`,
            );
            const goNames = planned.compiled.go.typeNames;
            const C = declaredName(
                goNames,
                'unions',
                chain.fingerprint,
                `LmU_${chain.fingerprint}`,
            );
            const T = declaredName(goNames, 'unions', tree.fingerprint, `LmU_${tree.fingerprint}`);
            const R = declaredName(goNames, 'records', rose.fingerprint, `Lm_${rose.fingerprint}`);
            writeFileSync(
                join(root, 'main.go'),
                `package main

import (
	"fmt"

	"host/bindings"
)

func main() {
	end := bindings.${C}_End()
	one := bindings.${C}_Link(1, &end)
	n, rest, ok := bindings.${C}__Get_Link(one)
	leaf := bindings.${T}_Leaf(7)
	branch := bindings.${T}_Branch([]bindings.${T}{leaf})
	items, _ := bindings.${T}__Get_Branch(branch)
	parent := bindings.${R}{F_6b696473: []bindings.${R}{{F_76616c7565: 1}}, F_76616c7565: 2}
	fmt.Println(n, rest == &end, ok, len(items), parent.F_6b696473[0].F_76616c7565)
}
`,
            );
            const env = {
                ...process.env,
                GOCACHE: join(root, 'cache'),
                GOWORK: 'off',
                GOFLAGS: '',
                GOPROXY: 'off',
                GOSUMDB: 'off',
                CGO_ENABLED: '0',
                GOTOOLCHAIN: 'local',
            };
            run('go', ['vet', './...'], root, env);
            expect(run('go', ['run', '.'], root, env).trim()).toBe('1 true true 1 1');
        },
        120_000,
    );

    it('type-checks the TypeScript bindings under tsc --strict, with narrowing on a tree', () => {
        const { planned, tree, chain, a, rose } = fixtureNames();
        const root = scratch();
        writeFileSync(join(root, 'bindings.ts'), generateTsBindings(planned.ts)!);
        const tsNames = planned.ts.typeNames;
        const T = declaredName(tsNames, 'unions', tree.fingerprint, `LmU_${tree.fingerprint}`);
        const C = declaredName(tsNames, 'unions', chain.fingerprint, `LmU_${chain.fingerprint}`);
        const A = declaredName(tsNames, 'unions', a.fingerprint, `LmU_${a.fingerprint}`);
        const R = declaredName(tsNames, 'records', rose.fingerprint, `LmT_${rose.fingerprint}`);
        writeFileSync(
            join(root, 'use.ts'),
            `import { ${T}, ${T}__is, type ${C}, type ${A}, type ${R} } from './bindings.ts';
export function sum(tree: ${T}): number {
    if (${T}__is.Branch(tree)) return tree.items[0].reduce((total, child) => total + sum(child), 0);
    return tree.items[0];
}
export const tree: number = sum(${T}.Branch([${T}.Leaf(1), ${T}.Branch([${T}.Leaf(2)])]));
export const chain: ${C} = { tag: 'Link', items: [1, { tag: 'Link', items: [2, { tag: 'End' }] }] };
export const mutual: ${A} = { tag: 'Y', items: [{ tag: 'W', items: [[{ tag: 'X' }]] }] };
export const rose: ${R} = { value: 1, kids: [{ value: 2, kids: [] }] };
// @ts-expect-error a link without its tail is not a chain
export const bad: ${C} = { tag: 'Link', items: [1] };
`,
        );
        writeFileSync(
            join(root, 'tsconfig.json'),
            JSON.stringify({
                compilerOptions: {
                    strict: true,
                    noEmit: true,
                    target: 'es2022',
                    module: 'esnext',
                    moduleResolution: 'bundler',
                    allowImportingTsExtensions: true,
                    skipLibCheck: true,
                    types: [],
                },
                files: ['use.ts'],
            }),
        );
        const tsc = join(
            dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
            'bin',
            'tsc',
        );
        run(process.execPath, [tsc, '--project', join(root, 'tsconfig.json')], root);
    }, 60_000);
});
