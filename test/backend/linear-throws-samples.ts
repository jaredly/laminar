/**
 * Programs that throw and catch, for the linear backend. The pure-mode ones go through
 * `compileLinear` as any program does. Cleanups print, so the output says when each lens was
 * put back on the way out, and with what; the reference evaluator is the oracle.
 *
 * The shared fixtures in throws-samples.ts and throws-programs.ts are in dual mode, which
 * `compileLinear` rejects, and it is the only mode with owned lenses. `lowerDual` takes them
 * past that: it lowers their typed IR with each shared read as the `dup` that it still is.
 */
import { checkSource } from '../../src/compiler.ts';
import type { LinearProgram } from '../../src/linear-ir/linear-ir.ts';
import { lowerLinearProgram } from '../../src/linear-ir/lower-linear.ts';
import { verifyLinearProgram } from '../../src/linear-ir/verify-linear.ts';
import { internalOutputBindings } from './internal-output.ts';

/** Clears the mark on every shared read, leaving a plain `dup`. */
function withoutSharing(node: unknown): void {
    if (!node || typeof node !== 'object') return;
    if ((node as { op?: unknown }).op === 'call') delete (node as { share?: true }).share;
    Object.values(node).forEach(withoutSharing);
}

/** Check, lower and verify a dual-mode program. */
export function lowerDual(source: string): LinearProgram {
    const typed = structuredClone(
        checkSource(source, { serviceBindings: internalOutputBindings(true) }),
    );
    withoutSharing(typed);
    const program = lowerLinearProgram(typed);
    verifyLinearProgram(program);
    return program;
}

/** What the pure-mode programs share. Its functions are left out of the snapshots. */
export const throwingHeader = `fn say(text) {try {print(text)} catch {_ -> ()}}
fn check(n) { if n > 5 then throw Big(1) else () }
fn logged(name, v) ~{lens x <- v
    try {print("end \${name} \${x}")} catch {_ -> ()}}
fn bump(~x, n) {
    x := x + 1
    check(n)
    x := x + 1
}
`;
export const throwingPrograms: Record<string, string> = {
    'a throw and a catch': `try {throw Bad(1)} catch {Bad(n) -> n}`,
    'a call that may throw, in a function that passes it on': `fn twice(a, b) {
    check(a)
    check(b)
}
(try {twice(1, 9)
 0} catch {Big(n) -> n})`,
    'a lens parameter keeps what was written before the throw': `{
    let m = 1
    try {bump(~m, 9)} catch {_ -> ()}
    m
}`,
    'a try that ends with one call': `fn run(n) {
    let m = 1
    let r = try {
        bump(~m, n)
        "done"
    } catch {Big(_) -> "caught"}
    (r, m)
}
(run(1), run(9))`,
    'held lenses are put back, newest first, on the way out': `fn deep(n) {
    let a = ~logged("a", 1)
    let b = ~logged("b", 2)
    check(n)
    a := 10
    b := 20
    ()
}
fn run(n) {
    try {deep(n)
    say("returned")} catch {Big(_) -> say("caught")}
}
{
    run(1)
    run(9)
}`,
    'a loan from outside a match, put back after it on the way out': `fn pick(flag, n) {
    let a = ~logged("a", 1)
    let r = match flag {
        true -> {
            check(n)
            10
        }
        false -> 20
    }
    a := r
    ()
}
fn run(flag, n) {
    try {pick(flag, n)} catch {_ -> say("caught")}
}
{
    run(true, 1)
    run(true, 9)
    run(false, 9)
}`,
    'a loan inside an arm and one outside it': `fn pick(flag, n) {
    let a = ~logged("outer", 1)
    match flag {
        true -> {
            let b = ~logged("inner", 2)
            check(n)
            b := 3
            ()
        }
        false -> ()
    }
    a := 4
    ()
}
{
    try {pick(true, 9)} catch {_ -> say("caught")}
    try {pick(true, 1)} catch {_ -> say("caught")}
}`,
    'a try inside a function leaves outer lenses open': `fn run(n) {
    let a = ~logged("a", 1)
    try {
        let b = ~logged("b", 2)
        check(n)
        b := 3
        ()
    } catch {_ -> say("caught")}
    a := 4
    say("end of run")
}
{
    run(1)
    run(9)
}`,
    'two places that throw into one handler': `fn run(a, b) {
    let m = 0
    let r = try {
        bump(~m, a)
        bump(~m, b)
        "none"
    } catch {Big(_) -> "caught"}
    (r, m)
}
(run(9, 1), run(1, 9), run(1, 1))`,
    'a handler that throws': `fn run(n) {
    let a = ~logged("a", 1)
    try {check(n)} catch {Big(v) -> {
        check(v + 10)
        say("not reached")
    }}
    a := 2
    ()
}
{
    try {run(1)} catch {_ -> say("a")}
    try {run(9)} catch {_ -> say("b")}
}`,
    'a computed lens passed to a call that throws': `fn first(~(a, b)) ~a
fn run(n) {
    let p = (1, 2)
    try {bump(~first(~p), n)} catch {_ -> say("caught")}
    p
}
(run(1), run(9))`,
    'a lens result that is never made': `fn guarded(n, ~v) ~{
    check(n)
    v
}
fn run(n) {
    let m = 1
    try {guarded(n, ~m) := 7
    ()} catch {_ -> say("caught")}
    m
}
(run(1), run(9))`,
    'a joined lens whose arm throws': `fn run(flag, n) {
    let a = 1
    let b = 2
    try {
        let x = ~{match flag {
            true -> {
                check(n)
                a
            }
            false -> b
        }}
        x := 10
        ()
    } catch {_ -> say("caught")}
    (a, b)
}
(run(true, 1), run(true, 9), run(false, 9))`,
    'a lens result after a branch that throws': `fn pick(flag, ~a) ~{
    if flag then () else throw Big(2)
    a
}
fn run(flag) {
    let m = 1
    try {pick(flag, ~m) := 5
    ()} catch {_ -> say("caught")}
    m
}
(run(true), run(false))`,
    'a borrowed match that throws builds its owner again': `type Pair := [Pair(Int, Int)]
fn poke(~pair, n) {
    match ~pair {
        Pair(a, b) -> {
            a := n + 0
            check(dup(~a))
            b := 7
            ()
        }
    }
}
fn run(n) {
    let p = Pair(0, 0)
    try {poke(~p, n)} catch {_ -> ()}
    p
}
(run(1), run(9))`,
    'a temporary lens around a throw': `fn run(n) {
    try {
        let t = ~{lens v <- 1
            say("end temporary \${v}")}
        check(n)
        t := 2
        ()
    } catch {_ -> say("caught")}
}
{
    run(1)
    run(9)
}`,
    'an argument that throws after a lens argument is taken': `fn set(~a, n) {
    a := n
    ()
}
fn value(n) {
    check(n + 0)
    0
}
fn run(n) {
    let p = 0
    try {set(~logged("arg", p), value(n))} catch {_ -> say("caught")}
}
{
    run(1)
    run(9)
}`,
    'a slice and an element, held across a failing index': `fn run(i) {
    let v = [:1, 2, 3:]
    try {
        let s = ~Vector.slice(0, 2, ~v)
        s[1] := 10
        s[i] := 20
        ()
    } catch {IndexOutOfBounds(_) -> say("outside")
        _ -> say("other")}
    v
}
(run(0), run(5))`,
    'a vector keeps its changes when an element is missing': `fn grow(~v, i) {
    v[0] := 9
    Vector.swapElements(0, i, ~v)
    v[1] := 8
    ()
}
fn run(i) {
    let v = [:1, 2:]
    try {grow(~v, i)} catch {_ -> say("caught")}
    v
}
(run(1), run(4))`,
    'a closure that may throw': `fn run(n) {
    let m = 5
    let task = fn () {
        check(n)
        m
    }
    try {task()} catch {Big(v) -> v}
}
(run(1), run(9))`,
    'a generic function with a callback that cannot throw and one that can': `fn apply(f, n) f(n)
{
    let a = apply(fn (x) {x}, 3)
    let b = try {apply(fn (x) {
        check(x)
        7
    }, 9)} catch {Big(v) -> v}
    (a, b)
}`,
    'a function that cannot throw where one that may is expected': `fn small(n) { n }
fn big(n) {
    check(n)
    7
}
fn choose(which) {
    if which then small else big
}
fn run(which, n) {
    try {choose(which)(n)} catch {Big(_) -> 0}
}
(run(true, 9), run(false, 9), run(false, 2))`,
    'a native as a value that may throw': `fn apply(f, a, b) f(a, b)
(try {apply(fn (a, b) {a / b}, 6, 0)} catch {_ -> 100})`,
    'a rest arm that throws on what it does not catch': `fn fail(n) {
    check(0)
    match n {
        0 -> {throw A(1)}
        1 -> {throw B(2)}
        _ -> 0
    }
}
fn middle(n) {
    try {fail(n)} catch {
        A(v) -> v
        ...rest -> throw rest
    }
}
fn run(n) {
    try {middle(n)} catch {
        B(v) -> v
        _ -> 99
    }
}
(run(0), run(1), run(2))`,
    'a record field moved out when a call throws': `fn make(n) {
    check(n)
    "new"
}
fn run(n) {
    let r = {name: "old", size: 1}
    try {
        r.name := make(n)
        ()
    } catch {_ -> say("caught")}
    r
}
(run(1), run(9))`,
};
