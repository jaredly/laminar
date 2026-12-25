/**
 * Bindings whose value is taken where it is read last (`src/optimized-ir/last-use.ts`). The
 * programs do what could end a moved value twice, never, or while something still looks at it:
 * move it on one path only, throw around the move, match it or lend it. C runs them with the
 * sanitizers, which find a use after free, a double free or a leak. The forged programs use a
 * value that has moved, or lose one, and a verifier must reject each.
 */
import { describe, expect, it } from 'bun:test';
import { emitC } from '@/src/backends/c/emit.ts';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { specializeOptimizedProgram } from '@/src/specialize/specialize.ts';
import {
    nestedBlocks,
    type Instruction,
    type IRBlock,
    type TypedProgram,
} from '@/src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import { executionEnabled, expectRun, selectedBackends } from './backend/backends.ts';
import { checkSource, compileSource } from './backend/checked-source.ts';
import { resourceMetrics } from './backend/resource-metrics.ts';
import { cTestTarget } from './backend/test-target.ts';

/** Text made when the program runs, so each is a block of its own. */
const text = 'fn text(n: Int) {"n=${n}"}\n';
const texts = `${text}fn texts(n: Int) {match n {0 -> []; _ -> [text(n), ...texts(n - 1)]}}\n`;
const all = 'fn all(xs: List(String)) {match xs {[] -> ""; [x, ...r] -> "${x};${all(r)}"}}\n';
const risky = 'fn risky(s: String, n: Int) {if n > 0 {throw Bad("${s}!")} else {"${s}."}}\n';

const specialized = (source: string): TypedProgram => {
    const program = checkSource(source);
    const roots = program.units
        .filter((u) => !u.definition)
        .map((u) => ({ unit: u.id, arguments: [] }));
    return structuredClone(
        specializeOptimizedProgram(prepareProgram(program), cTestTarget(), roots).program,
    );
};
const nested = (b: IRBlock): IRBlock[] => [
    b,
    ...b.instructions.flatMap(nestedBlocks).flatMap(nested),
];
const blocks = (program: TypedProgram): IRBlock[] =>
    program.units.flatMap((u) => [u.entry, ...u.functions.map((f) => f.body)].flatMap(nested));
type Op<K extends Instruction['op']> = Extract<Instruction, { op: K }>;
/** The source names of the bindings that are moved, in the order of the text. */
const moved = (program: TypedProgram): string[] =>
    program.units.flatMap((u) => {
        const names = new Map(
            u.bindings.flatMap((b) => (b.path.length ? [] : [[b.place, b.name] as const])),
        );
        return [u.entry, ...u.functions.map((f) => f.body)]
            .flatMap(nested)
            .flatMap((b) => b.instructions)
            .flatMap((i) => (i.op === 'move' ? [names.get(i.slot.place) ?? '$'] : []))
            .filter((name) => !name.startsWith('$'));
    });

type Program = {
    name: string;
    source: string;
    expected: unknown;
    /** Which bindings are moved, sorted. */
    moves: string[];
};
const programs: Program[] = [
    {
        name: 'a value is stored, and another is returned',
        source: `${texts}${all}fn make(n: Int) {
    let a = text(n)
    let xs = texts(n)
    let kept = [a, ...xs]
    kept
}
all(make(2))`,
        expected: 'n=2;n=2;n=1;',
        moves: ['a', 'kept', 'xs'],
    },
    {
        name: 'one instruction takes the same value twice',
        source: `${text}fn twice(n: Int) {let s = text(n)
(s, s)}
fn thrice(n: Int) {let s = text(n)
[s, s, s]}
(twice(1), thrice(2))`,
        expected: [
            ['n=1', 'n=1'],
            ['n=2', 'n=2', 'n=2'],
        ],
        moves: ['s', 's'],
    },
    {
        name: 'one call borrows a value twice before it is stored',
        source: `${text}fn join(a: String, b: String) {"\${a}\${b}"}
fn run(n: Int) {let s = text(n)
let j = join(s, s)
(j, s)}
run(1)`,
        expected: ['n=1n=1', 'n=1'],
        moves: ['j', 's'],
    },
    {
        name: 'only some arms take a value',
        source: `${texts}${all}fn pick(n: Int) {
    let a = text(1)
    let b = text(2)
    let r = if n == 0 {[a]} else if n == 1 {[b, a]} else if n == 2 {match a {"n=1" -> []; _ -> [b]}} else {[]}
    let after = text(3)
    [after, ...r]
}
(all(pick(0)), all(pick(1)), all(pick(2)), all(pick(3)))`,
        expected: ['n=3;n=1;', 'n=3;n=2;n=1;', 'n=3;', 'n=3;'],
        moves: ['a', 'a', 'a', 'after', 'b', 'b', 'r'],
    },
    {
        name: 'an arm takes a value that is read again after the match',
        source: `${text}fn pick(n: Int) {
    let a = text(1)
    let r = if n == 0 {a} else {text(2)}
    (r, a)
}
(pick(0), pick(1))`,
        expected: [
            ['n=1', 'n=1'],
            ['n=2', 'n=1'],
        ],
        moves: ['a', 'r'],
    },
    {
        name: 'an arm that throws takes a value, and the others keep it',
        source: `${text}fn pick(n: Int) {
    let a = text(1)
    let r = if n == 0 {throw Got(a, a)} else {text(2)}
    if n == 1 {throw Got(r, r)} else {(r, a)}
}
fn show(n: Int) {try {pick(n)} catch {Got(x, y) -> (x, y)}}
(show(0), show(1), show(2))`,
        expected: [
            ['n=1', 'n=1'],
            ['n=2', 'n=2'],
            ['n=2', 'n=1'],
        ],
        moves: ['a', 'r', 'x', 'y'],
    },
    {
        name: 'a call throws before a value is taken, and one after it',
        source: `${text}${risky}fn run(n: Int) {
    let a = text(1)
    let before = risky("b", n)
    let kept = [a, before]
    let after = risky("a", n + 1)
    (kept, after)
}
fn show(n: Int) {try {match run(n) {([x, ..._], y) -> "\${x}\${y}"; _ -> ""}} catch {Bad(e) -> e}}
(show(1), show(0), show(0 - 1))`,
        expected: ['b!', 'a!', 'n=1a.'],
        moves: ['a', 'after', 'before', 'e', 'kept', 'x', 'y'],
    },
    {
        name: 'a call throws while a moved value waits to be stored',
        source: `${text}${risky}fn run(n: Int) {
    let a = text(1)
    let b = text(2)
    [a, risky(b, n), b]
}
fn show(n: Int) {try {match run(n) {[x, y, z] -> "\${x}\${y}\${z}"; _ -> ""}} catch {Bad(e) -> e}}
(show(1), show(0))`,
        expected: ['n=2!', 'n=1n=2.n=2'],
        moves: ['a', 'b', 'e', 'x', 'y', 'z'],
    },
    {
        name: 'the call that takes a value throws it',
        source: `${text}fn give(mut s: String, n: Int) {if n > 0 {throw Bad(s)} else {s}}
fn run(n: Int) {
    let f = {let a = text(n)
fn (m: Int) {give(dup(a), m)}}
    let b = f(n)
    b
}
fn show(n: Int) {try {run(n)} catch {Bad(e) -> e}}
(show(1), show(0))`,
        expected: ['n=1', 'n=0'],
        moves: ['a', 'b', 'e', 'f', 's', 's'],
    },
    {
        name: 'a throw is caught inside the scope of a value that is taken later',
        source: `${text}${risky}fn run(n: Int) {
    let a = text(1)
    let r = try {
        let c = text(3)
        let kept = [c, risky(a, n)]
        kept
    } catch {Bad(e) -> [e, a]}
    [a, ...r]
}
(run(0), run(1))`,
        expected: [
            ['n=1', 'n=3', 'n=1.'],
            ['n=1', 'n=1!', 'n=1'],
        ],
        moves: ['a', 'c', 'e', 'kept', 'r'],
    },
    {
        name: 'the last read of a value is in a try or in its handler',
        source: `${text}${risky}fn body(n: Int) {
    let a = text(1)
    let r = try {let kept = [a]
let _ = risky("x", n)
kept} catch {Bad(e) -> [e]}
    r
}
fn handler(n: Int) {
    let a = text(1)
    let r = try {[risky("x", n)]} catch {Bad(_) -> [a]}
    r
}
(body(0), body(1), handler(0), handler(1))`,
        expected: [['n=1'], ['x!'], ['x.'], ['n=1']],
        moves: ['e', 'kept', 'r', 'r'],
    },
    {
        name: 'an arm returns the value that it matched, or a part of it',
        source: `${texts}${all}fn whole(n: Int) {
    let xs = texts(n)
    match xs {[] -> ["none"]; [x, ..._] -> [x, ...xs]}
}
fn part(n: Int) {
    let xs = texts(n)
    match xs {[] -> xs; [_, ...r] -> match r {[] -> r; [y, ..._] -> [y, ...r]}}
}
(all(whole(0)), all(whole(2)), all(part(0)), all(part(1)), all(part(3)))`,
        expected: ['none;', 'n=2;n=2;n=1;', '', '', 'n=2;n=2;n=1;'],
        moves: [],
    },
    {
        name: 'a value is taken after a match that looked into it',
        source: `${texts}${all}fn run(n: Int) {
    let xs = texts(n)
    let first = match xs {[] -> "none"; [x, ..._] -> x}
    let ys = xs
    match ys {[] -> [first]; _ -> [first, ...ys]}
}
(all(run(0)), all(run(2)))`,
        expected: ['none;', 'n=2;n=2;n=1;'],
        moves: ['first', 'first', 'xs'],
    },
    {
        name: 'a value is read by field and by index before it is taken',
        source: `${text}fn field(n: Int) {
    let r = {a: text(n), b: text(n + 1)}
    let a = r.a
    let whole = r
    (a, whole.b, whole)
}
fn index(n: Int) {
    let v = [:text(n), text(n + 1):]
    let x = v[0]
    (x, v)
}
(match field(1) {(a, b, {a: c, b: d}) -> "\${a}\${b}\${c}\${d}"}, try {match index(3) {(x, v) -> "\${x}\${v[1]}"}} catch {_ -> "none"})`,
        expected: ['n=1n=2n=1n=2', 'n=3n=4'],
        moves: ['a', 'a', 'b', 'c', 'd', 'r', 'whole', 'x', 'x'],
    },
    {
        name: 'a lens looks at a value that is stored afterwards',
        source: `${text}fn look(~s) {"\${dup(~s)}!"}
fn run(n: Int) {
    let a = text(n)
    let b = look(~a)
    (b, a)
}
run(1)`,
        expected: ['n=1!', 'n=1'],
        moves: ['b'],
    },
    {
        name: 'what ends a lens reads a value',
        source: `${text}fn run(n: Int) {
    let a = text(n)
    let mut seen = "none"
    let old = {
        let f = ~{lens v <- text(5)
            seen := "\${v}\${a}"}
        f := text(6)
    }
    (old, seen, a)
}
run(1)`,
        expected: ['n=5', 'n=6n=1', 'n=1'],
        moves: ['old', 'seen', 'v'],
    },
    {
        name: 'a closure captures a value at its last use, and is called twice',
        source: `${texts}${all}fn later(n: Int) {
    let s = text(n)
    let xs = texts(n)
    fn (m: Int) {let ys = [s, ...xs]
if m == 0 {all(ys)} else {s}}
}
{let f = later(2)
let g = f
(f(0), g(1), f(1), g(0))}`,
        expected: ['n=2;n=2;n=1;', 'n=2', 'n=2', 'n=2;n=2;n=1;'],
        moves: ['f', 'g', 's', 's', 'xs', 'xs'],
    },
    {
        name: 'a value that is bound again under other names',
        source: `${text}fn run(n: Int) {
    let a = text(n)
    let b = a
    let c = b
    let (d, e) = (c, a)
    [d, e]
}
run(4)`,
        expected: ['n=4', 'n=4'],
        moves: ['a', 'b', 'c', 'd', 'e'],
    },
    {
        name: 'constants are taken',
        source: `${text}const names = ["a", "b"]
const word = "w"
fn run(n: Int) {
    let ns = names
    let w = word
    if n == 0 {[w, ...ns]} else {[text(n)]}
}
(run(0), run(1), run(0))`,
        expected: [['w', 'a', 'b'], ['n=1'], ['w', 'a', 'b']],
        moves: ['ns', 'w'],
    },
    {
        name: 'functions are taken',
        source: `${text}fn run(n: Int) {
    let s = text(n)
    let f = fn (t: String) {"\${s}\${t}"}
    let g = {first: f, n: n}
    let {first} = g
    let r = first("a")
    (r, first)
}
{let (r, f) = run(1)
(r, f("b"))}`,
        expected: ['n=1a', 'n=1b'],
        moves: ['f', 'f', 'first', 'g', 'r', 'r', 's', 's'],
    },
    {
        name: 'a self tail call takes its locals',
        source: `${text}fn spin(n: Int, last: String, xs: List(String)) {
    let s = text(n)
    let ys = match xs {[x, ..._] -> [s, x]; [] -> [last]}
    if n == 0 {ys} else {spin(n - 1, s, ys)}
}
spin(5, "z", [])`,
        expected: ['n=0', 'n=1'],
        // `xs` is handed over, since `ys` is made of it (`handed-parameters.test.ts`).
        moves: ['x', 'xs', 'ys', 'ys'],
    },
];

describe('values taken at their last use', () => {
    for (const { name, source, expected } of programs)
        for (const backend of selectedBackends())
            it(`${name} (${backend})`, () => expectRun(backend, source, { expected }), 60000);
});
describe('which bindings are moved', () => {
    for (const { name, source, moves } of programs)
        it(name, () => expect(moved(specialized(source)).sort()).toEqual(moves));
});

describe('the counters of compiled C', () => {
    const count = executionEnabled('native') ? it : it.skip;
    const counts = async (source: string) => {
        const { metrics } = await resourceMetrics(source);
        const { allocations, retains, releases, liveBlocks } = metrics;
        return { allocations, retains, releases, liveBlocks };
    };
    count('a value that is built and stored adds no reference', async () => {
        const pair = `${text}fn pair(n: Int) {let a = text(n)
let b = text(n + 1)
let kept = [a, b]
kept}
match pair(1) {[_, ..._] -> 1; [] -> 0}`;
        expect(await counts(pair)).toEqual({
            allocations: 4,
            retains: 0,
            releases: 4,
            liveBlocks: 0,
        });
    });
    count('only the reads before the last one add a reference', async () => {
        const three = `${text}fn three(n: Int) {let s = text(n)
[s, s, s]}
match three(1) {[_, ..._] -> 1; [] -> 0}`;
        expect(await counts(three)).toEqual({
            allocations: 4,
            retains: 2,
            releases: 6,
            liveBlocks: 0,
        });
    });
    count('each path of a match gives a value up once', async () => {
        const arms = `${text}fn pick(n: Int) {let s = text(n)
let r = if n == 0 {[s]} else {[]}
r}
fn size(xs: List(String)) {match xs {[_, ..._] -> 1; [] -> 0}}
size(pick(0)) + size(pick(1))`;
        expect(await counts(arms)).toEqual({
            allocations: 3,
            retains: 0,
            releases: 3,
            liveBlocks: 0,
        });
    });
    count('a throw gives up what was not taken yet, and nothing else', async () => {
        const run = (at: string) => `${text}fn fail(n: Int) {if n == 1 {throw Bad} else {n}}
fn run(n: Int) {let s = text(n)
let _ = fail(${at})
let kept = [s]
let _ = fail(n)
kept}
try {match run(1) {[_, ..._] -> 1; [] -> 0}} catch {Bad -> 2}`;
        const { allocations: early, ...before } = await counts(run('n'));
        const { allocations: late, ...after } = await counts(run('0'));
        expect([early, before]).toEqual([1, { retains: 0, releases: 1, liveBlocks: 0 }]);
        expect([late, after]).toEqual([2, { retains: 0, releases: 2, liveBlocks: 0 }]);
    });
});

describe('the typed verifier', () => {
    const source = `${text}${risky}fn run(n: Int) {
    let a = text(n)
    let before = risky("b", n)
    let r = if n == 0 {[a]} else {[before]}
    let after = risky("a", n)
    [after, ...r]
}
try {run(0)} catch {Bad(e) -> [e]}`;
    /** The program above, for `change` to break. `move` takes `a`, in `block`. */
    const forge = (
        change: (at: {
            blocks: IRBlock[];
            block: IRBlock;
            move: Op<'move'>;
            drops: (b: IRBlock) => boolean;
        }) => void,
        program = specialized(source),
    ) => {
        const place = program.units.flatMap((u) => u.bindings).find((b) => b.name === 'a')!.place;
        const all = blocks(program);
        const isMove = (i: Instruction): i is Op<'move'> =>
            i.op === 'move' && i.slot.place === place;
        const block = all.find((b) => b.instructions.some(isMove))!;
        const drops = (b: IRBlock) =>
            b.cleanup.some((s) => s.kind === 'drop-place' && s.slot.place === place);
        change({ blocks: all, block, move: block.instructions.find(isMove)!, drops });
        return () => verifyTypedProgram(program);
    };
    const put = (block: IRBlock, after: Instruction, ...added: Instruction[]) =>
        block.instructions.splice(block.instructions.indexOf(after) + 1, 0, ...added);
    const copied = ({ origin, out, slot }: Op<'move'>): Instruction => {
        const read = blocks(specialized(`{let s = "${'${1}'}"\n(s, s)}`))
            .flatMap((b) => b.instructions)
            .find((i) => i.op === 'scalar-read')!;
        return {
            op: 'scalar-read',
            origin,
            out,
            slot,
            copy: (read as Extract<Instruction, { copy: unknown }>).copy,
        };
    };

    it('accepts the program that the others change, which drops the value in the other arm', () => {
        const run = forge(({ blocks, block, drops }) => {
            expect(blocks.filter(drops)).toHaveLength(1);
            expect(drops(block)).toBeFalse();
        });
        expect(run).not.toThrow();
    });
    it('rejects a value that is moved twice', () => {
        const run = forge(({ block, move }) =>
            put(block, move, { ...move, out: { ...move.out, id: '%forged' } }),
        );
        expect(run).toThrow('Use after move');
    });
    it('rejects a value that is copied or borrowed after it moved', () => {
        for (const op of ['copy', 'borrow'] as const) {
            const run = forge(({ block, move }) => {
                const again = { ...move, out: { ...move.out, id: '%forged' } };
                put(block, move, op === 'copy' ? copied(again) : { ...again, op: 'borrow-read' });
            });
            expect(run).toThrow('Use after move');
        }
    });
    it('rejects an arm that neither takes nor drops what another one took', () => {
        const run = forge(({ blocks, drops }) => blocks.find(drops)!.cleanup.pop());
        expect(run).toThrow('Type mismatch');
    });
    it('rejects a copy whose place is not dropped when a later call throws', () => {
        const run = forge(({ block, move, blocks, drops }) => {
            blocks.find(drops)!.cleanup.pop();
            block.instructions[block.instructions.indexOf(move)] = copied(move);
        });
        expect(run).toThrow('A throw loses a value');
    });
    it('rejects a throw before the move that does not drop the value', () => {
        const run = forge(({ blocks, move }) => {
            const call = blocks
                .flatMap((b) => b.instructions)
                .find(
                    (i): i is Op<'call'> =>
                        i.op === 'call' &&
                        !!i.unwind?.some(
                            (s) => s.kind === 'drop-place' && s.slot.place === move.slot.place,
                        ),
                )!;
            call.unwind = call.unwind!.filter(
                (s) => s.kind !== 'drop-place' || s.slot.place !== move.slot.place,
            );
        });
        expect(run).toThrow('A throw loses a value');
    });
    it('rejects a value that is moved while a match looks into it', () => {
        const program = specialized(`${texts}fn run(n: Int) {
    let a = texts(n)
    match a {[] -> []; [_, ..._] -> a}
}
run(2)`);
        const place = program.units.flatMap((u) => u.bindings).find((b) => b.name === 'a')!.place;
        const block = blocks(program).find((b) =>
            b.instructions.some((i) => i.op === 'copy-read' && i.slot.place === place),
        )!;
        block.instructions = block.instructions.map((i) =>
            i.op === 'copy-read' ? { op: 'move', origin: i.origin, out: i.out, slot: i.slot } : i,
        );
        expect(() => verifyTypedProgram(program)).toThrow(
            'A place is moved, written or dropped while borrowed',
        );
    });
});

describe('the concrete verifier', () => {
    const forge = (change: (block: IRBlock, slot: Op<'move'>['slot']) => void) => {
        const typed = checkSource(`${text}{let s = text(1)
[s]}`);
        const roots = [{ unit: typed.units.at(-1)!.id, arguments: [] }];
        const program = structuredClone(compileConcreteProgram(typed, cTestTarget(), roots));
        for (const { body } of program.code)
            for (const block of nested(body as unknown as IRBlock)) {
                const move = block.instructions.find((i) => i.op === 'move');
                if (move) change(block, move.slot);
            }
        return () => verifyConcreteProgram(program);
    };
    it('accepts the program that the others change', () => {
        expect(forge(() => {})).not.toThrow();
    });
    it('rejects a drop after a move that the typed program does not have', () => {
        const run = forge((block, slot) => block.cleanup.push({ kind: 'drop-place', slot }));
        expect(run).toThrow('Concrete block contract mismatch');
    });
    // Lowering leaves such drops after the moves it makes itself, so they are allowed, and every
    // backend knows that the place is empty.
    it('compiles a drop after a move to nothing', () => {
        const typed = compileSource(
            `${text}{let s = text(1)
[s]}`,
            { target: cTestTarget() },
        ).concrete();
        const program = structuredClone(typed);
        const units = program.semantic.program.units.map((u) => u.entry);
        const bodies = program.code.map((c) => c.body as unknown as IRBlock);
        let added = 0;
        for (const block of [...units, ...bodies].flatMap(nested))
            for (const i of block.instructions)
                if (i.op === 'move')
                    added += block.cleanup.push({ kind: 'drop-place', slot: i.slot });
        expect(added).toBe(2);
        verifyConcreteProgram(program);
        expect(emitC(program)).toBe(emitC(typed));
    });
});
