/**
 * `type Name := [...]`, a type of its own wrapping a union: docs/plans/one-kind-of-union-plan.md.
 * Run on every selected backend (`LAMINAR_BACKENDS=reference,native,go`).
 */
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileLibrary } from '../src/compiler.ts';
import { wasm32Emscripten } from '../src/backend/target.ts';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { isTypeDecl, type Decl, type FileItem } from '../src/frontend/ast.ts';
import { Checker } from '../src/frontend/check.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { dualMode } from '../src/frontend/mode.ts';
import { deriveNominalLayoutDefinitions } from '../src/concrete-ir/layout-definitions.ts';
import { typedProgram } from './backend/typed-program.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import {
    linearWrapperSamples,
    nominalRestSamples,
    nominalUnionSamples,
    wrapperSamples,
} from './backend/nominal-union-samples.ts';

const parseFile = (source: string): FileItem[] =>
    readLines(source).nodes.map((node) => {
        const parsed = grammar.parse<FileItem>('FileItem', node);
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
const total = `fn total(t) {
    match t {
        Tree.Leaf -> 0
        Tree.Node(l, n, r) -> total(l) + n + total(r)
    }
}`;
const color = 'type Color := [Red, Green, Blue]\n';

describe('declaring', () => {
    it('takes a union that spans lines, with or without commas', () => {
        for (const backing of ['[\n    A,\n    B(Int),\n]', '[\n    A\n    B(Int)\n]'])
            expect(typeOf(`type T := ${backing}\nT.B(1)`)).toBe('T');
    });
    it('infers the type of a function over a recursive type from a qualified pattern', () => {
        expect(typeOf(`${tree}${total}`)).toBe('(Tree) => Int');
        expect(dualTypeOf(`${tree}${total}`)).toBe('(Tree) => mut Int');
    });
    it('keeps recursion to nominal types', () => {
        expect(code('type Loop = [End, Next(Loop)]')).toBe('unknown-type');
        expect(
            code(`fn f(x) {
    match x {
        Next(inner) -> f(inner)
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
    it('refuses the union with no cases', () => {
        expect(code('type T := []')).toBe('unsupported-backing');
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
        expect(code('type F := [F(() => Int)]\nF.F(fn () 1) == F.F(fn () 2)')).toBe(
            'not-comparable',
        );
        // Deep in a recursive type too.
        expect(
            code(`type F := [Done, Step(F, () => Int)]
F.Done == F.Done`),
        ).toBe('not-comparable');
    });
});

describe('bare tags', () => {
    const paint = `paint :: (Color) => Int
fn paint(c) {
    match c {
        Red -> 1
        Green -> 2
        Blue -> 3
    }
}
`;
    it('means the type a signature states, in patterns and in results', () => {
        expect(typeOf(`${color}${paint}`)).toBe('(Color) => Int');
        expect(
            typeOf(`${color}pick :: (Bool) => Color\nfn pick(b) { if b then Red else Blue }`),
        ).toBe('(Bool) => Color');
        expect(
            typeOf(`${color}f :: () => (Color, List(Color), {c: Color})
fn f() { (Red, [Green, Blue], {c: Red}) }`),
        ).toBe('() => (Color, List(Color), {c: Color})');
    });
    it('means the type a backing type states', () => {
        expect(typeOf(`${tree}Tree.Node(Leaf, 1, Node(Leaf, 2, Leaf))`)).toBe('Tree');
        expect(
            typeOf(`${tree}fn f(t) {
    match t {
        Tree.Node(Node(Leaf, n, _), _, _) -> n
        _ -> 0
    }
}`),
        ).toBe('(Tree) => Int');
    });
    it('means the type a known parameter has', () => {
        for (const use of ['paint(Red)', 'paint(if true then Red else Blue)'])
            expect(typeOf(`${color}${paint}${use}`)).toBe('Int');
        expect(typeOf(`${color}Color.Red == Blue`)).toBe('Bool');
        expect(
            typeOf(`${color}apply :: ((Color) => Int) => Int
fn apply(f) { f(Green) }
apply(fn (c) {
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
            expect(typeOf(`${tree}${arms}`)).toBe('(Tree) => Int');
        expect(source).not.toContain('Tree.');
    });
    it('judges each position of a match on its own', () => {
        expect(
            typeOf(`${color}type Size := [Small, Big]
fn f(a, b) {
    match (a, b) {
        (Color.Red, Small) -> 1
        (Blue, Size.Big) -> 2
        (_, _) -> 3
    }
}`),
        ).toBe('(Color, Size) => Int');
        expect(
            code(`${color}type Size := [Small, Big]
fn f(a) {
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
            typeOf(`${color}fn f(b) {
    match b {
        true -> Color.Red
        false -> Blue
    }
}`),
        ).toBe('(Bool) => Color');
    });
    it('stays structural with nothing to say what it is', () => {
        expect(typeOf(`${color}Red`)).toBe('[Red, ...a]');
        expect(
            typeOf(`${color}fn f(c) {
    match c {
        Red -> 1
        _ -> 2
    }
}`),
        ).toBe('([Red, ...a]) => Int');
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
            typeOf(`${color}f :: ([Red, Other]) => Int
fn f(c) {
    match c {
        Red -> 1
        Other -> 2
    }
}
f(Red)`),
        ).toBe('Int');
    });
    it('stays structural where it is thrown', () => {
        expect(typeOf(`${color}fn f() { throw Red }`)).toBe('() ={[Red]}> a');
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
        const error = failure(`${id}f :: (UserId) => Int
fn f(u) { 1 }
f(UserId(7))`);
        expect(error.code).toBe('type-mismatch');
        expect(error.message).toContain('write `UserId.(...)`');
    });
    it('leaves a bare scalar alone', () => {
        expect(code(`${id}f :: () => UserId\nfn f() { 7 }`)).toBe('type-mismatch');
    });
    it('takes a bare record where it is expected, or another arm is qualified', () => {
        expect(typeOf(`${point}f :: () => Point\nfn f() { {x: 1.0, y: 2.0} }`)).toBe('() => Point');
        expect(typeOf(`${point}fn f() { {x: 1.0, y: 2.0} }`)).toBe('() => {x: Float, y: Float}');
        expect(code(`${point}f :: () => Point\nfn f() { {x: 1.0} }`)).toBe('type-mismatch');
        expect(
            typeOf(`${point}fn f(p) {
    match p {
        Point.{x: 0.0, y} -> y
        {x, y: _} -> x
    }
}`),
        ).toBe('(Point) => Float');
    });
    it('closes a structural union it wraps', () => {
        expect(
            code(`type W := [A, B]
type V := {of: [C, D]}
fn f(v) {
    match v {
        V.{of: C} -> 1
    }
}`),
        ).toBe('non-exhaustive-match');
    });
    it('does not reach a field with `.x` yet', () => {
        const error = failure(`${point}f :: (Point) => Float\nfn f(p) { p.x }`);
        expect(error.code).toBe('nominal-field');
        // On a value of unknown type, `.x` still means a structural record.
        expect(typeOf('fn get(p) { p.x }')).toBe('({x: a, ...b}) => a');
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
        expect(code('type F := () => Int\nF.(fn () 1) == F.(fn () 1)')).toBe('not-comparable');
    });
});

describe('`...rest`', () => {
    it('binds a structural union of the cases earlier arms leave', () => {
        expect(
            typeOf(`${color}fn f(c) {
    match c {
        Color.Red -> Blue
        ...rest -> rest
    }
}`),
        ).toBe('(Color) => [Blue, Green]');
    });
    it('leaves out only a case that an arm always takes', () => {
        expect(
            typeOf(`type N := [Num(Int), Nothing]
fn f(n) {
    match n {
        N.Num(0) -> Nothing
        ...rest -> rest
    }
}`),
        ).toBe('(N) => [Nothing, Num(Int)]');
    });
    it('is exhaustive over what it binds', () => {
        expect(
            code(`${color}fn f(c) {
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
            typeOf(`fn first(xs) {
    match xs {
        [] -> None
        [x, ...rest] -> Some(x)
    }
}`),
        ).toBe('(List(a)) => Option(a)');
        expect(typeOf('Some(1)')).toBe('Option(Int)');
        expect(
            typeOf('fn f(o) {\n    match o {\n        None -> 0\n        _ -> 1\n    }\n}'),
        ).toBe('(Option(a)) => Int');
    });
    it('give way to a signature or a qualified arm naming another type', () => {
        const mode = 'type Mode := [None, Fast]\n';
        expect(typeOf(`${mode}m :: () => Mode\nfn m() { None }`)).toBe('() => Mode');
        expect(
            typeOf(`${mode}fn f(m) {
    match m {
        None -> 0
        Mode.Fast -> 1
    }
}`),
        ).toBe('(Mode) => Int');
    });
    it('give way to an expected structural union', () => {
        expect(typeOf('f :: () => [None, Many(Int)]\nfn f() { None }')).toBe(
            '() => [Many(Int), None]',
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
        expect(typeOf('fn f() { throw None }')).toBe('() ={[None]}> a');
        expect(typeOf('fn f() { try { throw None } catch {\n    None -> 1\n} }')).toBe('() => Int');
    });
    it('print as themselves in signatures', () => {
        expect(typeOf('f :: (List(Int)) => Option(Int)\nfn f(x) { None }')).toBe(
            '(List(Int)) => Option(Int)',
        );
        expect(code('type Option := [A]')).toBe('duplicate-type');
        expect(code('type List(a) := [A(a)]')).toBe('duplicate-type');
    });
    it('are no reservation of their tags', () => {
        expect(typeOf('type Maybe := [Some(Int), Nothing]\nMaybe.Some(1)')).toBe('Maybe');
        expect(typeOf('f :: ([Some(Int), Other]) => Int\nfn f(x) { 1 }\nf(Some(2))')).toBe('Int');
    });
    it('need every case matched', () => {
        expect(code('fn f(o) {\n    match o {\n        Some(x) -> x\n    }\n}')).toBe(
            'non-exhaustive-match',
        );
        expect(code('fn f(xs) {\n    match xs {\n        [x, ...rest] -> x\n    }\n}')).toBe(
            'non-exhaustive-match',
        );
        // A list of one length leaves the others to a catch-all.
        expect(
            code('fn f(xs) {\n    match xs {\n        [] -> 0\n        [a, b] -> a\n    }\n}'),
        ).toBe('non-exhaustive-match');
        expect(
            typeOf('fn f(xs) {\n    match xs {\n        [a, b] -> a\n        _ -> 0\n    }\n}'),
        ).toBe('(List(Int)) => Int');
    });
});

describe('exhaustiveness', () => {
    it('needs every case', () => {
        const error = failure(`${color}fn f(c) {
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
fn f(b) {
    match b {
        Box.Box(Color.Red) -> 1
    }
}`),
        ).toBe('non-exhaustive-match');
    });
    it('needs it of a `let` too', () => {
        expect(code(`${color}fn f(c) {\n    let Color.Red = c\n    1\n}`)).toBe(
            'non-exhaustive-match',
        );
    });
    it('keeps the type under a plain catch-all', () => {
        expect(
            typeOf(`${color}fn f(c) {
    match c {
        Color.Red -> Color.Green
        other -> other
    }
}`),
        ).toBe('(Color) => Color');
    });
});

describe('lenses', () => {
    const wrap = 'type W := [W(Int)]\n';
    const two = 'type W := [W(Int), Other]\n';
    const reset = `fn reset(~w) {
    w := W.W(0)
}
fn go(n) {
    let a = n
    reset(~W.W(a))
    a
}`;
    it('replaces the whole value only where there is one case', () => {
        expect(typeOf(`${wrap}${reset}`)).toBe('(Int) => Int');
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
    (process.env.LAMINAR_EXEC ? it : it.skip)(
        'leave no live allocations',
        () => {
            const { code, header } = compileLibrary(source, {
                target: wasm32Emscripten('test'),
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

for (const backend of selectedBackends())
    describe.skipIf(!backendAvailable(backend))(`nominal unions on ${backend}`, () => {
        for (const sample of [
            ...nominalUnionSamples,
            ...wrapperSamples,
            ...linearWrapperSamples,
            ...nominalRestSamples,
        ])
            it.skipIf(!((sample as { backends?: string[] }).backends?.includes(backend) ?? true))(
                sample.name,
                () => expectRun(backend, sample.source, sample),
                120_000,
            );
    });
