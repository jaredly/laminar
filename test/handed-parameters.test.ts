/**
 * Parameters that a direct call hands over (`src/optimized-ir/handed.ts`). The programs do what
 * could end such a value twice, never, or while something still looks at it: pass one value to
 * a parameter that is handed over and to one that is lent, throw around the call, call the same
 * function directly and through a value, or take apart what others hold. C runs them with the
 * sanitizers, which find a use after free, a double free or a leak. The forged programs have a
 * caller and a function that disagree, and a verifier must reject each.
 */
import { describe, expect, it } from 'bun:test';
import { targetKey } from '@/src/backend/target.ts';
import { abiKey, concreteName } from '@/src/concrete-ir/concrete-layouts.ts';
import type { ConcreteABI, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { specializeOptimizedProgram } from '@/src/specialize/specialize.ts';
import {
    nestedBlocks,
    type Instruction,
    type IRBlock,
    type IRFunction,
    type TypedProgram,
} from '@/src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import { executionEnabled, expectRun, selectedBackends } from './backend/backends.ts';
import { checkSource, compileLibrary, compileSource } from './backend/checked-source.ts';
import { resourceMetrics } from './backend/resource-metrics.ts';
import { cTestTarget } from './backend/test-target.ts';

/** Text made when the program runs, so each is a block of its own. */
const text = 'fn text(n: Int) {"n=${n}"}\n';
const texts = `${text}fn texts(n: Int) {match n {0 -> []; _ -> [text(n), ...texts(n - 1)]}}\n`;
const all = 'fn all(xs: List(String)) {match xs {[] -> ""; [x, ...r] -> "${x};${all(r)}"}}\n';
const risky = 'fn risky(s: String, n: Int) {if n > 0 {throw Bad("${s}!")} else {"${s}."}}\n';
const grow = `fn grow(n: Int, acc: List(String)) {
    if n == 0 {acc} else {grow(n - 1, [text(n), ...acc])}
}
`;

const specialize = (source: string, lendsAlways = false) => {
    const program = checkSource(source);
    const roots = program.units
        .filter((u) => !u.definition)
        .map((u) => ({ unit: u.id, arguments: [] }));
    return specializeOptimizedProgram(prepareProgram(program), cTestTarget(), roots, {
        lendsAlways,
    });
};
const specialized = (source: string): TypedProgram => structuredClone(specialize(source).program);
const nested = (b: IRBlock): IRBlock[] => [
    b,
    ...b.instructions.flatMap(nestedBlocks).flatMap(nested),
];
type Call = Extract<Instruction, { op: 'call' }>;
const calls = (program: TypedProgram): Call[] =>
    program.units
        .flatMap((u) => [u.entry, ...u.functions.map((f) => f.body)].flatMap(nested))
        .flatMap((b) => b.instructions)
        .filter((i) => i.op === 'call');
/** The parameters that are handed over, as `function.parameter`, sorted. */
const handed = ({ program, instances }: ReturnType<typeof specialize>): string[] =>
    program.units
        .flatMap((u) => {
            const names = new Map(u.bindings.map((b) => [b.place, b.name]));
            const source = instances.find((i) => i.id === u.id)!.source;
            const owner = /(\w+)(~\w+)?$/.exec(decodeURIComponent(source))![1];
            return u.functions.flatMap((f) =>
                (f.handed ?? []).map((n) => {
                    const { pattern } = f.parameters[n]!;
                    return `${owner}.${pattern.kind === 'bind' ? names.get(pattern.slot.place) : '?'}`;
                }),
            );
        })
        .sort();

type Program = {
    name: string;
    source: string;
    expected: unknown;
    handed: string[];
};
const programs: Program[] = [
    {
        name: 'an accumulator is stored in each step, and returned at last',
        source: `${text}${all}${grow}all(grow(3, []))`,
        expected: 'n=1;n=2;n=3;',
        handed: ['grow.acc'],
    },
    {
        name: 'a step passes the accumulator on as it is',
        source: `${texts}${all}fn odd(xs: List(String), keep: Bool, acc: List(String)) {
    match xs {[] -> acc; [x, ...r] -> if keep {odd(r, false, [x, ...acc])} else {odd(r, true, acc)}}
}
{let xs = texts(4)
(all(odd(xs, true, [])), all(odd(xs, false, texts(1))))}`,
        expected: ['n=2;n=4;', 'n=1;n=3;n=1;'],
        handed: ['odd.acc'],
    },
    {
        name: 'text grows in an accumulator, and is only looked at elsewhere',
        source: `${text}fn join(n: Int, acc: String) {if n == 0 {acc} else {join(n - 1, "\${acc}\${n}")}}
fn greet(s: String) {"<\${s}>"}
{let s = text(1)
(join(3, s), greet(s), join(2, greet(s)))}`,
        expected: ['n=1321', '<n=1>', '<n=1>21'],
        handed: ['join.acc'],
    },
    {
        name: 'the caller goes on using what it hands over',
        source: `${texts}${all}${grow}fn run(xs: List(String)) {
    let ys = texts(1)
    let a = grow(1, xs)
    let b = grow(1, ys)
    let c = grow(1, ys)
    "\${all(a)}/\${all(b)}/\${all(c)}/\${all(xs)}"
}
run(texts(2))`,
        expected: 'n=1;n=2;n=1;/n=1;n=1;/n=1;n=1;/n=2;n=1;',
        handed: ['grow.acc'],
    },
    {
        name: 'one value goes to a parameter that is handed over and to one that is lent',
        source: `${texts}${all}fn both(kept: List(String), seen: List(String), n: Int) {
    let more = [text(n), ...kept]
    (more, all(seen))
}
fn flip(seen: List(String), kept: List(String)) {(all(seen), [text(7), ...kept])}
fn run(n: Int) {
    let xs = texts(n)
    let (a, b) = both(xs, xs, 9)
    let ys = texts(n)
    let (c, d) = flip(ys, ys)
    "\${all(a)}/\${b}/\${c}/\${all(d)}"
}
run(1)`,
        expected: 'n=9;n=1;/n=1;/n=1;/n=7;n=1;',
        handed: ['both.kept', 'flip.kept'],
    },
    {
        name: 'a part of what is handed over is lent in the same call',
        source: `${texts}${all}fn put(kept: List(String), seen: String) {let r = [text(8), ...kept]
(r, "\${seen}?")}
fn run(xs: List(String)) {match xs {[] -> "none"; [x, ...r] -> {
    let (a, b) = put(xs, x)
    let (c, d) = put(r, x)
    "\${all(a)}\${b}\${all(c)}\${d}"
}}}
fn own(n: Int) {let xs = texts(n)
match xs {[] -> ([], ""); [x, ..._] -> put(xs, x)}}
(run(texts(2)), match own(1) {(a, b) -> "\${all(a)}\${b}"})`,
        expected: ['n=8;n=2;n=1;n=2?n=8;n=1;n=2?', 'n=8;n=1;n=1?'],
        handed: ['put.kept'],
    },
    {
        name: 'a parameter is handed over and read by a lens of it',
        source: `${texts}${all}fn look(~s: ~List(String), kept: List(String)) {([text(6), ...kept], all(dup(~s)))}
fn run(n: Int) {let xs = texts(n)
let (a, b) = look(~xs, xs)
"\${all(a)}\${b}\${all(xs)}"}
run(1)`,
        expected: 'n=6;n=1;n=1;n=1;',
        handed: ['look.kept'],
    },
    {
        name: 'a function is called directly, through a parameter and from a closure',
        source: `${texts}${all}${grow}fn apply(f: (Int, List(String)) => List(String), xs: List(String)) {f(1, xs)}
{let xs = texts(1)
let g = fn (n: Int) {grow(n, xs)}
let table = {f: grow}
let {f} = table
(all(grow(1, xs)), all(apply(grow, xs)), all(apply(grow, texts(2))), all(g(1)), all(g(2)), all(f(1, xs)), all(xs))}`,
        expected: [
            'n=1;n=1;',
            'n=1;n=1;',
            'n=1;n=2;n=1;',
            'n=1;n=1;',
            'n=1;n=2;n=1;',
            'n=1;n=1;',
            'n=1;',
        ],
        handed: ['grow.acc'],
    },
    {
        name: 'a function is found only once its call is specialized',
        source: `${texts}${all}${grow}fn run(n: Int, xs: List(String)) {
    let f = grow
    let g = f
    let more = g(n, xs)
    all(more)
}
run(2, texts(1))`,
        expected: 'n=1;n=2;n=1;',
        handed: ['grow.acc'],
    },
    {
        name: 'functions that call each other hand a value around',
        source: `${text}${all}fn even(n: Int, xs: List(String)) {if n == 0 {xs} else {odd(n - 1, xs)}}
fn odd(n: Int, ys: List(String)) {if n == 0 {ys} else {even(n - 1, [text(n), ...ys])}}
(all(even(4, [])), all(odd(4, [])))`,
        expected: ['n=1;n=3;', 'n=2;n=4;'],
        handed: ['even.xs', 'odd.ys'],
    },
    {
        name: 'one of a group of functions lets a value go, so none is handed it',
        source: `${text}${all}fn even(n: Int, xs: List(String)) {if n == 0 {xs} else {odd(n - 1, xs)}}
fn odd(n: Int, ys: List(String)) {if n == 0 {[]} else {even(n - 1, ys)}}
(all(even(4, [text(5)])), all(odd(4, [text(5)])))`,
        expected: ['n=5;', ''],
        handed: [],
    },
    {
        name: 'parameters trade places in a self tail call',
        source: `${texts}${all}fn trade(n: Int, a: List(String), b: List(String)) {
    if n == 0 {(a, b)} else {trade(n - 1, [text(n), ...b], a)}
}
fn weave(xs: List(String), a: List(String), b: List(String)) {
    match xs {[] -> (a, b); [x, ...r] -> weave(r, b, [x, ...a])}
}
fn show(p: (List(String), List(String))) {match p {(a, b) -> "\${all(a)}|\${all(b)}"}}
(show(trade(3, [], texts(1))), show(weave(texts(3), [], texts(1))))`,
        expected: ['n=1;n=3;n=1;|n=2;', 'n=2;n=1;|n=1;n=3;'],
        handed: ['trade.a', 'trade.b', 'weave.a', 'weave.b'],
    },
    {
        name: 'a function throws what it is handed, or past it',
        source: `${texts}${all}${risky}fn keep(n: Int, xs: List(String)) {
    if n == 0 {throw Got(xs)} else if n == 1 {throw Bad("one")} else {
        let s = risky("two", n - 2)
        [s, ...xs]
    }
}
fn run(n: Int) {let mine = texts(1)
try {all(keep(n, [text(n), ...mine]))} catch {Got(xs) -> all(xs)
Bad(s) -> "\${s}\${all(mine)}"}}
(run(0), run(1), run(2), run(3))`,
        expected: ['n=0;n=1;', 'onen=1;', 'two.;n=2;n=1;', 'two!n=1;'],
        handed: ['keep.xs'],
    },
    {
        name: 'a later argument throws while one that is handed over waits',
        source: `${texts}${all}${risky}fn put(kept: List(String), s: String, n: Int) {if n == 0 {[text(4), ...kept]} else {kept}}
fn run(n: Int) {let xs = texts(1)
try {"\${all(put(xs, risky("a", n), n))}\${all(put([text(3)], risky("b", n), n))}\${all(put(xs, "c", n))}"} catch {Bad(e) -> "\${e}\${all(xs)}"}}
(run(0), run(1))`,
        expected: ['n=4;n=1;n=4;n=3;n=4;n=1;', 'a!n=1;'],
        handed: ['put.kept'],
    },
    {
        name: 'a call that hands over and lends temporaries throws',
        source: `${texts}${all}fn put(kept: List(String), seen: List(String), n: Int) {
    if n > 0 {throw Bad(all(seen))} else {match seen {[] -> kept; [x, ..._] -> ["\${x}!", ...kept]}}
}
fn run(n: Int) {try {all(put(texts(1), texts(2), n))} catch {Bad(s) -> s}}
(run(0), run(1))`,
        expected: ['n=2!;n=1;', 'n=2;n=1;'],
        handed: ['put.kept'],
    },
    {
        name: 'a parameter that a try or its handler takes is lent',
        source: `${texts}${all}${risky}fn hold(xs: List(String), n: Int) {
    try {[risky("a", n), ...xs]} catch {Bad(e) -> [e, ...xs]}
}
(all(hold(texts(1), 0)), all(hold(texts(1), 1)))`,
        expected: ['a.;n=1;', 'a!;n=1;'],
        handed: [],
    },
    {
        name: 'a parameter is lent if a closure keeps it, and handed over if a binding does',
        source: `${texts}${all}fn later(xs: List(String)) {fn (s: String) {"\${s}\${all(xs)}"}}
fn named(ys: List(String)) {let zs = ys
let us = zs
([text(3), ...us], 1)}
{let f = later(texts(2))
let (a, _) = named(texts(1))
(f("a"), f("b"), all(a))}`,
        expected: ['an=2;n=1;', 'bn=2;n=1;', 'n=3;n=1;'],
        handed: ['named.ys'],
    },
    {
        name: 'a match returns what it looked at, or a part of it',
        source: `${texts}${all}fn rest(xs: List(String)) {match xs {[] -> xs; [_, ...r] -> r}}
fn last(xs: List(String), s: String) {match xs {[] -> s; [x, ...r] -> last(r, x)}}
(all(rest(texts(2))), all(rest([])), last(texts(2), "none"))`,
        expected: ['n=1;', '', 'n=1'],
        handed: [],
    },
    {
        name: 'a list is taken apart to build another, and one that others hold is left alone',
        source: `${texts}${all}fn mark(xs: List(String)) {match xs {[] -> []; [h, ...t] -> ["\${h}'", ...mark(t)]}}
fn incr(xs: List(Int)) {match xs {[] -> []; [h, ...t] -> [h + 1, ...incr(t)]}}
fn append(xs: List(String), ys: List(String)) {match xs {[] -> ys; [h, ...t] -> [h, ...append(t, ys)]}}
fn twice(n: Int, xs: List(Int)) {if n == 0 {xs} else {twice(n - 1, incr(xs))}}
{let xs = texts(2)
let ns = [1, 2]
let ys = append(xs, xs)
(all(append(texts(1), ys)), all(ys), all(xs), all(mark(ys)), all(mark(texts(1))), twice(2, incr(ns)), ns)}`,
        expected: [
            'n=1;n=2;n=1;n=2;n=1;',
            'n=2;n=1;n=2;n=1;',
            'n=2;n=1;',
            "n=2';n=1';n=2';n=1';",
            "n=1';",
            [4, 5],
            [1, 2],
        ],
        handed: ['append.xs', 'append.ys', 'incr.xs', 'twice.xs'],
    },
    {
        name: 'a tree takes in values one after the other, and old versions stay as they were',
        source: `${text}type Tree = [Leaf, Node(Tree, String, Int, Tree)]
fn insert(t: Tree, s: String, k: Int): Tree {
    match t {
        Tree.Leaf -> Tree.Node(Tree.Leaf, s, k, Tree.Leaf)
        Tree.Node(l, v, at, r) -> if k < at {Tree.Node(insert(l, s, k), v, at, r)} else {Tree.Node(l, v, at, insert(r, s, k))}
    }
}
fn fill(n: Int, t: Tree): Tree {if n == 0 {t} else {fill(n - 1, insert(t, text(n), n * 7 - n * n))}}
fn show(t: Tree): String {match t {Tree.Leaf -> ""; Tree.Node(l, v, _, r) -> "\${show(l)}\${v};\${show(r)}"}}
{let t = fill(3, Tree.Leaf)
let u = insert(t, "new", 7)
(show(t), show(u), show(fill(1, t)), show(t))}`,
        expected: ['n=1;n=2;n=3;', 'n=1;new;n=2;n=3;', 'n=1;n=1;n=2;n=3;', 'n=1;n=2;n=3;'],
        handed: ['fill.t', 'insert.s', 'insert.t'],
    },
    {
        name: 'functions of different types rebuild a value together',
        source: `${texts}${all}type Doc = [Text(String), Many(List(Doc))]
fn mark(d: Doc): Doc {match d {Doc.Text(s) -> Doc.Text(s); Doc.Many(ds) -> Doc.Many(marks(ds))}}
fn marks(ds: List(Doc)): List(Doc) {match ds {[] -> []; [d, ...r] -> [mark(d), ...marks(r)]}}
fn show(d: Doc): String {match d {Doc.Text(s) -> s; Doc.Many(ds) -> "(\${shows(ds)})"}}
fn shows(ds: List(Doc)): String {match ds {[] -> ""; [d, ...r] -> "\${show(d)}\${shows(r)}"}}
fn make(n: Int): Doc {Doc.Many([Doc.Text(text(n)), Doc.Many([Doc.Text(text(n + 1))])])}
{let d = make(3)
(show(mark(make(1))), show(mark(d)), show(d))}`,
        expected: ['(n=1(n=2))', '(n=3(n=4))', '(n=3(n=4))'],
        handed: ['mark.d', 'marks.ds'],
    },
    {
        name: 'methods called by name are handed what they keep',
        source: `${text}type Bag = {items: List(String)}
impl Bag {
    fn with(self: Bag, s: String): Bag {Bag.{items: [s, ...self.items]}}
    fn size(self: Bag): Int {count(self.items)}
}
fn count(xs: List(String)): Int {match xs {[] -> 0; [_, ...r] -> 1 + count(r)}}
{let b = Bag.{items: [text(1)]}
let s = text(2)
(b.with(s).with(s).size(), b.size(), s)}`,
        expected: [3, 1, 'n=2'],
        handed: ['with.s'],
    },
    {
        name: 'generic functions and a clause are handed what they keep',
        source: `${text}type Key = {s: String}
impl Key {fn wrap(self: Key, xs: List(Key)) {[self, ...xs]}}
fn first(x, xs) {[x, ...xs]}
push :: (k, List(k)) => List(k) where [k.wrap : (k, List(k)) => List(k)]
fn push(k, ks) {k.wrap(k.wrap(ks))}
fn size(xs) {match xs {[] -> 0; [_, ...r] -> 1 + size(r)}}
{let k = Key.{s: text(1)}
let s = text(2)
(size(push(k, [k])), k.s, first(s, [s]), first(1, [2]))}`,
        expected: [3, 'n=1', ['n=2', 'n=2'], [1, 2]],
        handed: ['first.x', 'first.xs', 'first.xs', 'push.ks', 'wrap.self', 'wrap.xs'],
    },
    {
        name: 'constants are handed over and stay',
        source: `${text}${all}${grow}const names = ["a", "b"]
fn mark(xs: List(String)) {match xs {[] -> []; [h, ...t] -> ["\${h}'", ...mark(t)]}}
(all(grow(1, names)), all(mark(names)), all(mark(grow(0, names))), all(names), all(grow(1, names)))`,
        expected: ['n=1;a;b;', "a';b';", "a';b';", 'a;b;', 'n=1;a;b;'],
        handed: ['grow.acc'],
    },
    {
        name: 'calls hand over inside of calls',
        source: `${texts}${all}fn pair(a: List(String), b: List(String)) {[text(8), ...append(a, b)]}
fn append(xs: List(String), ys: List(String)) {match xs {[] -> ys; [h, ...t] -> [h, ...append(t, ys)]}}
all(pair(pair(texts(1), texts(1)), pair([], texts(2))))`,
        expected: 'n=8;n=8;n=1;n=1;n=8;n=2;n=1;',
        handed: ['append.xs', 'append.ys', 'pair.a', 'pair.b'],
    },
];

describe('arguments that are handed over', () => {
    for (const { name, source, expected } of programs)
        for (const backend of selectedBackends())
            it(`${name} (${backend})`, () => expectRun(backend, source, { expected }), 60000);
});
describe('which parameters are handed over', () => {
    for (const { name, source, handed: wanted } of programs)
        it(name, () => expect(handed(specialize(source))).toEqual(wanted));
    it('none where every function has to be called as its type says', () => {
        for (const { source } of programs) {
            const { program } = specialize(source, true);
            expect(program.units.flatMap((u) => u.functions).some((f) => f.handed)).toBeFalse();
            expect(calls(program).some((call) => call.handed)).toBeFalse();
        }
    });
    it('none of a function that a C program calls', () => {
        const source = `${text}${grow}fn more(n: Int, xs: List(String)) {grow(n, xs)}
fn some(n: Int, acc: List(String)) {if n == 0 {acc} else {some(n - 1, [text(n), ...acc])}}
fn few(n: Int) {some(n, [])}`;
        const { concrete } = compileLibrary(source, {
            target: cTestTarget(),
            exports: [{ name: 'more' }, { name: 'some' }, { name: 'few' }],
        });
        expect(handed(concrete.semantic)).toEqual(['grow.acc']);
    });
});

describe('generated C', () => {
    const code = (source: string) =>
        compileSource(source, { target: cTestTarget() }).code.replaceAll('\r', '');
    const body = (source: string, name: string) => {
        const found = new RegExp(`^\\S+ ${name}\\([^;]*?\\) \\{\\n[^]*?^\\}`, 'm').exec(
            code(source),
        );
        if (!found) throw Error(`No function ${name}`);
        return found[0];
    };
    it('builds a list in a loop that adds and drops nothing', () => {
        const build = body(
            `fn build(n: Int, acc: List(Int)) {if n == 0 {acc} else {build(n - 1, [n, ...acc])}}
build(3, [])`,
            'build',
        );
        expect(build).toContain('for (;;)');
        expect(build).not.toMatch(/share|drop|retain|release|build\(NULL/);
    });
    it('works out every argument of the next pass before it replaces one', () => {
        const trade = body(
            `fn trade(n: Int, a: List(Int), b: List(Int)) {
    if n == 0 {(a, b)} else {trade(n - 1, [n, ...b], a)}
}
trade(3, [], [])`,
            'trade',
        );
        expect(trade).toMatch(/next_b = a;\n\s*n = next_n;\n\s*a = next_a;\n\s*b = next_b;/);
    });
    it('looks at a list that nothing gives up, even to build another', () => {
        const incr = body(
            `fn incr(xs: List(Int)) {match xs {[] -> []; [h, ...t] -> [h + 1, ...incr(t)]}}
fn go(n: Int, xs: List(Int)) {if n == 0 {0} else {let _ = incr(xs)
go(n - 1, xs)}}
go(3, [1, 2])`,
            'incr',
        );
        expect(incr).not.toMatch(/unique_context|share|drop|release/);
    });
});

describe('compiled programs', () => {
    const native = executionEnabled('native') ? it : it.skip;
    const counts = async (source: string) => {
        const { metrics } = await resourceMetrics(source);
        const { allocations, retains, releases, liveBlocks } = metrics;
        return { allocations, retains, releases, liveBlocks };
    };
    const incr = `fn build(n: Int, acc: List(Int)) {if n == 0 {acc} else {build(n - 1, [n, ...acc])}}
fn incr(xs: List(Int)) {match xs {[] -> []; [h, ...t] -> [h + 1, ...incr(t)]}}
fn size(xs: List(Int), a: Int) {match xs {[] -> a; [_, ...t] -> size(t, a + 1)}}
`;
    native('building a list with an accumulator adds no reference', async () => {
        expect(await counts(`${incr}size(build(100, []), 0)`)).toEqual({
            allocations: 100,
            retains: 0,
            releases: 100,
            liveBlocks: 0,
        });
    });
    native('rebuilding a list that nothing else holds frees it on the way', async () => {
        const { metrics } = await resourceMetrics(
            `${incr}fn go(n: Int, xs: List(Int)) {if n == 0 {xs} else {go(n - 1, incr(xs))}}
size(go(10, build(100, [])), 0)`,
        );
        expect(metrics).toMatchObject({ allocations: 1100, retains: 0, liveBlocks: 0 });
        expect(metrics.peakLiveBytes).toBe(metrics.payloadBytes / 11);
    });
    native('a list that something else holds is copied in the call that takes it', async () => {
        const shared = `${incr}fn go(n: Int, xs: List(Int)) {if n == 0 {xs} else {go(n - 1, incr(xs))}}
{let xs = build(10, [])
let ys = go(2, xs)
size(xs, 0) + size(ys, 0)}`;
        expect(await counts(shared)).toEqual({
            allocations: 30,
            retains: 10,
            releases: 40,
            liveBlocks: 0,
        });
    });
    const wasm = selectedBackends().includes('wasm') ? it : it.skip;
    wasm('building a list in Wasm takes memory in proportion to its length', async () => {
        // Copying the list in each step would take more than any module can have.
        const source = `${incr}size(build(20000, []), 0)`;
        await expectRun('wasm', source, { expected: 20000 });
    });
    native('200,000 steps build a list on the default stack', async () => {
        const source = `${incr}size(build(200000, []), 0)`;
        await expectRun('native', source, { expected: 200000 });
    });
});

describe('the typed verifier', () => {
    const source = `${texts}${all}${grow}fn use(f: (Int, List(String)) => List(String)) {f(1, [])}
(all(grow(2, texts(1))), all(use(grow)))`;
    const forge = (change: (program: TypedProgram, f: IRFunction, calls: Call[]) => void) => {
        const program = specialized(source);
        const f = program.units.flatMap((u) => u.functions).find((f) => f.handed)!;
        change(
            program,
            f,
            calls(program).filter((call) => call.handed),
        );
        return () => verifyTypedProgram(program);
    };
    const disagree = 'A call and the function it names disagree about what is handed over';
    it('accepts the program that the others change', () => {
        const run = forge((_, f, calls) => {
            expect(f.handed).toEqual([1]);
            expect(calls).toHaveLength(2);
        });
        expect(run).not.toThrow();
    });
    it('rejects a call that lends what the function it names takes', () => {
        expect(forge((_, __, calls) => delete calls[0]!.handed)).toThrow(disagree);
    });
    it('rejects a call that hands over what the function it names borrows', () => {
        expect(forge((_, f) => delete f.handed)).toThrow(/disagree|borrowed/);
    });
    it('rejects a call through a value that hands anything over', () => {
        const run = forge((program, _, marked) => {
            const indirect = calls(program).find(
                (call) => !marked.includes(call) && call.args.length === 2,
            )!;
            indirect.handed = [1];
        });
        expect(run).toThrow(disagree);
    });
    it('rejects a number that is handed over, and a list of none', () => {
        const only = 'Only shared parameters are handed over';
        expect(forge((_, f) => (f.handed = [0, 1]))).toThrow(only);
        expect(forge((_, f) => (f.handed = []))).toThrow(only);
        expect(forge((_, f) => (f.handed = [1, 1]))).toThrow(only);
    });
    it('rejects a function that neither keeps nor drops what it is handed', () => {
        const run = forge((_, f) => {
            const block = nested(f.body).find((b) =>
                b.instructions.some((i) => i.op === 'move' && i.out.id === b.result),
            )!;
            const move = block.instructions.pop() as Extract<Instruction, { op: 'move' }>;
            block.instructions.push({
                op: 'construct',
                origin: move.origin,
                out: move.out,
                name: 'nil',
                items: [],
                instance: nested(f.body)
                    .flatMap((b) => b.instructions)
                    .find((i) => i.op === 'construct')!.instance,
            });
        });
        expect(run).toThrow();
    });
});

describe('the concrete verifier', () => {
    const source = `${texts}${all}${grow}fn use(f: (Int, List(String)) => List(String)) {f(1, [])}
(all(grow(2, texts(1))), all(use(grow)))`;
    const forge = (change: (program: ConcreteProgram) => void) => {
        const typed = checkSource(source);
        const roots = [{ unit: typed.units.at(-1)!.id, arguments: [] }];
        const program = structuredClone(compileConcreteProgram(typed, cTestTarget(), roots));
        change(program);
        return () => verifyConcreteProgram(program);
    };
    const adapter = (program: ConcreteProgram) => {
        const found = program.wrappers.find((w) => w.kind === 'adapt-borrows');
        if (found?.kind !== 'adapt-borrows') throw Error('No adapter');
        return found;
    };
    /** The contract of `abi`, but lending argument 1. */
    const lending = (program: ConcreteProgram, abi: ConcreteABI) => {
        const key = abiKey(targetKey(program.target), abi.arguments, abi.result, abi.error, [1]);
        const found = program.abis.find((a) => a.id === concreteName('abi', key));
        if (!found) throw Error('The adapter has this contract');
        return found.id;
    };
    const code = (program: ConcreteProgram) => {
        const source = program.wrappers.find((w) => w.id === adapter(program).source)!;
        if (source.kind !== 'invoke') throw Error('The adapter calls a function');
        return { source, code: program.code.find((c) => c.id === source.code)! };
    };
    const abi = (program: ConcreteProgram, id: string) => program.abis.find((a) => a.id === id)!;

    it('accepts the program that the others change, whose adapter adds a reference', () => {
        const run = forge((program) => {
            expect(adapter(program)).toMatchObject({ shared: [1], dropped: [] });
            expect(abi(program, adapter(program).abi).borrowed).toEqual([1]);
            expect(abi(program, code(program).code.abi).borrowed).toBeUndefined();
        });
        expect(run).not.toThrow();
    });
    it('rejects a function that borrows what its callers hand over', () => {
        const run = forge((program) => {
            const { code: grow } = code(program);
            grow.abi = lending(program, abi(program, grow.abi));
        });
        expect(run).toThrow('Invoke wrapper/code ABI mismatch');
    });
    it('rejects a call that lends what the function takes', () => {
        const run = forge((program) => {
            const { source } = code(program);
            source.abi = lending(program, abi(program, source.abi));
        });
        expect(run).toThrow('Invalid concrete wrapper contract');
    });
    it('rejects a function value without the reference that the function takes', () => {
        expect(forge((program) => (adapter(program).shared = []))).toThrow(
            'A borrow adapter shares or drops the wrong arguments',
        );
    });
    it('rejects a mark that only the typed program has', () => {
        const run = forge((program) => {
            for (const f of program.semantic.program.units.flatMap((u) => u.functions))
                delete f.handed;
        });
        expect(run).toThrow();
    });
});
