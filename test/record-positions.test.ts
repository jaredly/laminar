/**
 * Record erasure makes a step to a field the field's position, from the record that the step says
 * it is of. A place can hold records of different shapes over flow, and a row-polymorphic function
 * is specialized at records with different positions, so each program here reads and writes
 * fields whose positions differ between two uses.
 */
import { describe, expect, it } from 'bun:test';
import { nestedBlocks, type Instruction, type IRBlock } from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { expectRun, selectedBackends } from './backend/backends.ts';
import { typedProgram } from './backend/typed-program.ts';

/**
 * Direct Wasm gets some of these programs wrong whatever erasure does: it drops a write through a
 * lens that a function passes on to a nested field, and through a lens of several fields.
 */
const wrongOnWasm = new Set([
    'a row-polymorphic function at two layouts',
    'lens results and lens parameters',
    'borrowed matches and loops',
]);

const samples: { name: string; source: string; expected: unknown }[] = [
    {
        name: 'a place whose record changes shape',
        source: `{
    let mut r = {b: 1, c: 2}
    let mut x = dup(~r.b)
    r := {a: "first", b: "s", c: true}
    let mut y = dup(~r.b)
    r.c := false
    let mut z = dup(~r.c)
    r := {c: 5, z: 1}
    let mut w = dup(~r.c)
    r.c := "str"
    (x, y, z, w, dup(~r.c), dup(~r.z))
}`,
        expected: [1, 's', false, 5, 'str', 1],
    },
    {
        name: 'a nested record that changes shape, and a lens into it',
        source: `{
    let mut s = {inner: {b: 1}, k: 7}
    s.inner.b := "now a string"
    s.inner := {a: 2, b: 3.5}
    s.inner.b = 4.5
    let mut t = dup(~s.inner.b)
    {
        let q = ~s.inner
        q.a := "y"
    }
    (dup(~s.inner.a), t, dup(~s.k))
}`,
        expected: ['y', 4.5, 7],
    },
    {
        name: 'a row-polymorphic function at two layouts',
        source: `fn bump(mut ~r) { r.count = r.count + 1 }
fn swapxy(mut ~r) { r.x = r.y := r.x }
fn deep(mut ~r) { bump(~r.inner)
    dup(~r.tag) }
{
    let mut a = {count: 1, zed: true}
    let mut b = {aa: "x", count: 10, mm: 3.5}
    bump(~a)
    bump(~b)
    let mut c = {x: 1, y: 2, w: "w"}
    let mut d = {a: 0, x: "l", y: "r", z: 9}
    swapxy(~c)
    swapxy(~d)
    let mut t = {tag: "t", inner: {zz: 1, count: 2, aa: 3}}
    let mut u = {aaa: 0, tag: 9, inner: {count: 7}}
    let mut first = deep(~t)
    let mut second = deep(~u)
    (a.count, b.count, b.mm, c.x, c.y, d.x, d.y, first, second, t.inner.count, u.inner.count)
}`,
        expected: [2, 11, 3.5, 2, 1, 'r', 'l', 't', 9, 3, 8],
    },
    {
        name: 'lens results and lens parameters',
        source: `fn lensOf(mut ~r) ~r.value
fn both(mut ~r) ~(r.left, r.right)
fn scoped(mut ~r) ~{
    lens t <- dup(~r.total) + 1
    r.total = t - 1
    r.runs = dup(~r.runs) + 1
    ()
}
{
    let mut p = {value: 1, other: 2}
    let mut q = {a: 5, value: "v"}
    lensOf(~p) := 100
    lensOf(~q) := "w"
    let mut o = {z: 0, right: 2, left: 1}
    both(~o) := (30, 40)
    let mut r = {aa: "a", total: 1, runs: 0}
    { let v = ~scoped(~r)
      v := 40 }
    (p.value, p.other, q.value, o.left, o.right, o.z, r.total, r.runs, r.aa)
}`,
        expected: [100, 2, 'w', 30, 40, 0, 39, 1, 'a'],
    },
    {
        name: 'cleanups after a throw',
        source: `fn boom(mut n) { match n { 0 -> throw Bad
    mut n -> n } }
fn touch(mut ~x, mut n) { x = x + boom(n) }
{
    let mut r = {zz: 0, count: 1, name: "n"}
    try { touch(~r.count, 0) } catch {_ -> ()}
    try { touch(~r.count, 2) } catch {_ -> ()}
    try {
        let mut moved = r.name
        let mut v = boom(0)
        r.name = moved
        ()
    } catch {_ -> r.name = "caught"}
    (r.zz, r.count, r.name)
}`,
        expected: [0, 3, 'caught'],
    },
    {
        name: 'borrowed matches and loops',
        source: `{
    let mut acc = {sum: 0, hi: 0, names: {last: ""}}
    for i in 0..5 {
        acc.sum = acc.sum + i
        acc.hi = i
        acc.names.last = "n"
    }
    let mut v = [{k: 1, j: 2}, {k: 3, j: 4}]
    for mut ~e in ~v {
        e.j = e.j + e.k + acc.sum
    }
    let mut pairs = [({b: 1, a: 2}, 3)]
    let mut out = match ~pairs {
        [(rec, num), ..._] -> {
            rec.a = rec.a + num
            rec.b + 0
        }
        [] -> 0
    }
    let mut js = 0
    for e in v { js = js * 100 + e.j }
    let mut as = 0
    for (rec, _) in pairs { as = rec.a }
    (acc.sum, acc.hi, acc.names.last, js, as, out)
}`,
        expected: [10, 4, 'n', 1317, 5, 1],
    },
];

describe('record field positions', () => {
    for (const { name, source, expected } of samples)
        it(
            name,
            async () => {
                for (const backend of selectedBackends())
                    if (backend !== 'wasm' || !wrongOnWasm.has(name))
                        await expectRun(backend, source, { expected });
            },
            180_000,
        );

    it('the verifier rejects a step of another record', () => {
        const program: ReturnType<typeof typedProgram> = JSON.parse(
            JSON.stringify(
                typedProgram(`{
    let mut r = {b: 1, c: 2}
    r.c := 3
    r.c
}`),
            ),
        );
        const all = (b: IRBlock): Instruction[] =>
            b.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(all)]);
        const step = program.units
            .flatMap((u) => all(u.entry))
            .flatMap((i) => ('slot' in i ? i.slot.path : []))
            .find((s) => typeof s === 'object');
        if (typeof step !== 'object' || step.of.tag !== 'record') throw Error('Missing field step');
        expect(() => verifyTypedProgram(program)).not.toThrow();
        // Without `b`, erasure would put `c` first.
        step.of = { ...step.of, fields: step.of.fields.filter((f) => f.name !== 'b') };
        expect(() => verifyTypedProgram(program)).toThrow('A step to c is of');
    });
});
