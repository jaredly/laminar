/**
 * The printed linear IR of small programs. These snapshots are the documentation of the
 * lowering, so review a change to them by reading it. Each program must also give what the
 * reference evaluator gives. The first cases are current-syntax versions of those in
 * src/value-passing/decompose.test.ts.
 */
import { describe, expect, it } from 'bun:test';
import { testPlatformDirectory } from './platforms/test-platform.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runJs } from '../src/backends/js/emit.ts';
import { checkSource, compileLinear, CompileError } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { printLinearProgram } from '../src/linear-ir/print-linear.ts';
import { referenceRun } from './backend/reference-run.ts';
import { internalOutputBindings } from './backend/internal-output.ts';

const pureOptions = { pure: true, serviceBindings: internalOutputBindings() };
import { normalize } from './backend/backends.ts';
import { checkedEntry } from './backend/checked-entry.ts';

const inc = 'fn inc(~x) {x := x + 1}\n';
const first = 'fn first(~(x, y)) ~x\n';

const point = 'type Point = {x: Int, y: Int}\n';
const line = `${point}type Line = {from: Point, to: Point}\n`;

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
    'assigning over a wrapper that is partly moved out': `type Pair = {a: String, b: String}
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
    'the characters of a string': `match String.charList("é😀") {
    [first, ...rest] -> (first, rest)
    [] -> ('?', [])
}`,
    'copying a record': `{
    let r = {a: 1, b: (2, "c")}
    (dup(~r), r)
}`,
    'scalars of every kind': `{
    let w = U8.fromInteger(300)
    let flipped = bitNot(dup(~w))
    (w, flipped, -2.5, 'c', Char.code('c'), 9007199254740993, "text", false)
}`,
};

/**
 * Lenses as values: a focus, and a `back` that puts a new one in and returns what the lens
 * borrowed from. `back` is a `lambda` only where a lens leaves a function or joins another.
 * Anywhere else its code is written where the lens is used.
 */
const lensPrograms: Record<string, string> = {
    "the plan's first example": `${inc}{
    let m = (1, 5)
    inc(~fst(~m))
    m
}`,
    "the plan's second example, a function returning one of two lenses": `fn pick(side, ~(a, b)) ~(match side {
    true -> a
    false -> b
})
{
    let m = (1, 5)
    pick(true, ~m) := 20
    pick(false, ~m) := 30
    m
}`,
    'choosing by a constructor': `type Side = [Left, Right]
fn f(side, ~(a, b)) ~(match side {
    Left -> a
    Right -> b
})
{
    let x = (1, 5)
    f(Left, ~x) := 10
    f(Right, ~x) := 20
    x
}`,
    '`fst` of a tuple of lenses': `${inc}{
    let a = 1
    let b = 5
    inc(~fst(~(a, b)))
    (a, b)
}`,
    '`fst` of two `fst`s': `${inc}{
    let a = (1, 2)
    let b = (5, 6)
    inc(~fst(~(fst(~a), fst(~b))))
    (a, b)
}`,
    'the old value of a `fst`': `{
    let m = (1, 2)
    let n = fst(~m) := 5
    (m, n)
}`,
    'a function that returns a lens': `${first}${inc}{
    let m = (3, 5)
    inc(~first(~m))
    m
}`,
    'a function that returns what another returns': `${first}fn again(~p) ~first(~p)
{
    let m = (1, 2)
    again(~m) := 3
    m
}`,
    'a lens on a lens': `${first}${inc}fn deep(~p) ~first(~first(~p))
{
    let m = ((3, 5), 6)
    inc(~deep(~m))
    m
}`,
    'a lens that borrows nothing': `fn fresh() ~{lens v <- 2
    v}
{
    let m = 1
    let old = fresh() := 4
    (m, old)
}`,
    'work before and beside a lens result': `${inc}fn at_first(~(a, n)) ~{
    inc(~n)
    a
}
{
    let p = (1, 2)
    inc(~at_first(~p))
    p
}`,
    'a lens result after a call that returns a lens': `fn counted(~(p, count)) ~{
    count := count + 1
    fst(~p)
}
{
    let p = (1, 2)
    let count = 0
    counted(~(p, count)) := 10
    (p, count)
}`,
    'a computed loan': `${first}{
    let pair = (1, 2)
    {
        let focus = ~first(~pair)
        focus := focus + 6
    }
    pair
}`,
    'a loan on a tuple of places': `{
    let x = 1
    let y = 2
    {
        let m = ~(x, y)
        m := (4, 5)
    }
    (x, y)
}`,
    'a loan returned from the function that made it': `${first}fn scoped(~p) ~{
    let f = ~first(~p)
    f
}
{
    let m = (1, 2)
    scoped(~m) := 3
    m
}`,
    'assigning a tuple of places': `{
    let x = 1
    let y = 2
    (x, y) := (4, 5)
    (x, y)
}`,
    'a joined lens bound to a name': `{
    let x = 1
    let y = 2
    {
        let f = ~{match true {
            true -> x
            false -> y
        }}
        f := f + 10
    }
    (x, y)
}`,
    'a joined lens whose arm does something first': `{
    let x = 1
    let y = 2
    let count = 0
    {match false {
        true -> x
        false -> {
            count := count + 1
            y
        }
    }} := 7
    (x, y, count)
}`,
    'a sibling of the owners changes while a joined lens is open': `{
    let p = (1, 2, 3)
    {
        let (a, b, c) = ~p
        {match true {
            true -> a
            false -> b
        }} := {
            c := c + 1
            4
        }
    }
    p
}`,
    'joining lenses on different values': `${first}{
    let a = (1, 2)
    let b = (3, 4)
    {match false {
        true -> first(~a)
        false -> first(~b)
    }} := 10
    (a, b)
}`,
    'arms that take a value apart differently': `fn whole_or_swapped(b, ~p) ~{match b {
    true -> p
    false -> {
        let (x, y) = ~p
        (y, x)
    }
}}
{
    let pair = (1, 2)
    whole_or_swapped(false, ~pair) := (3, 4)
    pair
}`,
    'matches inside matches that give a lens': `fn nested(i, j, ~(a, b), ~c) ~{match i {
    true -> {match j {
        true -> a
        false -> b
    }}
    false -> c
}}
{
    let p = (1, 2)
    let c = 3
    nested(true, false, ~p, ~c) := 20
    (p, c)
}`,
    'a field chosen by a match': `{
    let r = {x: 1, y: 2, z: 3}
    {match true {
        true -> r.x
        false -> r.y
    }} := dup(~r.z)
    r
}`,
    'a lens on a field, returned': `fn get_x(~r) ~r.x
{
    let r = {x: 1, y: 2}
    get_x(~r) := 10
    r
}`,
    'a constructor lens': `type Count = Int
fn reset(~c) {
    c := Count.(0)
}
{
    let a = 5
    reset(~Count.(a))
    a
}`,
    'a constructor pattern on a lens parameter': `type Count = Int
bump :: (~Count) => ()
fn bump(~Count.(n)) {
    n := n + 1
}
{
    let c = Count.(1)
    bump(~c)
    c
}`,
    'a borrowed match': `{
    let x = Some(1)
    match ~x {
        Some(n) -> {
            n := n + 1
            ()
        }
        None -> ()
    }
    x
}`,
    'a borrowed match that changes the first element of a list': `${inc}{
    let x = [1, 3, 5]
    match ~x {
        [] -> ()
        [a, ..._] -> inc(~a)
    }
    x
}`,
    'a borrowed match that recurses into the tail': `fn bump(~xs) {
    match ~xs {
        [] -> ()
        [h, ...t] -> {
            h := h + 1
            bump(~t)
        }
    }
}
{
    let a = [1, 2, 3]
    bump(~a)
    a
}`,
    'a borrowed match that gives a lens on one of two owners': `fn get(~o, ~d) ~{match ~o {
    Some(n) -> n
    None -> d
}}
{
    let o = Some(1)
    let d = 0
    get(~o, ~d) := 5
    (o, d)
}`,
    'the second element of a list, or a default': `${inc}fn second(~xs, ~d) ~{
    match ~xs {
        [_, h, ..._] -> h
        _ -> d
    }
}
{
    let x = [1, 3]
    let d = 0
    inc(~second(~x, ~d))
    (x, d)
}`,
    'a temporary lens': `{
    let seen = 0
    {lens v <- 1
        seen := seen + v} := 10
    seen
}`,
    'a temporary lens with a pattern, whose cleanup puts storage back': `fn flipped(~x) ~{lens (a, b) <- x
    x := (b, a)}
{
    let x = (1, 2)
    flipped(~x) := (3, 4)
    x
}`,
    'a temporary lens that is never written': `{
    let count = 0
    {
        let _ = ~{lens v <- 1
            count := count + v}
        ()
    }
    count
}`,
    'an alias of a temporary lens, assigned through other storage': `{
    let x = 2
    let seen = 0
    {
        let y = ~{lens b <- 10
            seen := b}
        y := x := dup(~y)
    }
    (x, seen)
}`,
    'temporary lenses in the arms of a match': `{
    let seen = 0
    {match true {
        true -> {lens v <- 1
            seen := v + 1}
        false -> {lens v <- 2
            seen := v + 10}
    }} := 4
    seen
}`,
    'a temporary lens whose cleanup prints': `fn logged(n) ~{lens v <- n
    try {
        print("done \${v}")
    } catch {
        _ -> ()
    }}
{
    let a = logged(1) := {logged(2) := 3
    4}
    a
}`,
};

/**
 * Function values. A closure is a `lambda`, which moves its captures in and is called once.
 * Every function value has one calling convention, so a call of one prints as any call does.
 */
const closurePrograms: Record<string, string> = {
    'a closure that captures a value': `{
    let k = 2
    let scale = fn (x) { x * k }
    scale(21)
}`,
    'a closure that captures nothing and takes nothing': `{
    let make = fn () { 1 }
    make()
}`,
    'a capture that the body does not use': `{
    let s = "gone"
    let f = fn () {
        let _ = s
        1
    }
    f()
}`,
    'a closure that moves a record in and changes it': `{
    let r = {a: 1, b: "s"}
    let f = fn () {
        let q = r
        q.a := 5
        q
    }
    f()
}`,
    'patterns as the parameters of a closure': `{
    let k = 1
    let f = fn ((a, _), {x, y}) { a + x + y + k }
    f((1, 2), {x: 3, y: 4})
}`,
    'a closure with lens parameters and a capture': `{
    let k = 1
    let f = fn (~a, n, ~b) {
        a := b := a
        n + k
    }
    let x = 1
    let y = 2
    (f(~x, 5, ~y), x, y)
}`,
    'calling a parameter': `fn apply(f, x) { f(x) }
fn double(n) { n * 2 }
{
    let k = 5
    (apply(double, 4), apply(fn (y) { y + k }, 4))
}`,
    'function parameters that borrow a lens': `twice :: ((~Int) => (), (~Int) => (), ~Int) => ()
fn twice(f, g, ~x) {
    f(~x)
    g(~x)
}
${inc}{
    let n = 0
    let step = 5
    twice(inc, fn (~y) { y := y + step }, ~n)
    n
}`,
    'a function that makes a closure': `fn adder(k) { fn (x) { x + k } }
{
    let add = adder(3)
    add(4)
}`,
    'closures inside closures': `{
    let a = 1
    let b = 2
    let f = fn () {
        let g = fn () { a + b }
        g()
    }
    f()
}`,
    'closures made by a recursion': `build :: (Int) => (Int) => Int
fn build(n) {
    match (dup(~n) == 0) {
        true -> fn (x) { x }
        false -> {
            let rest = build(dup(~n) - 1)
            fn (x) { rest(x + n) }
        }
    }
}
{
    let f = build(2)
    f(0)
}`,
    'a closure chosen by a match, whose arms capture different things': `fn pick(flag) {
    let s = "a"
    let t = "b"
    let f = match flag {
        true -> fn () { s }
        false -> fn () { t }
    }
    f()
}
(pick(true), pick(false))`,
    'a native with a lens parameter as a value': `{
    let copy = dup
    let m = (1, 2)
    (copy(~m), m)
}`,
    'a native whose result is a lens as a value': `{
    let get = fst
    let m = (1, 2)
    get(~m) := 3
    m
}`,
    'a function that returns a lens as a value': `${first}fn through(f, ~p) ~f(~p)
{
    let m = (1, 2)
    through(first, ~m) := 7
    m
}`,
    'a closure that returns a lens': `{
    let second = fn (~(a, b)) ~b
    let m = (1, 2)
    second(~m) := 5
    m
}`,
    'a put-back that calls a closure': `fn mapped(~x, f) ~{lens v <- dup(~x)
    x := f(v)}
{
    let m = 1
    let n = 100
    mapped(~m, fn (y) { y + n }) := 5
    m
}`,
    'a closure called by one arm of a lens-valued match': `at :: (Bool, ~(Int, Int), (Int) => Int) => ~Int
fn at(flag, ~(a, b), k) ~{match flag {
    true -> {lens v <- dup(~a)
        a := k(v)}
    false -> b
}}
{
    let p = (1, 2)
    let n = 10
    at(true, ~p, fn (x) { x + n }) := 5
    p
}`,
    'the branch not taken keeps a closure': `${first}{
    let k = 3
    let p = (1, fn () { k })
    first(~p) := 5
    let (n, f) = p
    (n, f())
}`,
    'wrapping a function in the one it replaces': `wrap :: (~((Int) => Int)) => ()
fn wrap(~f) {
    let old = f
    f := fn (x) { old(x) + 1 }
    ()
}
{
    let g = fn (x) { x * 2 }
    wrap(~g)
    wrap(~g)
    g(5)
}`,
    'a closure in a constructor, matched by reference': `{
    let k = 2
    let o = Some(fn () { k })
    match ~o {
        Some(f) -> {
            let old = f
            f := fn () { 9 }
            old()
        }
        None -> 0
    }
}`,
};

/** Natives that can fail, so the entry is run inside a `try`, which wraps its result. */
const vectorPrograms: Record<string, string> = {
    'a closure that moves a vector in and changes it': `{
    let v = [:1, 2:]
    let set = fn (n) {
        let w = v
        w[0] := n
        w
    }
    set(9)
}`,
    'writing an element of a vector': `{
    let v = [:1, 2:]
    let old = v[1] := 5
    (old, v)
}`,
    'a function that returns an element lens': `fn at(i, ~v) ~v[i]
{
    let v = [:1, 2:]
    at(0, ~v) := 7
    (Vector.size(~v), dup(~v[1]), v)
}`,
    'an element of an element': `{
    let v = [:[:1:], [:2, 3:]:]
    v[1][0] := 9
    v
}`,
    'a slice, written and swapped through': `{
    let v = [:1, 2, 3, 4:]
    {
        let s = ~Vector.slice(1, 3, ~v)
        s[0] := 20
        Vector.swapElements(0, 1, ~s)
    }
    v
}`,
    'an array of copies': `{
    let v = Vector.array(2, [:0:])
    v[1][0] := 1
    v
}`,
};

describe('printed linear IR', () => {
    const groups = [
        ...Object.entries(programs).map(([name, source]) => ({ name, source, wrap: false })),
        ...Object.entries(lensPrograms).map(([name, source]) => ({ name, source, wrap: false })),
        ...Object.entries(closurePrograms).map(([name, source]) => ({ name, source, wrap: false })),
        ...Object.entries(vectorPrograms).map(([name, source]) => ({ name, source, wrap: true })),
    ];
    for (const { name, source, wrap } of groups)
        it(name, () => {
            const checked = wrap ? checkedEntry(source, pureOptions) : source;
            const program = compileLinear(checked, pureOptions);
            expect(`\n${source}\n---\n${printLinearProgram(program)}\n`).toMatchSnapshot();
            let output = '';
            const result = runJs(program, { stdout: (text) => (output += text) });
            const reference = referenceRun(checkSource(checked, pureOptions));
            expect(normalize(result)).toEqual(normalize(reference.result));
            expect(output).toBe(reference.output);
        });
});

describe('natives that can fail', () => {
    const caught = (body: string) => `try {\n${body}\n} catch {\n    _ -> ()\n}`;

    it("stops at the one that fails, with the reference's output", () => {
        const source = caught(`    print("a")
    let quotient = 7 / 2
    write("b")
    assert(quotient == 3)`);
        const program = compileLinear(source, pureOptions);
        expect(printLinearProgram(program)).toMatchSnapshot();
        let written = '';
        runJs(program, { stdout: (text) => (written += text) });
        expect(written).toBe(referenceRun(checkSource(source, pureOptions)).output);
    });

    /** Each caught by name, and what the handler is given shown, as the reference shows it. */
    const failures: [name: string, expression: string, label: string, shown: string][] = [
        ['division by zero', '1 / 0', 'DivisionByZero', ''],
        ['a remainder by zero', '1 % 0', 'DivisionByZero', ''],
        ['a negative shift', 'bitShiftLeft(U8.fromInteger(1), 0 - 1)', 'NegativeShift(n)', '${n}'],
        ['a code that no Char has', 'Char.fromCode(0 - 1)', 'InvalidCharCode(n)', '${n}'],
        ['a Float with no Int', 'Float.round(Float.fromInt(9000000000000000000) * 4.0)', 'IntConversion(f)', '${f}'], // prettier-ignore
        ['a panic', 'panic("no")', 'Panic(text)', '${text}'],
        ['a failed assertion', 'assert(false)', 'AssertionFailed(text)', '${text}'],
        ['a negative array length', 'Vector.array(0 - 1, 0)', 'InvalidArrayLength(n)', '${n}'],
        ['an array too large', 'Vector.array(3000000000, 0)', 'ResourceLimit(text)', '${text}'],
        ['an index past the end', '{let v = [:1:]\n v[1] := 2}', 'IndexOutOfBounds(e)', '${e.index} of ${e.length}'], // prettier-ignore
        ['a swap past the end', '{let v = [:1:]\n Vector.swapElements(0, 5, ~v)}', 'IndexOutOfBounds(e)', '${e.index} of ${e.length}'], // prettier-ignore
        ['a slice that is not one', '{let v = [:1:]\n let s = ~Vector.slice(1, 0, ~v)\n ()}', 'InvalidSlice(e)', '${e.start} ${e.end} ${e.length}'], // prettier-ignore
    ];
    for (const [name, expression, label, shown] of failures)
        it(`gives the handler the error of ${name}`, () => {
            // `array` throws two errors, and a `catch` that names every one has no other arm.
            const other = expression.startsWith('Vector.array') ? '\n    _ -> "another"' : '';
            const source = `try {
    let _ = ${expression}
    "none"
} catch {
    ${label} -> "caught ${shown}"${other}
}`;
            const result = runJs(compileLinear(source, pureOptions));
            const reference = referenceRun(checkSource(source, pureOptions));
            expect(String(reference.result)).toStartWith('caught');
            expect(normalize(result)).toEqual(normalize(reference.result));
        });

    it('gives the handler the error of a host that cannot write', () => {
        const source = `try {
    print("a")
    "wrote"
} catch {
    IoError(e) -> "\${e.operation} \${e.resource}: \${e.message}"
}`;
        const stdout = () => {
            throw Error('closed');
        };
        const result = runJs(compileLinear(source, pureOptions), {
            stdout,
        });
        expect(result).toBe('print stdout: closed');
        expect(
            executeTypedProgram(checkSource(source, pureOptions), {
                stdout,
            }),
        ).toBe('print stdout: closed');
    });

    it('ends the run if the host provides no output', () => {
        expect(() => runJs(compileLinear(caught('    print("a")'), pureOptions))).toThrow(
            'The host does not provide `stdout`',
        );
    });
});

it('reads an immutable binding directly and through explicit dup', () => {
    for (const expression of ['n', 'dup(~n)'])
        expect(normalize(runJs(compileLinear(`{let n = 1\n ${expression}}`)))).toEqual(1);
});

describe('what is not supported yet', () => {
    const cases: [construct: string, source: string][] = [
        ['the native `heapsize`', 'heapsize()'],
        ['dependencies', 'fn answer() { 42 }\n{\n    inject value = answer\n    #value()\n}'],
        ['constants', 'const n = 1\nn'],
        ['read-only lenses', 'fn read(~n) { !n + 0 }\n{let mut n = 1\n read(~n)}'],
        ['read-only lenses', '{let pair = (1, 2)\n match ~pair { (a, b) -> !a + !b }}'],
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
});

it('lowers owned reads the same way in dual and pure source', () => {
    const dual = compileLinear('{let mut n = 1\n n}');
    const pure = compileLinear('{let n = 1\n n}', { pure: true });
    expect(printLinearProgram(dual)).toEqual(printLinearProgram(pure));
});

// Phase 8 of docs/done/allow-toplevel-errors.md: in defer mode a top-level expression may
// throw beyond the entry's empty row. The linear/JS backend does not report an uncaught error
// yet, so it says so rather than failing as an internal lowering fault.
describe('a top-level expression that throws', () => {
    const callThrows = 'type E = [Gone]\nfn f() { throw Gone }\nf()';
    const alwaysThrows = 'type E = [Gone]\nthrow Gone';
    const unsupported = (source: string, construct: string) => {
        let thrown: unknown;
        try {
            compileLinear(source, { pure: true, typeErrors: 'defer' });
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBeInstanceOf(CompileError);
        expect((thrown as CompileError).code).toBe('unsupported-linear');
        expect((thrown as CompileError).message).toContain(construct);
        expect((thrown as CompileError).message).not.toContain('linear-lowering');
        return thrown as CompileError;
    };

    it('is unsupported when a call throws', () => {
        const error = unsupported(callThrows, 'a top-level expression that throws');
        expect(error.location?.line).toBe(3);
    });

    it('is unsupported when the expression always throws', () => {
        const error = unsupported(alwaysThrows, 'a top-level expression that always throws');
        expect(error.location?.line).toBe(2);
    });

    it('still fails earlier in strict mode', () => {
        for (const source of [callThrows, alwaysThrows]) {
            let thrown: unknown;
            try {
                compileLinear(source, { pure: true, typeErrors: 'strict' });
            } catch (error) {
                thrown = error;
            }
            expect(thrown).toBeInstanceOf(CompileError);
            expect((thrown as CompileError).code).toBe('uncaught-error');
            expect((thrown as CompileError).code).not.toBe('unsupported-linear');
        }
    });

    it('the run command reports it and exits nonzero', async () => {
        const directory = mkdtempSync(join(tmpdir(), 'laminar-linear-uncaught-'));
        try {
            const file = join(directory, 'main.lm');
            writeFileSync(file, callThrows);
            const run = Bun.spawn(
                [
                    process.execPath,
                    join(import.meta.dir, '../cli/laminar.ts'),
                    'run',
                    file,
                    '--platform',
                    testPlatformDirectory,
                    '--target',
                    'js',
                    '--pure',
                ],
                { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
            );
            const [stdout, stderr, status] = await Promise.all([
                new Response(run.stdout).text(),
                new Response(run.stderr).text(),
                run.exited,
            ]);
            expect(stdout).toBe('');
            expect(stderr).toContain('unsupported-linear');
            expect(stderr).toContain('a top-level expression that throws');
            expect(status).toBe(1);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    }, 60_000);
});
