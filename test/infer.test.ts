import { prepareFile } from '../src/frontend/dependencies.ts';
import { isTypeDecl } from '../src/frontend/ast.ts';
import { describe, expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { FlatItem, Linear } from '../src/frontend/ast.ts';
import { Checker } from '../src/frontend/check.ts';
import { checkSource, checkSourceWithItems, CompileError } from './backend/checked-source.ts';
import {
    Solver,
    TypeDiagnostic,
    con,
    tuple,
    fn,
    plain,
    printType,
    printScheme,
} from '../src/frontend/types.ts';
import { typedProgram } from './backend/typed-program.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';

function parse(source: string): FlatItem[] {
    return readLines(source).nodes.map((node) => {
        const parsed = grammar.parse<FlatItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        return parsed.value;
    });
}
function expression(source: string): Linear {
    const [n] = parse(source);
    if (n.type === 'decl') throw new Error('Expected expression');
    if (isTypeDecl(n)) {
        throw new Error('not supported yet');
    }
    return prepareFile([n]).items[0]!.item as Linear;
}
function type(source: string, checker = new Checker()): string {
    return printType(checker.check(expression(source)).type);
}
function rejects(source: string, code: string, checker = new Checker()) {
    try {
        checker.check(expression(source));
        throw new Error('Expected inference error');
    } catch (e) {
        expect(e).toBeInstanceOf(TypeDiagnostic);
        expect((e as TypeDiagnostic).code).toBe(code);
    }
}

describe('unification', () => {
    it('composes substitutions, handles self-unification, and rejects infinite types', () => {
        const s = new Solver(),
            a = s.fresh(),
            b = s.fresh();
        s.unify(a, a, 0);
        s.unify(a, tuple(b), 0);
        s.unify(b, con('Bool'), 0);
        expect(printType(s.resolve(a))).toBe('(Bool)');
        const c = s.fresh();
        expect(() => s.unify(c, fn([plain(c)], plain(c)), 9)).toThrow(TypeDiagnostic);
    });
    it('quantifies every free variable of the type, and freshens each instance', () => {
        const s = new Solver(),
            a = s.fresh(),
            b = s.fresh();
        const scheme = s.generalize(tuple(a, b));
        expect(scheme.quantified).toHaveLength(2);
        const one = s.instantiate(scheme),
            two = s.instantiate(scheme);
        s.unify(one, tuple(con('Float'), con('Bool')), 0);
        s.unify(two, tuple(con('String'), con('Bool')), 0);
        expect(s.resolve(a).tag).toBe('meta');
        expect(s.resolve(b).tag).toBe('meta');
    });
});

describe('AST inference', () => {
    it('infers literals, tuples, strings, operators and homogeneous lists', () => {
        expect(type('(1, true, "yes")')).toBe('(Int, Bool, String)');
        expect(type('[1, 2 + 3]')).toBe('List(Int)');
        expect(type('[]')).toBe('List(a)');
        rejects('[1, true]', 'type-mismatch');
        rejects('1 + true', 'type-mismatch');
        // A capitalized constructor needs no declaration.
        expect(type('Missing(1)')).toBe('[Missing(Int), ...a]');
        rejects('Float.round(1, 2)', 'arity-mismatch');
    });
    it('keeps first-class functions affine while top-level schemes remain reusable', () => {
        rejects(
            `{
            let mut id = fn (mut x) x
            (id(1), id(true))
        }`,
            'use-after-move',
        );
        rejects('fn (mut f) (f(1), f(true))', 'use-after-move');
        const checker = new Checker();
        checker.define(expression('fn id(mut x) x') as Linear & { type: 'fn' });
        expect(type('(id(1), id(true))', checker)).toBe('(Int, Bool)');
        rejects(
            `{
            let mut id = id
            (id(1), id(true))
        }`,
            'use-after-move',
            checker,
        );
    });
    it('moves closure captures at definition time and allows unused local values', () => {
        expect(
            type(`{
            let mut x = 1
            let mut unused = true
            let mut f = fn (()) x
            f(())
        }`),
        ).toBe('Int');
        rejects(
            `{
            let mut x = 1
            let mut f = fn (()) x
            x
        }`,
            'use-after-move',
        );
        rejects(
            `{
            let mut x = 1
            let mut f = fn (()) {x := 2}
            f(())
        }`,
            'borrowed-capture',
        );
        rejects(
            `{
            let mut x = (1, 2)
            let mut f = fn (()) {fst(~x) := true}
            f(())
        }`,
            'borrowed-capture',
        );
        rejects(
            `{
            let mut x = 1
            let mut f = fn (()) dup(~x)
            f(())
        }`,
            'borrowed-capture',
        );
    });
    it('allows replacing a local function but keeps its use affine', () => {
        expect(
            type(`{
            let mut id = fn (mut x) x
            id := fn (mut x) {x + 1}
            id(2)
        }`),
        ).toBe('Int');
    });
    it('requires moved lens contents to be restored before scope exit', () => {
        rejects(
            `{
            let mut x = 1
            let y = ~x
            let mut f = fn (()) y
            f
        }`,
            'unrestored-lens',
        );
        expect(
            type(`{
            let mut x = 1
            let y = ~x
            let mut f = fn (()) y
            y := 2
            f(())
        }`),
        ).toBe('Int');
        rejects('fn (mut ~x) x', 'unrestored-lens');
        expect(type('fn (mut ~x) {let mut old = x\n x := true\n old}')).toBe(
            '(mut a/Bool) => mut a',
        );
    });
    it('tracks independent tuple components and nested exclusive borrows', () => {
        expect(
            type(`{
            let mut x = (1, 2)
            {
                let (a, b) = ~x
                let mut old = a
                b := true
                a := old
            }
            x
        }`),
        ).toBe('(Int, Bool)');
        rejects(
            `{
            let mut x = 1
            let y = ~x
            let z = ~y
            y := 2
        }`,
            'use-while-borrowed',
        );
        expect(
            type(`{
            let mut x = 1
            {
                let y = ~x
                {
                    let z = ~y
                    z := true
                }
                y := "restored"
            }
            x
        }`),
        ).toBe('String');
        rejects(
            `{
            let mut x = (1, 2)
            let (a, b) = ~x
            a
        }`,
            'unrestored-lens',
        );
    });
    it('joins affine availability conservatively across branches', () => {
        rejects(
            `{
            let mut x = 1
            match true {true -> {x\n ()}; false -> ()}
            x
        }`,
            'use-after-move',
        );
        expect(
            type(`{
            let mut x = 1
            match true {true -> x; false -> x}
        }`),
        ).toBe('Int');
        rejects(
            `{
            let mut x = 1
            let y = ~x
            match true {true -> {y\n ()}; false -> ()}
        }`,
            'unrestored-lens',
        );
        expect(
            type(`{
            let mut x = 1
            {
                let y = ~x
                match true {true -> {y\n ()}; false -> ()}
                y := true
            }
            x
        }`),
        ).toBe('Bool');
    });
    it('rejects invalid patterns and infinite types', () => {
        rejects('fn (mut x, mut x) x', 'duplicate-pattern');
        rejects('fn (mut x) x(x)', 'use-after-move');
        rejects(
            `{
            let mut (x, y) = 1
            x
        }`,
            'type-mismatch',
        );
    });
    it('tracks swap results and subsequent storage types', () => {
        expect(
            type(`{
            let mut x = 1
            let mut old = x := true
            (old, x)
        }`),
        ).toBe('(Int, Bool)');
        expect(
            type(`{
            let mut x = 1
            x := x := true
        }`),
        ).toBe('Bool');
    });
    it('prevents owner access until all persistent aliases leave scope', () => {
        rejects(
            `{
            let mut x = (1, 2)
            let (a, b) = ~x
            a := true
            (x, b)
        }`,
            'use-while-borrowed',
        );
        rejects(
            `{
            let mut x = 1
            let y = ~x
            y := true
            x
        }`,
            'use-while-borrowed',
        );
        expect(
            type(`{
            let mut x = (1, 2)
            {
                let (a, b) = ~x
                a := true
            }
            x
        }`),
        ).toBe('(Bool, Int)');
    });
    it('rejects overlapping tuple lenses', () => {
        rejects(
            `{
            let mut x = 1
            (x, x) := (true, false)
        }`,
            'alias-conflict',
        );
    });
    it('resolves shadowed aliases without changing the outer owner', () => {
        expect(
            type(`{
            let mut x = 1
            {
                let mut x = true
                x := "new"
            }
            x
        }`),
        ).toBe('Int');
    });
    it('infers flow endpoints for swaps and returned tuple lenses', () => {
        expect(type('fn (mut ~x) {x := ()}')).toBe('(mut a/()) => mut a');
        expect(type('fn (mut ~(x, y)) ~x')).toBe('(mut (a, b)/(c, b)) => mut a/c');
        expect(type('fn (mut f, mut ~x) {x := f(x)}')).toBe(
            '(mut (mut a) ={b, []}> mut c, mut a/c) ={b}> mut ()',
        );
        expect(type('fn (mut ~x, mut y) y')).toBe('(mut ~a, mut b) => mut b');
        expect(type('fn (mut ~x, mut ~y) ()')).toBe('(mut ~a, mut ~b) => mut ()');
        rejects('Float.round(~x)', 'unbound-name');
    });
    it('instantiates higher-order flow functions and updates their arguments', () => {
        const checker = new Checker();
        checker.define(expression('fn take(mut ~x) {x := ()}') as Linear & { type: 'fn' });
        expect(
            type(
                `{
            let mut x = 1
            (take(~x), x)
        }`,
                checker,
            ),
        ).toBe('(Int, ())');
        expect(
            type(`{
            let mut x = (1, 2)
            fst(~x) := true
            x
        }`),
        ).toBe('(Bool, Int)');
        rejects('take(1)', 'mode-mismatch', checker);
        rejects('fn (mut x) ~x', 'escaping-lens');
    });
    it('unifies branch results and outer states, preserving aliases', () => {
        expect(
            type(`{
            let mut x = 1
            match true { true -> x := true; false -> x := false }
            x
        }`),
        ).toBe('Bool');
        rejects('match true { true -> 1; false -> false }', 'type-mismatch');
        rejects(
            `{
            let mut x = 1
            match true { true -> {x := true\n ()}; false -> () }
            x
        }`,
            'branch-state',
        );
    });
});

describe('checked compilation', () => {
    it('publishes the constraints of the chosen checked handle', () => {
        const checker = new Checker(undefined, 'test');
        const drops = checker.check(expression('fn f(mut x) { () }'));
        checker.check(expression('fn f(mut x) { x }'));
        checker.publish(drops);
        expect(printScheme(checker.definitions.get('f')!)).toBe(
            '(mut a) ={![]}> mut () where Droppable(a)',
        );
        const decl = parse('type linear Fd := Float')[0]!;
        if (decl.type !== 'nominal') throw Error('Expected a type');
        checker.addType(decl);
        rejects('f(Fd.(1))', 'linear-unconsumed', checker);
    });
    it('exports the declared contract when it is narrower than the implementation', () => {
        const checker = new Checker();
        const [decl, ast] = parse('id :: (mut Float) => mut Float\nfn id(mut x) x');
        checker.define(
            ast as Linear & { type: 'fn' },
            decl as import('../src/frontend/ast.ts').Decl,
        );
        expect(type('id(1)', checker)).toBe('Float');
        rejects('id(true)', 'type-mismatch', checker);
    });
    it('keeps lens setup ahead of ordinary argument evaluation', () => {
        const checker = new Checker();
        checker.define(expression('fn update(mut n, mut ~x) {x := n}') as Linear & { type: 'fn' });
        expect(
            type(
                `{
            let mut x = 1
            update(x := true, ~x)
        }`,
                checker,
            ),
        ).toBe('Bool');
        rejects(
            `{
            let mut x = (1, 2)
            fst(~x) := { x := true\n 1 }
        }`,
            'alias-conflict',
        );
    });
    it('rejects value/lens result mismatches and invalidated tuple aliases', () => {
        rejects('fn (mut ~x) fst(~x)', 'mode-mismatch');
        rejects(
            `{
            let mut x = (1, 2)
            let (a, b) = ~x
            x := true
            a
        }`,
            'use-while-borrowed',
        );
    });
    it('does not permit replacing globally resolved definitions', () => {
        const checker = new Checker();
        checker.define(expression('fn id(mut x) x') as Linear & { type: 'fn' });
        rejects('fn id(mut x) true', 'duplicate-definition', checker);
    });
    it('checks generic signatures rigidly and accepts valid flow signatures', () => {
        const checked = (source: string) => checkSource(source).units;
        expect(checked('id :: (mut a) => mut a\nfn id(mut x) x')).toHaveLength(1);
        expect(() => checked('bad :: (mut a) => mut a\nfn bad(mut x) {x + 1}')).toThrow(
            CompileError,
        );
        expect(checked('take :: (mut a/()) => mut a\nfn take(mut ~x) {x := ()}')).toHaveLength(1);
        expect(checked('inc :: (mut ~Float) => mut ()\nfn inc(mut ~x) {x := x + 1}')).toHaveLength(
            1,
        );
    });
    it('diagnoses mismatched and orphan declarations without publishing failures', () => {
        expect(() => checkSource('other :: (mut a) => mut a\nfn id(mut x) x')).toThrow(
            CompileError,
        );
        // Production accepts a signature with no definition after it, so this one case reads the
        // orphan check that the deleted file path applied. It is found by preparing the file.
        expect(prepareFile(parse('other :: Float')).orphan).toBeDefined();
        const checker = new Checker();
        expect(() =>
            checker.define(expression('fn bad(mut x) x(x)') as Linear & { type: 'fn' }),
        ).toThrow(TypeDiagnostic);
        expect(checker.definitions.has('bad')).toBe(false);
    });
    it('accepts monomorphic recursion but rejects polymorphic recursion', () => {
        const checker = new Checker();
        expect(() =>
            checker.define(expression('fn loop(mut x) loop(x)') as Linear & { type: 'fn' }),
        ).not.toThrow();
        rejects('fn loop(mut x) loop([x])', 'infinite-type');
    });
    it('executes checked type-changing tuple aliases and computed lenses', () => {
        const checked = (source: string, expected: unknown) =>
            expect(executeTypedProgram(typedProgram(source)) as unknown).toEqual(expected);
        checked(
            `{
    let mut x = (1, 2)
    {
        let (a, b) = ~x
        a := true
    }
    x
}`,
            [true, 2],
        );
        checked(
            `{
    let mut x = (1, 2)
    fst(~x) := true
    x
}`,
            [true, 2],
        );
    });
    it('moves closure captures by value, retaining the alias storage for restoration', () => {
        const checked = (source: string, expected: unknown) =>
            expect(executeTypedProgram(typedProgram(source)) as unknown).toEqual(expected);
        checked(
            `{
    let mut x = 1
    let mut f = {
        let y = ~x
        let mut f = fn (()) y
        y := 2
        f
    }
    (f(()), x)
}`,
            [1, 2],
        );
        checked(
            `{
    let mut x = 1
    let mut f = fn (()) x
    f(())
}`,
            1,
        );
    });
    it('captures first-class callees used inside lens expressions by value', () => {
        const source = `{
    let mut g = {
        let mut f = fn (mut ~x) ~x
        fn (mut ~y) ~f(~y)
    }
    let mut x = 1
    g(~x) := true
    x
}`;
        expect(executeTypedProgram(typedProgram(source))).toBe(true);
    });
});

describe('type declarations', () => {
    /** The type the file publishes for `name`, as its item summary writes it. */
    const definition = (source: string, name: string) =>
        checkSourceWithItems(source).items.find((item) => item.name === name)!.type;
    const rejectsFile = (source: string, code: string) => {
        try {
            checkSource(source);
            throw new Error('Expected type error');
        } catch (e) {
            expect(e).toBeInstanceOf(CompileError);
            expect((e as CompileError).code).toBe(code);
        }
    };
    const direction = `type Direction := [Higher, Lower]`;
    it('introduces nominal unions whose constructors build and match the union', () => {
        expect(
            definition(
                `${direction}
fn flip(mut d) {
    match d {
        Direction.Higher -> Direction.Lower
        Lower -> Higher
    }
}`,
                'flip',
            ),
        ).toBe('(mut Direction) ={![]}> mut Direction');
    });
    it('resolves declared union names in annotations, ahead of type variables', () => {
        expect(
            definition(
                `${direction}
pick :: (mut Direction) => mut Float
fn pick(mut d) 1`,
                'pick',
            ),
        ).toBe('(mut Direction) ={![]}> mut Float');
        rejectsFile(
            `${direction}
pick :: (mut Direction) => mut Float
fn pick(mut d) 1
pick(2)`,
            'type-mismatch',
        );
    });
    it('supports parameterized and recursive unions', () => {
        const tree = `type Tree(a) := [Leaf, Node(Tree(a), a, Tree(a))]`;
        expect(definition(`${tree}\nfn single(x) Tree.Node(Leaf, x, Leaf)`, 'single')).toBe(
            '(a) ={![]}> Tree(a) where Copyable(a)',
        );
        rejectsFile(`${tree}\nTree.Node(Leaf, 1, Node(Leaf, "a", Leaf))`, 'type-mismatch');
    });
    it('expands aliases structurally, including parameters and lens types', () => {
        expect(
            definition(
                `type pair(a, b) = (a, b)
swap :: (mut pair(a, b)) => mut pair(b, a)
fn swap(mut (a, b)) (b, a)`,
                'swap',
            ),
        ).toBe('(mut (a, b)) ={![]}> mut (b, a)');
        expect(
            definition(
                `type counter = mut ~Float
inc :: (counter) => mut ()
fn inc(mut ~x) {x := x + 1}`,
                'inc',
            ),
        ).toBe('(mut ~Float) ={![]}> mut ()');
    });
    it('rejects malformed declarations and uses', () => {
        rejectsFile('type t = (a, Float)', 'unknown-type');
        rejectsFile('type t = List(t)', 'recursive-alias');
        rejectsFile('type T := [A(b)]', 'unknown-type');
        rejectsFile('type t(a, a) = a', 'duplicate-type-parameter');
        rejectsFile('type Float = Bool', 'duplicate-type');
        rejectsFile('type Other := [Higher, Higher]', 'duplicate-case');
        rejectsFile(
            'type pair(a, b) = (a, b)\nf :: (mut pair(Float)) => mut Float\nfn f(mut x) 1',
            'type-arity',
        );
        rejectsFile('f :: (mut Missing) => mut Float\nfn f(mut x) 1', 'unknown-type');
    });
});

describe('vectors', () => {
    it('infers homogeneous vector literals', () => {
        expect(type('[:1, 2 + 3:]')).toBe('Vector(Int)');
        expect(type('[::]')).toBe('Vector(a)');
        expect(type('[:[:true:]:]')).toBe('Vector(Vector(Bool))');
        rejects('[:1, true:]', 'type-mismatch');
    });
    it('focuses elements through index lenses', () => {
        expect(type('fn (mut ~v) dup(~v[0])')).toBe(
            '(mut ~Vector(a)) ={[IndexOutOfBounds({index: Int, length: Int})]}> mut a',
        );
        expect(type('fn (mut i, mut ~v) {v[i] := true}')).toBe(
            '(mut Int, mut ~Vector(Bool)) ={[IndexOutOfBounds({index: Int, length: Int})]}> mut Bool',
        );
        expect(type('fn (mut ~v) dup(~v[0][1])')).toBe(
            '(mut ~Vector(Vector(a))) ={[IndexOutOfBounds({index: Int, length: Int})]}> mut a',
        );
        expect(
            type(`fn (mut ~v) {
            let x = ~v[1]
            x := 3
        }`),
        ).toBe('(mut ~Vector(Int)) ={[IndexOutOfBounds({index: Int, length: Int})]}> mut Int');
        rejects('{let mut v = [:1:]\nlet x = ~v[0]\nv}', 'use-while-borrowed');
        expect(type('fn () {Vector.array(3, "x")}')).toBe(
            '() ={[InvalidArrayLength(Int), ResourceLimit(String)]}> mut Vector(String)',
        );
        expect(type('fn (mut ~v) {v[dup(~v[0])] := 1}')).toBe(
            '(mut ~Vector(Int)) ={[IndexOutOfBounds({index: Int, length: Int})]}> mut Int',
        );
        expect(type('fn (mut ~v) Vector.size(~v)')).toBe('(mut ~Vector(a)) => mut Int');
    });
    it('keeps elements full and of the element type', () => {
        rejects('fn (mut v) v[0]', 'index-value');
        rejects('fn (mut ~v) {v[0] := 1\nv[1] := true}', 'type-mismatch');
        rejects('fn (mut ~v) {let x = ~v[0]\nlet mut y = x\n()}', 'unrestored-lens');
        rejects('fn (mut ~v) {v[~v] := 1}', 'alias-conflict');
        rejects('fn (mut ~v) {v[true] := 1}', 'type-mismatch');
        rejects('{let mut v = [:1:]\nlet mut w = v\nv[0] := 2}', 'type-mismatch');
    });
    it('checks the snake range example', () => {
        const checker = new Checker();
        const [fill, range, call] = parse(`fn fillRange(mut n, mut end, mut ~arr) {
    match (dup(~n) >= dup(~end)) {
        true -> ()
        false -> {
            arr[dup(~n)] := dup(~n)
            fillRange(n + 1, end, ~arr)
        }
    }
}
fn range(mut n) {
    let mut arr = Vector.array(dup(~n), 0)
    fillRange(0, n, ~arr)
    arr
}
try {range(10)} catch {_ -> [::]}`) as Linear[];
        const types = [fill, range].map((f) => {
            const checked = checker.check(prepareFile([f]).items[0]!.item as Linear);
            checker.publish(checked);
            return printType(checked.type);
        });
        expect(types).toEqual([
            '(mut Int, mut Int, mut ~Vector(Int)) ={[IndexOutOfBounds({index: Int, length: Int})]}> mut ()',
            '(mut Int) ={[IndexOutOfBounds({index: Int, length: Int}), InvalidArrayLength(Int), ResourceLimit(String)]}> mut Vector(Int)',
        ]);
        expect(printType(checker.check(call).type)).toBe('Vector(Int)');
    });
});
