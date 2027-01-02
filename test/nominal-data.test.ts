import { expect, it } from 'bun:test';
import { typedProgram } from './backend/typed-program.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { cTestTarget } from './backend/test-target.ts';
import { verifyConcreteProgram } from '../src/concrete-ir/verify-concrete.ts';
import { emitC } from '../src/backends/c/emit.ts';
import { emitGo } from '../src/backends/go/emit.ts';
import {
    deriveNominalLayoutDefinitions,
    layoutSchemaKey,
} from '../src/concrete-ir/layout-definitions.ts';
import { irCon } from '../src/typed-ir/typed-ir.ts';

const target = cTestTarget('test');
const tree = 'type Tree(a) = [Leaf, Node(Tree(a), a, Tree(a))]\n';
const compile = (source: string) => {
    const p = typedProgram(source);
    return compileConcreteProgram(p, target, [{ unit: p.units.at(-1)!.id, arguments: [] }]);
};

it('derives complete ordered union schemas from constructor imports', () => {
    const p = typedProgram(`${tree}Leaf`);
    const defs = deriveNominalLayoutDefinitions(p.imports);
    const summary = defs.map((d) => [
        d.name,
        d.parameters,
        d.fields.map((f) => [f.name, !!f.indirect]),
    ]);
    expect(summary).toEqual([
        [
            'List',
            ['p0'],
            [
                ['nil', false],
                ['cons', true],
            ],
        ],
        [
            'Option',
            ['p0'],
            [
                ['Some', false],
                ['None', false],
            ],
        ],
        // The prelude's Result, which every program imports.
        [
            'Result',
            ['p0', 'p1'],
            [
                ['Ok', false],
                ['Err', false],
            ],
        ],
        // And its Range, which wraps a record.
        ['Range', [], [['Range', false]]],
        [
            'Tree',
            ['p0'],
            [
                ['Leaf', false],
                ['Node', true],
            ],
        ],
        // The builtin vector element buffer is always available.
        ['Vector', ['p0'], [['elements', true]]],
        // So are the other builtin containers.
        [
            'Map',
            ['p0', 'p1'],
            [
                ['key', true],
                ['value', true],
            ],
        ],
        ['Set', ['p0'], [['key', true]]],
        ['StringBuilder', [], []],
    ]);
    // Multi-argument payloads are tuples; single payloads are the argument itself.
    const node = defs[4]!.fields[1]!.type;
    expect(node.tag === 'tuple' && node.items.length).toBe(3);
    expect(defs[1]!.fields[0]!.type).toEqual({ tag: 'variable', id: 'p0', rigid: false });
});

it('keys layouts only on the schemas they reach', () => {
    const defs = deriveNominalLayoutDefinitions(typedProgram(`${tree}Leaf`).imports);
    expect(layoutSchemaKey(defs, irCon('Float'))).toBe('');
    const list = layoutSchemaKey(defs, irCon('List', irCon('Float')));
    expect(list).toContain('List');
    expect(list).not.toContain('Tree');
    // Scalar layouts are identical with or without unrelated unions.
    const plain = compile('1').layouts.map((l) => l.id);
    const withUnion = compile(`${tree}{let mut t = Leaf\n 1}`).layouts.map((l) => l.id);
    expect(withUnion).toEqual(expect.arrayContaining(plain));
});

it('lowers boxed recursive variants to tagged C with owned drops and deep copies', () => {
    const concrete = compile('{let mut l = [1, 2]\n (dup(~l), l)}');
    verifyConcreteProgram(JSON.parse(JSON.stringify(concrete)));
    const c = emitC(concrete);
    expect(c).toMatch(
        /struct List_Int \{ uint32_t tag; union \{ Unit v0; Tuple_Int_List_Int \*v1; \} as; \};/,
    );
    expect(c).toMatch(/List_Int dup_List_Int\(List_Int value\);/);
    expect(c).toMatch(/drop_List_Int\(result0\.item1\);/);
    expect(c).toContain('release_context(value.as.v1);');
    const go = emitGo(concrete);
    expect(go).toMatch(/tag uint32\n\tv0 Unit\n\tv1 \*Tuple_Int_List_Int/);
});

it('reconstructs borrowed constructor patterns without a pattern-specific runtime', () => {
    const concrete = compile(
        `${tree}{let mut t = Node(Leaf, 1, Leaf)\n match ~t {Leaf -> (); Node(l, x, r) -> {x := 9\n ()}}\n t}`,
    );
    verifyConcreteProgram(JSON.parse(JSON.stringify(concrete)));
    expect(emitC(concrete)).toMatch(/\.tag == \w+_Node\b/);
});

it('keeps the shared mode of a record wrapped in a nominal type', () => {
    const concrete = compile(
        `type J = [T(String), O(List(J.Member))]
impl J { type Member = {key: String, value: J} }
fn object(tag: String): J { J.O([{key: "tag", value: J.T(tag)}]) }
{ object("a")
  () }`,
    );
    verifyConcreteProgram(JSON.parse(JSON.stringify(concrete)));
    expect(() => emitC(concrete)).not.toThrow();
    expect(() => emitGo(concrete)).not.toThrow();
});
