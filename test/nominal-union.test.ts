/**
 * `type Name := [...]`, a type of its own wrapping a union: docs/plans/one-kind-of-union-plan.md.
 * Run on every selected backend (`LAMINAR_BACKENDS=reference,native,go`).
 */
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileLibrary, checkSource } from './backend/checked-source.ts';
import { cTestTarget } from './backend/test-target.ts';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { isTypeDecl, type Decl, type FlatItem } from '../src/frontend/ast.ts';

import { Checker } from '../src/frontend/check.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { dualMode } from '../src/frontend/mode.ts';
import { deriveNominalLayoutDefinitions } from '../src/concrete-ir/layout-definitions.ts';
import { typedProgram } from './backend/typed-program.ts';
import {
    backendAvailable,
    expectRun,
    selectedBackends,
    executionEnabled,
} from './backend/backends.ts';
import {
    linearWrapperSamples,
    nominalRestSamples,
    nominalUnionSamples,
    recordFieldSamples,
    wrapperSamples,
} from './backend/nominal-union-samples.ts';

const parseFile = (source: string): FlatItem[] =>
    readLines(source).nodes.map((node) => {
        const parsed = grammar.parse<FlatItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        return parsed.value;
    });
const checkAll = (source: string, checker = new Checker()) => {
    let last = '',
        declaration: Decl | undefined;
    for (const item of parseFile(source)) {
        if (item.type === 'decl') declaration = item;
        else if (isTypeDecl(item)) checker.addType(item);
        else {
            const checked = checker.check(item, declaration);
            declaration = undefined;
            last = printScheme(checked.scheme, checker.policy.linearTypes);
            if (item.type === 'fn' && item.name) checker.publish(checked);
        }
    }
    return last;
};
const typeOf = (source: string) => checkAll(source);
const dualTypeOf = (source: string) =>
    checkAll(source, new Checker(undefined, undefined, dualMode));
const failure = (source: string, check: (source: string) => unknown = typeOf) => {
    try {
        check(source);
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e;
        throw e;
    }
    throw new Error(`Expected a diagnostic for\n${source}`);
};
const code = (source: string, check?: (source: string) => unknown) => failure(source, check).code;

const tree = 'type Tree := [Leaf, Node(Tree, Int, Tree)]\n';
const total = `fn total(mut t) {
    match t {
        Tree.Leaf -> 0
        mut Tree.Node(l, n, r) -> total(l) + n + total(r)
    }
}`;
const color = 'type Color := [Red, Green, Blue]\n';

describe('declaring', () => {
    it('takes a union that spans lines, with or without commas', () => {
        for (const backing of ['[\n    A,\n    B(Int),\n]', '[\n    A\n    B(Int)\n]'])
            expect(typeOf(`type T := ${backing}\nT.B(1)`)).toBe('T');
    });
    it('infers the type of a function over a recursive type from a qualified pattern', () => {
        expect(typeOf(`${tree}${total}`)).toBe('(mut Tree) ={![]}> mut Int');
        expect(dualTypeOf(`${tree}${total}`)).toBe('(mut Tree) ={![]}> mut Int');
    });
    it('keeps recursion to nominal types', () => {
        expect(code('type Loop = [End, Next(Loop)]')).toBe('recursive-alias');
        expect(
            code(`fn f(mut x) {
    match x {
        mut Next(inner) -> f(inner)
        End -> 0
    }
}`),
        ).toBe('infinite-type');
    });
    it('refuses recursion that changes the parameters', () => {
        expect(code('type T(a) := [Leaf, Node(T((a, a)))]')).toBe('changing-type-recursion');
        expect(code('type T(a, b) := [Leaf, Node(T(b, a))]')).toBe('changing-type-recursion');
        expect(typeOf('type T(a) := [Leaf, Node(List(T(a)), a)]\nT.Leaf')).toBe('T(a)');
    });
    it('refuses what is open', () => {
        expect(code('type T := [A(Int), B([C, ..._])]')).toBe('unknown-type');
        expect(code('type T(r) := [A, ...r]')).toBe('open-union-in-union');
        expect(code('type T(r) := [A({x: Int, ...r})]')).toBe('open-record-in-union');
        // A parameter may stand for a whole union.
        expect(typeOf('type T(a) := [Hold(a)]\nT.Hold(Red)')).toBe('T([Red, ...a])');
    });
    it('allows the union with no cases without inventing a constructor', () => {
        expect(() => checkSource('type T := []')).not.toThrow();
        expect(code('type T := []\nT.()')).toBe('wrapper-form');
    });
    it('needs a capital for the name', () => {
        expect(code('type t := Int')).toBe('type-name-case');
    });
    it('resolves an alias where the type is declared', () => {
        const source = `type Mode = [Fast, Slow]
type Job := [Run(Mode)]
`;
        expect(typeOf(`${source}Job.Run(Fast)`)).toBe('Job');
        expect(code(`${source}Job.Run(Medium)`)).toBe('type-mismatch');
    });
    it('keeps the declared order, an alias in it counting where it is named', () => {
        const p = typedProgram(`type Rest = [Zed, Alpha]
type T := [Mid, Zulu, ...Rest]
T.Mid`);
        const layout = deriveNominalLayoutDefinitions(p.imports).find((d) => d.name === 'T')!;
        expect(layout.fields.map((f) => f.name)).toEqual(['Mid', 'Zulu', 'Zed', 'Alpha']);
    });
});

describe('building and matching', () => {
    it('gives each type its own tags', () => {
        const two = 'type A := [Leaf(Int)]\ntype B := [Leaf(Bool)]\n';
        expect(typeOf(`${two}(A.Leaf(1), B.Leaf(true), Leaf("x"))`)).toBe(
            '(A, B, [Leaf(String), ...a])',
        );
    });
    it('keeps a bare tag structural', () => {
        expect(typeOf(`${color}Red`)).toBe('[Red, ...a]');
    });
    it('says which tags a type has', () => {
        const error = failure(`${color}Color.Gren`);
        expect(error.code).toBe('unknown-constructor');
        expect(error.message).toBe(
            'Color has no case Gren; it has Red, Green, Blue. Did you mean Green?',
        );
        expect(code(`${color}Colour.Red`)).toBe('unknown-type');
    });
    it('checks what a case holds', () => {
        expect(code(`${tree}Tree.Node(Tree.Leaf, true, Tree.Leaf)`)).toBe('type-mismatch');
        expect(code(`${tree}Tree.Node(Tree.Leaf)`)).toBe('arity-mismatch');
    });
    it('cannot be thrown', () => {
        expect(code(`${color}fn f() { throw Color.Red }`)).toBe('throw-not-union');
    });
    it('compares and prints as itself', () => {
        expect(typeOf(`${color}Color.Red == Color.Green`)).toBe('Bool');
        expect(code('type F := [F(() ={![]}> mut Int)]\nF.F(fn () 1) == F.F(fn () 2)')).toBe(
            'not-comparable',
        );
        // Deep in a recursive type too.
        expect(
            code(`type F := [Done, Step(F, () ={![]}> Int)]
F.Done == F.Done`),
        ).toBe('not-comparable');
    });
});

describe('bare tags', () => {
    const paint = `paint :: (mut Color) => mut Int
fn paint(mut c) {
    match c {
        Red -> 1
        Green -> 2
        Blue -> 3
    }
}
`;
    it('means the type a signature states, in patterns and in results', () => {
        expect(typeOf(`${color}${paint}`)).toBe('(mut Color) ={![]}> mut Int');
        expect(
            typeOf(
                `${color}pick :: (mut Bool) => mut Color\nfn pick(mut b) { if b then Red else Blue }`,
            ),
        ).toBe('(mut Bool) ={![]}> mut Color');
        expect(
            typeOf(`${color}f :: () => mut (Color, List(Color), {c: Color})
fn f() { (Red, [Green, Blue], {c: Red}) }`),
        ).toBe('() ={![]}> mut (Color, List(Color), {c: Color})');
    });
    it('means the type a backing type states', () => {
        expect(typeOf(`${tree}Tree.Node(Leaf, 1, Node(Leaf, 2, Leaf))`)).toBe('Tree');
        expect(
            typeOf(`${tree}fn f(mut t) {
    match t {
        mut Tree.Node(Node(Leaf, n, _), _, _) -> n
        _ -> 0
    }
}`),
        ).toBe('(mut Tree) ={![]}> mut Int');
    });
    it('means the type a known parameter has', () => {
        for (const use of ['paint(Red)', 'paint(if true then Red else Blue)'])
            expect(typeOf(`${color}${paint}${use}`)).toBe('Int');
        expect(typeOf(`${color}Color.Red == Blue`)).toBe('Bool');
        expect(
            typeOf(`${color}apply :: (mut (mut Color) => mut Int) => mut Int
fn apply(mut f) { f(Green) }
apply(fn (mut c) {
    match c {
        Red -> 1
        _ -> 2
    }
})`),
        ).toBe('Int');
    });
    it('means the type another arm of the match names, whichever comes first', () => {
        const source = total.replace('Tree.Leaf', 'Leaf').replace('Tree.Node', 'Node');
        for (const arms of [total.replace('Tree.Node', 'Node'), total.replace('Tree.Leaf', 'Leaf')])
            expect(typeOf(`${tree}${arms}`)).toBe('(mut Tree) ={![]}> mut Int');
        expect(source).not.toContain('Tree.');
    });
    it('judges each position of a match on its own', () => {
        expect(
            typeOf(`${color}type Size := [Small, Big]
fn f(mut a, mut b) {
    match (a, b) {
        (Color.Red, Small) -> 1
        (Blue, Size.Big) -> 2
        (_, _) -> 3
    }
}`),
        ).toBe('(mut Color, mut Size) ={![]}> mut Int');
        expect(
            code(`${color}type Size := [Small, Big]
fn f(mut a) {
    match a {
        Color.Red -> 1
        Size.Big -> 2
        _ -> 3
    }
}`),
        ).toBe('conflicting-qualified');
    });
    it('means what was decided before the checker reached it', () => {
        expect(typeOf(`${color}[Color.Red, Blue]`)).toBe('List(Color)');
        expect(typeOf(`${color}[:Color.Red, Blue:]`)).toBe('Vector(Color)');
        expect(code(`${color}[Blue, Color.Red]`)).toBe('type-mismatch');
        expect(
            typeOf(`${color}fn f(mut b) {
    match b {
        true -> Color.Red
        false -> Blue
    }
}`),
        ).toBe('(mut Bool) ={![]}> mut Color');
    });
    it('stays structural with nothing to say what it is', () => {
        expect(typeOf(`${color}Red`)).toBe('[Red, ...a]');
        expect(
            typeOf(`${color}fn f(mut c) {
    match c {
        Red -> 1
        _ -> 2
    }
}`),
        ).toBe('(mut [Red, ...a]) ={![]}> mut Int where Droppable(a)');
    });
    it('does not convert a variable that is already structural', () => {
        const error = failure(`${color}${paint}fn f() {
    let c = Red
    paint(c)
}`);
        expect(error.code).toBe('type-mismatch');
        expect(error.message).toContain('write `Color.Red`');
    });
    it('says which cases the expected type has', () => {
        const error = failure(`${color}${paint}paint(Pink)`);
        expect(error.code).toBe('unknown-constructor');
        expect(error.message).toBe('Color has no case Pink; it has Red, Green, Blue');
    });
    it('gives way to an expected structural union', () => {
        expect(
            typeOf(`${color}f :: (mut [Red, Other]) => mut Int
fn f(mut c) {
    match c {
        Red -> 1
        Other -> 2
    }
}
f(Red)`),
        ).toBe('Int');
    });
    it('stays structural where it is thrown', () => {
        expect(typeOf(`${color}fn f() { throw Red }`)).toBe('() ={[Red], ![]}> mut a');
    });
});

describe('wrappers', () => {
    const id = 'type UserId := Int\n';
    const point = 'type Point := {x: Float, y: Float}\n';
    it('is a type apart from what it wraps', () => {
        expect(typeOf(`${id}UserId.(7)`)).toBe('UserId');
        expect(code(`${id}UserId.(7) + 1`)).toBe('type-mismatch');
        expect(code(`${id}UserId.(true)`)).toBe('type-mismatch');
    });
    it('is written with `.(x)` or `.{...}`, and a union by its cases', () => {
        expect(code(`${id}UserId.UserId(7)`)).toBe('wrapper-form');
        expect(code(`${color}Color.(7)`)).toBe('wrapper-form');
        expect(code('type A = Int\nA.(1)')).toBe('not-nominal');
    });
    it('says how to build one where a tag of its name is left over', () => {
        const error = failure(`${id}f :: (mut UserId) => mut Int
fn f(mut u) { 1 }
f(UserId(7))`);
        expect(error.code).toBe('type-mismatch');
        expect(error.message).toContain('write `UserId.(...)`');
    });
    it('leaves a bare scalar alone', () => {
        expect(code(`${id}f :: () => mut UserId\nfn f() { 7 }`)).toBe('type-mismatch');
    });
    it('takes a bare record where it is expected, or another arm is qualified', () => {
        expect(typeOf(`${point}f :: () => mut Point\nfn f() { {x: 1.0, y: 2.0} }`)).toBe(
            '() ={![]}> mut Point',
        );
        expect(typeOf(`${point}fn f() { {x: 1.0, y: 2.0} }`)).toBe(
            '() ={![]}> mut {x: Float, y: Float}',
        );
        expect(code(`${point}f :: () => mut Point\nfn f() { {x: 1.0} }`)).toBe('type-mismatch');
        expect(
            typeOf(`${point}fn f(mut p) {
    match p {
        mut Point.{x: 0.0, y} -> y
        mut {x, y: _} -> x
    }
}`),
        ).toBe('(mut Point) ={![]}> mut Float');
    });
    it('closes a structural union it wraps', () => {
        expect(
            code(`type W := [A, B]
type V := {of: [C, D]}
fn f(mut v) {
    match v {
        V.{of: C} -> 1
    }
}`),
        ).toBe('non-exhaustive-match');
    });
    it('may be linear over any backing type', () => {
        const conn = 'type linear Conn := Int\n';
        expect(code(`${conn}type Pool := Vector(Conn)`, dualTypeOf)).toBe('linear-field');
        expect(code(`${conn}f :: (mut Conn) => mut Int\nfn f(mut c) { 0 }`, dualTypeOf)).toBe(
            'linear-unconsumed',
        );
        expect(
            code(
                `${conn}f :: (mut Conn) => mut Int\nfn f(mut c) { let mut d = dup(~c)\n 0 }`,
                dualTypeOf,
            ),
        ).toBe('dup-linear');
    });
    it('is not comparable where what it wraps is not', () => {
        expect(code('type F := () ={![]}> mut Int\nF.(fn () 1) == F.(fn () 1)')).toBe(
            'not-comparable',
        );
    });
});

describe('fields of a nominal record', () => {
    const types = `type Point := {x: Float, y: Float}
type Line := {from: Point, to: Point}
`;
    const taking = (body: string, result = 'Float', param = 'Line') =>
        `${types}f :: (mut ${param}) => mut ${result}\nfn f(mut l) {\n    ${body}\n}`;
    it('fills defaults when constructing in dual mode too', () => {
        expect(
            dualTypeOf(`type P := {x: Int = 1, y: Int}
fn f() {
    let mut p = P.{y: 2}
    (p.x, p.y)
}`),
        ).toBe('() ={![]}> mut (Int, Int)');
    });
    it('reads, assigns and lenses them where the type is known, in both modes', () => {
        for (const check of [typeOf, dualTypeOf])
            expect(() => check(taking('l.from.x + l.to.y'))).not.toThrow();
        expect(typeOf(`${types}fn f() {\n    let mut p = Point.{x: 1.0, y: 2.0}\n    p.x\n}`)).toBe(
            '() ={![]}> mut Float',
        );
        expect(
            typeOf(`${types}f :: (~Line) => mut ()
fn f(~l) {
    l.from.x := l.to.x
    l.to.x := 1.0
}`),
        ).toBe('(~Line) ={![]}> mut ()');
    });
    it('still takes a value of unknown type for a structural record', () => {
        expect(typeOf('fn get(mut p) { p.x }')).toBe(
            '(mut {x: a, ...b}) ={![]}> mut a where Droppable(b)',
        );
        const error = failure(`${types}fn get(mut p) { p.x }\nget(Point.{x: 1.0, y: 2.0})`);
        expect(error.code).toBe('type-mismatch');
    });
    it('names the type where it has no such field', () => {
        const error = failure(taking('l.fro'));
        expect(error.code).toBe('unknown-field');
        expect(error.message).toBe('Line has no field fro (it has from, to). Did you mean from?');
        expect(code('type U := Int\nf :: (mut U) => mut Int\nfn f(mut u) { u.x }')).toBe(
            'unknown-record',
        );
    });
    it('gives a refilled field its declared type, bare tags included', () => {
        const chain = 'type N := {next: Option(N), name: String}\n';
        expect(() =>
            typeOf(`${chain}f :: (~N) => mut ()
fn f(~n) {
    let mut old = n.next
    n.next := Some(N.{next: old, name: "x"})
    ()
}`),
        ).not.toThrow();
    });
    it('lets no field change type, whole or after it is moved out', () => {
        const box = 'type Box(a) := {v: a}\nfn f() {\n    let mut b = Box.{v: 1}\n';
        expect(code(`${box}    b.v := "s"\n    b\n}`)).toBe('type-mismatch');
        expect(code(`${box}    let mut v = b.v\n    b.v := "s"\n    b\n}`)).toBe('type-mismatch');
        // A new value of the whole may be another instance.
        expect(typeOf(`${box}    let v = b.v\n    b := Box.{v: "s"}\n    b\n}`)).toBe(
            '() ={![]}> mut Box(String)',
        );
    });
    it('keeps a record whole where it is used whole', () => {
        const pair = 'type P := {a: String, b: String}\n';
        expect(
            code(`${pair}f :: () => mut P
fn f() {
    let mut p = P.{a: "a", b: "b"}
    let mut a = p.a
    p
}`),
        ).toBe('use-after-move');
        expect(code(`${pair}f :: (~P) => mut String\nfn f(~p) { p.a }`)).toBe('unrestored-lens');
        expect(
            code(`${pair}boom :: () ={[Bad]}> mut String
fn boom() { throw Bad }
f :: (~P) => mut ()
fn f(~p) {
    let mut a = p.a
    p.a := boom()
}`),
        ).toBe('unrestored-lens-on-throw');
        expect(
            code(`${pair}fn f() {
    let mut p = P.{a: "a", b: "b"}
    let mut r = {...p}
    p.a
}`),
        ).toBe('unknown-record');
    });
    it('spreads to a structural record', () => {
        expect(
            typeOf(`${types}f :: (mut Point) => mut {x: Float, y: Float, z: Int}
fn f(mut p) { {...p, z: 1} }`),
        ).toBe('(mut Point) ={![]}> mut {x: Float, y: Float, z: Int}');
        expect(typeOf(`${types}fn f() { {...Point.{x: 1.0, y: 2.0}, -y} }`)).toBe(
            '() ={![]}> mut {x: Float}',
        );
        expect(code(taking('{...l.from, x = 1.0}', 'Point'))).toBe('type-mismatch');
        expect(() => typeOf(taking('Point.{...l.from, x = 1.0}', 'Point'))).not.toThrow();
    });
    describe('of a linear record', () => {
        const session = `type linear Conn := Int
close :: (mut Conn) => ()
fn close(mut c) {
    match c {
        mut Conn.(_) -> ()
    }
}
type linear Session := {conn: Conn, id: Int}
`;
        const f = (body: string) =>
            `${session}f :: (mut Session) => ()\nfn f(mut s) {\n    ${body}\n}`;
        it('may be moved out and refilled, or spread', () => {
            expect(() =>
                dualTypeOf(
                    f(`let mut old = s.conn
    close(old)
    s.conn := Conn.(1)
    let mut {conn, id: _} = {...s}
    close(conn)`),
                ),
            ).not.toThrow();
        });
        it('is still to be consumed after a field is moved out', () => {
            expect(code(f('let mut c = s.conn\n    close(c)'), dualTypeOf)).toBe(
                'linear-unconsumed',
            );
        });
        it('may not have a linear field dropped by a spread or an assignment', () => {
            expect(
                code(f('let mut r = {...s, -conn}\n    let mut {id: _} = r\n    ()'), dualTypeOf),
            ).toBe('linear-unconsumed');
            // What is left of the old value goes with the assignment over it.
            expect(
                code(
                    f(`let mut c = s.conn
    close(c)
    let mut x = s.id
    s := Session.{conn: Conn.(x), id: 0}
    let mut {conn, id: _} = {...s}
    close(conn)`),
                    dualTypeOf,
                ),
            ).toBe('linear-unconsumed');
        });
        it('must be whole where something may throw', () => {
            expect(
                code(
                    `${session}boom :: (Int) ={[Bad]}> ()
fn boom(i) { throw Bad }
f :: (mut Session) ={[Bad]}> ()
fn f(mut s) {
    let mut c = s.conn
    close(c)
    boom(0)
    s.conn := Conn.(1)
    let mut {conn, id: _} = {...s}
    close(conn)
}`,
                    dualTypeOf,
                ),
            ).toBe('linear-live-at-throw');
        });
    });
    it('reaches the IR as a step into what the wrapper holds', () => {
        const program = typedProgram(`${types}f :: (mut Line) => mut Float
fn f(mut l) { l.to.y }`);
        const paths: unknown[] = [];
        const visit = (v: unknown): void => {
            if (!v || typeof v !== 'object') return;
            const node = v as { op?: string; slot?: { path: unknown[] } };
            if (node.op === 'move' && node.slot?.path.length) paths.push(node.slot.path);
            Object.values(v).forEach(visit);
        };
        visit(program.units);
        expect(paths).toContainEqual(['*', 'to', '*', 'y']);
    });
});

describe('`...rest`', () => {
    it('binds a structural union of the cases earlier arms leave', () => {
        expect(
            typeOf(`${color}fn f(mut c) {
    match c {
        Color.Red -> Blue
        ...rest -> rest
    }
}`),
        ).toBe('(mut Color) ={![]}> [Blue, Green]');
    });
    it('leaves out only a case that an arm always takes', () => {
        expect(
            typeOf(`type N := [Num(Int), Nothing]
fn f(mut n) {
    match n {
        N.Num(0) -> Nothing
        ...rest -> rest
    }
}`),
        ).toBe('(mut N) ={![]}> [Nothing, Num(Int)]');
    });
    it('is exhaustive over what it binds', () => {
        expect(
            code(`${color}fn f(mut c) {
    match c {
        Color.Red -> 1
        ...rest -> match rest {
            Green -> 2
        }
    }
}`),
        ).toBe('non-exhaustive-match');
    });
});

describe('`List` and `Option`', () => {
    it('identify an `Option` by `Some` and `None` with no signature', () => {
        expect(
            typeOf(`fn first(mut xs) {
    match xs {
        [] -> None
        mut [x, ...rest] -> Some(x)
    }
}`),
        ).toBe('(mut List(a)) ={![]}> mut Option(a) where Droppable(a)');
        expect(typeOf('Some(1)')).toBe('Option(Int)');
        expect(
            typeOf('fn f(mut o) {\n    match o {\n        None -> 0\n        _ -> 1\n    }\n}'),
        ).toBe('(mut Option(a)) ={![]}> mut Int where Droppable(a)');
    });
    it('give way to a signature or a qualified arm naming another type', () => {
        const mode = 'type Mode := [None, Fast]\n';
        expect(typeOf(`${mode}m :: () => mut Mode\nfn m() { None }`)).toBe('() ={![]}> mut Mode');
        expect(
            typeOf(`${mode}fn f(mut m) {
    match m {
        None -> 0
        Mode.Fast -> 1
    }
}`),
        ).toBe('(mut Mode) ={![]}> mut Int');
    });
    it('give way to an expected structural union', () => {
        expect(typeOf('f :: () => mut [None, Many(Int)]\nfn f() { None }')).toBe(
            '() ={![]}> mut [Many(Int), None]',
        );
    });
    it('take a `None` arm for an `Option`, whichever arm comes first', () => {
        for (const arms of ['None -> 0\n        Many(n) -> n', 'Many(n) -> n\n        None -> 0']) {
            const error = failure(`fn f(x) {\n    match x {\n        ${arms}\n    }\n}`);
            expect(error.code).toBe('unknown-constructor');
            expect(error.message).toContain('Option has no case Many');
        }
    });
    it('keep what is thrown structural', () => {
        expect(typeOf('fn f() { throw None }')).toBe('() ={[None], ![]}> mut a');
        expect(typeOf('fn f() { try { throw None } catch {\n    None -> 1\n} }')).toBe(
            '() ={![]}> mut Int',
        );
    });
    it('print as themselves in signatures', () => {
        expect(typeOf('f :: (mut List(Int)) => mut Option(Int)\nfn f(mut x) { None }')).toBe(
            '(mut List(Int)) ={![]}> mut Option(Int)',
        );
        expect(code('type Option := [A]')).toBe('duplicate-type');
        expect(code('type List(a) := [A(a)]')).toBe('duplicate-type');
    });
    it('are no reservation of their tags', () => {
        expect(typeOf('type Maybe := [Some(Int), Nothing]\nMaybe.Some(1)')).toBe('Maybe');
        expect(
            typeOf('f :: (mut [Some(Int), Other]) => mut Int\nfn f(mut x) { 1 }\nf(Some(2))'),
        ).toBe('Int');
    });
    it('need every case matched', () => {
        expect(code('fn f(mut o) {\n    match o {\n        mut Some(x) -> x\n    }\n}')).toBe(
            'non-exhaustive-match',
        );
        expect(
            code('fn f(mut xs) {\n    match xs {\n        mut [x, ...rest] -> x\n    }\n}'),
        ).toBe('non-exhaustive-match');
        // A list of one length leaves the others to a catch-all.
        expect(
            code(
                'fn f(mut xs) {\n    match xs {\n        [] -> 0\n        mut [a, b] -> a\n    }\n}',
            ),
        ).toBe('non-exhaustive-match');
        expect(
            typeOf(
                'fn f(mut xs) {\n    match xs {\n        mut [a, b] -> a\n        _ -> 0\n    }\n}',
            ),
        ).toBe('(mut List(Int)) ={![]}> mut Int');
    });
});

describe('exhaustiveness', () => {
    it('needs every case', () => {
        const error = failure(`${color}fn f(mut c) {
    match c {
        Color.Red -> 1
        Color.Green -> 2
    }
}`);
        expect(error.code).toBe('non-exhaustive-match');
        expect(error.message).toContain('does not handle Blue of Color');
    });
    it('judges each position on its own', () => {
        expect(
            code(`${color}type Box := [Box(Color)]
fn f(mut b) {
    match b {
        Box.Box(Color.Red) -> 1
    }
}`),
        ).toBe('non-exhaustive-match');
    });
    it('needs it of a `let` too', () => {
        expect(code(`${color}fn f(mut c) {\n    let Color.Red = c\n    1\n}`)).toBe(
            'non-exhaustive-match',
        );
    });
    it('keeps the type under a plain catch-all', () => {
        expect(
            typeOf(`${color}fn f(mut c) {
    match c {
        Color.Red -> Color.Green
        mut other -> other
    }
}`),
        ).toBe('(mut Color) ={![]}> mut Color');
    });
});

describe('lenses', () => {
    const wrap = 'type W := [W(Int)]\n';
    const two = 'type W := [W(Int), Other]\n';
    const reset = `fn reset(~w) {
    w := W.W(0)
}
fn go(mut n) {
    let mut a = n
    reset(~W.W(a))
    a
}`;
    it('replaces the whole value only where there is one case', () => {
        expect(typeOf(`${wrap}${reset}`)).toBe('(mut Int) ={![]}> mut Int');
        expect(code(`${two}${reset}`)).toBe('replaceable-mismatch');
    });
    it('changes a payload type through a borrowed match only through a parameter', () => {
        const source = `fn set(~c) {
    match ~c {
        C.Full(v) -> v := "x"
        C.Void(n) -> ()
    }
}`;
        expect(() => typeOf(`type C(a) := [Full(a), Void(Int)]\n${source}`)).not.toThrow();
        expect(code(`type C := [Full(Int), Void(Int)]\n${source}`)).toBe('type-mismatch');
    });
});

describe('linear', () => {
    const conn = 'type linear Conn := [Conn(Int)]\n';
    it('cannot declare a record field default', () => {
        expect(code('type linear X := {a: Int = 5}', dualTypeOf)).toBe('default-linear');
        expect(() => dualTypeOf('type X := {a: Int = 5}')).not.toThrow();
        // A literal that would build a linear value is not literal data either.
        expect(code('type linear T := {a: Int}\ntype X := {t: T = T.{a: 1}}', dualTypeOf)).toBe(
            'default-literal',
        );
    });
    it('is declared on the type', () => {
        expect(code(`${conn}type Pool := [Empty, Held(Conn, Pool)]`, dualTypeOf)).toBe(
            'linear-field',
        );
        expect(() =>
            dualTypeOf(`${conn}type linear Pool := [Empty, Held(Conn, Pool)]`),
        ).not.toThrow();
    });
    it('may not be dropped or copied, however deep it is', () => {
        const pool = 'type linear Pool := [Empty, Held(Int, Pool)]\n';
        const f = (body: string) =>
            `${pool}f :: (mut Pool) => mut Int\nfn f(mut p) {\n    ${body}\n}`;
        expect(code(f('0'), dualTypeOf)).toBe('linear-unconsumed');
        expect(code(f('let mut q = dup(~p)\n    0'), dualTypeOf)).toBe('dup-linear');
    });
});

describe('IR identity', () => {
    it('names a constructor by its type and tag', () => {
        const p = typedProgram('type A := [Leaf]\ntype B := [Leaf]\n(A.Leaf, B.Leaf)');
        expect(p.imports.map((i) => i.definition).filter((d) => d.endsWith('/Leaf'))).toEqual([
            'constructor/A/Leaf',
            'constructor/B/Leaf',
        ]);
    });
});

describe('recursive values', () => {
    // Built, narrowed through `...rest`, half built when an error is thrown, and wrapped.
    const source = `// laminar: dual
type Tree := [Leaf, Node(Tree, String, Tree)]
type Named := {name: String, tree: Tree}
build :: (Int) => mut Tree
fn build(n) {
    if n < 1 then Leaf else Node(build(n - 1), "node \${n}", build(n - 1))
}
count :: (mut Tree) => mut Int
fn count(mut t) {
    match t {
        mut Node(l, _, r) -> count(l) + 1 + count(r)
        ...rest -> match rest {
            Leaf -> 0
        }
    }
}
check :: (Int) => mut Tree
fn check(n) { if n > 2 then throw Deep("at \${n}") else build(n + 0) }
total :: (Int) => mut Int
fn total(n) {
    try {
        count(Node(build(n + 0), "top", check(n + 0)))
    } catch {
        Deep(_) -> 0 - 1
    }
}
named :: (Int) => mut Named
fn named(n) { {name: "named \${n}", tree: build(n + 0)} }`;
    (executionEnabled('native') ? it : it.skip)(
        'leave no live allocations',
        () => {
            const { code, header } = compileLibrary(source, {
                target: cTestTarget('test'),
                exports: [{ name: 'total' }, { name: 'named' }],
            });
            const directory = mkdtempSync(join(tmpdir(), 'laminar-nominal-host-'));
            writeFileSync(join(directory, 'laminar.c'), code);
            writeFileSync(join(directory, 'laminar.h'), header);
            writeFileSync(
                join(directory, 'host.c'),
                `#include <stdio.h>
#include "laminar.h"
int main(void) {
    printf("%lld %lld\\n", (long long)laminar_total(2), (long long)laminar_total(5));
    laminar_drop_Named(laminar_named(3));
    return laminar_live_allocations() != 0;
}
`,
            );
            const env = { ...process.env };
            delete env.CPATH;
            delete env.C_INCLUDE_PATH;
            const flags = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic'];
            const built = spawnSync(
                'clang',
                [...flags, '-fsanitize=address,undefined', 'host.c', 'laminar.c', '-o', 'host'],
                { cwd: directory, encoding: 'utf8', env },
            );
            expect(built.stderr).toBe('');
            const run = spawnSync(join(directory, 'host'), { encoding: 'utf8' });
            expect([run.status, run.stdout]).toEqual([0, '7 -1\n']);
            rmSync(directory, { recursive: true });
        },
        60_000,
    );
});

describe('records partly moved out of', () => {
    // Each way something is left behind in, or taken out of, a boxed record.
    const source = `// laminar: dual
type Node := {name: String, tags: Vector(String), next: Option(Node)}
build :: (Int) => mut Node
fn build(i) {
    if i < 1 then {
        Node.{name: "leaf \${i}", tags: [::], next: None}
    } else {
        Node.{name: "node \${i}", tags: [:"tag \${i}":], next: Some(build(i - 1))}
    }
}
boom :: (Int) ={[Deep(String)]}> mut String
fn boom(i) { if i > 0 then throw Deep("at \${i}") else dup("fine") }
partly :: (Int) => mut String
fn partly(i) {
    let mut n = build(i + 0)
    let mut name = n.name
    name
}
refilled :: (Int) => mut Node
fn refilled(i) {
    let mut n = build(i + 0)
    let mut old = n.name
    let mut next = n.next
    n.name := "new \${old}"
    n.next := Some(Node.{name: "added \${i}", tags: [::], next: next})
    n
}
overwritten :: (Int) => mut Node
fn overwritten(i) {
    let mut n = build(i + 0)
    let mut old = n.name
    n := Node.{name: "over \${old}", tags: [::], next: None}
    n
}
spread :: (Int) => mut Node
fn spread(i) {
    let mut n = build(i + 0)
    let mut old = n.name
    Node.{...n, name = "spread \${old}"}
}
copied :: (Node) => Node
fn copied(n) { Node.{...n, name = "copy \${n.name}"} }
shared :: (Int) => mut Node
fn shared(i) {
    let n = build(i + 0)
    let c = copied(n)
    let other = copied(n)
    Node.{name: "\${c.name} \${other.name} \${n.name}", tags: [::], next: None}
}
branch :: (Int) => mut String
fn branch(i) {
    let mut n = build(i + 0)
    if i > 1 then n.name else "other \${i}"
}
dropped :: (Int) => mut String
fn dropped(i) {
    try {
        let mut n = build(i + 0)
        let mut tags = n.tags
        let mut name = boom(i + 0)
        n.name := name
        n.tags := tags
        dup("kept")
    } catch {
        Deep(m) -> "caught \${m}"
    }
}
rename :: (~Node) ={[Deep(String)]}> ()
fn rename(~n) {
    let mut old = n.name
    n.name := "renamed \${old}"
    let mut x = boom(1)
    ()
}
lent :: (Int) => mut Node
fn lent(i) {
    let mut n = build(i + 0)
    try { rename(~n) } catch { Deep(_) -> () }
    n
}`;
    const names = [
        'partly',
        'refilled',
        'overwritten',
        'spread',
        'shared',
        'branch',
        'dropped',
        'lent',
    ];
    (executionEnabled('native') ? it : it.skip)(
        'leave no live allocations',
        () => {
            const { code, header } = compileLibrary(source, {
                target: cTestTarget('test'),
                exports: names.map((name) => ({ name })),
            });
            const directory = mkdtempSync(join(tmpdir(), 'laminar-field-host-'));
            writeFileSync(join(directory, 'laminar.c'), code);
            writeFileSync(join(directory, 'laminar.h'), header);
            const strings = ['partly', 'branch', 'dropped'];
            writeFileSync(
                join(directory, 'host.c'),
                `#include <stdio.h>
#include "laminar.h"
int main(void) {
    for (long i = 0; i < 4; i++) {
${names
    .map((name) =>
        strings.includes(name)
            ? `        laminar_string_free(laminar_${name}(i));`
            : `        laminar_drop_Node(laminar_${name}(i));`,
    )
    .join('\n')}
        printf("%zu ", (size_t)laminar_live_allocations());
    }
    return 0;
}
`,
            );
            const env = { ...process.env };
            delete env.CPATH;
            delete env.C_INCLUDE_PATH;
            const flags = ['-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic'];
            const built = spawnSync(
                'clang',
                [...flags, '-fsanitize=address,undefined', 'host.c', 'laminar.c', '-o', 'host'],
                { cwd: directory, encoding: 'utf8', env },
            );
            expect(built.stderr).toBe('');
            const run = spawnSync(join(directory, 'host'), { encoding: 'utf8' });
            expect([run.status, run.stderr, run.stdout]).toEqual([0, '', '0 0 0 0 ']);
            rmSync(directory, { recursive: true });
        },
        60_000,
    );
});

describe('borrowing one field of a record', () => {
    const records = {
        structural: ['', '{a: {c: "c", d: "d"}, b: "b"}'],
        nominal: [
            'type Inner := {c: String, d: String}\ntype Outer := {a: Inner, b: String}\n',
            'Outer.{a: Inner.{c: "c", d: "d"}, b: "b"}',
        ],
    };
    /** `use`, written while `x` borrows `r.a.c`. */
    const during = (kind: keyof typeof records, use: string) => `${records[kind][0]}{
    let mut r = ${records[kind][1]}
    let x = ~r.a.c
    ${use}
    x := "z"
    ()
}`;
    for (const kind of ['structural', 'nominal'] as const) {
        it(`leaves the fields beside it free in a ${kind} record`, () => {
            for (const use of ['r.b := "B"', 'r.a.d := "D"', 'let y = dup(~r.b)', 'let y = ~r.a.d'])
                expect(dualTypeOf(during(kind, use))).toBe('()');
        });
        it(`keeps the field, what holds it and what it holds from a ${kind} record`, () => {
            for (const use of [
                'r.a.c := "q"',
                'let y = r.a.c',
                'let y = ~r.a',
                'let y = dup(~r.a)',
                'let y = dup(~r)',
                'let y = {...r.a}',
            ]) {
                const source = during(kind, use),
                    found = failure(source, dualTypeOf);
                expect(found.code).toBe('use-while-borrowed');
                // Reported where the field is used.
                // Reported in what uses the field, not somewhere without a position.
                const line = source.slice(found.loc).split('\n')[0]!;
                expect(line.length > 0 && use.endsWith(line)).toBe(true);
            }
        });
    }
});

for (const backend of selectedBackends())
    describe.skipIf(!backendAvailable(backend))(`nominal unions on ${backend}`, () => {
        for (const sample of [
            ...nominalUnionSamples,
            ...wrapperSamples,
            ...linearWrapperSamples,
            ...nominalRestSamples,
            ...recordFieldSamples,
        ])
            it.skipIf(!((sample as { backends?: string[] }).backends?.includes(backend) ?? true))(
                sample.name,
                () => expectRun(backend, sample.source, sample),
                120_000,
            );
    });
