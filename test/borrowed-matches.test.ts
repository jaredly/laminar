/**
 * Matches that read a shared value where it is (`src/optimized-ir/borrow.ts`). The programs do
 * inside an arm what could end or move the matched value, or what the arm bound, too early. C
 * runs them with the sanitizers, which find a use after free, a double free or a leak. The
 * forged programs keep or change what is borrowed, and the verifier must reject each.
 */
import { describe, expect, it } from 'bun:test';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { specializeOptimizedProgram } from '@/src/specialize/specialize.ts';
import {
    nestedBlocks,
    type Instruction,
    type IRBlock,
    type TypedProgram,
} from '@/src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
import { expectRun, selectedBackends } from './backend/backends.ts';
import { checkSource } from './backend/checked-source.ts';
import { cTestTarget } from './backend/test-target.ts';

const specialized = (source: string): TypedProgram => {
    const program = checkSource(source);
    const roots = program.units
        .filter((u) => !u.definition)
        .map((u) => ({ unit: u.id, arguments: [] }));
    return structuredClone(
        specializeOptimizedProgram(prepareProgram(program), cTestTarget(), roots).program,
    );
};
const blocks = (program: TypedProgram): IRBlock[] => {
    const nested = (b: IRBlock): IRBlock[] => [
        b,
        ...b.instructions.flatMap(nestedBlocks).flatMap(nested),
    ];
    return program.units.flatMap((u) =>
        [u.entry, ...u.functions.map((f) => f.body)].flatMap(nested),
    );
};
/** How many matches take a `borrow-read`. Those that are arguments are another matter. */
const borrowedMatches = (program: TypedProgram) =>
    blocks(program).flatMap((b) =>
        b.instructions.filter((i, n) => {
            const read = b.instructions[n - 1];
            return i.op === 'case' && read?.op === 'borrow-read' && read.out.id === i.value;
        }),
    ).length;

const tree = 'type Tree = [Leaf, Node(Tree, String, Tree)]\n';
/** Text made when the program runs, so each is a block of its own. */
const text = 'fn text(n: Int) {"n=${n}"}\n';
const texts = `${text}fn texts(n: Int) {match n {0 -> []; _ -> [text(n), ...texts(n - 1)]}}\n`;

type Program = {
    name: string;
    source: string;
    expected: unknown;
    output?: string;
    /** How many of its matches read in place. */
    borrowed: number;
};
const programs: Program[] = [
    {
        name: 'a binding outlives the matched value',
        source: `${texts}fn second(xs: List(String)) {match xs {[_, x, ..._] -> x; _ -> "none"}}
{let s = second(texts(3))
(s, s)}`,
        expected: ['n=2', 'n=2'],
        borrowed: 1,
    },
    {
        name: 'nested matches read one value',
        source: `${tree}${text}fn join(t: Tree) {match t {
    Tree.Leaf -> "."
    Tree.Node(l, s, r) -> match l {
        Tree.Leaf -> "\${s}\${join(r)}"
        Tree.Node(_, t, _) -> "\${t}\${s}\${join(l)}\${join(r)}"
    }
}}
{let one = Tree.Node(Tree.Leaf, text(1), Tree.Leaf)
join(Tree.Node(one, text(2), one))}`,
        expected: 'n=1n=2n=1.n=1.',
        borrowed: 2,
    },
    {
        name: 'a self tail call replaces the parameter that a binding points into',
        source: `${texts}fn last(xs: List(String), before: String) {match xs {
    [] -> before
    [x, ...rest] -> last(rest, x)
}}
last(texts(4), "none")`,
        expected: 'n=1',
        borrowed: 1,
    },
    {
        name: 'a self tail call trades the parameters',
        source: `${texts}fn weave(xs: List(String), ys: List(String), all: String) {match xs {
    [] -> all
    [x, ...rest] -> weave(ys, rest, "\${all}\${x}")
}}
weave(texts(2), texts(3), "")`,
        expected: 'n=2n=3n=1n=2',
        borrowed: 1,
    },
    {
        name: 'an arm keeps what it bound in a closure',
        source: `${texts}fn later(xs: List(String)) {match xs {
    [] -> fn () {"none"}
    [x, ...rest] -> fn () {match rest {[y, ..._] -> "\${x}\${y}"; [] -> x}}
}}
{let f = later(texts(2))
let g = later(texts(1))
(f(), g(), f())}`,
        expected: ['n=2n=1', 'n=1', 'n=2n=1'],
        borrowed: 2,
    },
    {
        name: 'an arm captures the matched value',
        source: `${texts}fn later(xs: List(String)) {match xs {
    [] -> fn () {xs}
    [_, ..._] -> fn () {["first", ...xs]}
}}
later(texts(2))()`,
        expected: ['first', 'n=2', 'n=1'],
        borrowed: 1,
    },
    {
        name: 'an arm returns the matched value',
        source: `${texts}fn same(xs: List(String)) {match xs {[] -> ["empty"]; [_, ..._] -> xs}}
match same(texts(2)) {[a, b] -> (a, b); _ -> ("", "")}`,
        expected: ['n=2', 'n=1'],
        borrowed: 1,
    },
    {
        name: 'an arm throws what it bound',
        source: `${texts}fn find(xs: List(String)) {match xs {
    [] -> "none"
    [x, ...rest] -> {
        let found = "\${x}!"
        if found == "" {found} else {throw Found(x, rest)}
    }
}}
try {find(texts(2))} catch {Found(x, rest) -> match rest {[y, ..._] -> "\${x}\${y}"; [] -> x}}`,
        expected: 'n=2n=1',
        borrowed: 2,
    },
    {
        name: 'an arm throws, and the same arm catches it and reads on',
        source: `${texts}fn risky(n: Int) {if n > 0 {throw Bad(text(n))} else {text(n)}}
fn both(xs: List(String)) {match xs {
    [] -> "none"
    [x, ...rest] -> {
        let caught = try {match rest {[y, ..._] -> "\${y}\${risky(7)}"; [] -> risky(0)}} catch {Bad(e) -> e}
        "\${caught}\${x}"
    }
}}
both(texts(2))`,
        expected: 'n=7n=2',
        borrowed: 2,
    },
    {
        name: 'a call in a nested arm throws out of the function',
        source: `${tree}${text}fn risky(s: String) {if s == "n=30" {throw Long(s)} else {s}}
fn walk(t: Tree) {match t {
    Tree.Leaf -> ""
    Tree.Node(l, s, r) -> match r {
        Tree.Leaf -> "\${walk(l)}\${risky(s)}"
        Tree.Node(_, u, _) -> "\${walk(l)}\${risky(u)}\${walk(r)}"
    }
}}
{let small = Tree.Node(Tree.Leaf, text(1), Tree.Leaf)
let big = Tree.Node(small, text(2), Tree.Node(Tree.Leaf, text(30), Tree.Leaf))
(try {walk(big)} catch {Long(s) -> s}, try {walk(small)} catch {Long(s) -> s})}`,
        expected: ['n=30', 'n=1'],
        borrowed: 2,
    },
    {
        name: 'what the matched value was read from is assigned',
        source: `${texts}{let mut xs = texts(3)
let old = dup(~xs)
let s = match old {
    [x, ...rest] -> {
        xs := dup(rest)
        xs := []
        match rest {[y, ..._] -> "\${x}\${y}"; [] -> x}
    }
    [] -> "none"
}
(s, match dup(~xs) {[] -> 0; _ -> 1})}`,
        expected: ['n=3n=2', 0],
        borrowed: 2,
    },
    {
        name: 'a matched `mut` place is assigned in its arm',
        source: `${texts}fn drain(mut xs: List(String)) {match dup(~xs) {
    [x, ...rest] -> {
        xs := dup(rest)
        match dup(~xs) {[y, ..._] -> "\${x}\${y}"; [] -> x}
    }
    [] -> "none"
}}
drain(texts(2))`,
        expected: 'n=2n=1',
        borrowed: 0,
    },
    {
        name: 'the matched value is a part of another',
        source: `${texts}fn part(p: {items: List(String), n: Int}) {match p.items {
    [x, ..._] -> (x, p.n)
    [] -> ("none", p.n)
}}
part({items: texts(1), n: 5})`,
        expected: ['n=1', 5],
        borrowed: 1,
    },
    {
        name: 'a captured value is matched twice by one closure',
        source: `${texts}{let xs = texts(2)
let f = fn (n: Int) {match xs {[x, ..._] -> "\${x}\${n}"; [] -> "none"}}
(f(1), f(2))}`,
        expected: ['n=21', 'n=22'],
        borrowed: 1,
    },
    {
        name: 'a constant is matched',
        source: `const kept = ["a", "b"]
fn first(xs: List(String)) {match xs {[x, ..._] -> x; [] -> "none"}}
(first(kept), first(kept))`,
        expected: ['a', 'a'],
        borrowed: 1,
    },
];

describe('matching in place', () => {
    for (const { name, source, expected, output = '', borrowed } of programs) {
        it(`${name}: IR`, () => {
            const program = specialized(source);
            verifyTypedProgram(program);
            expect(borrowedMatches(program)).toBe(borrowed);
        });
        for (const backend of selectedBackends())
            it(
                `${name} (${backend})`,
                () => expectRun(backend, source, { expected, output }),
                60000,
            );
    }
});

describe('the verifier', () => {
    const source = `${texts}fn rest(n: Int) {
    let xs = texts(n)
    match xs {[_, ...tail] -> tail; [] -> xs}
}
rest(1)`;
    type Case = Extract<Instruction, { op: 'case' }>;
    /** The program above, with its one borrowed match, for `change` to break. */
    const forge = (
        change: (at: {
            block: IRBlock;
            read: Extract<Instruction, { op: 'borrow-read' }>;
            match: Case;
            /** The arm that binds `tail`, and that binding. */
            arm: IRBlock;
            place: string;
            fresh: (op: 'move' | 'copy-read', place: string) => Instruction;
        }) => void,
    ) => {
        const program = specialized(source);
        const block = blocks(program).find((b) =>
            b.instructions.some((i) => i.op === 'borrow-read'),
        )!;
        const at = block.instructions.findIndex((i) => i.op === 'borrow-read');
        const read = block.instructions[at] as Extract<Instruction, { op: 'borrow-read' }>;
        const match = block.instructions[at + 1] as Case;
        const chosen = match.cases.find(
            (c) => c.pattern.kind === 'constructor' && c.pattern.name.endsWith('cons'),
        )!;
        const keep = chosen.body.instructions[0] as Extract<
            Instruction,
            { op: 'copy-read' | 'scalar-read' }
        >;
        change({
            block,
            read,
            match,
            arm: chosen.body,
            place: keep.slot.place,
            fresh: (op, place) => {
                const type = place === keep.slot.place ? keep.out.type : read.out.type;
                const made = { origin: read.origin, out: { id: '%forged', type } };
                const slot = { place, path: [] };
                return op === 'move'
                    ? { ...made, op, slot }
                    : { ...made, op, slot, copy: keep.copy };
            },
        });
        return () => verifyTypedProgram(program);
    };
    const drop = (place: string) => ({ kind: 'drop-place' as const, slot: { place, path: [] } });
    const dropAll = (value: string, type: Case['out']['type'], origin: string): Instruction =>
        ({
            op: 'bind',
            origin,
            pattern: {
                kind: 'drop',
                type: type.tag === 'plain' ? type.value : { tag: 'tuple', items: [] },
            },
            value,
        }) as Instruction;

    it('accepts the program that the others change', () => {
        expect(forge(() => {})).not.toThrow();
    });
    it('rejects a borrowed value that is returned', () => {
        const run = forge(({ block, read }) => {
            block.instructions.splice(block.instructions.indexOf(read) + 1);
            block.result = read.out.id;
        });
        expect(run).toThrow('A borrowed value is used where it may be kept');
    });
    it('rejects a borrowed value that is stored', () => {
        const run = forge(({ block, read }) => {
            block.instructions.splice(block.instructions.indexOf(read) + 1, 0, {
                op: 'tuple',
                origin: read.origin,
                out: { ...read.out, id: '%forged' },
                items: [read.out.id],
            } as Instruction);
        });
        expect(run).toThrow('A borrowed value is used where it may be kept');
    });
    it('rejects a borrowed value that is bound', () => {
        const run = forge(({ block, read }) => {
            block.instructions.splice(
                block.instructions.indexOf(read) + 1,
                0,
                dropAll(read.out.id, read.out.type, read.origin),
            );
        });
        expect(run).toThrow('A borrowed value is used where it may be kept');
    });
    it('rejects a borrowed binding that is moved out', () => {
        const run = forge(({ arm, place, fresh }) => {
            const moved = fresh('move', place);
            arm.instructions = [moved];
            arm.result = '%forged';
        });
        expect(run).toThrow('A borrowed binding is moved, written or dropped');
    });
    it('rejects a borrowed binding that its scope drops', () => {
        const run = forge(({ arm, place }) => arm.cleanup.push(drop(place)));
        expect(run).toThrow('A borrowed binding is moved, written or dropped');
    });
    it('rejects a match after its place is dropped or moved', () => {
        const run = forge(({ block, read, match, fresh }) => {
            const at = block.instructions.indexOf(match);
            const moved = fresh('move', read.slot.place);
            block.instructions.splice(at, 0, moved);
        });
        expect(run).toThrow('A place is moved, written or dropped while borrowed');
    });
    it('rejects an arm that drops the matched place', () => {
        const dropped = forge(({ arm, read }) => arm.cleanup.push(drop(read.slot.place)));
        expect(dropped).toThrow('A place is moved, written or dropped while borrowed');
    });
    for (const target of ['matched place', 'borrowed binding'] as const)
        it(`rejects an arm that assigns the ${target}`, () => {
            const run = forge(({ arm, place, read, fresh }) => {
                const type = read.out.type.tag === 'plain' ? read.out.type.value : undefined;
                const { origin } = read;
                const slot = {
                    place: target === 'matched place' ? read.slot.place : place,
                    path: [],
                };
                const old = { tag: 'plain', value: type };
                arm.instructions.unshift(
                    ...([
                        {
                            op: 'acquire',
                            origin,
                            out: { id: '%lens', type: { tag: 'flow', read: type, write: type } },
                            slot,
                        },
                        { ...fresh('copy-read', place), out: { id: '%forged', type: old } },
                        {
                            op: 'swap',
                            origin,
                            out: { id: '%old', type: old },
                            lens: '%lens',
                            value: '%forged',
                        },
                        dropAll('%old', read.out.type, origin),
                    ] as Instruction[]),
                );
            });
            expect(run).toThrow(
                target === 'matched place'
                    ? 'A place is moved, written or dropped while borrowed'
                    : 'A borrowed binding is moved, written or dropped',
            );
        });
    it('rejects a borrow of a moved place', () => {
        const run = forge(({ block, read, fresh }) => {
            const moved = fresh('move', read.slot.place);
            block.instructions.splice(
                block.instructions.indexOf(read),
                0,
                moved,
                dropAll('%forged', read.out.type, read.origin),
            );
        });
        expect(run).toThrow('Use after move');
    });
    it('rejects a borrow that is not shared', () => {
        const run = forge(({ read }) => {
            if (read.out.type.tag === 'plain') delete read.out.type.mode;
        });
        expect(run).toThrow('A borrowed value is shared');
    });
    it('rejects a borrow that nothing matches', () => {
        const run = forge(({ block, read }) => {
            const again = structuredClone(read);
            again.out.id = '%forged';
            block.instructions.unshift(again);
        });
        expect(run).toThrow();
    });
});
