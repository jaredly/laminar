import { describe, expect, it } from 'bun:test';
import { analyzeProgram, checkTests } from './backend/checked-source.ts';
import { summarize } from '../src/frontend.ts';
import { CompileError } from '../src/core/errors.ts';
import { analyzeText } from './unit-items.ts';
import { SourceRegistry } from '../src/sources.ts';
import { printScheme } from '../src/frontend/types.ts';
import { isElaboration, type Elaboration } from '../src/frontend/elaborated.ts';
import { verifyElaboration } from '../src/frontend/verify-elaboration.ts';
import type { EncodedItem } from '../src/cache/item-codec.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';
import { MemoryModuleHost } from '../src/module-graph.ts';

// Phase 6 of docs/plans/for-loops-plan.md. for-loops.test.ts runs loops.
const tree = `type Tree = [Tip, Node(Tree, Int, Tree)]
impl Tree {
    fn walkShared(t: Tree, mut ~env, ~view, visit) {
        match t {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walkShared(left, ~env, ~view, visit)
                visit(value, ~env, ~view)
                walkShared(right, ~env, ~view, visit)
            }
        }
    }
    fn walk(~t: ~Tree, mut ~env, ~view, visit) {
        match ~t {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walk(~left, ~env, ~view, visit)
                visit(~value, ~env, ~view)
                walk(~right, ~env, ~view, visit)
            }
        }
    }
    fn walkMut(mut ~t: mut ~Tree, mut ~env, ~view, visit) {
        match ~t {
            Tree.Tip -> ()
            Tree.Node(left, value, right) -> {
                walkMut(~left, ~env, ~view, visit)
                visit(~value, ~env, ~view)
                walkMut(~right, ~env, ~view, visit)
            }
        }
    }
}
`;
const tickets = `type linear Ticket = Int
impl Ticket { fn redeem(mut Ticket.(n)) n }
type linear Tickets(a) = [End, More(a, Tickets(a))]
impl Tickets {
    fn walkOwned(mut t: Tickets(a), mut ~env, ~view, visit) {
        match t {
            mut Tickets.End -> ()
            mut Tickets.More(first, rest) -> {
                visit(first, ~env, ~view)
                walkOwned(rest, ~env, ~view, visit)
            }
        }
    }
}
`;
const total = `fn total(c) {
    let mut sum = 0
    for x in c { sum = dup(~sum) + x }
    sum
}
`;

const analyze = (source: string) =>
    analyzeText(
        { id: '/loops.lm', path: '/loops.lm', text: source },
        { sources: new SourceRegistry(), typeErrors: 'strict' },
    );
const errors = (source: string) => {
    try {
        analyze(source);
    } catch (e) {
        if (e instanceof CompileError)
            return e.diagnostics.map((d) => ({
                code: d.code,
                message: d.message,
                at: source.slice(d.primary!.span.start, d.primary!.span.end),
                related: d.related.map((r) => r.label),
            }));
        throw e;
    }
    return [];
};
const refuses = (source: string, code: string, ...says: string[]) => {
    const found = errors(source);
    expect([source, found.map((e) => e.code)]).toEqual([source, [code]]);
    for (const text of says) expect(found[0]!.message).toContain(text);
    return found[0]!;
};
/** The type of each definition, as it is printed. */
const types = (source: string) => {
    const { values } = analyze(source).interface;
    return Object.fromEntries([...values].map(([name, v]) => [name, printScheme(v.scheme)]));
};
const elaborated = (source: string, name: string): Elaboration => {
    const program = analyzeProgram(
        { id: 'loops.lm', path: 'loops.lm', text: source },
        { typeErrors: 'strict' },
    );
    const found = program.elaborations.find(
        (e) => isElaboration(e) && e.source.type === 'fn' && e.source.name?.endsWith(name),
    );
    verifyElaboration(found as Elaboration);
    return found as Elaboration;
};

describe('the state a pass leaves', () => {
    it('is the state it found', () => {
        const moved = refuses(
            `fn f(mut outer: String) { for i in 0..2 { outer } }`,
            'loop-state',
            '`outer`',
            'empty at the end',
        );
        expect(moved.related).toEqual(['it is moved here']);
        const retyped = refuses(
            `fn f() { let mut state = 1
 for i in 0..2 { state := "text" } }`,
            'loop-state',
            '`state`',
            'it starts as `Int` and ends as `String`',
        );
        expect(retyped.related).toEqual(['it is written here']);
        const filled = refuses(
            `fn f(mut s: String) { let mut held = s
 for i in 0..2 { s = "again" }
 held }`,
            'loop-state',
            'it starts empty, and is full at the end',
        );
        expect(filled.related).toEqual(['it is filled here']);
        // A function that a name is bound to is called once.
        refuses(
            `fn f(mut s: String) { fn eat() s
 for i in 0..2 { eat() } }`,
            'loop-state',
            '`eat`',
            'used up by a call',
        );
    });
    it('may differ within the pass, and lets a body that always throws be', () => {
        const checked = types(`fn swap(mut ~r: mut ~{name: String, n: Int}) {
    for i in 0..3 {
        let old = r.name
        r.n = i + 0
        r.name = "\${old}!"
    }
}
fn stops(mut s: String) { for i in 0..3 { throw Stop(s) } }
fn own(n: Int) {
    let mut s = "a"
    let mut kept = s
    for i in 0..n { s = "b"
 kept = s }
    kept
}
`);
        expect(checked).toEqual({
            swap: '(mut ~{n: Int, name: String}) ={![]}> mut ()',
            stops: '(mut String) ={[Stop(String)], ![]}> mut ()',
            own: '(Int) ={![]}> mut String',
        });
    });
    it('holds what is lent to a walker as it was wherever the body throws', () => {
        const step = `fn step(mut a, x) { if x > 3 { throw Big } else { a } }\n`;
        const loop = (source: string) => `fn f(t: Tree, n: Int) { let mut acc = ""
 for x in ${source} { acc = step(acc, x) }
 acc }\n${step}`;
        refuses(tree + loop('t'), 'unrestored-lens-on-throw', '`acc` is empty where `step`');
        // Nothing is lent where the loop is written over a built-in type.
        expect(types(tree + loop('0..n')).f).toContain('[Big]');
        // A `try` in the body has caught it before the walker is reached.
        expect(
            errors(`${tree}${step}fn f(t: Tree) { let mut acc = ""
 for x in t { acc = try { step(acc, x) } catch { Big -> "big" } }
 acc }`),
        ).toEqual([]);
    });
});

describe('numbers from outside', () => {
    it('are copied by each read, so a pass leaves them as they were', () => {
        const checked = types(`${tree}fn bound(mut n: Int) { let mut t = 0
 for i in 0..n { t = t + i + n }
 t + n }
fn field(mut p: {x: Int, name: String}) { let mut s = 0
 for i in 0..p.x { s = s + p.x }
 (s, p) }
fn lent(~by: ~Int, t: Tree) { let mut s = 0
 for x in t { s = s + by + x }
 s }
fn elements(mut ~v: mut ~Vector(Int)) { for mut ~x in ~v { x = x + x } }
`);
        expect(checked).toMatchObject({
            bound: '(mut Int) ={![]}> mut Int',
            field: '(mut {name: String, x: Int}) ={![]}> mut (Int, {name: String, x: Int})',
            lent: '(~Int, Tree) ={![]}> mut Int',
            elements: '(mut ~Vector(Int)) ={![]}> mut ()',
        });
        // A nominal wrapper of a number still moves.
        refuses(`type Id = Int\nfn f(mut n: Id) { for i in 0..2 { n } }`, 'loop-state', '`n`');
    });
    it('are copied where the type is only known after the loop', () => {
        const read = (body: string, after: string) =>
            `fn f(mut n) { for i in 0..2 { ${body} }\n ${after} }`;
        for (const body of ['let a = n\n ()', 'if i > 0 { let a = n\n () } else { () }']) {
            expect(types(read(body, 'n + 1')).f).toBe('(mut Int) ={![]}> mut Int');
            const moved = refuses(read(body, '()'), 'loop-state', '`n`', 'empty at the end');
            expect(moved.related).toEqual(['it is moved here']);
            refuses(read(body, 'String.byteCount(n)'), 'loop-state', '`n`');
        }
    });
    it('are copied before a loop that writes them, or else the place starts empty', () => {
        const written = (after: string) => `fn f(mut n, c) { let a = n
 for x in c { n = x }
 ${after} }`;
        expect(types(written('a + n')).f).toContain('Numeric(a)');
        refuses(written('()'), 'loop-state', 'it starts empty, and is full at the end');
        // Each pass leaves this one as it found it, whichever it is.
        const both = (source: string, after: string) => `fn f(mut n, m, c) { let a = n
 for x in ${source} { n = dup(m)
  let b = n
  () }
 ${after} }`;
        expect(errors(both('0..2', '()'))).toEqual([]);
        expect(errors(both('c', 'n + 1'))).toEqual([]);
        // A walker has to be told whether there is a value in it.
        refuses(both('c', '()'), 'loop-state', 'Write out its type');
    });
    it('are in a carried place wherever the body throws', () => {
        const source = (after: string) => `${tree}fn step(x) { if x > 2 { throw Big } else { x } }
fn f(t: Tree, mut n, m) {
    for x in t { let a = n
      step(x)
      n = dup(m) }
    ${after}
}`;
        expect(types(source('n + 1')).f).toBe('(Tree, mut Int, Int) ={[Big], ![]}> mut Int');
        refuses(source('n'), 'unrestored-lens-on-throw', '`n` is empty where `step`');
    });
    it('are what the source of a loop is not, so reading one of those moves it', () => {
        refuses('fn f(mut c) { for i in 0..2 { for x in c { () } } }', 'loop-state', '`c`');
        refuses('fn f(mut c) { for x in c { () }\n for x in c { () } }', 'use-after-move');
        refuses('fn f(mut c) { let a = c\n for ~x in ~c { () } }', 'unrestored-lens');
        refuses('fn f(c) { for mut x in c { () } }', 'shared-into-mut');
    });
    it('come back from a `:=` whose value a body drops', () => {
        const old = (use: string) => `fn f(mut n, m) { for i in 0..2 { let a = n\n ${use} } }`;
        expect(errors(old('n := dup(m)'))).toEqual([]);
        refuses(old('let o = (n := dup(m))\n ()'), 'generic-old-value');
    });
    it('are listed with what the loop carries', () => {
        const e = elaborated(
            `${tree}fn f(t: Tree, mut n: Int, ~by: ~Int, k: Int) {
 for x in t { n + by + k + x } }`,
            'f',
        );
        const place = (name: string) =>
            expect.objectContaining({ place: e.bindings.find((b) => b.name === name)!.place });
        expect(e.loops![0]).toMatchObject({
            env: [place('n')],
            view: [place('by')],
            captured: [place('k')],
            local: [],
        });
    });
});

describe('sources', () => {
    it('are borrowed for the whole of a loop over a lens', () => {
        const named = refuses(
            `fn f(mut ~v: mut ~Vector(Int)) { for ~x in ~v { dup(~v) } }`,
            'use-while-borrowed',
        );
        expect(named.related).toEqual(['it is borrowed here']);
        refuses(
            `${tree}fn f(mut ~t: mut ~Tree) { for mut ~x in ~t { t = Tree.Tip } }`,
            'use-while-borrowed',
        );
        // Nothing writes a shared value, so a lens of it locks nothing.
        expect(
            errors(`fn f(v: Vector(Int)) { for ~x in ~v { Vector.size(~v) + dup(~x) } }`),
        ).toEqual([]);
        // The parts beside what is lent are still there.
        expect(
            errors(`${tree}fn f(mut ~r: mut ~{t: Tree, n: Int}) {
 for mut ~x in ~r.t { x = dup(~r.n)
 r.n = 1 } }`),
        ).toEqual([]);
    });
    it('are held to what the header says of them', () => {
        refuses(`${tree}fn f(t: Tree) { for mut ~x in ~t { x = 1 } }`, 'plain-lens');
        refuses(
            `${tree}fn f(~t: ~Tree) { for mut ~x in ~t { x = 1 } }`,
            'lens-access-mismatch',
            'write `for ~x`',
        );
        const xs = (mode: string, body: string) => `fn f(${mode}xs: List(Int)) { ${body} }`;
        refuses(xs('', 'for mut x in xs { () }'), 'shared-into-mut', 'dup(x)');
        refuses(xs('mut ', 'for x in xs { () }\n xs'), 'use-after-move');
        refuses(xs('mut ', 'for mut x in xs { () }\n xs'), 'use-after-move');
        expect(errors(xs('mut ', 'for x in dup(~xs) { () }\n xs'))).toEqual([]);
        refuses(
            `${tickets}fn f(mut ts: List(Ticket)) { for t in ts { () } }`,
            'linear-plain',
            'write `for mut x`',
        );
    });
    it('need a walker of the right name', () => {
        refuses(
            `type P = {x: Int}\nfn f(p: P) { for x in p { () } }`,
            'unsatisfied-method',
            '`P` has no member `walkShared`',
            'for x in ...',
        );
        refuses(`fn f(s: String) { for x in s { () } }`, 'unsatisfied-method', 'String');
        refuses(`fn f(r: (Int, Int)) { for x in r { () } }`, 'unsatisfied-method');
        refuses(
            `fn f(mut r: Range) { for ~x in ~r { () } }`,
            'unsatisfied-method',
            'A `Range` stores no elements',
        );
        refuses(
            `type Fixed = Int
impl Fixed { fn walkShared(Fixed.(n), mut ~env: mut ~Int, ~view, visit) { visit(n, ~env, ~view) } }
fn f(x: Fixed) { let mut s = ""
 for n in x { s = "\${n}" }
 s }`,
            'unsatisfied-method',
            '`Fixed.walkShared` cannot carry what the body of this loop may change',
        );
    });
});

describe('elements', () => {
    it('are read or written as the header says', () => {
        refuses(
            `fn f(mut ~v: mut ~Vector(Int)) { for ~x in ~v { x = 1 } }`,
            'readonly-lens-write',
            'declare `x` `mut ~`',
        );
        refuses(
            `fn f(mut ~v: mut ~List((Int, Int))) { for ~(k, w) in ~v { k = dup(~w) } }`,
            'readonly-lens-write',
        );
        refuses(
            `type E = [A(Int)]\nfn f(mut ~v: mut ~List(E)) { for ~E.A(x) in ~v { x = 1 } }`,
            'readonly-lens-write',
            '`x` is a read-only lens',
        );
        refuses(`fn f(mut ~v: mut ~List(String)) { for mut ~x in ~v { x } }`, 'unrestored-lens');
        expect(
            errors(`type E = [A(Int)]
fn f(mut ~v: mut ~List(E)) { for mut ~E.A(x) in ~v { x = 1 } }
fn g(mut ~v: mut ~List({k: Int, w: Int})) { for mut ~{k, w} in ~v { k = dup(~w) } }
fn h(v: List((Int, String))) { let mut out = ""
 for (n, s) in v { out = "\${n}\${s}" }
 out }`),
        ).toEqual([]);
    });
    it('are matched by a pattern that takes all of them', () => {
        refuses(
            `fn f(l: List(Option(Int))) { for Some(x) in l { () } }`,
            'non-exhaustive-match',
            'None',
        );
        refuses(
            `fn f(~l: ~List(Option(Int))) { for ~Some(x) in ~l { () } }`,
            'non-exhaustive-match',
            'None',
        );
    });
    it('do not outlive their pass', () => {
        refuses(
            `fn f(mut ~v: mut ~Vector(Int)) { for ~x in ~v { fn later() dup(~x)
 () } }`,
            'borrowed-capture',
        );
        const over = (body: string) =>
            `${tickets}fn f(mut ts: Tickets(Ticket)) { for mut t in ts { ${body} } }`;
        refuses(over('()'), 'linear-unconsumed');
        refuses(over('t'), 'linear-unconsumed', 'The value of the body of a loop');
        refuses(
            `${tickets}fn f() { for i in 0..2 { let mut t = Ticket.(i + 0)\n () } }`,
            'linear-unconsumed',
        );
        refuses(over('Ticket.redeem(t)\n throw Bad'), 'throws-mismatch', 'requires a function');
        refuses(
            `${tickets}fn f(mut ts: List(Ticket)) { for mut t in ts { Ticket.redeem(t)\n throw Bad } }`,
            'linear-live-at-throw',
        );
        expect(errors(over('Ticket.redeem(t)'))).toEqual([]);
    });
    it('cannot leave a task that nothing waits for', () => {
        const results = checkTests(`fn ping() { 1 }
rejects "unused-task" {
    fn leaves() {
        for i in 0..2 {
            let task = ~async ping()
            ()
        }
    }
}`);
        expect(results.map((r) => ('program' in r ? r : (r.failure ?? 'ok')))).toEqual(['ok']);
    });
});

describe('what a loop throws, needs and performs', () => {
    it('is what its body and its walker do', () => {
        const checked = types(`${tree}type Bag = {items: Vector(Int)}
impl Bag { fn walkShared(b: Bag, mut ~env, ~view, visit) { visit(dup(~b.items[0]), ~env, ~view) } }
fn quiet(v: Vector(Int)) { for ~x in ~v { dup(~x) } }
fn body(t: Tree) { for x in t { if x > 1 { throw Stop(x) } else { () } } }
fn caught(t: Tree) { try { body(t)\n 0 } catch { Stop(n) -> n } }
fn both(b: Bag) { for x in b { if x > 1 { throw Stop(x) } else { () } } }
fn needy(t: Tree) { let mut n = 0
 for x in t { n = #get() + x }
 n }
fn slices(mut ~v: mut ~Vector(Int)) { for mut ~x in ~Vector.slice(0, 1, ~v) { x = 0 } }
`);
        expect(checked.quiet).toBe('(Vector(Int)) ={![]}> mut ()');
        expect(checked.body).toBe('(Tree) ={[Stop(Int)], ![]}> mut ()');
        // A shared scalar that is read is a copy, so `n` is owned as `0` is.
        expect(checked.caught).toBe('(Tree) ={![]}> mut Int');
        expect(checked.both).toContain('[IndexOutOfBounds({index: Int, length: Int}), Stop(Int)]');
        expect(checked.needy).toContain('get: ()');
        expect(checked.slices).toContain('[InvalidSlice(');
    });
    it('is traced to where the body does it', () => {
        const source = `${tree}fn f(t: Tree) { for x in t { if x > 1 { throw Stop(x) } else { () } } }\n`;
        const checked = analyzeProgram(
            { id: 'loops.lm', path: 'loops.lm', text: source },
            { typeErrors: 'strict' },
        );
        const { items } = summarize(checked, source);
        const [stop] = items.find((item) => item.name === 'f')!.throws!;
        expect(stop!.name).toBe('Stop');
        const uncaught = refuses(`for i in 0..2 { throw Stop(i) }`, 'uncaught-error');
        expect(uncaught.at).toBe('throw');
    });
});

const clause = (c: string, x: string, arrow: string, bound = 'c') =>
    `${c}.walkShared : (${c}, mut ~${bound}, ~d, (${x}, mut ~${bound}, ~d) ${arrow} mut ()) ${arrow} mut ()`;

describe('a function with no signature', () => {
    it('is given the clause that its loop needs', () => {
        const checked = types(`${tree}type One = Int
impl One { fn walkShared(One.(n), mut ~env, ~view, visit) { visit(n, ~env, ~view) } }
${total}fn uses(t: Tree, o: One) { total(t) + total(o) }
fn twice(c) { total(c) + total(c) }
fn deep(t: Tree) twice(t)
fn grid(rows) { let mut n = 0
 for row in rows { for x in row { n = dup(~n) + x } }
 n }
fn grow(mut ~c, by) { for mut ~x in ~c { x = dup(~x) + by } }
`);
        const e = '={b, !e}>';
        expect(checked.total).toBe(
            `(a) ${e} mut Int where [${clause('a', 'Int', e)}], Copyable(a)`,
        );
        expect(checked.uses).toBe('(Tree, One) ={![]}> mut Int');
        expect(checked.twice).toBe(checked.total!);
        expect(checked.deep).toBe('(Tree) ={![]}> mut Int');
        expect(checked.grid).toContain('.walkShared : (e, mut ~f, ~g, (Int, mut ~f, ~g)');
        expect(checked.grow).toContain('a.walkMut : (mut ~a, mut ~d, ~e, (mut ~b, mut ~d, ~e)');
    });
    it('may be one of several that call each other', () => {
        const checked = types(`${tree}fn first(c, n: Int) {
    let mut s = 0
    for x in c { s = dup(~s) + x }
    if n > 0 { second(c, n - 1) + s } else { s }
}
fn second(c, n: Int) { first(c, n) }
fn third(t: Tree) { first(t, 3) + second(t, 1) }
fn alone(c, n: Int) { for x in c { x + n }
 if n > 0 { alone(c, n - 1) } else { () } }
fn fourth(t: Tree) { alone(t, 3) }
`);
        for (const name of ['first', 'second', 'alone'])
            expect(checked[name]).toContain('[a.walkShared : (a, mut ~c, ~d, (Int');
        expect(checked.third).toBe('(Tree) ={![]}> mut Int');
        expect(checked.fourth).toBe('(Tree) ={![]}> mut ()');
        const evidence = elaborated(
            `${tree}${total}fn again(c, n: Int) { total(c)
 if n > 0 { again(c, n - 1) } else { () } }`,
            'again',
        ).instantiations.flatMap((i) => (i.evidence ? [i.evidence.map((v) => v.constraint)] : []));
        expect(evidence).toEqual([[0], [0]]);
    });
    it('is refused with what it is used on, as a written clause is', () => {
        refuses(`${total}type P = {x: Int}\nfn f(p: P) total(p)`, 'unsatisfied-method', 'P');
        refuses(
            'fn count(~c) { for ~x in ~c { () } }\nfn f(r: Range) count(~r)',
            'unsatisfied-method',
            'A `Range` stores no elements',
        );
        refuses(
            `${total}type Bag = {items: Vector(Int)}
impl Bag { fn walkShared(b: Bag, mut ~env, ~view, visit) { visit(dup(~b.items[0]), ~env, ~view) } }
fn f(b: Bag) total(b)`,
            'unsatisfied-method',
            'throws IndexOutOfBounds besides',
        );
    });
    it('takes a built-in source, but not one of linear elements', () => {
        // The members of built-in types come with a whole program.
        const program = (text: string) =>
            analyzeProgram({ id: 'loops.lm', path: 'loops.lm', text }, { typeErrors: 'strict' });
        expect(() =>
            program(
                `${total}fn f(v: Vector(Int), l: List(Int)) { total(v) + total(l) + total(0..3) }`,
            ),
        ).not.toThrow();
        // The one walker of every vector may be given a body that throws, which would lose these.
        expect(() =>
            program(`type linear Ticket = Int
fn all(mut c) { for mut t in c { match t { mut Ticket.(n) -> n } } }
fn f(mut v: Vector(Ticket)) all(v)`),
        ).toThrow('cannot be linear');
    });
    it('is given it across modules, and checked again when a walker changes', () => {
        const loops = `type Loops = []
impl Loops {
    ${total}
    fn next(c) { total(c) + 1 }
}
`;
        // `One` comes after its use, which nothing in this file says needs its walker.
        const main = `import Loops
import Tree
type One = Int
fn uses(o: One, t: Tree) { Loops.next(o) + local(t) }
fn local(c) Loops.next(c)
impl One { fn walkShared(One.(n), mut ~env, ~view, visit) { visit(n, ~env, ~view) } }
`;
        const session = sessionOf(new ItemCache());
        const found = (treeModule: string) => {
            const files = { '/app/Loops.lm': loops, '/app/Tree.lm': treeModule };
            try {
                analyzeProgram(
                    { id: '/app/main.lm', path: '/app/main.lm', text: main },
                    { typeErrors: 'strict', session, host: new MemoryModuleHost(files) },
                );
            } catch (e) {
                return (e as CompileError).diagnostics.map((d) => [d.code, d.primary?.sourceId]);
            }
            return [];
        };
        expect(found(tree)).toEqual([]);
        expect(found(tree.replaceAll('walkShared', 'go'))).toEqual([
            ['unsatisfied-method', '/app/main.lm'],
        ]);
        expect(found(tree)).toEqual([]);
    });
    it('cannot loop over a type that nothing determines', () => {
        refuses(`fn f() { fn g(c) { for x in c { () } }\n 1 }`, 'ambiguous-constraint');
    });
    it('shares one type with a walker that calls back to it', () => {
        const one = (more: string) => `fn count(c) { let mut n = 0
 for x in c { n = dup(~n) + x }
 ${more}
 n }
type One = Int
impl One { fn walkShared(One.(n), mut ~env, ~view, visit) {
 if n > 0 { visit(count(One.(n - 1)), ~env, ~view) } else { () } } }
`;
        expect(errors(one('()'))).toEqual([]);
        const found = errors(one('let mut s = ""\n for x in c { s = "${x}" }'));
        expect(new Set(found.map((e) => e.code))).toEqual(new Set(['unsatisfied-method']));
        expect(found[0]!.message).toContain('it has only one type here');
    });
});

describe('a function with a signature', () => {
    const written = (message: string) => /Add where (\[.*\]) to the signature/.exec(message)![1]!;
    it('is told the clause it lacks, which then does', () => {
        for (const [signature, args, body, arrow] of [
            ['(c) => mut Int', 'c', '', '=>'],
            ['(c) ={e}> mut Int', 'c', '', '={e}>'],
            ['(c, () ={e, !f}> ()) ={e, !f}> mut Int', 'c, each', 'each()', '={e, !f}>'],
            ['(c) => mut Int', 'c', '#get() + 1', '={get: () => mut Int}>'],
            ['(c) ={[Stop]}> mut Int', 'c', 'if x > 1 { throw Stop } else { () }', '={[Stop]}>'],
        ] as const) {
            const source = (where: string) => `total :: ${signature}${where}
fn total(${args}) {
    let mut sum = 0
    for x in c { ${body}
 sum = dup(~sum) + x }
    sum
}`;
            const { message, at } = refuses(source(''), 'missing-constraint', 'of total');
            expect(at).toBe('c');
            const [, found] = [message, written(message)];
            expect(found).toBe(
                `[c.walkShared : (c, mut ~env, ~view, (Int, mut ~env, ~view) ${arrow} mut ()) ${arrow} mut ()]`,
            );
            expect([found, errors(source(` where ${found}`))]).toEqual([found, []]);
        }
    });
    it('is told it for what it calls too', () => {
        refuses(
            `${total}f :: (d) => mut Int\nfn f(d) total(d)`,
            'missing-constraint',
            'Add where [d.walkShared : (d, mut ~env, ~view, (Int, mut ~env, ~view) => mut ()) => mut ()]',
        );
    });
});

describe('what the checker leaves for lowering', () => {
    it('says what each loop carries', () => {
        const e = elaborated(
            `${tree}fn f(mut ~r: mut ~{t: Tree, n: Int, s: String}, ~by, plain: Int) {
    let mut seen = ""
    for mut ~x in ~r.t {
        x = dup(~x) + dup(~r.n) + dup(~by) + plain
        seen = "\${dup(~seen)}."
        r.n = plain + 0
    }
    for i in 0..3 { let mut held = i + 0
 held = 1 }
    seen
}`,
            'f',
        );
        const [walked, counted] = e.loops!;
        const place = (name: string) => e.bindings.find((b) => b.name === name)!.place;
        const con = (name: string) => ({ tag: 'con' as const, name, args: [] });
        expect(walked!).toMatchObject({
            mode: 'write',
            element: con('Int'),
            env: [
                { place: place('r'), path: ['n'], type: con('Int') },
                { place: place('seen'), path: [], type: con('String') },
            ],
            view: [{ place: place('by'), path: [], type: con('Int') }],
            captured: [{ place: place('plain'), path: [], type: con('Int') }],
            local: [],
        });
        expect(walked!.builtIn).toBeUndefined();
        // The walker is chosen, at the types of what it carries.
        expect(walked!.evidence!.definition).toContain('walkMut');
        expect(walked!.evidence!.arguments.map((a) => a.type)).toContainEqual({
            tag: 'tuple',
            items: [con('Int'), con('String')],
        });
        expect(counted!).toMatchObject({ mode: 'shared', builtIn: 'Range', env: [], view: [] });
        expect(counted!.evidence).toBeUndefined();
    });
    it('passes on the clause that a generic loop uses', () => {
        const e = elaborated(tree + total, 'total');
        expect(e.loops![0]!.evidence).toMatchObject({ definition: '$constraint', constraint: 0 });
        expect(e.loops![0]!.evidence!.arguments).toHaveLength(2);
    });
    it('is read back from a cache', () => {
        const stored = new Map<string, EncodedItem>();
        const text = `${tree}${total}fn f(t: Tree) total(t)\n`;
        const run = () => {
            const cache = new ItemCache({
                backing: {
                    get: (key) => stored.get(key),
                    set: (key, item) => stored.set(key, item),
                },
            });
            const { elaborations } = analyzeProgram(
                { id: 'loops.lm', path: 'loops.lm', text },
                { typeErrors: 'strict', session: sessionOf(cache) },
            );
            return { elaborations, hits: cache.stats.hits };
        };
        const first = run(),
            second = run();
        expect(second.hits).toBeGreaterThan(first.hits);
        expect(second.elaborations).toEqual(first.elaborations);
    });
});
