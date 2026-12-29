import { describe, expect, it } from 'bun:test';
import { CompileError, checkSource } from './backend/checked-source.ts';
import { expectRun, selectedBackends } from './backend/backends.ts';
import { analyzeText } from './unit-items.ts';
import { SourceRegistry } from '../src/sources.ts';
import { printScheme } from '../src/frontend/types.ts';
import { interfaceFingerprint } from '../src/runtime/fingerprint.ts';
import { importScheme } from '../src/core/ir-scheme.ts';
import type { EncodedItem } from '../src/cache/item-codec.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { defaultSourceId } from '../src/frontend/identity.ts';
import { lowerCheckedUnits } from '../src/module-check.ts';
import { resolveMethodEvidence } from '../src/specialize/method-evidence.ts';
import {
    mapSemantic,
    nestedBlocks,
    typeKey,
    type Instance,
    type IRBlock,
    type IRUnit,
    type TypedProgram,
} from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { analyzeProgram } from './module-check.ts';
import { rootDefinition } from './root-identity.ts';

// Phase 5 of docs/plans/for-loops-plan.md: a clause for a walker leaves `env` and `view` to each use.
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
const shared = (receiver: string, item: string) =>
    `${receiver}.walkShared : (${receiver}, mut ~env, ~view, (${item}, mut ~env, ~view) => mut ()) => mut ()`;
/** Two loops over `c`: one carries an `Int` and nothing to read, the other a `String` and one. */
const twice = `twice :: (c) => (Int, String) where [${shared('c', 'Int')}]
fn twice(c) {
    let mut sum = 0
    let nothing = ()
    c.walkShared(~sum, ~nothing, fn (x, mut ~sum, ~nothing) { sum = dup(~sum) + x })
    let mut text = ""
    let mark = ";"
    c.walkShared(~text, ~mark, fn (x, mut ~text, ~mark) { text = "\${dup(~text)}\${x}\${dup(~mark)}" })
    (sum, text)
}
`;
const nodes = 'Tree.Node(Tree.Node(Tree.Tip, 1, Tree.Tip), 2, Tree.Node(Tree.Tip, 3, Tree.Tip))';
const forward = `forward :: (b) => (Int, String) where [${shared('b', 'Int')}]
fn forward(x) twice(x)
`;
// Its walker needs the walker of what it holds, so the evidence for one holds evidence for another.
const wrapper = `type Pair(a) = {first: a, second: a}
impl Pair {
    walkShared :: (Pair(a), mut ~env, ~view, (Int, mut ~env, ~view) => mut ()) => mut () where [
        a.walkShared : (a, mut ~inner, ~seen, (Int, mut ~inner, ~seen) => mut ()) => mut ()
    ]
    fn walkShared(p, mut ~env, ~view, visit) {
        p.first.walkShared(~env, ~view, visit)
        p.second.walkShared(~env, ~view, visit)
    }
}
`;
const change = `change :: (mut ~c) => mut Int where [
    c.walkMut : (mut ~c, mut ~env, ~view, (mut ~Int, mut ~env, ~view) => mut ()) => mut ()
]
fn change(mut ~c) {
    let mut seen = ""
    let by = 10
    c.walkMut(~seen, ~by, fn (mut ~x, mut ~seen, ~by) {
        x = dup(~x) + dup(~by)
        seen = "\${dup(~seen)}."
    })
    let mut sum = 0
    c.walkMut(~sum, ~seen, fn (mut ~x, mut ~sum, ~seen) { sum = dup(~sum) + dup(~x) })
    sum
}
`;

const analyze = (source: string) =>
    analyzeText(
        { id: '/walker.lm', path: '/walker.lm', text: source },
        { sources: new SourceRegistry(), typeErrors: 'strict' },
    );
const errors = (source: string) => {
    try {
        analyze(source);
    } catch (e) {
        if (e instanceof CompileError)
            return e.diagnostics.map((d) => ({ code: d.code, message: d.message }));
        throw e;
    }
    return [];
};
const succeeds = (source: string) => expect(errors(source)).toEqual([]);
const refuses = (source: string, code: string, ...says: string[]) => {
    const found = errors(source);
    expect(found.map((e) => e.code)).toEqual([code]);
    for (const text of says) expect(found[0]!.message).toContain(text);
};

describe('checking walker clauses', () => {
    it('lets two uses carry different things', () => {
        succeeds(`${tree}${twice}twice(${nodes})`);
        succeeds(`${tree}${change}{ let mut t = ${nodes}\n change(~t) }`);
    });
    it('is forwarded, and satisfied by a member with a clause of its own', () => {
        succeeds(`${tree}${twice}${forward}forward(${nodes})`);
        const t = 'Tree.Node(Tree.Tip, 1, Tree.Tip)';
        succeeds(
            `${tree}${twice}${forward}${wrapper}forward(Pair.{first: Pair.{first: ${t}, second: ${t}}, second: Pair.{first: ${t}, second: ${t}}})`,
        );
    });
    it('prints the variables as any others, and keeps them out of the signature’s own', () => {
        const scheme = analyze(twice).interface.values.get('twice')!.scheme;
        expect(scheme.quantified).toHaveLength(1);
        expect(scheme.constraints![0]!.each).toHaveLength(2);
        expect(printScheme(scheme)).toContain(
            '[a.walkShared : (a, mut ~b, ~c, (Int, mut ~b, ~c) ={![]}> mut ()) ={![]}> mut ()]',
        );
    });
    it('is another interface than a clause that leaves the variables to the caller', () => {
        const hash = (source: string) =>
            interfaceFingerprint(
                importScheme('f', analyze(source).interface.values.get('f')!.scheme),
            );
        const clause = (member: string, env: string) =>
            `f :: (c) => () where [c.${member} : (c, mut ~${env}, ~v) => ()]\nfn f(c) ()`;
        expect(hash(clause('walk', 'e'))).toBe(hash(clause('walk', 'x')));
        expect(hash(clause('walk', 'e'))).not.toBe(hash(clause('walk', 'v')));
        expect(hash(clause('walk', 'e'))).not.toBe(hash(clause('other', 'e')));
    });
    it('refuses a member that takes only one type for what a loop carries', () => {
        const fixed = `type One = Int
impl One {
    fn walkShared(One.(n), mut ~env: mut ~Int, ~view, visit) { visit(n, ~env, ~view) }
}
`;
        refuses(
            `${fixed}${twice}twice(One.(1))`,
            'unsatisfied-method',
            'Each use of the method picks',
            'must accept any type there',
        );
        // A clause that names the type asks for no more than that.
        succeeds(`${fixed}f :: (c) => mut Int where [
    c.walkShared : (c, mut ~Int, ~view, (Int, mut ~Int, ~view) => mut ()) => mut ()
]
fn f(c) { let mut sum = 0
 let nothing = ()
 c.walkShared(~sum, ~nothing, fn (x, mut ~sum, ~nothing) { sum = x + 0 })
 sum }
f(One.(1))`);
    });
    it('refuses a member that needs something of what a loop carries', () => {
        const needing = (body: string) => `type One = Int
impl One { fn walkShared(One.(n), mut ~env, ~view, visit) { ${body}
 visit(n, ~env, ~view) } }
${twice}twice(One.(1))`;
        succeeds(needing('()'));
        refuses(needing('let copy = dup(~view)'), 'unsatisfied-method', 'Droppable');
        refuses(needing('let same = dup(~env) == dup(~env)'), 'unsatisfied-method');
        refuses(needing('env = {...dup(~env), extra: 1}'), 'unsatisfied-method');
    });
    it('refuses a member whose two variables are one', () => {
        refuses(
            `type One = Int
impl One { fn walkShared(One.(n), mut ~env, ~view, visit) { env = dup(~view)
 visit(n, ~env, ~view) } }
${twice}twice(One.(1))`,
            'unsatisfied-method',
        );
    });
    it('says why a walker that calls back to its user does not fit', () => {
        const found = errors(
            `count :: (c) => mut Int where [${shared('c', 'Int')}]
fn count(c) { let mut n = 0
 let nothing = ()
 c.walkShared(~n, ~nothing, fn (x, mut ~n, ~nothing) { n = dup(~n) + 1 })
 n }
type One = Int
impl One { fn walkShared(One.(n), mut ~env, ~view, visit) {
 if n > 0 { visit(count(One.(n - 1)), ~env, ~view) } else { () } } }
count(One.(1))`,
        );
        expect(new Set(found.map((e) => e.code))).toEqual(new Set(['unsatisfied-method']));
        expect(found[0]!.message).toContain('it has only one type here');
    });
    it('does not let what a use picks out of the clause', () => {
        // The element cannot be what the loop carries.
        refuses(
            `type Odd = Int
impl Odd { fn walkShared(Odd.(n), mut ~env, ~view, visit) { visit(dup(~env), ~env, ~view) } }
f :: (c) => () where [c.walkShared : (c, mut ~env, ~view, (item, mut ~env, ~view) => mut ()) => mut ()]
fn f(c) ()
f(Odd.(1))`,
            'unsatisfied-method',
        );
        refuses(
            `f :: (c) => () where [
    c.walk : (c, mut ~env, ~view) => mut ()
    env.show : (env) => String
]
fn f(c) ()`,
            'invalid-where-clause',
        );
    });
    it('leaves a variable that the signature speaks of to the caller', () => {
        const one = (body: string) => `f :: (c, mut ~env) => () where [
    c.walkShared : (c, mut ~env, ~view, (Int, mut ~env, ~view) => mut ()) => mut ()
]
fn f(c, mut ~env) { let nothing = ()
 let other = 1
 ${body} }`;
        succeeds(
            one(`c.walkShared(~env, ~nothing, fn (x, mut ~env, ~nothing) ())
 c.walkShared(~env, ~other, fn (x, mut ~env, ~other) ())`),
        );
        refuses(
            one(`let mut mine = 1
 c.walkShared(~mine, ~nothing, fn (x, mut ~mine, ~nothing) ())`),
            'type-mismatch',
        );
    });
    it('says which method a body uses at a type that its clause does not give', () => {
        // Reported from the clause; it was taken for a parameter of the function, and crashed.
        refuses(
            `f :: (c) => () where [c.other : (c, mut ~env) => mut ()]
fn f(c) { let mut mine = 1
 c.other(~mine) }`,
            'type-mismatch',
            'the `where` clause gives `.other` the type',
            'parameter 2',
        );
    });
    it('needs the result of `visit` as an owned one', () => {
        const clause = `f :: (c) => () where [c.walkShared : (c, mut ~env, ~view, (Int, mut ~env, ~view) => VISIT) => WALK]
fn f(c) ()
f(${nodes})`;
        const on = (visit: string, walk: string) =>
            tree + clause.replace('VISIT', visit).replace('WALK', walk);
        succeeds(on('mut ()', 'mut ()'));
        refuses(on('()', 'mut ()'), 'unsatisfied-method');
    });
});

// Owned elements that cannot be dropped, through the walker that moves them.
const moving = `type linear Ticket = Int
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
spend :: (mut c, mut c) => (Int, String) where [
    c.walkOwned : (mut c, mut ~env, ~view, (mut Ticket, mut ~env, ~view) => mut ()) => mut ()
]
fn spend(mut a, mut b) {
    let mut sum = 0
    let mut text = ""
    let base = 5
    let nothing = ()
    a.walkOwned(~sum, ~base, fn (mut t, mut ~sum, ~base) {
        sum = dup(~sum) + Ticket.redeem(t) + dup(~base)
    })
    b.walkOwned(~text, ~nothing, fn (mut t, mut ~text, ~nothing) {
        text = "\${dup(~text)}\${Ticket.redeem(t)}"
    })
    (sum, text)
}
spend(
    Tickets.More(Ticket.(1), Tickets.More(Ticket.(2), Tickets.End)),
    Tickets.More(Ticket.(3), Tickets.More(Ticket.(4), Tickets.End)),
)`;
// The body of one use throws, and what a clause says of errors and effects is still the caller's.
const throwing = `${tree}total :: (c, (Int) ={e, !f}> ()) ={e, !f}> Int where [
    c.walkShared : (c, mut ~env, ~view, (Int, mut ~env, ~view) ={e, !f}> mut ()) ={e, !f}> mut ()
]
fn total(c, each) {
    let mut sum = 0
    let nothing = ()
    c.walkShared(~sum, ~nothing, fn (x, mut ~sum, ~nothing) {
        each(x)
        sum = dup(~sum) + x
    })
    let mut some = false
    c.walkShared(~some, ~sum, fn (x, mut ~some, ~sum) { some = dup(~sum) > x })
    if some { sum + 0 } else { 0 }
}
{
    let quiet = total(${nodes}, fn (x) ())
    let loud = try total(${nodes}, fn (x) { if x > 1 { throw Stop(x) } else { () } }) catch {
        Stop(n) -> 0 - n
    }
    (quiet, loud)
}`;

const results: [string, string, unknown][] = [
    ['moving loops', moving, [13, '34']],
    ['loops that throw', throwing, [6, -2]],
    ['two loops', `${tree}${twice}twice(${nodes})`, [6, '1;2;3;']],
    [
        'nested evidence, forwarded',
        `${tree}${twice}${forward}${wrapper}forward(Pair.{first: ${nodes}, second: ${nodes}})`,
        [12, '1;2;3;1;2;3;'],
    ],
    ['writing loops', `${tree}${change}{ let mut t = ${nodes}\n change(~t) }`, 36],
];
for (const backend of new Set(['reference', 'ts', 'wasm', ...selectedBackends()] as const))
    // The linear backend has no read-only lenses yet, and `view` is one.
    if (backend !== 'linear')
        it(`runs each use with what it carries on ${backend}`, async () => {
            for (const [, source, expected] of results)
                await expectRun(backend, source, { expected: expected as never });
        }, 120_000);

/** Every use of a global in a unit, and what it is given. */
const instances = (unit: IRUnit): Instance[] => {
    const found: Instance[] = [];
    const block = (b: IRBlock): void =>
        b.instructions.forEach((i) => {
            if (i.op === 'global') found.push(i.instance);
            nestedBlocks(i).forEach(block);
        });
    [unit.entry, ...unit.functions.map((f) => f.body)].forEach(block);
    return found;
};
const raw = (text: string): TypedProgram =>
    lowerCheckedUnits(
        analyzeProgram(
            { id: defaultSourceId, path: defaultSourceId, text },
            { typeErrors: 'strict' },
        ),
    );

describe('evidence that binds variables', () => {
    const source = `${tree}${twice}${forward}forward(${nodes})`;
    const uses = (p: TypedProgram, name: string) =>
        instances(p.units.find((u) => u.definition?.startsWith(rootDefinition(name)))!);

    it('is one member for each use, at the types it picks', () => {
        const found = (p: TypedProgram) =>
            uses(p, 'twice').filter(
                (i) =>
                    i.constraint !== undefined ||
                    i.definition === rootDefinition('Tree.walkShared'),
            );
        const before = found(raw(source));
        expect(before.map((i) => i.arguments.length)).toEqual([2, 2]);
        const resolved = resolveMethodEvidence(raw(source));
        const after = found(resolved);
        expect(after.map((i) => i.constraint)).toEqual([undefined, undefined]);
        expect(new Set(after.map((i) => typeKey(i.type))).size).toBe(2);
        // The loops pick for themselves, so there is one `twice` and one `forward`.
        for (const name of ['twice', 'forward'])
            expect(
                resolved.units.filter((u) => u.definition?.startsWith(`${rootDefinition(name)}~`)),
            ).toHaveLength(1);
        expect(JSON.stringify(resolved.units)).not.toContain('"each"');
    });
    it('is one instance for a function that calls itself', () => {
        const recursive = `again :: (c, Int) => Int where [${shared('c', 'Int')}]
fn again(c, n) {
    let mut sum = 0
    let nothing = ()
    c.walkShared(~sum, ~nothing, fn (x, mut ~sum, ~nothing) { sum = dup(~sum) + x })
    if n > 0 { again(c, n - 1) + sum } else { sum + 0 }
}
`;
        const p = checkSource(`${tree}${recursive}again(${nodes}, 2)`);
        expect(p.units.filter((u) => u.definition?.includes('again'))).toHaveLength(1);
        expect(executeTypedProgram(p)).toBe(18);
    });
    it('survives a cache that another process wrote', () => {
        const stored = new Map<string, EncodedItem>();
        const lowered = (text: string) => {
            const cache = new ItemCache({
                backing: {
                    get: (key) => stored.get(key),
                    set: (key, item) => stored.set(key, item),
                },
            });
            const session = sessionOf(cache);
            const program = lowerCheckedUnits(
                analyzeProgram(
                    { id: defaultSourceId, path: defaultSourceId, text },
                    { typeErrors: 'strict', session },
                ),
            );
            return { program, hits: cache.stats.hits };
        };
        lowered(source);
        // Its items are read back but for the one that changed, which uses the stored clauses.
        const edited = `${source}\n{ let again = twice(${nodes})\n again }`;
        const { program, hits } = lowered(edited);
        expect(hits).toBeGreaterThan(2);
        verifyTypedProgram(program);
        expect(executeTypedProgram(resolveMethodEvidence(program))).toEqual(
            executeTypedProgram(resolveMethodEvidence(raw(edited))),
        );
        expect(executeTypedProgram(resolveMethodEvidence(program))).toEqual([6, '1;2;3;']);
    });
    it('is verified', () => {
        const entry = (p: TypedProgram) =>
            instances(p.units.at(-1)!).find((i) => i.evidence?.length)!;
        const evidence = (p: TypedProgram) => entry(p).evidence![0]!;
        const forwarded = (p: TypedProgram) =>
            uses(p, 'forward').find((i) => i.evidence?.length)!.evidence![0]!;
        const use = (p: TypedProgram) => uses(p, 'twice').find((i) => i.constraint === 0)!;
        const int = { tag: 'con' as const, name: 'Int', args: [] };
        const changes: ((p: TypedProgram) => void)[] = [
            // Evidence that binds too little, too much, or one variable for two.
            (p) => delete evidence(p).each,
            (p) => evidence(p).each!.pop(),
            (p) => evidence(p).each!.push('other'),
            (p) => evidence(p).each!.fill(evidence(p).each![0]!),
            // A member at one type, where the clause asks for one at any.
            (p) => {
                const [id] = evidence(p).each!;
                evidence(p).type = mapSemantic(evidence(p).type, (v) =>
                    v === id ? int : undefined,
                );
                for (const a of evidence(p).arguments)
                    a.type = mapSemantic(a.type, (v) => (v === id ? int : undefined));
            },
            // What the evidence binds, outside it.
            (p) => {
                entry(p).arguments[0]!.type = {
                    tag: 'variable',
                    id: evidence(p).each![0]!,
                    rigid: false,
                };
            },
            // A use that does not say what it picks, or picks something else.
            (p) => use(p).arguments.pop(),
            (p) => (use(p).arguments[0]!.type = { tag: 'con', name: 'Bool', args: [] }),
            (p) => (forwarded(p).arguments[0]!.type = int),
            (p) => forwarded(p).arguments.reverse(),
        ];
        verifyTypedProgram(structuredClone(raw(source)));
        for (const change of changes) {
            const p = structuredClone(raw(source));
            change(p);
            expect(() => verifyTypedProgram(p)).toThrow(
                /evidence|forwarded method|types disagree|mismatch/i,
            );
        }
    });
});
