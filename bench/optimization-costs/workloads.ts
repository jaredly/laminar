/**
 * Each workload is one program with one result, its checksum. `n` is the size of one step and
 * `rounds` is how often the step runs, so `n * rounds` is the number of items or calls.
 */
export type Workload = {
    name: string;
    what: string;
    n: number;
    rounds: number;
    source: (n: number, rounds: number) => string;
};

/** `step(acc)` run `rounds` times, from 0. */
const repeat = (step: string, rounds: number) => `
fn rep(r: Int, acc: Int) {if r == 0 { acc } else { rep(r - 1, ${step}) }}
rep(${rounds}, 0)
`;

/** `n` calls of a closure, made anew for each, which captures what `captured` binds as `v`. */
const closures = (captured: string, n: number, rounds: number) => `
fn calls(n: Int, acc: Int) {
    if n == 0 { acc } else {
        let u = ${captured}
        let f = fn (x) {let v = u
            x + 1}
        calls(n - 1, f(acc))
    }
}
${repeat(`calls(${n}, acc)`, rounds)}`;

export const workloads: Workload[] = [
    {
        name: 'boxed-rebuild',
        what: 'every cell of a list is read and built again',
        n: 1000,
        rounds: 500,
        source: (n, rounds) => `
fn build(i: Int, n: Int): List(Int) {if i == n { [] } else { [i, ...build(i + 1, n)] }}
fn incr(xs: List(Int)): List(Int) {match xs {[] -> []; [h, ...t] -> [h + 1, ...incr(t)]}}
fn total(xs: List(Int)): Int {match xs {[] -> 0; [h, ...t] -> h + total(t)}}
fn passes(r: Int, xs: List(Int)): Int {if r == 0 { total(xs) } else { passes(r - 1, incr(xs)) }}
passes(${rounds}, build(0, ${n}))
`,
    },
    {
        name: 'closure-unit',
        what: 'a closure whose captures are all units',
        n: 1000,
        rounds: 500,
        source: (n, rounds) => closures('()', n, rounds),
    },
    {
        name: 'closure-owned',
        what: 'a closure that owns a string it captures',
        n: 1000,
        rounds: 200,
        source: (n, rounds) => closures('"n=${n}"', n, rounds),
    },
    {
        name: 'vector-grown',
        what: 'a vector literal that outgrows its buffer',
        n: 64,
        rounds: 5000,
        source: (n, rounds) => `
fn grow(k: Int) {
    let v = [:${Array.from({ length: n }, (_, i) => `k + ${i}`).join(', ')}:]
    Vector.size(~v) + k
}
${repeat('acc + grow(r)', rounds)}`,
    },
    {
        name: 'vector-moved',
        what: 'one vector moved from call to call and changed where it is',
        n: 64,
        rounds: 5000,
        source: (n, rounds) => `
fn turn(r: Int, mut v: Vector(Int)) {
    if r == 0 { dup(~v[0]) } else {
        Vector.swapElements(~v, 0, r % ${n})
        turn(r - 1, v)
    }
}
try {turn(${rounds}, Vector.array(${n}, ${n}))} catch {_ -> -1}
`,
    },
    {
        name: 'nested-aggregates',
        what: 'a vector of records that hold a string, built and deep-copied',
        n: 16,
        rounds: 5000,
        source: (n, rounds) => `
fn copy(k: Int) {
    try {
        let mut v = Vector.array(${n}, {name: "item \${k}", at: (k, k)})
        let w = dup(~v)
        Vector.size(~v) + Vector.size(~w) + k
    } catch {_ -> -1}
}
${repeat('acc + copy(r)', rounds)}`,
    },
    {
        name: 'numeric',
        what: 'word arithmetic alone, the control: it uses no heap',
        n: 1000,
        rounds: 2000,
        source: (n, rounds) => `
fn sum(i: U32, acc: U32): U32 {
    if i == ${n} { acc } else { sum(i + 1, bitXor(acc * 31, i)) }
}
fn rep(r: Int, acc: U32): U32 {if r == 0 { acc } else { rep(r - 1, sum(0, acc)) }}
rep(${rounds}, 0)
`,
    },
];
