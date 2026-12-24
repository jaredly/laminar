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
import type { Cleanup, IRBlock, TypedProgram } from '@/src/typed-ir/typed-ir.ts';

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

const build = `fn build(n, acc) {if n == 0 then acc else build(n - 1, [n, ...acc])}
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
                source: `fn f(b: Bool, v: List(Int)) {if b then v else [0, ...v]}\nf(true, [1])`,
                copies: 0,
                moves: 2,
                drops: 0,
            },
            {
                name: 'a read in one arm, which the other drops',
                source: `fn f(b: Bool, v: List(Int)) {if b then v else []}\nf(true, [1])`,
                copies: 0,
                moves: 1,
                drops: 1,
            },
            {
                name: 'reads in nested arms',
                source: `fn f(a: Bool, b: Bool, v: List(Int)) {if a then {if b then v else []} else [0, ...v]}\nf(true, false, [1])`,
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
                name: 'a borrowed place',
                source: `fn f(v: Vector(Int)) {(Vector.size(~v), v)}\nf([:1:])`,
                copies: 1,
                moves: 0,
                drops: 1,
            },
            {
                name: 'a read inside a try',
                source: `fn f(v: List(Int)) {try {if false then throw A(v) else v} catch {A(w) -> w}}\nf([1])`,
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
type Shape := [Named(String, List(String)), Pair(Shape, Shape), Empty]
fn both(b: Bool, v: List(String)) {if b then v else ["new", ...v]}
fn one(b: Bool, v: List(String)) {if b then v else ["none"]}
fn nested(a: Bool, b: Bool, v: List(String)) {
    let n = size(v)
    if a then {if b then v else ["\${n}"]} else {
        match v {
            [] -> v
            [h, ...t] -> {if b then t else [h, h, ...t]}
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
    if n > size(v) then throw Short(v) else if n < 0 then throw Below else v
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
    if n > 1 then throw Short(v) else ()
    let m = check(n, ["\${n}"])
    match m {
        [] -> throw Below
        [h, ...t] -> if n == 0 then throw Short(t) else [h, ...v]
    }
}
type Bad = [Short(List(String)), Below]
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
fn either(b: Bool, v: List(Int)) {if b then {fn () {v}} else {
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
    if n == 0 then [v, ...all] else use(n - 1, rev(v, []), [v, ...all])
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
    let all = if m > 1 then [m, ...v] else v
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

test('C builds an accumulated list in a loop, without another reference to it', () => {
    const { code } = compileSource(`${build}\nbuild(3, [])`, { target: cTestTarget() });
    expect(code).toContain('for (;;)');
    expect(code).not.toContain('share_List_Int');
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
