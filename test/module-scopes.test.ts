import { expect, it } from 'bun:test';
import { analyzeProgram, checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { CompileError } from './backend/checked-source.ts';
const stack = `type Stack(a) := List(a)
impl Stack {
 const empty = Stack.([])
 fn push(stack, item) { let Stack.(items) = stack
 Stack.([item, ...items]) }
 fn of(items) { fill(empty, items) }
 type Box := { value: Int }
 type Count = Int
}
fn fill(stack, items) { match items { [] -> stack
 [item, ...rest] -> fill(Stack.push(stack, item), rest) } }`;
// The Stack module has a constant, which only dual mode has.
function check(text: string, files: Record<string, string> = {}, mode: 'pure' | 'dual' = 'dual') {
    return checkProgram(
        { id: '/app/main.lm', path: '/app/main.lm', text },
        {
            host: new MemoryModuleHost({ '/app/Stack.lm': stack, ...files }),
            mode,
        },
    );
}
function refusal(text: string, expected: string, files: Record<string, string> = {}) {
    try {
        check(text, files);
        throw Error('accepted');
    } catch (e) {
        expect(e).toBeInstanceOf(CompileError);
        expect((e as CompileError).diagnostics.map((d) => d.code)).toContain(expected);
        return e as CompileError;
    }
}
it('links qualified and aliased generic members and private recursive helpers', () => {
    const p = check('import Stack as S\n{ let f = S.push\n f(S.of([1, 2]), 3) }');
    expect(p.units.some((u) => u.definition?.includes('fill'))).toBe(true);
    expect(p.imports.some((i) => i.definition.includes('native/S.'))).toBe(false);
});
it('imports constants, including references in other constants', () => {
    check('import Stack as S exposing [empty, push]\nconst another = S.empty\npush(another, 1)');
});
it('refuses a constant of an imported module in pure mode, at its declaration', () => {
    try {
        check('import Stack as S\nS.of([1])', {}, 'pure');
        throw Error('accepted');
    } catch (e) {
        expect(e).toBeInstanceOf(CompileError);
        const [found, ...more] = (e as CompileError).diagnostics;
        expect(more).toEqual([]);
        expect(found!.code).toBe('pure-constant');
        expect(found!.message).toContain('`Stack.empty`');
        // The span is in the module that declares the constant, not in the program that imports it.
        expect(found!.primary!.sourceId).toBe('/app/Stack.lm');
        const { start, end } = found!.primary!.span;
        expect(stack.slice(start, end)).toBe('const empty = Stack.([])');
    }
});
it('resolves exposed nested types, aliases, constructors, annotations and patterns', () => {
    check(
        'import Stack as S exposing [Box, Count]\nf :: (Box) => Count\nfn f(x) { let Box.{ value } = x\n value }\nf(S.Box.{ value: 2 })',
    );
});
it('allows lexical shadowing of imported values and protects invented builtin calls', () => {
    check('import Stack exposing [push]\nfn f(push) { push(1) }\nf(fn (mut x) !x)');
});
it('keeps private members and transitive names inaccessible', () => {
    refusal('import Stack\nStack.fill(1, [])', 'unknown-member');
    refusal('import Stack\nfill(1, [])', 'unbound-name');
    refusal('import Wrap\nStack.empty', 'unknown-member', {
        '/app/Wrap.lm': 'import Stack\ntype Wrap := Int',
    });
});
it('rejects foreign impls, unknown exposures and duplicate or colliding imports', () => {
    refusal('import Stack as S\nimpl S { fn f() { 1 } }', 'impl-without-type');
    refusal('import Stack exposing [fill]', 'unknown-exposure');
    refusal('import Stack as S\nconst f = S.nope', 'unknown-member');
    refusal('import Stack\nimport Stack', 'import-conflict');
    refusal('import Stack exposing [push]\nfn push() { 1 }', 'import-conflict');
    refusal('import Stack as Int', 'import-conflict');
});
it('preserves one canonical type through aliases and diamonds', () => {
    check('import Stack as A\nimport Stack as B\nB.push(A.empty, 1)');
    const files = {
        '/app/Left.lm':
            'import Stack\ntype Left := Int\nimpl Left { fn make() { Stack.push(Stack.empty, 1) } }',
        '/app/Right.lm':
            'import Stack\ntype Right := Int\nimpl Right { fn take(s) { Stack.push(s, 2) } }',
    };
    check('import Left\nimport Right\nRight.take(Left.make())', files);
});
it('keeps duplicate basenames and private names distinct', () => {
    const files = Object.fromEntries(
        ['a', 'b'].map((d) => [
            `/app/${d}/Box.lm`,
            'type Box := Int\ntype Helper := Int\nfn fill(x) { x }\nimpl Box { fn make(x) { Box.(fill(x)) }\n fn take(x: Box) { x } }',
        ]),
    );
    check('import a/Box as A\nimport b/Box as B\n(A.make(1), B.make(2))', files);
    refusal('import a/Box as A\nimport b/Box as B\nA.take(B.make(1))', 'type-mismatch', files);
});
it('reports independent dependency failures and suppresses importer cascades', () => {
    const e = refusal('import Bad\nimport Worse\nBad.make()', 'unbound-name', {
        '/app/Bad.lm': 'type Bad := Int\nimpl Bad { fn make() { absent } }',
        '/app/Worse.lm': 'type Worse := Int\nfn broken() { missing }',
    });
    expect(e.diagnostics).toHaveLength(2);
    expect(e.render()).toContain('Bad.lm');
    expect(e.render()).toContain('Worse.lm');
});

it('executes a public call through its private recursive implementation', () => {
    const p = check(
        'import Stack as S\nmatch S.of([1, 2, 3]) { S.(items) -> match items { [x, ..._] -> x; [] -> 0 } }',
    );
    expect(executeTypedProgram(p)).toBe(3);
});
it('resolves qualified and exposed lens callees in both modes', () => {
    for (const mode of ['pure', 'dual'] as const) {
        const p = check(
            `import Cell as C exposing [first]
 { let ${mode === 'dual' ? 'mut ' : ''}pair = (1, 2)
 C.first(~pair) := 4
 first(~pair) := 7
 let (a, _) = pair
 a }`,
            {
                '/app/Cell.lm': `type Cell := Int\nimpl Cell { fn first(${mode === 'dual' ? 'mut ' : ''}~(a, b)) ~a }`,
            },
            mode,
        );
        expect(executeTypedProgram(p)).toBe(7);
    }
});
it('resolves nested type member scopes and imported union patterns', () => {
    const p = check(
        `import Tree as T exposing [Node]
 fn read(n: Node) { match n { T.Node.Leaf(x) -> x; Node.Empty -> 0 } }
 read(T.Node.make(9))`,
        {
            '/app/Tree.lm': `type Tree := Int
 impl Tree {
 type Node := [Leaf(Int), Empty]
 impl Node { fn make(x) { Node.Leaf(x) } }
 }`,
        },
    );
    expect(executeTypedProgram(p)).toBe(9);
});
it('keeps imported aliases bound to their defining scope', () => {
    check('import Counts exposing [Count]\ntype Number = String\nfn f(x: Count) { x + 1 }\nf(2)', {
        '/app/Counts.lm':
            'type Counts := Int\ntype Number = Int\nimpl Counts { type Count = Number }',
    });
});
it('applies file member shadowing and rejects foreign aliases', () => {
    refusal(
        'import Stack exposing [push]\ntype Local := Int\nimpl Local { fn push(x) { x } }',
        'member-shadows',
    );
    refusal('import Stack as S\ntype A = S(Int)\nimpl A { fn f() { 1 } }', 'impl-without-type');
    refusal('import Stack exposing [push, push]', 'import-conflict');
});
it('keeps diagnostics readable and suggestions public', () => {
    const e = refusal('import Stack as S\nS.fil(1, [])', 'unknown-member');
    expect(e.render()).not.toContain('@%2F');
    expect(e.render()).not.toContain('Did you mean S.fill');
});

it('shares an imported constant between its reads at runtime', () => {
    const p = check(
        'import Stack as S exposing [empty]\nconst a = empty\n(S.push(a, 1), S.push(a, 2))',
    );
    // Neither push changes the constant the other reads.
    expect(executeTypedProgram(p)).toEqual([
        { kind: 'variant', name: 'Stack', items: [[1]] },
        { kind: 'variant', name: 'Stack', items: [[2]] },
    ]);
});
it('computes a constant from an imported one, or a function of the module', () => {
    const p = check(
        `import Stack as S exposing [empty]
import Sizes
const pushed = S.push(S.push(empty, 1), 2)
const doubled = Sizes.double(Sizes.base) + Sizes.limit
match pushed { S.(items) -> match items { [x, ..._] -> (x, doubled); [] -> (0, doubled) } }`,
        {
            '/app/Sizes.lm':
                'type Sizes := Int\nimpl Sizes { const base = 20 + 1\n const limit = double(base) - 40\n fn double(n) { n * 2 } }',
        },
    );
    expect(executeTypedProgram(p)).toEqual([2, 44]);
});
it('deduplicates implementation units across canonical alias routes', () => {
    const host = new MemoryModuleHost(
        { '/app/Stack.lm': stack },
        { '/app/alternate/Stack.lm': '/app/Stack.lm' },
    );
    const checked = analyzeProgram(
        {
            id: '/app/main.lm',
            path: '/app/main.lm',
            text: 'import Stack as A\nimport alternate/Stack as B\nB.push(A.empty, 1)',
        },
        { host, mode: 'dual' },
    );
    expect(checked.graph.order).toHaveLength(2);
    expect(new Set(checked.elaborations.map((e) => e.id)).size).toBe(checked.elaborations.length);
});
it('retains root host export lookup and dependency import-chain marks', () => {
    const checked = analyzeProgram(
        {
            id: '/app/main.lm',
            path: '/app/main.lm',
            text: 'import Stack\nfn privateRoot() { Stack.of([1]) }',
        },
        { host: new MemoryModuleHost({ '/app/Stack.lm': stack }), mode: 'dual' },
    );
    expect(checked.rootBindings.values.has('privateRoot')).toBe(true);
    const e = refusal('import Bad', 'unbound-name', {
        '/app/Bad.lm': 'type Bad := Int\nfn broken() { missing }',
    });
    expect(e.diagnostics[0]!.related.some((mark) => mark.sourceId === '/app/main.lm')).toBe(true);
});
it('keeps parser-created copy references protected inside imported implementations', () => {
    for (const mode of ['pure', 'dual'] as const) {
        const p = check(
            'import Copy as C\nC.copies([:3:])',
            {
                '/app/Copy.lm': `type Copy := Int
 impl Copy {
 fn dup(n) { n + 1000 }
 fn copies(${mode === 'dual' ? 'mut ' : ''}v) { let w = !v
 (w, v) }
 }`,
            },
            mode,
        );
        expect(executeTypedProgram(p)).toEqual([[3], [3]]);
    }
});
it('allows moved builtin spellings and retains other builtin collision rules', () => {
    expect(
        executeTypedProgram(
            check('import Ops exposing [size]\nsize(4)', {
                '/app/Ops.lm': 'type Ops := Int\nimpl Ops { fn size(x) { x } }',
            }),
        ),
    ).toBe(4);
    refusal('fn fst(x) { x }', 'duplicate-definition');
    refusal('type Int := Bool', 'duplicate-type');
    expect(executeTypedProgram(check('fn size(x) { x }\nsize(5)'))).toBe(5);
});
