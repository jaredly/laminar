// Platform unions 04, stage 2: recursive nominal types in the wire graph, validation and ABI
// fingerprints. Every cycle passes through a nominal record or sum; a cyclic nominal keeps the id
// `key('nominal', typeKey)`. Acceptance stays behind the
// internal `BoundarySpec.allowNominalSums` flag, which defaults on for every profile (TypeScript
// since stage 4, C since stage 7, Go since stage 8). Fixtures never alias `List(...)`.
import { describe, expect, it } from 'bun:test';
import { emitBoundary, type ValidatedBoundary, type WireShape } from '@/src/boundary/index.ts';
import { child, key } from '@/src/keys.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { compareCodePoints, wireLabeler } from '@/src/boundary/fingerprint.ts';
import { stronglyConnected, uninhabitedNodes, wireChildren } from '@/src/boundary/wire-graph.ts';
import { buildFixture, validateFixture } from './helpers.ts';

type Node = { id: string; shape: WireShape };

/** A real checked module `Host` whose declarations are `body`; one hosted operation per `ops`. */
function sourceFixture(body: string, ops: readonly string[] = ['at'], allow = true) {
    const fixture = buildFixture({
        modules: {
            '/app/Host.lm': `type Host = {}\nimpl Host {\n${body}\n}`,
            '/app/main.lm': `import Host
fn main() { () }
()`,
        },
        operations: ops.map((name) => ({
            module: '/app/Host.lm',
            name: `Host.${name}`,
            ownerId: 'cli',
        })),
    });
    fixture.spec.allowNominalSums = allow;
    return fixture;
}

const validated = (body: string, ops?: readonly string[]): ValidatedBoundary => {
    const result = validateFixture(sourceFixture(body, ops));
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
    return result.value;
};

const rejection = (body: string, ops?: readonly string[], allow = true) => {
    const result = validateFixture(sourceFixture(body, ops, allow));
    expect(result.ok).toBe(false);
    return result.ok ? [] : result.diagnostics;
};

const nodes = (boundary: ValidatedBoundary): Node[] => [...boundary.wireTypes.nodes.values()];
const isCyclic = (boundary: ValidatedBoundary, node: Node) =>
    boundary.wireTypes.cyclic.has(node.id);
const nominalName = (node: Node) =>
    ('nominalId' in node.shape ? node.shape.nominalId : undefined)?.split('.').pop();
/** All nodes of a nominal, by short name (`Tree`; several for generic instantiations). */
const named = (boundary: ValidatedBoundary, name: string) =>
    nodes(boundary).filter((node) => nominalName(node) === name);
const one = (boundary: ValidatedBoundary, name: string) => {
    const found = named(boundary, name);
    expect(found).toHaveLength(1);
    return found[0]!;
};
const op = (boundary: ValidatedBoundary, name: string) =>
    boundary.operations.find((entry) => entry.id.endsWith(`Host.${name}`))!;
const label = (boundary: ValidatedBoundary, id: string) => wireLabeler(boundary.wireTypes)(id);

const TREE = `    type Tree = [Leaf(Int), Branch(List(Tree))]
    at :: (mut Tree) => mut Tree
    fn at(mut t) { t }`;

/** A readable, id-free picture of a wire graph for snapshots. */
function picture(boundary: ValidatedBoundary) {
    const names = new Map<string, string>();
    for (const [index, id] of boundary.wireTypes.order.entries()) {
        const node = boundary.wireTypes.nodes.get(id)!;
        names.set(id, nominalName(node) ?? `${node.shape.tag}#${index}`);
    }
    const ref = (id: string) => names.get(id)!;
    const shape = (node: Node) => {
        const s = node.shape;
        if (s.tag === 'record') return { record: s.fields.map((f) => `${f.name}: ${ref(f.type)}`) };
        if (s.tag === 'union')
            return {
                union: s.cases.map(
                    (c) => `${c.discriminator} ${c.name}(${c.payload.map(ref).join(', ')})`,
                ),
            };
        if (s.tag === 'list') return { list: ref(s.element) };
        return s.tag;
    };
    return {
        components: boundary.wireTypes.components.map((c) => c.map(ref)),
        cyclic: boundary.wireTypes.order.filter((id) => boundary.wireTypes.cyclic.has(id)).map(ref),
        nodes: boundary.wireTypes.order.map((id) => ({
            [ref(id)]: shape(boundary.wireTypes.nodes.get(id)!),
        })),
        operations: boundary.operations.map((o) => ({
            parameters: o.wire.parameters.map(ref),
            result: ref(o.wire.result),
            errors: o.errors.cases.map((c) => `${c.name}(${c.payload.map(ref).join(', ')})`),
        })),
        abiFingerprint: boundary.abiFingerprint,
    };
}

describe('recursive types: gate', () => {
    it('keeps the old rejections when the flag is off', () => {
        const sum = rejection(TREE, ['at'], false);
        expect(sum.map((d) => d.code)).toEqual([
            'boundary/unsupported-nominal',
            'boundary/unsupported-nominal',
        ]);
        const record = rejection(
            `    type Rose = {value: Int, kids: List(Rose)}
    at :: (mut Rose) => mut ()
    fn at(mut r) { () }`,
            ['at'],
            false,
        );
        expect(record.map((d) => d.code)).toEqual(['boundary/recursive-type']);
        expect(record[0]!.message).toContain('parameter 0.field "kids"[element]');
        expect(record[0]!.message).toContain('needs a boxed representation');
    });

    it('accepts recursion, and emission succeeds on every profile', () => {
        const boundary = validated(TREE);
        expect(boundary.wireTypes.cyclic.size).toBeGreaterThan(0);
        // The TypeScript profiles (stage 4), the C profiles (stage 7) and the Go profile (stage 8)
        // convert it; see ts-recursive, c-recursive and go-recursive.test.ts for the emitted code.
        for (const profile of ['c-native', 'go-native'] as const)
            expect(() =>
                emitBoundary({ ...boundary, profile }, defaultBoundaryTargets),
            ).not.toThrow();
    });

    it('does not refuse an acyclic boundary, and a nominal used twice is not a cycle', () => {
        const boundary = validated(
            `    type Point = {x: Int}
    type Pair = {a: Point, b: Point}
    at :: (mut Pair, mut List(Point)) => mut Pair
    fn at(mut p, mut l) { p }`,
        );
        expect(boundary.wireTypes.cyclic.size).toBe(0);
        expect(boundary.wireTypes.components.every((c) => c.length === 1)).toBe(true);
        expect(() => emitBoundary(boundary, defaultBoundaryTargets)).not.toThrow(/Recursive/);
    });
});

describe('recursive types: acceptance', () => {
    it('accepts a union that recurses through a list', () => {
        const boundary = validated(TREE);
        const tree = one(boundary, 'Tree');
        expect(tree.shape).toMatchObject({ tag: 'union' });
        // The sum keeps its provisional id, and the list node and the sum form one component.
        expect(tree.id.startsWith('k')).toBe(true);
        expect(tree.id).toContain('s7:nominal');
        const list = nodes(boundary).find((node) => node.shape.tag === 'list')!;
        expect(list.shape).toEqual({ tag: 'list', element: tree.id });
        const branch = (tree.shape as Extract<WireShape, { tag: 'union' }>).cases[0]!;
        expect(branch).toEqual({
            name: 'Branch',
            discriminator: 1,
            payload: [list.id],
        });
        expect(boundary.wireTypes.cyclic).toEqual(new Set([tree.id, list.id]));
        expect(op(boundary, 'at').wire).toEqual({
            parameters: [tree.id],
            result: tree.id,
        });
        // The union and its list are one component.
        expect(
            boundary.wireTypes.components
                .find((c) => c.includes(tree.id))!
                .slice()
                .sort(),
        ).toEqual([list.id, tree.id].sort());
    });

    it('accepts direct recursion', () => {
        const boundary = validated(`    type Chain = [End, Link(Int, Chain)]
    at :: (mut Chain) => mut Chain
    fn at(mut c) { c }`);
        const chain = one(boundary, 'Chain');
        expect(chain.shape).toMatchObject({
            tag: 'union',
            cases: [
                { name: 'End', discriminator: 1, payload: [] },
                { name: 'Link', discriminator: 2, payload: ['int', chain.id] },
            ],
        });
        expect(boundary.wireTypes.cyclic).toEqual(new Set([chain.id]));
        expect(boundary.wireTypes.components).toContainEqual([chain.id]);
    });

    it('accepts mutual recursion, entered from either side with the same ids', () => {
        const types = `    type A = [X, Y(B)]
    type B = [Z, W(A)]`;
        const fromA = validated(`${types}
    at :: (mut A) => mut ()
    fn at(mut a) { () }`);
        const fromB = validated(`${types}
    at :: (mut B) => mut ()
    fn at(mut b) { () }`);
        const both = validated(`${types}
    at :: (mut A) => mut B
    fn at(mut a) { Z }`);
        const ids = (boundary: ValidatedBoundary) =>
            ['A', 'B'].map((name) => one(boundary, name).id);
        expect(ids(fromA)).toEqual(ids(fromB));
        expect(ids(fromA)).toEqual(ids(both));
        expect(fromA.wireTypes.cyclic).toEqual(new Set(ids(fromA)));
        // One component, members sorted by id, ahead of nothing it depends on.
        const [group] = fromA.wireTypes.components.filter((c) => c.length > 1);
        expect(group).toEqual([...ids(fromA)].sort(compareCodePoints));
        expect(fromB.wireTypes.components.filter((c) => c.length > 1)).toEqual([group]);
    });

    it('accepts recursion through a record field', () => {
        const boundary = validated(`    type Rose = {value: Int, kids: List(Rose)}
    at :: (mut Rose) => mut Rose
    fn at(mut r) { r }`);
        const rose = one(boundary, 'Rose');
        expect(rose.shape).toMatchObject({
            tag: 'record',
            // Checked record fields are in code point order.
            fields: [
                { name: 'kids', type: expect.any(String) },
                { name: 'value', type: 'int' },
            ],
        });
        expect(isCyclic(boundary, rose)).toBe(true);
        expect(boundary.wireTypes.cyclic.size).toBe(2);
    });

    it('accepts a union payload inside a list inside a record, in one recursive group', () => {
        const boundary =
            validated(`    type Doc = {title: String, parts: List([Text(String), Nested(Doc)])}
    at :: (mut Doc) => mut Doc
    fn at(mut d) { d }`);
        const doc = one(boundary, 'Doc');
        const cyclicNodes = nodes(boundary).filter((node) => isCyclic(boundary, node));
        // Doc, the list of parts and the structural union of one part.
        expect(cyclicNodes.map((node) => node.shape.tag).sort()).toEqual([
            'list',
            'record',
            'union',
        ]);
        const union = cyclicNodes.find((node) => node.shape.tag === 'union')!;
        expect((union.shape as Extract<WireShape, { tag: 'union' }>).nominalId).toBeUndefined();
        expect((union.shape as Extract<WireShape, { tag: 'union' }>).cases[0]!.payload).toEqual([
            doc.id,
        ]);
        expect(boundary.wireTypes.components.filter((c) => c.length > 1)).toHaveLength(1);
    });

    it('accepts a generic recursive type with concrete arguments, per instantiation', () => {
        const boundary = validated(
            `    type Msg = [Add(String), Done]
    type Node(m) = [Text(String), Column(List(Node(m))), Button(String, m)]
    msg :: (mut Node(Msg)) => mut Node(Msg)
    fn msg(mut n) { n }
    num :: (mut Node(Int)) => mut ()
    fn num(mut n) { () }`,
            ['msg', 'num'],
        );
        const [first, second] = named(boundary, 'Node');
        expect(named(boundary, 'Node')).toHaveLength(2);
        expect(first!.id).not.toBe(second!.id);
        expect(boundary.wireTypes.cyclic.has(first!.id)).toBe(true);
        expect(boundary.wireTypes.cyclic.has(second!.id)).toBe(true);
        const buttons = named(boundary, 'Node').map(
            (node) =>
                (node.shape as Extract<WireShape, { tag: 'union' }>).cases.find(
                    (entry) => entry.name === 'Button',
                )!.payload[1],
        );
        // `Msg` is a nominal sum outside the cycle; `Int` is a scalar.
        expect(new Set(buttons)).toEqual(new Set(['int', one(boundary, 'Msg').id]));
        expect(isCyclic(boundary, one(boundary, 'Msg'))).toBe(false);
        // Nominal sum `Msg` and every acyclic node keep bottom-up ids.
        expect(one(boundary, 'Msg').id.startsWith('k')).toBe(true);
        expect(one(boundary, 'Msg').id).toContain('s13:nominal-union');
    });

    it('accepts a recursive value in a checked error payload', () => {
        const boundary = validated(
            `    type Tree = [Leaf(Int), Branch(List(Tree))]
    alias HostError = [Failed(Tree), Other]
    at :: (mut Int) ={HostError}> mut Int
    fn at(mut n) { n }`,
        );
        const tree = one(boundary, 'Tree');
        const [failed] = op(boundary, 'at').errors.cases;
        expect(failed).toMatchObject({ name: 'Failed', payload: [tree.id] });
        expect(isCyclic(boundary, tree)).toBe(true);
    });

    it('keeps one node for a type shared by several signatures', () => {
        const boundary = validated(
            `    type Tree = [Leaf(Int), Branch(List(Tree))]
    take :: (mut Tree) => mut ()
    fn take(mut t) { () }
    give :: () => mut Tree
    fn give() { Leaf(1) }
    both :: (mut List(List(Tree))) => mut List(List(Tree))
    fn both(mut l) { l }`,
            ['take', 'give', 'both'],
        );
        const tree = one(boundary, 'Tree');
        expect(op(boundary, 'take').wire.parameters).toEqual([tree.id]);
        expect(op(boundary, 'give').wire.result).toBe(tree.id);
        const lists = nodes(boundary).filter((node) => node.shape.tag === 'list');
        // `List(Tree)` (Branch's payload) and `List(List(Tree))`: the second holds the first and
        // is outside the cycle.
        const element = (node: Node) => (node.shape as { element: string }).element;
        expect(lists).toHaveLength(2);
        const inner = lists.find((node) => element(node) === tree.id)!;
        const outer = lists.find((node) => element(node) === inner.id)!;
        expect(op(boundary, 'both').wire.parameters).toEqual([outer.id]);
        expect(boundary.wireTypes.cyclic.has(outer.id)).toBe(false);
        expect(boundary.wireTypes.order).toHaveLength(new Set(boundary.wireTypes.order).size);
    });
});

describe('recursive types: productivity and depth', () => {
    it('rejects a record that contains itself, at the position that closed the cycle', () => {
        const diagnostics = rejection(`    type R = {next: R}
    at :: (mut R) => mut ()
    fn at(mut r) { () }`);
        expect(diagnostics.map((d) => d.code)).toEqual(['boundary/recursive-type']);
        expect(diagnostics[0]!.message).toContain('has no case without recursion');
        expect(diagnostics[0]!.path).toEqual(['parameter 0', 'field "next"']);
    });

    it('rejects a union whose every case recurses', () => {
        const diagnostics = rejection(
            `    type U = [Only(U)]
    take :: (mut U) => mut ()
    fn take(mut u) { () }`,
            ['take'],
        );
        expect(diagnostics.map((d) => d.code)).toEqual(['boundary/recursive-type']);
        expect(diagnostics[0]!.path).toEqual(['parameter 0', 'case "Only"', 'payload 0']);
    });

    it('rejects a mutual group with no way out, once', () => {
        const diagnostics = rejection(`    type A = [Only(B)]
    type B = {a: A}
    at :: (mut A, mut B) => mut ()
    fn at(mut a, mut b) { () }`);
        expect(diagnostics.map((d) => d.code)).toEqual(['boundary/recursive-type']);
    });

    it('accepts a group where one union has a case that leaves it', () => {
        const boundary = validated(`    type T = [Leaf(Int), Branch(Pair)]
    type Pair = {left: T, right: T}
    at :: (mut Pair) => mut T
    fn at(mut p) { Leaf(1) }`);
        expect(boundary.wireTypes.cyclic.size).toBe(2);
        expect(uninhabitedNodes(boundary.wireTypes.nodes).size).toBe(0);
    });

    it('treats a list as a way out', () => {
        const boundary = validated(`    type R = {kids: List(R)}
    at :: (mut R) => mut ()
    fn at(mut r) { () }`);
        expect(uninhabitedNodes(boundary.wireTypes.nodes).size).toBe(0);
    });

    it('reports a type containing an unproductive one as the unproductive one, not twice', () => {
        const diagnostics = rejection(`    type R = {next: R}
    at :: (mut {r: R}) => mut R
    fn at(mut x) { x.r }`);
        expect(diagnostics.map((d) => d.code)).toEqual(['boundary/recursive-type']);
    });

    it('refuses runaway distinct nesting with its own code, and accepts a moderate chain', () => {
        const chain = (length: number) => {
            const types = Array.from({ length }, (_, index) =>
                index === length - 1
                    ? `    type T${index} = {x: Int}`
                    : `    type T${index} = {next: T${index + 1}}`,
            ).join('\n');
            return `${types}
    at :: (mut T0) => mut ()
    fn at(mut t) { () }`;
        };
        // (Bottom-up ids of acyclic nominals embed their children's, so nesting stays modest.)
        expect(validated(chain(10)).wireTypes.cyclic.size).toBe(0);
        const diagnostics = rejection(chain(70));
        expect(diagnostics.map((d) => d.code)).toEqual(['boundary/type-too-deep']);
        expect(diagnostics[0]!.message).toContain('too deep');
    });
});

describe('recursive types: fingerprints', () => {
    const fingerprint = (body: string, ops?: readonly string[]) =>
        validated(body, ops).abiFingerprint;
    const tree = (name = 'Tree', cases = 'Leaf(Int), Branch(List(Tree))') =>
        `    type ${name} = [${cases.replaceAll('Tree', name)}]
    at :: (mut ${name}) => mut ${name}
    fn at(mut t) { t }`;

    it('is stable across identical programs and case source order', () => {
        const base = fingerprint(tree());
        expect(fingerprint(tree())).toBe(base);
        expect(fingerprint(tree('Tree', 'Branch(List(Tree)), Leaf(Int)'))).toBe(base);
    });

    it('changes with a case name, a payload and the nominal name', () => {
        const base = fingerprint(tree());
        expect(fingerprint(tree('Tree', 'Tip(Int), Branch(List(Tree))'))).not.toBe(base);
        expect(fingerprint(tree('Tree', 'Leaf(String), Branch(List(Tree))'))).not.toBe(base);
        expect(fingerprint(tree('Tree', 'Leaf(Int), Fork(List(Tree))'))).not.toBe(base);
        // The same structure under another name is another type.
        expect(fingerprint(tree('Tree2'))).not.toBe(base);
        // Recursion through the list differs from direct recursion.
        expect(fingerprint(tree('Tree', 'Leaf(Int), Branch(Tree)'))).not.toBe(base);
    });

    it('does not depend on the order operations are declared in', () => {
        const body = `    type Tree = [Leaf(Int), Branch(List(Tree))]
    take :: (mut Tree) => mut ()
    fn take(mut t) { () }
    give :: () => mut List(Tree)
    fn give() { [] }`;
        // (Binding symbols follow declaration order, so compare the wire graph, not the whole.)
        const forward = validated(body, ['take', 'give']);
        const backward = validated(body, ['give', 'take']);
        const labels = (boundary: ValidatedBoundary) =>
            nodes(boundary)
                .map((node) => String(label(boundary, node.id)))
                .sort();
        expect(labels(forward)).toEqual(labels(backward));
        expect(String(label(forward, op(forward, 'give').wire.result))).toBe(
            String(label(backward, op(backward, 'give').wire.result)),
        );
    });

    it('names a cycle by its own form, whichever side of it a signature enters from', () => {
        const types = `    type A = [X, Y(B)]
    type B = [Z, W(A)]`;
        const fromA = validated(`${types}
    at :: (mut A) => mut ()
    fn at(mut a) { () }`);
        const fromB = validated(`${types}
    at :: (mut B) => mut ()
    fn at(mut b) { () }`);
        for (const name of ['A', 'B'])
            expect(label(fromA, one(fromA, name).id)).toBe(label(fromB, one(fromB, name).id));
        expect(label(fromA, one(fromA, 'A').id)).not.toBe(label(fromA, one(fromA, 'B').id));
        expect(String(label(fromA, one(fromA, 'A').id))).toStartWith('rec:');
        // Acyclic nodes keep their id as their name.
        expect(label(fromA, 'unit')).toBe('unit');
    });

    it('names a node that contains a cycle by its form too, and leaves unrelated ones alone', () => {
        const boundary = validated(`    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Wrap = {tree: Tree, n: Int}
    at :: (mut Wrap) => mut Wrap
    fn at(mut w) { w }`);
        const wrap = one(boundary, 'Wrap');
        expect(isCyclic(boundary, wrap)).toBe(false);
        expect(String(label(boundary, wrap.id))).toStartWith('rec:');
        expect(label(boundary, 'int')).toBe('int');
        // The fingerprint does not mention the provisional id's text, only structure and names.
        const sameShapeOtherInstance = validated(`    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Wrap = {tree: Tree, n: Int}
    at :: (mut Wrap) => mut Wrap
    fn at(mut w) { w }`);
        expect(sameShapeOtherInstance.abiFingerprint).toBe(boundary.abiFingerprint);
    });

    it('does not change any fingerprint of a program without recursion', () => {
        const body = `    type Point = {x: Int}
    type Msg = [Add(Int), Done]
    at :: (mut Point, mut Msg, mut [Found(String), Missing], mut List(Point)) => mut Point
    fn at(mut p, mut m, mut u, mut l) { p }`;
        const a = validated(body);
        expect(a.wireTypes.cyclic.size).toBe(0);
        // The graph ids are the bottom-up keys the earlier stages produced.
        const point = one(a, 'Point');
        expect(point.id).toBe(
            key(
                'nominal',
                point.shape.tag === 'record'
                    ? (point.shape as { nominalId: string }).nominalId
                    : null,
                child(key('fields', child(key('field', 'x', 'int')))),
            ),
        );
        expect(label(a, one(a, 'Msg').id)).toBe(one(a, 'Msg').id);
    });
});

describe('recursive types: graph order', () => {
    it('lists a recursive group together, after what it contains and before what contains it', () => {
        const boundary = validated(`    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Forest = {trees: List(Tree), owner: String}
    at :: (mut Forest) => mut Forest
    fn at(mut f) { f }`);
        const { order, components } = boundary.wireTypes;
        expect(order).toEqual(components.flat());
        const tree = one(boundary, 'Tree');
        const forest = one(boundary, 'Forest');
        const group = components.find((c) => c.includes(tree.id))!;
        expect(group).toHaveLength(2);
        const position = (id: string) => order.indexOf(id);
        expect(position('int')).toBeLessThan(Math.min(...group.map(position)));
        // The group is contiguous and ahead of the record that holds it.
        expect(Math.max(...group.map(position)) - Math.min(...group.map(position))).toBe(1);
        expect(Math.max(...group.map(position))).toBeLessThan(position(forest.id));
        // Every non-recursive node follows everything it contains.
        for (const node of nodes(boundary))
            if (!isCyclic(boundary, node))
                for (const child of wireChildren(node.shape))
                    expect(position(child)).toBeLessThan(position(node.id));
    });

    it('is the order earlier stages produced when nothing is recursive', () => {
        const boundary = validated(`    type Inner = [Leaf(Int), Empty]
    type Outer = [Wrap(Inner), Pair(Inner, Inner), Bare]
    at :: (mut List(Outer)) => mut Outer
    fn at(mut l) { Bare }`);
        // Dependencies first, in first-completion order: int, Inner, Outer, list (then main's unit).
        expect(
            boundary.wireTypes.order.map((id) => boundary.wireTypes.nodes.get(id)!.shape.tag),
        ).toEqual(['int', 'union', 'union', 'list', 'unit']);
        expect(boundary.wireTypes.components.every((c) => c.length === 1)).toBe(true);
    });
});

describe('wire graph algorithms', () => {
    const node = (id: string, shape: WireShape): [string, Node] => [id, { id, shape }];
    it('finds components, cycles and self references', () => {
        const graph = new Map<string, Node>([
            node('int', { tag: 'int' }),
            node('list', { tag: 'list', element: 'a' }),
            node('a', {
                tag: 'union',
                cases: [
                    { name: 'L', discriminator: 1, payload: ['int'] },
                    { name: 'M', discriminator: 2, payload: ['list'] },
                ],
            }),
            node('self', {
                tag: 'union',
                cases: [{ name: 'S', discriminator: 1, payload: ['self'] }],
            }),
            node('top', {
                tag: 'record',
                fields: [
                    { name: 'x', type: 'a' },
                    { name: 'y', type: 'self' },
                ],
            }),
        ]);
        const result = stronglyConnected(
            graph,
            ['int', 'list', 'a', 'self', 'top'],
            compareCodePoints,
        );
        expect(result.components).toEqual([['int'], ['a', 'list'], ['self'], ['top']]);
        expect([...result.cyclic].sort()).toEqual(['a', 'list', 'self']);
        expect([...uninhabitedNodes(graph)].sort()).toEqual(['self', 'top']);
    });
});

describe('recursive types: contract picture', () => {
    it('Tree through a list', () => {
        expect(picture(validated(TREE))).toMatchSnapshot();
    });

    it('mutual recursion and a generic recursive type', () => {
        expect(
            picture(
                validated(
                    `    type A = [X, Y(B)]
    type B = [Z, W(A)]
    type Msg = [Add(String), Done]
    type Node(m) = [Text(String), Column(List(Node(m))), Button(String, m)]
    pair :: (mut A) => mut B
    fn pair(mut a) { Z }
    view :: (mut Msg) => mut Node(Msg)
    fn view(mut m) { Text("x") }`,
                    ['pair', 'view'],
                ),
            ),
        ).toMatchSnapshot();
    });
});
