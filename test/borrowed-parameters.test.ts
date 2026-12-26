/**
 * Calls that lend their shared arguments (`src/optimized-ir/borrow.ts`). The programs do what
 * could end a lent value too early, or never: keep it, throw past it, replace it, or call
 * through something that has its own idea of who drops it. C runs them with the sanitizers,
 * which find a use after free, a double free or a leak. The forged programs break the rule
 * between a caller and what it calls, and a verifier must reject each.
 */
import { describe, expect, it } from 'bun:test';
import { isDeepStrictEqual } from 'node:util';
import { compileConcreteProgram } from '@/src/concrete-ir/lower-concrete.ts';
import type { ConcreteABI, ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { targetKey } from '@/src/backend/target.ts';
import { abiKey, concreteName } from '@/src/concrete-ir/concrete-layouts.ts';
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
import { expectRun, selectedBackends } from './backend/backends.ts';
import { checkSource, compileSource } from './backend/checked-source.ts';
import { cTestTarget } from './backend/test-target.ts';

/** Text made when the program runs, so each is a block of its own. */
const text = 'fn text(n: Int) {"n=${n}"}\n';
const texts = `${text}fn texts(n: Int) {match n {0 -> []; _ -> [text(n), ...texts(n - 1)]}}\n`;
const all = 'fn all(xs: List(String)) {match xs {[] -> ""; [x, ...r] -> "${x};${all(r)}"}}\n';
const risky = 'fn risky(s: String, n: Int) {if n > 0 {throw Bad("${s}!")} else {"${s}."}}\n';

type Program = {
    name: string;
    source: string;
    expected: unknown;
    /** The reference evaluator stops a program that runs for this long. */
    long?: true;
};
const programs: Program[] = [
    {
        name: 'a parameter is returned, from a binding and from a temporary',
        source: `${texts}${all}fn same(xs: List(String)) {xs}
{let kept = texts(2)
let a = same(kept)
let b = same(texts(1))
(all(a), all(b), all(kept), all(same(same(kept))))}`,
        expected: ['n=2;n=1;', 'n=1;', 'n=2;n=1;', 'n=2;n=1;'],
    },
    {
        name: 'a parameter is stored in two values',
        source: `${texts}${all}fn both(s: String, xs: List(String)) {([s, ...xs], {a: s, b: xs})}
{let (l, r) = both(text(9), texts(1))
let {a, b} = r
(all(l), a, all(b))}`,
        expected: ['n=9;n=1;', 'n=9', 'n=1;'],
    },
    {
        name: 'a parameter is captured by a closure that outlives the call',
        source: `${texts}${all}fn later(s: String, xs: List(String)) {fn (n: Int) {"\${s}\${n}\${all(xs)}"}}
{let f = later(text(3), texts(2))
let g = {let s = text(4)
later(s, [])}
(f(1), g(2), f(3))}`,
        expected: ['n=31n=2;n=1;', 'n=42', 'n=33n=2;n=1;'],
    },
    {
        name: 'a call with a temporary throws, and the error is caught',
        source: `${text}${risky}fn attempt(n: Int) {try {risky(text(n), n)} catch {Bad(e) -> e}}
(attempt(2), attempt(0))`,
        expected: ['n=2!', 'n=0.'],
    },
    {
        name: 'a call with a temporary throws through its callers',
        source: `${texts}${risky}fn inner(xs: List(String), n: Int) {
    let own = text(n)
    match xs {[x, ..._] -> "\${risky("\${x}\${own}", n)}\${own}"; [] -> own}
}
fn outer(n: Int) {let xs = texts(2)
"\${inner(texts(n), n)}\${inner(xs, 0)}"}
(try {outer(1)} catch {Bad(e) -> e}, try {outer(0)} catch {Bad(e) -> e})`,
        expected: ['n=1n=1!', 'n=0n=2n=0.n=0'],
    },
    {
        name: 'a parameter is the payload of what is thrown',
        source: `${texts}${all}fn give(xs: List(String), n: Int) {if n == 0 {xs} else {throw Got(xs, xs)}}
(try {all(give(texts(2), 1))} catch {Got(a, b) -> "\${all(a)}\${all(b)}"}, all(give(texts(1), 0)))`,
        expected: ['n=2;n=1;n=2;n=1;', 'n=1;'],
    },
    {
        name: 'a call throws between the last use of a value and the end of its scope',
        source: `${text}${risky}fn size(s: String) {if s == "" {0} else {1}}
fn run(n: Int) {
    let a = text(1)
    let used = size(a)
    let b = text(2)
    let r = risky(b, n)
    "\${used}\${r}"
}
(try {run(1)} catch {Bad(e) -> e}, try {run(0)} catch {Bad(e) -> e})`,
        expected: ['n=2!', '1n=2.'],
    },
    {
        name: 'a later argument throws while an earlier temporary waits',
        source: `${text}${risky}fn join(a: String, b: String) {"\${a}\${b}"}
fn run(n: Int) {join(text(5), risky(text(6), n))}
(try {run(1)} catch {Bad(e) -> e}, try {run(0)} catch {Bad(e) -> e})`,
        expected: ['n=6!', 'n=5n=6.'],
    },
    {
        name: 'one value is passed twice, and once more in a value that holds it',
        source: `${texts}${all}fn three(a: List(String), b: List(String), c: {xs: List(String)}) {
    let {xs} = c
    (a, b, xs)
}
{let xs = texts(1)
let (a, b, c) = three(xs, xs, {xs: xs})
(all(a), all(b), all(c), all(xs))}`,
        expected: ['n=1;', 'n=1;', 'n=1;', 'n=1;'],
    },
    {
        name: 'calls go through a parameter, a stored closure, a partial one and a record',
        source: `${texts}${all}fn apply(f: (List(String)) => List(String), xs: List(String)) {f(xs)}
fn same(xs: List(String)) {xs}
fn rest(xs: List(String)) {match xs {[_, ...r] -> r; [] -> xs}}
{let mine = texts(3)
let more = fn (xs: List(String)) {match xs {[] -> mine; _ -> [text(7), ...xs]}}
let table = {f: rest, g: more}
let {f, g} = table
(all(apply(same, mine)), all(apply(rest, texts(2))), all(apply(more, [])), all(f(mine)), all(g(texts(1))))}`,
        expected: ['n=3;n=2;n=1;', 'n=1;', 'n=3;n=2;n=1;', 'n=2;n=1;', 'n=7;n=1;'],
    },
    {
        name: 'calls go through methods',
        source: `${text}type Box = {s: String}
impl Box {
    fn name(self: Box) {self.s}
    fn with(self: Box, s: String): Box {Box.{s: "\${self.s}\${s}"}}
}
{let b = Box.{s: text(1)}
(b.with(text(2)).name(), b.name(), Box.{s: text(3)}.name())}`,
        expected: ['n=1n=2', 'n=1', 'n=3'],
    },
    {
        name: 'a native function is called through a parameter and a closure',
        source: `${text}fn size(xs) {match xs {[_, ...r] -> 1 + size(r); [] -> 0}}
fn letters(f, s: String) {size(f(s))}
{let s = text(12)
let own = {f: String.charList}
let {f} = own
(letters(String.charList, s), letters(fn (t: String) {String.charList(t)}, text(1)), size(f(s)), s)}`,
        expected: [4, 3, 4, 'n=12'],
    },
    {
        name: 'calls go through injected functions',
        source: `${text}fn greet(s: String) {"\${#prefix(s)}\${dup(#suffix)}"}
fn first(s: String) {"<\${s}>"}
{inject prefix = first
inject suffix = text(2)
let s = text(1)
(greet(s), greet(text(3)), s)}`,
        expected: ['<n=1>n=2', '<n=3>n=2', 'n=1'],
    },
    {
        name: 'an injected function with needs of its own gets its arguments through an adapter',
        source: `${texts}${all}fn tone() {text(1)}
fn stamp(m: String, xs: List(String)) {"\${#tone()}\${m}\${all(xs)}"}
fn use(s: String, xs: List(String)) {"\${#log(s, xs)}\${#log(text(3), texts(1))}\${s}"}
fn go() {
    inject tone = tone
    inject log = stamp
    use(text(2), texts(2))
}
go()`,
        expected: 'n=1n=2n=2;n=1;n=1n=3n=1;n=2',
    },
    {
        name: 'a function that owns its parameter gets one that is lent',
        source: `${texts}${all}fn grow(mut xs: List(String)) {[text(8), ...xs]}
fn use(xs: List(String)) {all(grow(dup(xs)))}
{let xs = texts(1)
(use(xs), use(texts(2)), all(xs))}`,
        expected: ['n=8;n=1;', 'n=8;n=2;n=1;', 'n=1;'],
    },
    {
        name: 'an owned value goes to a shared parameter',
        source: `${texts}${all}fn show(xs: List(String), t: List(String)) {"\${all(xs)}/\${all(t)}"}
{let mut xs = texts(2)
let copy = dup(~xs)
xs := [text(5), ...dup(~xs)]
let one = show(dup(~xs), copy)
(one, all(xs))}`,
        expected: ['n=5;n=2;n=1;/n=2;n=1;', 'n=5;n=2;n=1;'],
    },
    {
        name: 'a callee overwrites the place its shared argument was read from',
        source: `${text}type Pair = {a: String, b: String}
fn swap(mut ~a, before: String) {
    a := "new"
    "\${before}\${dup(~a)}\${before}"
}
{let mut s = text(1)
let one = swap(~s, dup(~s))
let mut p = {a: text(2), b: text(3)}
let two = swap(~p.a, dup(~p.b))
(one, two, s, p.b)}`,
        expected: ['n=1newn=1', 'n=3newn=3', 'new', 'n=3'],
    },
    {
        name: 'a read-only lens and a shared argument look at one value',
        source: `${text}fn look(~a, b: String) {"\${dup(~a)}\${b}"}
{let s = text(1)
(look(~s, s), look(~s, text(2)))}`,
        expected: ['n=1n=1', 'n=1n=2'],
    },
    {
        name: 'parameters are taken apart in the signature',
        source: `${text}fn pair((a, b)) {"\${b}\${a}"}
fn field({s}) {s}
fn deep((a, (_, c)), last: String) {(a, c, last)}
{let p = (text(1), text(2))
let t = text(6)
(pair(p), pair((text(3), t)), field({s: text(4), t: t}), deep((t, p), t), t)}`,
        expected: ['n=2n=1', 'n=6n=3', 'n=4', ['n=6', 'n=2', 'n=6'], 'n=6'],
    },
    {
        name: 'constants are lent, kept and returned',
        source: `${text}${all}const names = ["a", "b"]
const word = "w"
fn same(xs: List(String)) {xs}
fn wrap(s: String) {[s, s]}
(all(names), all(same(names)), all(wrap(word)), all(wrap("literal")))`,
        expected: ['a;b;', 'a;b;', 'w;w;', 'literal;literal;'],
    },
    {
        name: 'a self tail call replaces what it was lent',
        source: `${texts}${all}fn build(n: Int, acc: List(String)) {
    if n == 0 {acc} else {build(n - 1, [text(n), ...acc])}
}
fn trade(n: Int, a: String, b: String) {if n == 0 {"\${a}\${b}"} else {trade(n - 1, b, a)}}
fn drain(xs: List(String), last: String) {match xs {[] -> last; [x, ...r] -> drain(r, x)}}
(all(build(3, [])), trade(5, text(1), text(2)), drain(texts(3), text(9)))`,
        expected: ['n=1;n=2;n=3;', 'n=2n=1', 'n=1'],
    },
    {
        name: 'a self tail call that passes its parameters on runs for long',
        source: `${texts}${all}fn spin(n: Int, xs: List(String), s: String) {
    if n == 0 {"\${all(xs)}\${s}"} else {spin(n - 1, xs, s)}
}
spin(100000, texts(2), text(3))`,
        expected: 'n=2;n=1;n=3',
        long: true,
    },
    {
        name: 'functions that call each other pass on what they were lent',
        source: `${texts}${all}fn even(n: Int, xs: List(String)) {if n == 0 {xs} else {odd(n - 1, xs)}}
fn odd(n: Int, xs: List(String)) {if n == 0 {[]} else {even(n - 1, [text(n), ...xs])}}
(all(even(4, texts(1))), all(odd(4, texts(1))))`,
        expected: ['n=1;n=3;n=1;', ''],
    },
    {
        name: 'a branch or a match gives the argument',
        source: `${texts}${all}fn show(xs: List(String), s: String) {"\${all(xs)}\${s}"}
fn run(n: Int, kept: List(String)) {
    show(if n > 0 {kept} else {texts(1)}, match kept {[x, ..._] -> x; [] -> text(n)})
}
(run(1, texts(2)), run(0, texts(2)), run(0, []), run(1, []))`,
        expected: ['n=2;n=1;n=2', 'n=1;n=2', 'n=1;n=0', 'n=1'],
    },
    {
        name: 'a parameter is read by index and by field',
        source: `${text}fn at(v: Vector(String), n: Int) {v[n]}
fn part(r: {a: {b: String}}) {r.a.b}
{let v = [:text(1), text(2):]
(at(v, 1), at([:text(3):], 0), part({a: {b: text(4)}}), v[0])}`,
        expected: ['n=2', 'n=3', 'n=4', 'n=1'],
    },
    {
        name: 'generic functions are lent text, numbers and pairs',
        source: `${text}fn twice(x) {(x, x)}
fn second(_a, b) {b}
{let s = text(1)
(twice(s), twice(2), second(twice(s), (s, 3)), second(1, true))}`,
        expected: [['n=1', 'n=1'], [2, 2], ['n=1', 3], true],
    },
];

describe('lent arguments', () => {
    for (const { name, source, expected, long } of programs)
        for (const backend of selectedBackends())
            it.skipIf(!!long && backend === 'reference')(
                `${name} (${backend})`,
                () => expectRun(backend, source, { expected }),
                60000,
            );
});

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
    it('walks a list without a reference or a drop', () => {
        const look = body(
            `fn look(xs: List(String)) {match xs {[] -> 0; [_, ...r] -> 1 + look(r)}}
look(["\${1}"])`,
            'look',
        );
        expect(look).not.toMatch(/share|drop|retain|release/);
        expect(look).toContain('look(NULL, ');
    });
    it('loops when it passes on what it was lent', () => {
        const last = body(
            `fn last(xs: List(String), before: String) {
    match xs {[] -> "\${before}!"; [x, ...rest] -> last(rest, x)}
}
last(["\${1}"], "none")`,
            'last',
        );
        expect(last).toContain('for (;;)');
        expect(last).not.toMatch(/share_List|drop_List/);
    });
    it('does not loop when it has to drop an argument after the call', () => {
        const last = body(
            `fn last(n: Int, seen: List(Int)) {
    if n == 0 {match seen {[x, ..._] -> x; [] -> 0}} else {last(n - 1, [n, ...seen])}
}
last(3, [])`,
            'last',
        );
        expect(last).not.toContain('for (;;)');
        expect(last).toMatch(/= last\(NULL, .*\);\n\s*drop_/);
    });
});

describe('the typed verifier', () => {
    const source = `${texts}fn size(xs: List(String), s: String) {match xs {[] -> s; _ -> "\${s}"}}
fn call(xs: List(String), s: String) {size(xs, s)}
call(texts(2), text(1))`;
    type Call = Extract<Instruction, { op: 'call' }>;
    type Read = Extract<Instruction, { op: 'borrow-read' }>;
    /** The program above, for `change` to break where `call` lends its parameters to `size`. */
    const forge = (
        change: (at: { block: IRBlock; reads: Read[]; call: Call; program: TypedProgram }) => void,
    ) => {
        const program = specialized(source);
        const block = blocks(program).find(
            (b) =>
                b.instructions.filter((i) => i.op === 'borrow-read').length === 2 &&
                !b.instructions.some((i) => i.op === 'bind') &&
                b.instructions.at(-1)?.op === 'call',
        )!;
        const reads = block.instructions.filter((i) => i.op === 'borrow-read');
        change({ block, reads, call: block.instructions.at(-1) as Call, program });
        return () => verifyTypedProgram(program);
    };
    const kept = 'A borrowed value is used where it may be kept';
    const ended = 'A borrowed binding is moved, written or dropped';
    const drop = (read: Read) => ({ kind: 'drop-place' as const, slot: read.slot });

    it('accepts the program that the others change', () => {
        expect(forge(() => {})).not.toThrow();
    });
    it('rejects a function that returns what it was lent', () => {
        const run = forge(({ block, reads }) => {
            block.instructions.pop();
            block.result = reads[1]!.out.id;
        });
        expect(run).toThrow(kept);
    });
    it('rejects a function that stores what it was lent', () => {
        const run = forge(({ block, reads }) => {
            block.instructions.splice(-1, 0, {
                op: 'tuple',
                origin: block.origin,
                out: { id: '%forged', type: reads[1]!.out.type },
                items: [reads[1]!.out.id],
            });
        });
        expect(run).toThrow(kept);
    });
    it('rejects a function that drops what it was lent', () => {
        expect(forge(({ block, reads }) => block.cleanup.push(drop(reads[0]!)))).toThrow(ended);
    });
    it('rejects a function that drops what it was lent when its call throws', () => {
        const program = specialized(`${text}${risky}fn call(s: String, n: Int) {risky(s, n)}
try {call(text(1), 1)} catch {Bad(e) -> e}`);
        const { instructions } = blocks(program).find(
            (b) =>
                b.instructions.at(-1)?.op === 'call' && b.instructions.at(-2)?.op === 'borrow-read',
        )!;
        const call = instructions.at(-1) as Call;
        const { slot } = instructions.at(-2) as Read;
        expect(() => verifyTypedProgram(program)).not.toThrow();
        call.unwind!.push({ kind: 'drop-place', slot });
        expect(() => verifyTypedProgram(program)).toThrow(ended);
    });
    it('rejects a function that moves what it was lent', () => {
        const run = forge(({ block, reads }) => {
            const at = block.instructions.indexOf(reads[0]!);
            const { origin, slot, out } = reads[0]!;
            block.instructions[at] = { op: 'move', origin, slot, out };
        });
        expect(run).toThrow(ended);
    });
    it('rejects a caller that passes a reference of its own', () => {
        const run = forge(({ block, reads, program }) => {
            const at = block.instructions.indexOf(reads[1]!);
            const { origin, slot, out } = reads[1]!;
            // The instance that says how to copy it, from the read of the same type in `size`.
            const { copy } = blocks(program)
                .flatMap((b) => b.instructions)
                .find(
                    (i) => i.op === 'scalar-read' && isDeepStrictEqual(i.out.type, out.type),
                ) as Extract<Instruction, { op: 'scalar-read' }>;
            block.instructions[at] = { op: 'scalar-read', origin, slot, out, copy };
        });
        expect(run).toThrow('A shared argument is passed without being borrowed');
    });
    it('rejects a caller that drops its temporary before the call', () => {
        const program = specialized(source);
        const scope = blocks(program).find(
            (b) =>
                b.cleanup.length &&
                b.instructions[0]?.op === 'bind' &&
                b.instructions.at(-1)?.op === 'call',
        )!;
        const lent = scope.instructions.find((i) => i.op === 'borrow-read')!;
        const at = scope.instructions.indexOf(lent);
        const { origin, slot, out } = lent;
        scope.instructions.splice(at + 1, 0, {
            op: 'move',
            origin,
            slot,
            out: { ...out, id: '%forged' },
        });
        expect(() => verifyTypedProgram(program)).toThrow(
            'A place is moved, written or dropped while borrowed',
        );
    });
});

describe('the concrete verifier', () => {
    const source = `${texts}fn first(xs: List(String), n: Int) {match xs {[x, ..._] -> x; [] -> text(n)}}
fn apply(f: (List(String), Int) => String, xs: List(String)) {f(xs, 1)}
fn letters(f, s: String) {match f(s) {[_, ...r] -> 1 + size(r); [] -> 0}}
fn size(xs) {match xs {[_, ...r] -> 1 + size(r); [] -> 0}}
(apply(first, texts(2)), letters(String.charList, text(1)))`;
    const forge = (change: (program: ConcreteProgram) => void) => {
        const typed = checkSource(source);
        const roots = [{ unit: typed.units.at(-1)!.id, arguments: [] }];
        const program = structuredClone(compileConcreteProgram(typed, cTestTarget(), roots));
        change(program);
        return () => verifyConcreteProgram(program);
    };
    const lending = (program: ConcreteProgram) =>
        program.abis.find((a) => a.borrowed?.length && program.code.some((c) => c.abi === a.id))!;
    /** The contract of `abi`, but lending `borrowed`, which `program` may have already. */
    const other = (program: ConcreteProgram, abi: ConcreteABI, borrowed?: number[]) => {
        const key = abiKey(
            targetKey(program.target),
            abi.arguments,
            abi.result,
            abi.error,
            borrowed,
        );
        const id = concreteName('abi', key);
        const found = program.abis.find((a) => a.id === id);
        if (found) return found;
        const { borrowed: _, ...rest } = abi;
        const made = { ...rest, id, key, ...(borrowed ? { borrowed } : {}) };
        program.abis.push(made);
        return made;
    };
    const adapter = (program: ConcreteProgram) => {
        const found = program.wrappers.find((w) => w.kind === 'adapt-borrows');
        if (found?.kind !== 'adapt-borrows') throw Error('No adapter');
        return found;
    };

    it('accepts the program that the others change', () => {
        expect(forge(() => {})).not.toThrow();
    });
    it('rejects a function that owns what its callers lend', () => {
        const run = forge((program) => {
            const abi = lending(program);
            const code = program.code.find((c) => c.abi === abi.id)!;
            code.abi = other(program, abi).id;
        });
        expect(run).toThrow('Concrete function ABI/storage contract mismatch');
    });
    it('rejects a call that gives what a function borrows', () => {
        const run = forge((program) => {
            const abi = lending(program);
            const wrapper = program.wrappers.find((w) => 'abi' in w && w.abi === abi.id)!;
            (wrapper as { abi: string }).abi = other(program, abi).id;
        });
        expect(run).toThrow('Invalid concrete wrapper contract');
    });
    it('rejects a contract that is not the one its name says', () => {
        expect(forge((program) => delete lending(program).borrowed)).toThrow(
            'Noncanonical call ABI',
        );
    });
    it('rejects an adapter that adds no reference for what a native function keeps', () => {
        expect(forge((program) => (adapter(program).shared = []))).toThrow(
            'A borrow adapter shares or drops the wrong arguments',
        );
    });
    it('rejects an adapter that drops what it was lent', () => {
        expect(forge((program) => (adapter(program).dropped = [0]))).toThrow(
            'A borrow adapter shares or drops the wrong arguments',
        );
    });
    it('rejects a native function used without its adapter', () => {
        const run = forge((program) => {
            const { source } = adapter(program);
            const native = program.wrappers.find((w) => w.id === source)!;
            Object.assign(adapter(program), {
                ...native,
                id: adapter(program).id,
                key: adapter(program).key,
                abi: adapter(program).abi,
            });
        });
        expect(run).toThrow('A caller and what it calls disagree about a borrowed argument');
    });
    it('rejects a program whose arguments were never lent', () => {
        const run = forge((program) => {
            delete program.semantic.program.borrowsShared;
        });
        expect(run).toThrow('A borrowed value is used where it may be kept');
    });
});
