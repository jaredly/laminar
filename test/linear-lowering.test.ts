/**
 * The printed linear IR of small programs. These snapshots are the documentation of the
 * lowering, so review a change to them by reading it. Each program must also give what the
 * reference evaluator gives. The first cases are current-syntax versions of those in
 * src/value-passing/decompose.test.ts.
 */
import { describe, expect, it } from 'bun:test';
import { runJs } from '../src/backends/js/emit.ts';
import { checkSource, compileLinear, CompileError } from '../src/compiler.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { referenceRun } from './backend/reference-run.ts';
import { normalize } from './backend/backends.ts';

const inc = 'fn inc(~x) {x := x + 1}\n';

const point = 'type Point := {x: Int, y: Int}\n';
const line = `${point}type Line := {from: Point, to: Point}\n`;

const programs: Record<string, string> = {
    number: '1',
    unit: '()',
    let: '{\n    let x = 2\n    x\n}',
    tuple: '(1, 2)',
    'tuple let': '{\n    let (x, y) = (1, 2)\n    x\n}',
    'an ignored statement': '{\n    5\n    2\n}',
    shadowing: '{\n    let x = 2\n    let x = 3\n    x\n}',
    'an inner block shadowing':
        '{\n    let x = 1\n    {\n        let x = 2\n        3\n    }\n    x\n}',
    swap: '{\n    let x = 2\n    x := 3\n    x\n}',
    'an update': '{\n    let x = 1\n    x := x + 1\n    x\n}',
    'the old value of a swap': '{\n    let x = 1\n    (x := 2, x := 3, x)\n}',
    'assigning through an alias': `{
    let x = 1
    {
        let y = ~x
        y := 2
        ()
    }
    x
}`,
    'two aliases, swapping through each other': `{
    let x = 1
    let a = 2
    {
        let y = ~x
        let b = ~a
        y := b := 4
        ()
    }
    (a, x)
}`,
    'aliases of the parts of a tuple': `{
    let m = (1, 5)
    let n = {
        let (x, y) = ~m
        x := 2
        y := 4
    }
    (m, n)
}`,
    'assigning a tuple of places': `{
    let x = 1
    let y = 2
    (x, y) := (4, 5)
    (x, y)
}`,
    'a lens argument': `${inc}{
    let m = 5
    (inc(~m), m)
}`,
    "the plan's first example, without fst": `${inc}{
    let m = 1
    inc(~m)
    m
}`,
    'a lens argument that is part of a tuple': `${inc}{
    let m = (1, 5)
    {
        let (a, b) = ~m
        inc(~a)
    }
    m
}`,
    'a tuple of lenses as an argument': `fn rotate(~(a, b, c)) {
    a := b := c := a
    ()
}
{
    let x = 1
    let y = 2
    let z = 3
    rotate(~(x, y, z))
    (x, y, z)
}`,
    'several lens parameters': `fn swap_both(~a, n, ~b) {
    a := b := a
    n
}
{
    let x = 1
    let y = 2
    let r = swap_both(~x, 3, ~y)
    (r, x, y)
}`,
    'passing a lens parameter on': `${inc}fn twice(~x) {
    inc(~x)
    inc(~x)
}
{
    let n = 0
    twice(~n)
    n
}`,
    'an owned pattern parameter': `fn second((_, b), c) (b, c)
second((1, 2), 3)`,
    'a list match': `match [1] {
    [] -> 5
    [a] -> a + 1
    [a, ...b] -> 7
}`,
    constructors: `{
    let x = Some(2)
    x := None
    x
}`,
    'a match that updates one of two places': `{
    let a = 1
    let b = 2
    let name = match Some(3) {
        Some(n) -> {
            a := n
            "some"
        }
        None -> {
            b := 9
            "none"
        }
    }
    (a, b, name)
}`,
    'a match that only updates': `fn clamp(~x) {
    match (dup(~x) > 10) {
        true -> {
            x := 10
            ()
        }
        false -> ()
    }
}
{
    let n = 12
    clamp(~n)
    n
}`,
    'a match that moves a value on one side only': `fn pick(c, a, b) {
    match c {
        true -> a
        false -> b
    }
}
pick(true, (1, 2), (3, 4))`,
    'a match that updates part of a tuple': `{
    let pair = (1, 2)
    {
        let (a, b) = ~pair
        match true {
            true -> {
                a := 5
                ()
            }
            false -> ()
        }
        b := 7
    }
    pair
}`,
    'a match that takes a tuple apart on one side': `{
    let pair = ((1, 2), 3)
    match true {
        true -> {
            let ((x, _), z) = ~pair
            x := dup(~z)
            ()
        }
        false -> ()
    }
    pair
}`,
    'a match on literals': `fn name(n) {
    match n {
        0 -> "zero"
        1 -> "one"
        _ -> "many"
    }
}
(name(0), name(1), name(5))`,
    recursion: `fn count(n) {
    match dup(~n) {
        0 -> 0
        _ -> count(n - 1)
    }
}
count(3)`,
    'recursion through a lens': `fn add_up(n, ~total) {
    match dup(~n) {
        0 -> ()
        _ -> {
            total := total + dup(~n)
            add_up(n - 1, ~total)
        }
    }
}
{
    let total = 0
    add_up(4, ~total)
    total
}`,
    'mutual recursion': `fn even(n) {
    match (dup(~n) == 0) {
        true -> true
        false -> odd(n - 1)
    }
}
fn odd(n) {
    match (dup(~n) == 0) {
        true -> false
        false -> even(n - 1)
    }
}
even(4)`,
    'a type-changing assignment': `fn set(~(x, y)) {
    x := true
    ()
}
{
    let a = 1
    let b = 3
    set(~(a, b))
    (a, b)
}`,
    'a record, laid out in name order': '{y: true, x: 1}',
    'an empty record': '{}',
    'a record pattern that names every field': `{
    let {y, x} = {x: 1, y: 2}
    (y, x)
}`,
    'a record pattern that leaves fields out': `{
    let {b} = {a: 1, b: 2, c: 3}
    b
}`,
    'a record pattern that binds the other fields': `{
    let {a, ...others} = {a: 1, b: 2, c: 3}
    (a, others)
}`,
    'a field of a record that may have more': `fn get_x(r) r.x
get_x({x: 1, y: 2})`,
    'matching records': `fn show(r) {
    match r {
        {a: 0, b: _} -> "zero"
        {a, b} -> "\${a}, \${b}"
    }
}
(show({a: 0, b: "x"}), show({a: 1, b: "y"}))`,
    'moving fields out of a record': `{
    let r = {a: {b: 7}, c: 2}
    (r.c, r.a.b)
}`,
    'moving a field out and putting one back': `{
    let r = {name: "a", other: "b"}
    let name = r.name
    r.name := "\${name}!"
    r
}`,
    'exchanging two fields': `{
    let p = {a: 1, b: 2}
    (p.a, p.b) := (p.b, p.a)
    p
}`,
    'a lens on a field': `${inc}{
    let r = {x: 1, y: 10}
    inc(~r.x)
    r.x := r.x + 5
    r
}`,
    'aliases of the fields of a record': `{
    let r = {x: 1, y: 10}
    {
        let {x, y} = ~r
        x := y := x
    }
    r
}`,
    'a record pattern on a lens parameter': `${inc}fn bump_x(~{x, y}) {
    inc(~x)
    2
}
{
    let r = {x: 1, y: 10}
    (bump_x(~r), r)
}`,
    'a lens on a field of a record that may have more': `${inc}fn bump(~r) {
    inc(~r.x)
}
{
    let r = {x: 1, y: 2}
    bump(~r)
    r
}`,
    'updating a record': `{
    let r = {x: 1, y: 2}
    {...r, x = 10, z: 3}
}`,
    'updating a record that may have more fields': `fn reset(r) {...r, x = 0}
reset({x: 2, y: 3})`,
    'adding a field to a record that may have any': `fn tag(r) {...r, z: 1}
tag({y: 3})`,
    'removing a field from a record that may have more': `fn without(r) {...r, -x}
without({x: 2, y: 3})`,
    'merging records': `{
    let a = {x: 1}
    let b = {y: 2}
    {...a, ...b, z: 3}
}`,
    'an update that replaces a partly moved field': `{
    let r = {a: {c: "c", d: "d"}, b: "b"}
    let c = r.a.c
    (c, {...r, -a})
}`,
    'a match that replaces a field on one side': `fn set(c) {
    let r = {a: 1, b: 2}
    match c {
        true -> {
            r.a := 5
            ()
        }
        false -> ()
    }
    r
}
(set(true), set(false))`,
    'a match that moves a field on one side': `fn pick(c) {
    let r = {a: "a", b: "b"}
    match c {
        true -> r.a
        false -> "no"
    }
}
(pick(true), pick(false))`,
    'a match between updates of a record that is already apart': `fn set(c) {
    let r = {a: 1, b: 2}
    r.b := 3
    match c {
        true -> {
            r.a := 5
            ()
        }
        false -> ()
    }
    r
}
(set(true), set(false))`,
    'writing a field of a wrapped record': `${point}{
    let p = Point.{x: 1, y: 2}
    p.x := p.x + dup(~p.y)
    p
}`,
    'reading through nested wrappers': `${line}sum :: (Line) => Int
fn sum(l) {
    l.from.x + l.to.y
}
sum(Line.{from: {x: 1, y: 2}, to: {x: 3, y: 4}})`,
    'a lens through nested wrappers': `${line}${inc}go :: (~Line) => ()
fn go(~l) {
    inc(~l.from.x)
}
{
    let l = Line.{from: {x: 1, y: 2}, to: {x: 3, y: 4}}
    go(~l)
    l
}`,
    'a record pattern matching a wrapper': `${point}sum :: (Point) => Int
fn sum(p) {
    match p {
        {x, y} -> x + y
    }
}
sum(Point.{x: 1, y: 2})`,
    'updating what a wrapper holds, and wrapping it again': `${point}fn make() { Point.{x: 1, y: 2} }
Point.{...make(), y = 7}`,
    'assigning over a wrapper that is partly moved out': `type Pair := {a: String, b: String}
{
    let p = Pair.{a: "a", b: "b"}
    let a = p.a
    p := Pair.{a: "\${a}!", b: "c"}
    p
}`,
    'a match that updates a wrapper in both arms, in different ways': `${point}fn change(c) {
    let p = Point.{x: 1, y: 2}
    match c {
        true -> {
            let x = p.x
            p.x := x + 1
            ()
        }
        false -> {
            p := Point.{x: 0, y: 0}
            ()
        }
    }
    p
}
(change(true), change(false))`,
    'interpolating values of every kind': `{
    let s = "in"
    let n = 3
    "<\${s}> \${n} \${'c'} \${true} \${2.5} \\\${literal}"
}`,
    'extending a string': `{
    let s = "a"
    s := "\${s}b"
    s
}`,
    'matching strings': `fn name(s) {
    match s {
        "" -> 0
        "a" -> 1
        _ -> 2
    }
}
(name(""), name("a"), name("ab"))`,
    'the characters of a string': `match charList("é😀") {
    [first, ...rest] -> (first, rest)
    [] -> ('?', [])
}`,
    'copying a record': `{
    let r = {a: 1, b: (2, "c")}
    (dup(~r), r)
}`,
    'scalars of every kind': `{
    let w = toU8(300)
    let flipped = bitNot(dup(~w))
    (w, flipped, -2.5, 'c', charCode('c'), 9007199254740993, "text", false)
}`,
};

describe('printed linear IR', () => {
    for (const [name, source] of Object.entries(programs))
        it(name, () => {
            const program = compileLinear(source);
            expect(`\n${source}\n---\n${printLinearProgram(program)}\n`).toMatchSnapshot();
            expect(normalize(runJs(program))).toEqual(
                normalize(executeTypedProgram(checkSource(source))),
            );
        });
});

describe('natives that can fail', () => {
    const caught = (body: string) => `try {\n${body}\n} catch {\n    _ -> ()\n}`;

    it("runs a `try` that ends an entry as its body, with the reference's output", () => {
        const source = caught(`    print("a")
    let quotient = 7 / 2
    write("b")
    assert(quotient == 3)`);
        const program = compileLinear(source);
        expect(printLinearProgram(program)).toMatchSnapshot();
        let written = '';
        runJs(program, { stdout: (text) => (written += text) });
        expect(written).toBe(referenceRun(checkSource(source)).output);
    });

    it('aborts the run, and does not give what the handler would have', () => {
        for (const [body, message] of [
            ['    let q = 1 / 0\n    ()', /division by zero.*cannot catch/],
            ['    panic("no")', /Panic: no/],
            ['    assert(false)', /AssertionFailed/],
        ] as const)
            expect(() => runJs(compileLinear(caught(body)))).toThrow(message);
    });
});

describe('what is not supported yet', () => {
    const cases: [construct: string, source: string][] = [
        ['closures', '{\n    let f = fn (x) x\n    1\n}'],
        ['indirect calls', 'fn id(x) x\n{\n    let f = id\n    f(1)\n}'],
        ['lens results', 'fn first(~(a, b)) ~a\n1'],
        ['the native `fst`', '{\n    let m = (1, 2)\n    fst(~m) := 3\n    m\n}'],
        [
            'constructor lenses',
            'type Count := Int\nfn reset(~c) {\n    c := Count.(0)\n}\n{\n    let a = 5\n    reset(~Count.(a))\n    a\n}',
        ],
        [
            'computed loans',
            '{\n    let x = 1\n    let y = 2\n    {\n        let m = ~(x, y)\n        m := (4, 5)\n    }\n    (x, y)\n}',
        ],
        [
            'borrowed matches',
            '{\n    let x = Some(1)\n    match ~x {\n        Some(n) -> {\n            n := 2\n            ()\n        }\n        None -> ()\n    }\n    x\n}',
        ],
        ['`throw`', 'try {\n    throw Bad(1)\n} catch {\n    _ -> ()\n}'],
        [
            '`try`',
            '{\n    let x = try {\n        1 / 0\n    } catch {\n        _ -> 2\n    }\n    x\n}',
        ],
        ['dual mode', '// laminar: dual\n1'],
    ];
    for (const [construct, source] of cases)
        it(`rejects ${construct}: ${JSON.stringify(source)}`, () => {
            let thrown: unknown;
            try {
                compileLinear(source);
            } catch (error) {
                thrown = error;
            }
            expect(thrown).toBeInstanceOf(CompileError);
            expect((thrown as CompileError).code).toBe('unsupported-linear');
            expect((thrown as CompileError).message).toContain(`does not support ${construct}`);
        });

    it('rejects dual mode when it is requested', () => {
        expect(() => compileLinear('1', { mode: 'dual' })).toThrow('does not support dual mode');
    });
});
