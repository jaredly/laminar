// Platform unions 04, stage 1: declared nominal sums (`type Msg = [Add(String), Done]`) in the
// wire graph, validation and ABI fingerprints. A nominal sum is a `union` wire node that carries
// its `nominalId`; recursion is covered by recursive-types.test.ts (stage 2). Acceptance is gated
// behind the internal `BoundarySpec.allowNominalSums` flag, which is on by default for every profile
// (TypeScript since stage 4, C since stage 7, Go since stage 8); an explicit `false` restores the
// old rejection.
import { describe, expect, it } from 'bun:test';
import {
    emitBoundary,
    validateBoundary,
    type BoundarySpec,
    type HostedOperationInput,
    type ValidatedBoundary,
    type WireShape,
} from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import type { SemanticFlow, SemanticType } from '@/src/frontend/elaborated.ts';
import { child, key } from '@/src/keys.ts';
import { buildFixture, validateFixture } from './helpers.ts';

type UnionShape = Extract<WireShape, { tag: 'union' }>;
type UnionNode = { id: string; shape: UnionShape };

const con = (name: string, ...args: SemanticType[]): SemanticType => ({ tag: 'con', name, args });
const plain = (value: SemanticType): SemanticFlow => ({ tag: 'plain', value });
const fnType = (args: SemanticFlow[], result: SemanticFlow): SemanticType =>
    ({ tag: 'fn', args, result }) as SemanticType;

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

const validated = (fixture: ReturnType<typeof sourceFixture>): ValidatedBoundary => {
    const result = validateFixture(fixture);
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics.map((d) => d.message)));
    return result.value;
};

const rejection = (fixture: ReturnType<typeof sourceFixture>) => {
    const result = validateFixture(fixture);
    expect(result.ok).toBe(false);
    return result.ok ? [] : result.diagnostics;
};

const unionNodes = (boundary: ValidatedBoundary): UnionNode[] =>
    [...boundary.wireTypes.nodes.values()].filter(
        (node): node is UnionNode => node.shape.tag === 'union',
    );
const nominalSums = (boundary: ValidatedBoundary) =>
    unionNodes(boundary).filter((node) => node.shape.nominalId !== undefined);

// Types declared in an impl are public; `type X(m) = ...` is generic.
const MSG = `    type Msg = [Zed, Alpha(Int), Mid(String, Int)]`;

describe('nominal sums: gate', () => {
    const body = `${MSG}
    at :: (Msg) => Msg
    fn at(m) { m }`;

    it('keeps the old rejection when the flag is off', () => {
        const diagnostics = rejection(sourceFixture(body, ['at'], false));
        expect(diagnostics.map((d) => d.code)).toEqual([
            'boundary/unsupported-nominal',
            'boundary/unsupported-nominal',
        ]);
        expect(diagnostics[0]!.message).toEndWith('is not a transparent record');
    });

    it('accepts a nominal sum and emits it on the C and Go profiles', () => {
        const boundary = validated(sourceFixture(body));
        expect(nominalSums(boundary)).toHaveLength(1);
        // The C profile (stage 7, c-recursive.test.ts) and the Go profile (stage 8,
        // go-recursive.test.ts) convert nominal sums and execute them.
        expect(() => emitBoundary(boundary, defaultBoundaryTargets)).not.toThrow();
        expect(() =>
            emitBoundary({ ...boundary, profile: 'go-native' }, defaultBoundaryTargets),
        ).not.toThrow();
    });

    it('defaults the flag on for every profile', () => {
        const fixture = (profile: 'c-native' | 'go-native') => {
            const f = sourceFixture(body, ['at'], true);
            delete f.spec.allowNominalSums;
            f.spec.profile = profile;
            return f;
        };
        expect(validateFixture(fixture('c-native')).ok).toBe(true);
        // This fixture carries C symbols and target, so Go validation fails for those reasons only;
        // the nominal sum itself is no longer among them.
        const go = validateFixture(fixture('go-native'));
        if (!go.ok)
            expect(go.diagnostics.map((d) => d.code)).not.toContain('boundary/unsupported-nominal');
    });

    it('does not refuse boundaries that carry only structural unions or records', () => {
        const boundary = validated(
            sourceFixture(
                `    at :: ([Found(String), Missing]) => [Found(String), Missing]
    fn at(m) { m }`,
            ),
        );
        expect(unionNodes(boundary)).toHaveLength(1);
        expect(nominalSums(boundary)).toHaveLength(0);
        expect(() => emitBoundary(boundary, defaultBoundaryTargets)).not.toThrow(/Nominal sum/);
    });
});

describe('nominal sums: validation', () => {
    it('maps a nominal sum to a union node in canonical case order with its nominal identity', () => {
        const boundary = validated(
            sourceFixture(`${MSG}
    at :: (Msg) => Msg
    fn at(m) { m }`),
        );
        const [node] = nominalSums(boundary);
        // Declared as Zed, Alpha, Mid: numbered by code point order of the case names.
        expect(node!.shape.cases).toEqual([
            { name: 'Alpha', discriminator: 1, payload: ['int'] },
            { name: 'Mid', discriminator: 2, payload: ['string', 'int'] },
            { name: 'Zed', discriminator: 3, payload: [] },
        ]);
        expect(node!.shape.nominalId).toContain('Msg');
        expect(node!.id.startsWith('k')).toBe(true);
        expect(node!.id).toContain('s13:nominal-union');
        const [operation] = boundary.operations;
        expect(operation!.wire.parameters).toEqual([node!.id]);
        expect(operation!.wire.result).toBe(node!.id);
        // Parameter and result share one node.
        expect(unionNodes(boundary)).toHaveLength(1);
    });

    it('accepts a nominal sum as a parameter, a result, a record field, a union payload and a list element', () => {
        const boundary = validated(
            sourceFixture(
                `    type Color = [Red, Green, Blue]
    type Shape = [Circle(Int), Square(Int, Int)]
    param :: (Color) => ()
    fn param(c) { () }
    result :: () => Color
    fn result() { Red }
    field :: ({color: Color, n: Int}) => {color: Color, n: Int}
    fn field(r) { r }
    payload :: ([Got(Shape), Nothing]) => [Got(Shape), Nothing]
    fn payload(u) { u }
    element :: (List(Shape)) => List(Shape)
    fn element(l) { l }
    vec :: (Vector(Color)) => ()
    fn vec(v) { () }`,
                ['param', 'result', 'field', 'payload', 'element', 'vec'],
            ),
        );
        const sums = nominalSums(boundary);
        expect(sums.map((node) => node.shape.cases.map((entry) => entry.name))).toEqual(
            expect.arrayContaining([
                ['Blue', 'Green', 'Red'],
                ['Circle', 'Square'],
            ]),
        );
        expect(sums).toHaveLength(2);
        const color = sums.find((node) => node.shape.cases[0]!.name === 'Blue')!;
        const shape = sums.find((node) => node.shape.cases[0]!.name === 'Circle')!;
        // An all-nullary sum is still a union on the wire.
        expect(color.shape.cases.every((entry) => entry.payload.length === 0)).toBe(true);
        const byName = new Map(boundary.operations.map((o) => [o.id.split('.').pop()!, o.wire]));
        expect(byName.get('param')!.parameters).toEqual([color.id]);
        expect(byName.get('result')!.result).toBe(color.id);
        const nodes = boundary.wireTypes.nodes;
        const field = nodes.get(byName.get('field')!.result)!.shape;
        expect(field).toMatchObject({ tag: 'record' });
        expect(
            (field as Extract<WireShape, { tag: 'record' }>).fields.map((entry) => [
                entry.name,
                entry.type,
            ]),
        ).toEqual([
            ['color', color.id],
            ['n', 'int'],
        ]);
        // The structural union holds the nominal sum as a payload.
        const holder = nodes.get(byName.get('payload')!.result) as UnionNode;
        expect(holder.shape.nominalId).toBeUndefined();
        expect(holder.shape.cases.find((entry) => entry.name === 'Got')!.payload).toEqual([
            shape.id,
        ]);
        expect(nodes.get(byName.get('element')!.result)!.shape).toEqual({
            tag: 'list',
            element: shape.id,
        });
        expect(nodes.get(byName.get('vec')!.parameters[0]!)!.shape).toEqual({
            tag: 'list',
            element: color.id,
        });
    });

    it('resolves nested nominal sums and nominal record payloads', () => {
        const boundary = validated(
            sourceFixture(`    type Point = {x: Int, y: Int}
    type Inner = [Leaf(Point), Empty]
    type Outer = [Wrap(Inner), Pair(Inner, Inner), Bare]
    at :: (Outer) => Outer
    fn at(o) { o }`),
        );
        const sums = nominalSums(boundary);
        expect(sums.map((node) => node.shape.cases.map((entry) => entry.name))).toEqual([
            ['Empty', 'Leaf'],
            ['Bare', 'Pair', 'Wrap'],
        ]);
        const [inner, outer] = sums;
        expect(outer!.shape.cases.map((entry) => entry.payload)).toEqual([
            [],
            [inner!.id, inner!.id],
            [inner!.id],
        ]);
        const point = boundary.wireTypes.nodes.get(inner!.shape.cases[1]!.payload[0]!)!;
        expect(point.shape).toMatchObject({ tag: 'record', nominalId: expect.any(String) });
        // Dependencies first: the contained nodes precede the nodes that contain them.
        const order = boundary.wireTypes.order;
        expect(order.indexOf(point.id)).toBeLessThan(order.indexOf(inner!.id));
        expect(order.indexOf(inner!.id)).toBeLessThan(order.indexOf(outer!.id));
    });

    it('accepts a generic sum with concrete arguments and keeps instantiations apart', () => {
        const boundary = validated(
            sourceFixture(
                `    type Tagged(m) = [Plain(String), Tagged(String, m), Many(List(m))]
    ints :: (Tagged(Int)) => Tagged(Int)
    fn ints(t) { t }
    strings :: (Tagged(String)) => Tagged(String)
    fn strings(t) { t }`,
                ['ints', 'strings'],
            ),
        );
        const sums = nominalSums(boundary);
        expect(sums).toHaveLength(2);
        const payloads = sums.map((node) => {
            const tagged = node.shape.cases.find((entry) => entry.name === 'Tagged')!;
            return tagged.payload;
        });
        expect(payloads).toContainEqual(['string', 'int']);
        expect(payloads).toContainEqual(['string', 'string']);
        // Same declaration, same nominal identity, different instantiation.
        expect(new Set(sums.map((node) => node.shape.nominalId)).size).toBe(1);
        expect(sums[0]!.id).not.toBe(sums[1]!.id);
    });

    it('reports payload problems at the case and position, and every independent one', () => {
        const diagnostics = rejection(
            sourceFixture(`    type Bad = [Fine(Int), Chars(Char), Maybe(String, Option(Int))]
    at :: (Bad) => ()
    fn at(b) { () }`),
        );
        expect(diagnostics.map((d) => [d.code, d.message])).toEqual([
            [
                'boundary/unsupported-type',
                'parameter 0.case "Chars".payload 0: Char is not in the version-1 transfer subset',
            ],
            [
                'boundary/unsupported-nominal',
                'parameter 0.case "Maybe".payload 1: Option is not transferable yet; it is handled separately from lists',
            ],
        ]);
    });

    it('reports payload problems from a sum reached through another type', () => {
        const diagnostics = rejection(
            sourceFixture(`    type Bad = [Chars(Char), Fine]
    at :: (List({bad: Bad})) => ()
    fn at(b) { () }`),
        );
        expect(diagnostics.map((d) => d.message)).toEqual([
            'parameter 0[element].field "bad".case "Chars".payload 0: Char is not in the version-1 transfer subset',
        ]);
    });

    it('accepts recursive sums since stage 2 (see recursive-types.test.ts)', () => {
        const direct = validated(
            sourceFixture(`    type Chain = [End, Link(Int, Chain)]
    at :: (Chain) => ()
    fn at(c) { () }`),
        );
        expect(nominalSums(direct)).toHaveLength(1);
        expect(direct.wireTypes.cyclic.size).toBe(1);
        const throughList = validated(
            sourceFixture(`    type Tree = [Leaf(Int), Branch(List(Tree))]
    at :: () => Tree
    fn at() { Leaf(1) }`),
        );
        expect(throughList.wireTypes.cyclic.size).toBe(2);
        // Without the flag nothing about sums changed.
        const gated = rejection(
            sourceFixture(
                `    type Chain = [End, Link(Int, Chain)]
    at :: (Chain) => ()
    fn at(c) { () }`,
                ['at'],
                false,
            ),
        );
        expect(gated.map((d) => d.code)).toEqual(['boundary/unsupported-nominal']);
    });

    it('leaves Option on its own diagnostic', () => {
        const diagnostics = rejection(
            sourceFixture(`    at :: (Option(Int)) => Option(Int)
    fn at(o) { o }`),
        );
        expect(diagnostics.map((d) => [d.code, d.message])).toEqual([
            [
                'boundary/unsupported-nominal',
                'parameter 0: Option is not transferable yet; it is handled separately from lists',
            ],
            [
                'boundary/unsupported-nominal',
                'result: Option is not transferable yet; it is handled separately from lists',
            ],
        ]);
    });

    it('leaves an unchanged transparent record a record', () => {
        const boundary = validated(
            sourceFixture(`    type Point = {x: Int, y: Int}
    at :: (Point) => Point
    fn at(p) { p }`),
        );
        expect(nominalSums(boundary)).toHaveLength(0);
        expect(unionNodes(boundary)).toHaveLength(0);
        expect(
            boundary.wireTypes.nodes.get(boundary.operations[0]!.wire.result)!.shape,
        ).toMatchObject({ tag: 'record', nominalId: expect.any(String) });
    });

    it('reports a nominal sum in a checked error payload like any other value', () => {
        const boundary = validated(
            sourceFixture(
                `    type Reason = [Busy, Denied(String)]
    alias HostError = [Failed(Reason), Other]
    at :: (Int) ={HostError}> Int
    fn at(n) { n }`,
            ),
        );
        const errors = boundary.operations[0]!.errors.cases;
        expect(errors.map((entry) => entry.name)).toEqual(['Failed', 'Other']);
        const reason = boundary.wireTypes.nodes.get(errors[0]!.payload[0]!)!;
        expect(reason.shape).toMatchObject({ tag: 'union', nominalId: expect.any(String) });
    });
});

describe('nominal sums: opaque, linear and resource nominals are unchanged', () => {
    const nominal = (name: string, extra: Record<string, unknown>) => ({
        name,
        parameters: 0,
        cases: ['One', 'Two'],
        ...extra,
    });
    const check = (type: SemanticType, nominals: unknown[], policy: Partial<BoundarySpec> = {}) => {
        const base = buildFixture({ operations: [] });
        base.program.nominalTypes = [
            ...(base.program.nominalTypes ?? []),
            ...(nominals as never[]),
        ];
        const operations: HostedOperationInput[] = [
            { id: 'op:a', ownerId: 'owner', signature: fnType([plain(type)], plain(type)) },
        ];
        base.program.hostedDeclarations = operations.map((operation) => ({
            definition: operation.id,
            quantified: [],
            type: operation.signature,
        }));
        const spec: BoundarySpec = {
            ...base.spec,
            allowNominalSums: true,
            operations,
            exports: [],
            bindings: {
                kind: 'parsed',
                file: {
                    schemaVersion: 1,
                    abiVersion: 1,
                    hosted: [{ operation: 'op:a', symbol: 'host_0' }],
                    exports: [],
                },
            },
            ...policy,
        };
        const result = validateBoundary(base.program, spec);
        expect(result.ok).toBe(false);
        return result.ok ? [] : [...new Set(result.diagnostics.map((d) => d.code))];
    };

    it('rejects an opaque multi-case nominal as opaque, not as a sum', () => {
        expect(check(con('Secret'), [nominal('Secret', { opaque: true })])).toContain(
            'boundary/opaque-transfer',
        );
    });

    it('rejects a linear multi-case nominal as linear', () => {
        expect(check(con('Once'), [nominal('Once', { linear: true })])).toContain(
            'boundary/resource',
        );
    });

    it('keeps resource placement and authorization ahead of sum resolution', () => {
        const handle = nominal('Handle', { resource: true });
        // Not top level of a hosted operation's signature position as a field: placement.
        const base = check({ tag: 'record', fields: [{ name: 'h', type: con('Handle') }] }, [
            handle,
        ]);
        expect(base).toEqual(['boundary/resource-placement']);
        expect(check(con('Handle'), [handle])).toContain('boundary/resource-unauthorized');
    });

    it('reports a constructor-less multi-case nominal precisely', () => {
        // No `constructor/Ghost/<case>` imports exist for this hand-built nominal.
        const codes = check(con('Ghost'), [nominal('Ghost', {})]);
        expect(codes).toEqual(['boundary/unsupported-nominal']);
    });

    it('reports a caseless nominal as an empty union', () => {
        expect(check(con('Void'), [nominal('Void', { cases: [] })])).toContain(
            'boundary/empty-union',
        );
    });
});

describe('nominal sums: wire identity and fingerprints', () => {
    const sum = (typeName: string, cases: string) =>
        `    type ${typeName} = [${cases}]
    at :: (${typeName}) => ${typeName}
    fn at(v) { v }`;
    const fingerprint = (body: string) => validated(sourceFixture(body)).abiFingerprint;
    const one = (body: string) => nominalSums(validated(sourceFixture(body)))[0]!;

    it('is stable across identical programs and independent of case source order', () => {
        expect(fingerprint(sum('Msg', 'A(Int), B'))).toBe(fingerprint(sum('Msg', 'A(Int), B')));
        expect(fingerprint(sum('Msg', 'A(Int), B'))).toBe(fingerprint(sum('Msg', 'B, A(Int)')));
        expect(one(sum('Msg', 'A(Int), B')).id).toBe(one(sum('Msg', 'B, A(Int)')).id);
    });

    it('changes with a case name, a payload, and the nominal name', () => {
        const base = fingerprint(sum('Msg', 'A(Int), B'));
        expect(fingerprint(sum('Msg', 'A(Int), C'))).not.toBe(base);
        expect(fingerprint(sum('Msg', 'A(String), B'))).not.toBe(base);
        expect(fingerprint(sum('Other', 'A(Int), B'))).not.toBe(base);
        expect(one(sum('Other', 'A(Int), B')).shape.nominalId).not.toBe(
            one(sum('Msg', 'A(Int), B')).shape.nominalId,
        );
    });

    it('differs from the structural union with the same cases, which keeps its old identity', () => {
        const nominal = validated(sourceFixture(sum('Msg', 'A(Int), B')));
        const structural = validated(
            sourceFixture(`    at :: ([A(Int), B]) => [A(Int), B]
    fn at(v) { v }`),
        );
        const [n] = unionNodes(nominal);
        const [s] = unionNodes(structural);
        expect(n!.shape.cases).toEqual(s!.shape.cases);
        expect(n!.id).not.toBe(s!.id);
        expect(nominal.abiFingerprint).not.toBe(structural.abiFingerprint);
        // The structural id is the encoder's key for these cases.
        expect(s!.id).toBe(
            key(
                'union',
                child(
                    key(
                        'cases',
                        child(key('case', 'A', 1, child(key('payload', 'int')))),
                        child(key('case', 'B', 2, child(key('payload')))),
                    ),
                ),
            ),
        );
        expect(s!.shape.nominalId).toBeUndefined();
    });

    it('keeps a nominal and a structural union of the same cases apart in one boundary', () => {
        const boundary = validated(
            sourceFixture(
                `    type Msg = [A(Int), B]
    nominal :: (Msg) => ()
    fn nominal(v) { () }
    structural :: ([A(Int), B]) => ()
    fn structural(v) { () }`,
                ['nominal', 'structural'],
            ),
        );
        const nodes = unionNodes(boundary);
        expect(nodes).toHaveLength(2);
        expect(nodes.filter((node) => node.shape.nominalId !== undefined)).toHaveLength(1);
        const [first, second] = boundary.operations.map((o) => o.wire.parameters[0]);
        expect(first).not.toBe(second);
    });

    it('leaves a program without nominal sums byte-identical whether or not the flag is on', () => {
        const body = `    type Point = {x: Int}
    at :: (Point, [Found(String), Missing], List(Int)) => Point
    fn at(p, u, l) { p }`;
        const on = validated(sourceFixture(body, ['at'], true));
        const off = validated(sourceFixture(body, ['at'], false));
        expect(on.abiFingerprint).toBe(off.abiFingerprint);
        expect([...on.wireTypes.nodes.keys()]).toEqual([...off.wireTypes.nodes.keys()]);
    });
});
