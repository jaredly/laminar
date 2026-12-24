import { describe, expect, test } from 'bun:test';
import { checkSource, compileSource, compileWasmSource } from '../backend/checked-source.ts';
import { cTestTarget } from '../backend/test-target.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { walkProgram } from '@/src/optimized-ir/walk.ts';
import { specializeOptimizedProgram } from '@/src/specialize/specialize.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import type { Cleanup, Instruction, IRBlock, TypedProgram } from '@/src/typed-ir/typed-ir.ts';

function specialized(source: string, optimize = true): TypedProgram {
    const optimized = prepareProgram(checkSource(source), { optimize });
    const { program } = specializeOptimizedProgram(
        optimized,
        cTestTarget(),
        optimized.body.units
            .filter((unit) => !unit.signature.quantified.length)
            .map((unit) => ({ unit: unit.id, arguments: [] })),
    );
    verifyTypedProgram(program);
    return program;
}

/** How often each binding named in `names` is copied, moved and dropped in its scope. */
function uses(program: TypedProgram, name: string) {
    const places = new Set(
        program.units.flatMap((u) =>
            u.bindings.filter((b) => b.name === name && b.kind !== 'global').map((b) => b.place),
        ),
    );
    const found = { copies: 0, moves: 0, drops: 0 };
    const blocks = new Set<IRBlock>();
    walkProgram(program, (i, block) => {
        blocks.add(block);
        if ((i.op === 'copy-read' || i.op === 'scalar-read') && places.has(i.slot.place))
            found.copies++;
        if (i.op === 'move' && places.has(i.slot.place)) found.moves++;
    });
    const dropped = (step: Cleanup) => step.kind === 'drop-place' && places.has(step.slot.place);
    for (const block of blocks) found.drops += block.cleanup.filter(dropped).length;
    return found;
}

const build = `fn build(n, acc) {if n == 0 { acc } else { build(n - 1, [n, ...acc]) }}
fn sum(xs, acc) {
    match xs {
        [] -> acc
        [h, ...t] -> sum(t, acc + h)
    }
}`;

describe('which reads become moves', () => {
    const size = 'fn size(xs) {match xs {[] -> 0\n[_, ...t] -> 1 + size(t)}}\n';
    const cases: { name: string; source: string; copies: number; moves: number; drops: number }[] =
        [
            {
                name: 'the last of two reads in a row',
                source: `${size}fn f(v: List(Int)) {size(v) + size(v)}\nf([1, 2])`,
                copies: 1,
                moves: 1,
                drops: 0,
            },
            {
                name: 'a read in each arm',
                source: `fn f(b: Bool, v: List(Int)) {if b { v } else { [0, ...v] }}\nf(true, [1])`,
                copies: 0,
                moves: 2,
                drops: 0,
            },
            {
                name: 'a read in one arm, which the other drops',
                source: `fn f(b: Bool, v: List(Int)) {if b { v } else { [] }}\nf(true, [1])`,
                copies: 0,
                moves: 1,
                drops: 1,
            },
            {
                name: 'reads in nested arms',
                source: `fn f(a: Bool, b: Bool, v: List(Int)) {if a {if b { v } else { [] }} else { [0, ...v] }}\nf(true, false, [1])`,
                copies: 0,
                moves: 2,
                drops: 1,
            },
            {
                name: 'an owned copy, which has to be storage of its own',
                source: `fn f(v: Vector(Int)) {let mut w = dup(v)\nw}\nf([:1:])`,
                copies: 1,
                moves: 0,
                drops: 1,
            },
            {
                name: 'a borrowed place, after the lens has ended',
                source: `fn f(v: Vector(Int)) {(Vector.size(~v), v)}\nf([:1:])`,
                copies: 0,
                moves: 1,
                drops: 0,
            },
            {
                name: 'a borrowed place whose value is not used until the lens has ended',
                source: `fn f(v: Vector(Int)) {(v, Vector.size(~v))}\nf([:1:])`,
                copies: 0,
                moves: 1,
                drops: 0,
            },
            {
                name: 'a borrowed place whose value is used while there is still a lens to come',
                source: `fn f(v: Vector(Int)) {(Some(v), Vector.size(~v))}\nf([:1:])`,
                copies: 1,
                moves: 0,
                drops: 1,
            },
            {
                name: 'a place that a match borrows',
                source: `type T = [A(Vector(Int)), B]
fn f(v: T) {(match ~v {A(x) -> Vector.size(~x)\nB -> 0}, v)}\nf(T.A([:1:]))`,
                copies: 1,
                moves: 0,
                drops: 1,
            },
            {
                name: 'a dead place, dropped before a tail call',
                source: `fn f(n: Int, v: List(Int)) {if n == 0 { 0 } else { f(n - 1, [n]) }}\nf(2, [1])`,
                copies: 0,
                moves: 1,
                drops: 1,
            },
            {
                name: 'a dead place, before a call that is not a tail call',
                source: `fn f(n: Int, v: List(Int)) {if n == 0 { 0 } else { 1 + f(n - 1, [n]) }}\nf(2, [1])`,
                copies: 0,
                moves: 0,
                drops: 1,
            },
            {
                name: 'a dead place, before a call of another function',
                source: `fn g(n: Int) {n}\nfn f(n: Int, v: List(Int)) {if n == 0 { 0 } else { g(n) }}\nf(2, [1])`,
                copies: 0,
                moves: 0,
                drops: 1,
            },
            {
                name: 'a borrowed place, dropped before a tail call',
                source: `fn f(v: Vector(Int), n: Int) {if n == 0 { n } else { f([:1:], n - Vector.size(~v)) }}\nf([:1:], 3)`,
                copies: 0,
                moves: 1,
                drops: 1,
            },
            {
                name: 'an Int that would be dropped after a tail call',
                source: `fn f(xs: List(Int), n: Int) {match xs {[] -> n\n[v, ...t] -> f(t, n + v)}}\nf([1], 0)`,
                copies: 0,
                moves: 1,
                drops: 0,
            },
            {
                name: 'a read inside a try',
                source: `fn f(v: List(Int)) {try {if false { throw A(v) } else { v }} catch {A(w) -> w}}\nf([1])`,
                copies: 2,
                moves: 0,
                drops: 1,
            },
            {
                name: 'an Int, whose copy costs nothing',
                source: `fn f(v: Int) {v}\nf(1)`,
                copies: 1,
                moves: 0,
                drops: 1,
            },
            {
                name: 'a String, whose copy is counted',
                source: `fn f(v: String) {"\${v}\${v}"}\nf("a")`,
                copies: 1,
                moves: 1,
                drops: 0,
            },
        ];
    for (const { name, source, ...expected } of cases)
        test(name, () => expect(uses(specialized(source), 'v')).toEqual(expected));

    test('none without passes', () => {
        const source = `${build}\nsum(build(3, []), 0)`;
        expect(uses(specialized(source, false), 'acc').moves).toBe(0);
        expect(uses(specialized(source), 'acc').moves).toBe(2);
    });
});

/** Programs whose places are moved from in every way the pass knows, with their results. */
const size = 'fn size(xs) {match xs {[] -> 0\n[_, ...t] -> 1 + size(t)}}\n';
const programs: { name: string; source: string; expected: unknown }[] = [
    { name: 'accumulated list', source: `${build}\nsum(build(300, []), 0)`, expected: 45150 },
    {
        name: 'arms',
        source: `${size}
type Shape = [Named(String, List(String)), Pair(Shape, Shape), Empty]
fn both(b: Bool, v: List(String)) {if b { v } else { ["new", ...v] }}
fn one(b: Bool, v: List(String)) {if b { v } else { ["none"] }}
fn nested(a: Bool, b: Bool, v: List(String)) {
    let n = size(v)
    if a {if b { v } else { ["\${n}"] }} else {
        match v {
            [] -> v
            [h, ...t] -> {if b { t } else { [h, h, ...t] }}
        }
    }
}
fn pick(s: Shape, other: Shape) {
    match s {
        Named(_, all) -> all
        Pair(Named(n, _), right) -> [n, ...pick(right, other)]
        Pair(_, right) -> pick(right, Shape.Empty)
        Empty -> {
            match other {
                Named(n, all) -> [n, ...all]
                _ -> []
            }
        }
    }
}
{
    let kept = ["a\${1}", "b\${2}"]
    let shape = Shape.Pair(Shape.Named("x\${3}", kept), Shape.Named("y", kept))
    (both(true, kept), both(false, kept), one(true, kept), one(false, kept), nested(true, true, kept), nested(true, false, kept), nested(false, true, kept), nested(false, false, kept), pick(shape, Shape.Empty), pick(Shape.Empty, Shape.Named("z", kept)), pick(Shape.Pair(Shape.Empty, shape), shape), kept)
}`,
        expected: [
            ['a1', 'b2'],
            ['new', 'a1', 'b2'],
            ['a1', 'b2'],
            ['none'],
            ['a1', 'b2'],
            ['2'],
            ['b2'],
            ['a1', 'a1', 'b2'],
            ['x3', 'a1', 'b2'],
            ['z', 'a1', 'b2'],
            ['x3', 'a1', 'b2'],
            ['a1', 'b2'],
        ],
    },
    {
        name: 'one value used many times',
        source: `${size}
fn twice(a: List(Int), b: List(Int)) {(a, [size(b), ...b])}
fn same(v: List(Int)) {twice(v, v)}
fn tuple(v: List(Int)) {((v, v), [v, v])}
fn words(v: String) {("\${v}\${v}", "\${v}!", v)}
fn wrapped(v) {(v, Some(v))}
fn own(v: Vector(Int)) {
    let mut w = dup(v)
    try {
        w[0] := 9
        ()
    } catch {IndexOutOfBounds(_) -> ()}
    (v, w)
}
fn spread(r) {({...r, -a = 1}, r)}
{
    let list = [1, 2]
    let word = "w\${1}"
    (same(list), tuple(list), words(word), wrapped(word), own([:1, 2:]), spread({a: word, b: list}), list, word)
}`,
        expected: [
            [
                [1, 2],
                [2, 1, 2],
            ],
            [
                [
                    [1, 2],
                    [1, 2],
                ],
                [
                    [1, 2],
                    [1, 2],
                ],
            ],
            ['w1w1', 'w1!', 'w1'],
            ['w1', { kind: 'variant', name: 'Some', items: ['w1'] }],
            [
                [1, 2],
                [9, 2],
            ],
            [
                [1, [1, 2]],
                ['w1', [1, 2]],
            ],
            [1, 2],
            'w1',
        ],
    },
    {
        name: 'errors on either side of a move',
        source: `${size}
fn check(n: Int, v: List(String)) {
    if n > size(v) { throw Short(v) } else if n < 0 { throw Below } else { v }
}
fn before(n: Int, v: List(String)) {
    let ok = check(n, ["\${n}"])
    (v, ok)
}
fn between(n: Int, v: List(String)) {(v, check(n, ["\${n}"]))}
fn inside(n: Int, v: List(String)) {
    try {(v, check(n, v))} catch {
        Short(w) -> (w, ["short"])
        Below -> (v, ["below"])
    }
}
fn after(n: Int, v: List(String)) {
    let got = try {check(n, ["\${n}"])} catch {
        Short(w) -> w
        Below -> []
    }
    (v, got)
}
fn only(n: Int, v: List(String)) {
    if n > 1 { throw Short(v) } else { () }
    let m = check(n, ["\${n}"])
    match m {
        [] -> throw Below
        [h, ...t] -> if n == 0 { throw Short(t) } else { [h, ...v] }
    }
}
alias Bad = [Short(List(String)), Below]
fn run(n: Int, f: (Int, List(String)) ={Bad}> (List(String), List(String))) {
    try {f(n, ["p\${n}", "q"])} catch {
        Short(w) -> (["caught"], w)
        Below -> (["below"], [])
    }
}
fn runOnly(n: Int) {
    try {only(n, ["p\${n}", "q"])} catch {
        Short(w) -> w
        Below -> ["below"]
    }
}
(run(1, before), run(2, before), run(-1, before), run(1, between), run(2, between), run(-1, between), run(1, inside), run(3, inside), run(-1, inside), run(1, after), run(2, after), run(-1, after), runOnly(0), runOnly(1), runOnly(2), runOnly(-1))`,
        expected: [
            [['p1', 'q'], ['1']],
            [['caught'], ['2']],
            [['below'], []],
            [['p1', 'q'], ['1']],
            [['caught'], ['2']],
            [['below'], []],
            [
                ['p1', 'q'],
                ['p1', 'q'],
            ],
            [['p3', 'q'], ['short']],
            [['p-1', 'q'], ['below']],
            [['p1', 'q'], ['1']],
            [['p2', 'q'], ['2']],
            [['p-1', 'q'], []],
            [],
            ['1', 'p1', 'q'],
            ['p2', 'q'],
            ['below'],
        ],
    },
    {
        name: 'closures and what they capture',
        source: `${size}
fn apply(f: () => List(Int)) {f()}
fn thrice(f: () => List(Int)) {(f(), f(), f())}
fn later(v: List(Int)) {fn () {[size(v), ...v]}}
fn pair(v: List(Int)) {(fn () {v}, fn () {[0, ...v]})}
fn either(b: Bool, v: List(Int)) {if b {fn () {v}} else {
    let other = [7]
    fn () {other}
}}
fn inner(v: List(Int)) {fn () {fn () {(v, v)}}}
{
    let list = [1, 2]
    let f = later(list)
    let (a, b) = pair(list)
    let deep = inner(list)
    (thrice(f), apply(f), a(), a(), b(), either(true, list)(), either(false, list)(), deep()(), deep()(), list)
}`,
        expected: [
            [
                [2, 1, 2],
                [2, 1, 2],
                [2, 1, 2],
            ],
            [2, 1, 2],
            [1, 2],
            [1, 2],
            [0, 1, 2],
            [1, 2],
            [7],
            [
                [1, 2],
                [1, 2],
            ],
            [
                [1, 2],
                [1, 2],
            ],
            [1, 2],
        ],
    },
    {
        name: 'constants and loops',
        source: `${size}
const kept = ["one", "two"]
fn rev(xs: List(String), acc: List(String)) {match xs {[] -> acc
[h, ...t] -> rev(t, [h, ...acc])}}
fn use(n: Int, v: List(String), all: List(List(String))) {
    if n == 0 { [v, ...all] } else { use(n - 1, rev(v, []), [v, ...all]) }
}
{
    let k = kept
    (use(3, k, []), use(1, kept, []), rev(kept, k), kept)
}`,
        expected: [
            [
                ['two', 'one'],
                ['one', 'two'],
                ['two', 'one'],
                ['one', 'two'],
            ],
            [
                ['two', 'one'],
                ['one', 'two'],
            ],
            ['two', 'one', 'one', 'two'],
            ['one', 'two'],
        ],
    },
    {
        name: 'a place that lenses and moves share a function with',
        source: `${size}
fn grow(mut ~out, v: List(Int)) {
    match v {
        [] -> ()
        [h, ...t] -> {
            out := [h + 0, ...dup(~out)]
            grow(~out, t)
        }
    }
}
fn fill(v: List(Int), n: Int) {
    let mut out = [n + 0]
    let m = size(v)
    let all = if m > 1 { [m, ...v] } else { v }
    grow(~out, all)
    (out, all)
}
{
    let list = [4, 5]
    (fill(list, 1), fill([], 2), fill([3], 3), list)
}`,
        expected: [
            [
                [5, 4, 2, 1],
                [2, 4, 5],
            ],
            [[2], []],
            [[3, 3], [3]],
            [4, 5],
        ],
    },
    {
        name: 'places that are dead before a tail call',
        source: `${size}
alias Bad = [Odd(List(String))]
fn labels(xs: List(Int), old: List(Int), acc: List(String)) {
    match xs {
        [] -> acc
        [h, ...t] -> {
            let label = "item \${h}"
            let other = "\${label}!"
            labels(t, [h], if other == label { acc } else { [label, ...acc] })
        }
    }
}
fn some(n: Int, v: List(String), kept: List(String)) {
    if n == 0 { (v, kept) } else if n == 3 { some(n - 1, ["three"], v) } else {
        let m = size(v) + n
        if m > 100 { ([], []) } else { some(n - 1, ["\${m}"], kept) }
    }
}
fn checked(xs: List(Int), last: List(String), n: Int) {
    match xs {
        [] -> last
        [h, ...t] -> {
            let next = "\${h}"
            if h == 7 { throw Odd([next, ...last]) } else { checked(t, [next], n + size(last)) }
        }
    }
}
fn caught(xs: List(Int)) {try {checked(xs, ["none"], 0)} catch {Odd(all) -> all}}
fn later(fs: List(() => Int), f: () => Int, acc: Int) {
    match fs {
        [] -> acc
        [g, ...t] -> {
            let sum = f() + g()
            later(t, fn () {sum}, acc + sum)
        }
    }
}
{
    let kept = ["k\${1}"]
    let one = size(kept)
    (labels([1, 2, 3], [], []), some(5, kept, []), some(2, kept, kept), caught([1, 2]), caught([1, 7, 2]), later([fn () {one}, fn () {one + 1}], fn () {10}, 0), kept)
}`,
        expected: [
            ['item 3', 'item 2', 'item 1'],
            [['2'], ['5']],
            [['2'], ['k1']],
            ['2'],
            ['7', '1'],
            24,
            ['k1'],
        ],
    },
    {
        name: 'shared places that are lent and then moved',
        source: `${size}
alias State = {v: Vector(Int), names: List(String)}
fn total(~v: ~Vector(Int), n: Int): Int {Vector.size(~v) + n}
fn sum(v: Vector(Int), i: Int, acc: Int) {
    if i == Vector.size(~v) { acc } else { sum(v, i + 1, acc + v[i]) }
}
fn over(v: Vector(Int), i: Int, acc: Int) {
    if i > Vector.size(~v) { acc } else { over(v, i + 1, acc + v[i]) }
}
fn each(vs: List(Vector(Int)), acc: Int) {
    match vs {
        [] -> acc
        [v, ...t] -> each(t, acc + Vector.size(~v) + total(~v, 1))
    }
}
fn swap(v: Vector(Int), w: Vector(Int), n: Int) {
    if n == 0 { (v, w) } else { swap(w, v, n - Vector.size(~v) + Vector.size(~w) - 1) }
}
fn pair(v: Vector(Int)) {(v, total(~v, 1), v, total(~v, 2))}
fn part(s: State) {(total(~s.v, 1), s, total(~s.v, 2), s)}
fn arm(b: Bool, v: Vector(Int)) {
    let n = total(~v, 0)
    if b { (v, n) } else { ([:7:], total(~v, 5)) }
}
fn failing(v: Vector(Int), i: Int) {
    try {(v[i], over(v, 0, 0))} catch {IndexOutOfBounds(_) -> (total(~v, 0), i)}
}
{
    let v = [:1, 2, 3:]
    let s = {v: v, names: ["a\${1}"]}
    let summed = try {sum(v, 0, 0)} catch {IndexOutOfBounds(_) -> 0 - 1}
    (summed, each([v, [:4:]], 0), swap(v, [:5, 6, 7:], 3), pair(v), part(s), arm(true, v), arm(false, v), failing(v, 1), failing(v, 9), v, s.names)
}`,
        expected: [
            6,
            10,
            [
                [5, 6, 7],
                [1, 2, 3],
            ],
            [[1, 2, 3], 4, [1, 2, 3], 5],
            [4, [['a1'], [1, 2, 3]], 5, [['a1'], [1, 2, 3]]],
            [[1, 2, 3], 3],
            [[7], 8],
            [3, 1],
            [3, 9],
            [1, 2, 3],
            ['a1'],
        ],
    },
    {
        name: 'loops whose first arm goes on',
        source: `fn sum(xs: List(Int), acc: Int) {
    match xs {
        [h, ...t] -> sum(t, acc + h)
        [] -> acc
    }
}
fn len(xs: List(Int), acc: Int) {
    match xs {
        [_, ...t] -> len(t, acc + 1)
        [] -> acc
    }
}
(sum([1, 2, 3], 0), len([1, 2, 3], 0))`,
        expected: [6, 3],
    },
];

for (const { name, source, expected } of programs)
    describe(name, () => {
        test('the moves keep its meaning', () => {
            expect(executeTypedProgram(checkSource(source))).toEqual(expected as never);
            specialized(source);
        });
        for (const backend of ['reference', 'wasm', 'ts'] as const)
            test(backend, () => expectRun(backend, source, { expected }));
        for (const backend of ['native', 'go'] as const)
            test.skipIf(!executionEnabled(backend))(backend, () =>
                expectRun(backend, source, { expected }),
            );
    });

describe('what the verifier refuses to move out of a shared place', () => {
    const forged = (
        source: string,
        change: (block: IRBlock, read: number, acquire: number) => void,
    ): (() => void) => {
        const program = structuredClone(prepareProgram(checkSource(source)).body);
        verifyTypedProgram(program);
        const { body } = program.units.find((u) => u.shared)!.functions[0]!;
        const at = (op: string) => body.instructions.findIndex((i) => i.op === op);
        change(body, at('copy-read'), at('acquire'));
        return () => verifyTypedProgram(program);
    };
    /** Make the read a move, which leaves nothing for the function to drop. */
    const move = (block: IRBlock, at: number, mode?: 'shared'): void => {
        const read = block.instructions[at]!;
        if (read.op !== 'copy-read' || read.out.type.tag !== 'plain') throw Error('Not a copy');
        const { origin, slot } = read;
        const type = {
            tag: 'plain',
            value: read.out.type.value,
            ...(mode ? { mode } : {}),
        } as const;
        block.instructions[at] = { op: 'move', origin, slot, out: { id: read.out.id, type } };
        block.cleanup = block.cleanup.filter(
            (step) => step.kind !== 'drop-place' || step.slot.place !== slot.place,
        );
    };
    /** Put the instruction at `from` where `to` is. */
    const shift = (block: IRBlock, from: number, to: number): void => {
        block.instructions.splice(to, 0, ...block.instructions.splice(from, 1));
    };
    const after = 'fn f(v: Vector(Int)) {(Vector.size(~v), v)}\nf([:1:])';

    test('nothing, once every lens of it has ended', () => {
        expect(forged(after, (block, read) => move(block, read, 'shared'))).not.toThrow();
    });
    test('while there is a lens of it', () => {
        const early = forged(after, (block, read, acquire) => {
            move(block, read, 'shared');
            shift(block, read, acquire + 1);
        });
        expect(early).toThrow('Moved out of a read-only place');
    });
    test('before a lens is made of it', () => {
        const early = forged(after, (block, read, acquire) => {
            move(block, read, 'shared');
            shift(block, read, acquire);
        });
        expect(early).toThrow('Use after move');
    });
    test('as an owned value', () => {
        const owned = forged(after, (block, read) => move(block, read));
        expect(owned).toThrow('Moved out of a read-only place as an owned value');
    });
    test('while a loan of it is open', () => {
        const source = `type T = [A(Vector(Int)), B]
fn f(v: T) {(match ~v {A(x) -> Vector.size(~x)\nB -> 0}, v)}\nf(T.A([:1:]))`;
        const inside = forged(source, (block, read) => {
            move(block, read, 'shared');
            const [moved] = block.instructions.splice(read, 1) as [Instruction & { op: 'move' }];
            const matched = block.instructions.find((i) => i.op === 'scope')!.body;
            const focus = matched.instructions.find((i) => i.op === 'case-focus')!;
            focus.cases[0]!.body.instructions.unshift(moved);
        });
        expect(inside).toThrow('Moved out of a read-only place');
    });
    test('if the place is the parameter of a lens', () => {
        const source = `fn g(~v: ~Vector(Int)) {(Vector.size(~v), dup(~v))}
fn f(v: Vector(Int)) {(g(~v), v)}\nf([:1:])`;
        const program = structuredClone(prepareProgram(checkSource(source)).body);
        const g = program.units
            .flatMap((u) => u.functions)
            .find((f) => f.parameters[0]!.lensPlace)!;
        const at = g.body.instructions.findIndex((i) => i.op === 'copy-read');
        move(g.body, at, 'shared');
        expect(() => verifyTypedProgram(program)).toThrow('Moved out of a read-only place');
    });
});

test('C builds an accumulated list in a loop, without another reference to it', () => {
    const { code } = compileSource(`${build}\nbuild(3, [])`, { target: cTestTarget() });
    expect(code).toContain('for (;;)');
    expect(code).not.toContain('share_List_Int');
});

test('C loops where a place is dead, or was lent, before the call', () => {
    const loops = (source: string): number => {
        const { code } = compileSource(source, { target: cTestTarget() });
        return code.match(/for \(;;\)/g)?.length ?? 0;
    };
    const dead = `fn f(n: Int, v: List(Int), acc: Int) {if n == 0 { acc } else { f(n - 1, [n], acc + n) }}`;
    expect(loops(`${dead}\nf(3, [], 0)`)).toBe(1);
    const lent = `fn f(v: Vector(Int), i: Int, acc: Int) {
    if i == Vector.size(~v) { acc } else { f(v, i + 1, acc + v[i]) }
}`;
    expect(loops(`${lent}\ntry {f([:1, 2:], 0, 0)} catch {IndexOutOfBounds(_) -> 0}`)).toBe(1);
});

test('Wasm memory grows with the length of an accumulated list, not its square', () => {
    const memory = (length: number): number => {
        const { bytes } = compileWasmSource(`${build}\nsum(build(${length}, []), 0)`);
        const { instance, results } = runWasm(bytes);
        expect(results).toEqual([(length * (length + 1)) / 2]);
        return (instance.exports.memory as WebAssembly.Memory).buffer.byteLength;
    };
    expect(memory(2000)).toBeLessThanOrEqual(2.5 * memory(1000));
});

test('Wasm does not copy a vector for each element that a loop reads', () => {
    const memory = (length: number): number => {
        const { bytes } = compileWasmSource(`fn sum(v: Vector(Int), i: Int, acc: Int) {
    if i == Vector.size(~v) { acc } else { sum(v, i + 1, acc + v[i]) }
}
try {sum(Vector.array(${length}, 3), 0, 0)} catch {_ -> 0}`);
        const { instance, results } = runWasm(bytes);
        expect(results).toEqual([length * 3]);
        return (instance.exports.memory as WebAssembly.Memory).buffer.byteLength;
    };
    expect(memory(4000)).toBeLessThanOrEqual(2.5 * memory(2000));
});

test('a Wasm loop does not take an arm that an earlier pass took', () => {
    const source = `type Op = [Up(Int), Down, Stop]
fn go(op, acc) {
    match op Op.{
        Up(_) -> go(Op.Down, acc + 1)
        Down -> go(Op.Stop, acc + 10)
        Stop -> acc
    }
}
go(Op.Up(1), 0)`;
    for (const optimize of [false, true])
        expect(
            runWasm(compileWasmSource(source, { optimization: { optimize } }).bytes).results,
        ).toEqual([11]);
});

test('Wasm sums a list longer than its stack is deep', () => {
    const { bytes } = compileWasmSource(`${build}\nsum(build(30000, []), 0)`);
    expect(runWasm(bytes).results).toEqual([450015000]);
});

test('Wasm keeps a loop whose arm drops what another arm moves', () => {
    const { bytes } = compileWasmSource(
        'fn f(n: Int, v: List(Int)) {if n == 0 { v } else { f(n - 1, [n]) }}\nf(20000, [])',
    );
    expect(runWasm(bytes).results).toEqual([[1]]);
});
