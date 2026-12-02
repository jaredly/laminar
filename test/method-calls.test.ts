/**
 * Phase 1 of docs/plans/method-calls-plan.md: a direct `receiver.member(args)` keeps a method
 * candidate through parsing, `impl` expansion, module rewriting and dependency analysis, and
 * a visible member of a known nominal owner can be looked up with its diagnostics. Method
 * calls are not executed yet, so a structural receiver still reads a field.
 */
import { describe, expect, it } from 'bun:test';
import { parseSource } from '../src/parse.ts';
import { checkSource, CompileError } from '../src/frontend.ts';
import { Checker } from '../src/frontend/check.ts';
import { captureUses } from '../src/frontend/captures.ts';
import { checkingOrder, prepareFile } from '../src/frontend/dependencies.ts';
import { resolveItem } from '../src/frontend/impls.ts';
import { runTests } from '../src/test-runner.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { plain, con, type Scheme } from '../src/frontend/types.ts';
import type { Linear, TopItem } from '../src/frontend/ast.ts';

const items = (source: string): TopItem[] => {
    const report = parseSource(source);
    expect(report.diagnostics).toEqual([]);
    return report.items.map((item) => {
        if (item.kind !== 'valid') throw new Error('Expected a valid item');
        return item.value;
    });
};
const definition = (source: string) => (items(source)[0] as Linear & { type: 'fn' }).body;
const prepared = (source: string) => prepareFile(items(source));
const functionNamed = (source: string, name: string) =>
    [...prepared(source).functions.values()].find((f) => f.name === name)!.item;
const errors = (source: string) => {
    try {
        checkSource(source);
    } catch (error) {
        if (error instanceof CompileError) return error.diagnostics;
        throw error;
    }
    return [];
};
const only = (source: string) => {
    const found = errors(source);
    expect(found.map((d) => d.code)).toHaveLength(1);
    return found[0]!;
};
/** Every method candidate in a tree, in source order. */
const candidates = (tree: unknown): { name: string; loc: number; resolved?: string }[] => {
    const found: { name: string; loc: number; resolved?: string }[] = [];
    const visit = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach(visit);
        const apply = node as { method?: { name: string; loc: number; resolved?: string } };
        if (apply.method) found.push(apply.method);
        Object.values(node).forEach(visit);
    };
    visit(tree);
    return found.sort((a, b) => a.loc - b.loc);
};
/** A checker with its local types and functions published, for method lookup. */
const loaded = (source: string) => {
    const checker = new Checker();
    const file = prepared(source);
    expect(file.errors).toEqual([]);
    checker.noteNames(file.names);
    for (const unit of checkingOrder(file)) {
        if (unit.kind === 'types') checker.addTypes(unit.types.map((t) => t.item));
        else if (unit.kind === 'functions') {
            const members = checker.checkGroup(
                unit.functions.map((f) => ({ ast: f.item, declaration: f.declaration })),
            );
            checker.publishGroup(members);
        }
    }
    return checker;
};
const lookup = (checker: Checker, owner: string, member: string) => {
    try {
        return { found: checker.methodMember(owner, member, 0) };
    } catch (error) {
        return { code: (error as { code: string }).code, message: (error as Error).message };
    }
};

describe('method candidates in the grammar', () => {
    it('keeps the direct call as a field with a candidate', () => {
        const body = definition('fn f(r) { r.m(1) }');
        expect(body.type).toBe('apply');
        if (body.type !== 'apply') return;
        expect(body.fn.type).toBe('field');
        expect(body.method).toEqual({ name: 'm', loc: 12 });
    });

    it('does not pair parentheses, a bare field or a qualified member with the call', () => {
        expect(candidates(definition('fn f(r) { (r.m)(1) }'))).toEqual([]);
        expect(candidates(definition('fn f(r) { r.m }'))).toEqual([]);
        expect(candidates(definition('fn f(r) { T.m(r, 1) }'))).toEqual([]);
        expect(candidates(definition('fn f(r) { G.R.m(r) }'))).toEqual([]);
    });

    it('keeps a candidate at every link of a chain', () => {
        const body = definition('fn f() { Counter.make(4).add(3).value() }');
        expect(candidates(body).map((m) => m.name)).toEqual(['add', 'value']);
    });

    it('reads a leading `~` as the call result, not as borrowing the receiver', () => {
        const [item] = items('fn f(r) { ~r.m() }');
        expect(item!.type).toBe('fn');
        if (item!.type !== 'fn' || item!.body.type !== 'lens') return;
        expect(item!.body.lens.type).toBe('apply');
        expect(candidates(item!.body.lens)).toEqual([{ name: 'm', loc: 13 }]);
        expect(candidates(items('fn f(r) { ~T.m(~r) }')[0])).toEqual([]);
    });

    it('resolves the member to the enclosing impl for the dependency graph', () => {
        const found = candidates(
            functionNamed(
                `type N := Int
impl N {
    fn m(n) n
    fn self(n) { n.m() }
}`,
                'N.self',
            ),
        );
        expect(found.map(({ name, resolved }) => ({ name, resolved }))).toEqual([
            { name: 'm', resolved: 'N.m' },
        ]);
        expect(found[0]!.loc).toBeGreaterThan(0);
    });
});

describe('method candidates in dependencies', () => {
    it('groups same-named methods of a mutually calling pair', () => {
        const file = prepared(`type Tree := Int
type Forest := Int
impl Tree {
    fn size(t) { t.size() }
}
impl Forest {
    fn size(f) { f.size() }
}`);
        expect(file.functionGroups.map((g) => g.map((f) => f.name))).toEqual([
            ['Tree.size', 'Forest.size'],
        ]);
    });

    it('adds a conservative edge from a structural field call to a same-named member', () => {
        const source = `type T := Int
impl T {
    fn m(t, n) n
}
fn f(r) { r.m(1) }`;
        const file = prepared(source);
        const f = [...file.functions.values()].find((node) => node.name === 'f')!;
        const member = [...file.functions.values()].find((node) => node.name === 'T.m')!;
        expect(f.functions).toEqual([member.index]);
    });

    it('never treats a candidate as a lexical or free value', () => {
        const body = definition('fn f() { let m = fn (x) x\n let r = {m: m}\n r.m(1) }');
        const found = captureUses(body, new Set());
        expect([...found.values]).toEqual([]);
        expect([...found.candidates]).toEqual(['m']);
        // A top-level function `m` is not a method, so the conservative edge is empty.
        const file = prepared('fn m(x) x\nfn f(r) { r.m(1) }');
        const f = [...file.functions.values()].find((node) => node.name === 'f')!;
        expect(f.functions).toEqual([]);
    });

    it('does not add candidate names to the definitions a file exports', () => {
        const names = prepared(`type T := Int
impl T {
    fn m(t, n) n
}
fn f(r) { r.m(1) }`).names;
        expect(names.values.has('m')).toBe(false);
        expect(names.members.has('m')).toBe(false);
        expect([...names.members.keys()]).toEqual(['T.m']);
    });

    it('prepares a rejects block with the same conservative group', () => {
        const block = items(`rejects "type-mismatch" {
    type T := Int
    impl T {
        fn size(t) { t.size() }
    }
    fn last(r) { r.size() }
}`)[0] as { items: TopItem[] };
        const file = prepareFile(block.items);
        expect(file.functionGroups.map((g) => g.map((f) => f.name))).toEqual([
            ['T.size'],
            ['last'],
        ]);
        const last = [...file.functions.values()].find((node) => node.name === 'last')!;
        expect(last.functions).toEqual([
            [...file.functions.values()].find((node) => node.name === 'T.size')!.index,
        ]);
    });
});

describe('method candidates across module identities', () => {
    const call = (method: { name: string; loc: number; resolved?: string }): Linear => ({
        type: 'apply',
        fn: { type: 'field', target: { type: 'id', text: 'r', loc: 0 }, name: 'm', loc: 0 },
        args: [],
        loc: 0,
        method,
    });
    const rewritten = (method: { name: string; loc: number; resolved?: string }) => {
        const scope = {
            values: new Map([
                ['T.m', '@src@T.m'],
                ['m', '@src@m'],
            ]),
            types: new Map([['T', '@src@T']]),
            methods: new Map([['T.m', '@src@T.m']]),
        };
        return (resolveItem(call(method), scope) as {
            type: 'apply';
            method?: { name: string; loc: number; resolved?: string };
        }).method!;
    };

    it('maps a resolved member through the module identity', () => {
        expect(rewritten({ name: 'm', loc: 0, resolved: 'T.m' })).toEqual({
            name: 'm',
            loc: 0,
            resolved: '@src@T.m',
        });
    });

    it('leaves a plain candidate alone, even when a top-level value shares its name', () => {
        expect(rewritten({ name: 'm', loc: 0 })).toEqual({ name: 'm', loc: 0 });
    });
});

describe('method lookup', () => {
    it('selects the visible member and its definition ID', () => {
        const checker = loaded('type Counter := Int\nimpl Counter { fn add(c, n) n }');
        const { found } = lookup(checker, 'Counter', 'add');
        expect(found?.qualified).toBe('Counter.add');
        expect(found?.definition).toBe('unit/definition/Counter.add');
    });

    it('selects nested and builtin members by their canonical owner', () => {
        const checker = loaded(`type Outer := Int
impl Outer {
    type Inner := Int
    impl Inner {
        fn get(i) i
    }
}`);
        expect(lookup(checker, 'Outer.Inner', 'get').found?.definition).toBe(
            'unit/definition/Outer.Inner.get',
        );
        expect(lookup(checker, 'String', 'charList').found?.definition).toBe('native/charList');
        expect(lookup(checker, 'Float', 'round').found?.definition).toBe('native/round');
    });

    it('reports a member typo with a suggestion', () => {
        const checker = loaded('type Counter := Int\nimpl Counter { fn step(c, n) n }');
        const { code, message } = lookup(checker, 'Counter', 'steq');
        expect(code).toBe('unknown-member');
        expect(message).toContain('`Counter` has no member `steq`');
        expect(message).toContain('Did you mean Counter.step?');
    });

    it('reports an unknown type as having no member', () => {
        const checker = loaded('type Counter := Int');
        expect(lookup(checker, 'Counter', 'none').code).toBe('unknown-member');
        expect(lookup(checker, 'Nope', 'none').message).toContain(
            'There is no type `Nope`, so `Nope.none` names no member',
        );
    });

    it('refuses zero-argument and lens-first members, showing the qualified form', () => {
        const checker = loaded(`type Counter := Int
impl Counter {
    fn zero() 0
    const constant = 1
    fn bump(~c) { c := !c + 1 }
}`);
        expect(lookup(checker, 'Counter', 'zero')).toEqual({
            code: 'method-not-callable',
            message:
                '`Counter.zero` takes no arguments, so it cannot be called as a method; write `Counter.zero()`',
        });
        expect(lookup(checker, 'Counter', 'constant').code).toBe('method-not-callable');
        expect(lookup(checker, 'Counter', 'bump').message).toContain(
            'write `Counter.bump(~receiver, ...)`',
        );
        expect(lookup(checker, 'Vector', 'size').code).toBe('method-not-callable');
    });

    it('does not select a private top-level helper of the same name', () => {
        const checker = loaded('type P := Int\nfn helper(p) p');
        expect(lookup(checker, 'P', 'helper').code).toBe('unknown-member');
    });

    it('uses only imported public bindings, keyed by canonical identity', () => {
        const checker = new Checker();
        const method: Scheme = {
            quantified: [],
            body: {
                tag: 'fn',
                args: [plain(con('@lib@Token')), plain(con('Int'))],
                result: plain(con('Int')),
            },
        };
        checker.importInterface({
            values: new Map([['@lib@Token.value', { scheme: method, definition: '@lib@Token.value' }]]),
            types: new Map([
                [
                    '@lib@Token',
                    {
                        kind: 'nominal',
                        params: [],
                        quantified: [],
                        backing: con('Int'),
                        cases: [],
                    },
                ],
            ]),
            constructors: new Map(),
        });
        expect(lookup(checker, '@lib@Token', 'value').found?.definition).toBe(
            '@lib@Token.value',
        );
        // No short alias or private spelling selects it.
        expect(lookup(checker, 'Token', 'value').code).toBe('unknown-member');
    });

    it('refuses a non-function visible member', () => {
        const checker = new Checker();
        checker.importInterface({
            values: new Map([
                ['@lib@T.value', { scheme: { quantified: [], body: con('Int') }, definition: '@lib@T.value' }],
            ]),
            types: new Map([
                [
                    '@lib@T',
                    {
                        kind: 'nominal',
                        params: [],
                        quantified: [],
                        backing: con('Int'),
                        cases: [],
                    },
                ],
            ]),
            constructors: new Map(),
        });
        expect(lookup(checker, '@lib@T', 'value').code).toBe('method-not-callable');
    });
});

describe('method calls in a single file', () => {
    const counter = `type Counter := Int
impl Counter {
    fn make(n) { Counter.(n) }
    fn add(Counter.(c), n) { Counter.(c + n) }
    fn value(Counter.(c)) { c }
}`;
    const run = (source: string, mode: 'pure' | 'dual' = 'pure') =>
        executeTypedProgram(checkSource(source, { mode }));

    it.each(['pure', 'dual'] as const)('%s: resolves chains as direct calls', (mode) => {
        expect(run(`${counter}\nCounter.make(4).add(3).add(2).value()`, mode)).toBe(9);
        expect(
            run(`${counter}\nfn bump(c: Counter) { c.add(1).value() }\nbump(Counter.make(4))`, mode),
        ).toBe(5);
    });

    it('supports unions, nested generics and independent instantiations', () => {
        expect(
            run(`type Shape := [Circle(Int), Square(Int)]
impl Shape {
    fn area(s) { match s { Shape.Circle(r) -> r; Shape.Square(w) -> w } }
}
Shape.Circle(3).area()`),
        ).toBe(3);
        expect(
            run(`type Box(a) := {value: a}
impl Box {
    fn get(Box.{value}) { value }
    fn add(Box.{value}, n) { Box.{ value: (value + n) } }
    fn map(Box.{value}, f) { Box.{ value: f(value) } }
}
(Box.{value: 3}.get(), Box.{value: "x"}.get(), Box.{value: 3}.add(1).map(fn (n) { n * 2 }).get())`),
        ).toEqual([3, 'x', 8]);
        expect(
            run(`type Box(a) := {value: a}
impl Box {
    fn get(Box.{value}) { value }
}
Box.{value: Box.{value: 3}}.get().get()`),
        ).toBe(3);
    });

    it('supports methods on nested types and records', () => {
        expect(
            run(`type Outer := Int
impl Outer {
    type Inner := {value: Int}
    impl Inner {
        fn get(Inner.{value}) { value }
    }
}
fn f(i: Outer.Inner) { i.get() }
f(Outer.Inner.{value: 7})`),
        ).toBe(7);
        expect(
            run(`type Point := {x: Int, y: Int}
impl Point {
    fn sum(Point.{x, y}) { x + y }
}
Point.{x: 3, y: 4}.sum()`),
        ).toBe(7);
    });

    it.each(['pure', 'dual'] as const)(
        '%s: keeps structural and record function fields as field calls',
        (mode) => {
            expect(run('fn f(r) { r.f(1) }\nf({f: (fn (x) { x + 1 })})', mode)).toBe(2);
            expect(
                run(
                    `type R := {f: (Int) => Int}
fn call(r: R) { r.f(1) }
call(R.{ f: (fn (x) { x + 1 }) })`,
                    mode,
                ),
            ).toBe(2);
            expect(
                run(
                    `type R := {f: (Int) => Int}
fn call(r: R) { (r.f)(1) }
call(R.{ f: (fn (x) { x + 1 }) })`,
                    mode,
                ),
            ).toBe(2);
        },
    );

    it('carries throws, dependencies and callbacks through the ordinary call path', () => {
        expect(
            run(`type T := Int
impl T { fn fail(T.(n)) { throw Oops(n) } }
fn f() { try { T.(1).fail() } catch { Oops(n) -> n } }
f()`),
        ).toBe(1);
        expect(
            run(`type T := Int
impl T { fn read(T.(n)) { #setting + n } }
{ inject setting = 4
  T.(1).read() }`),
        ).toBe(5);
        expect(
            run(`type Runner := Int
impl Runner { fn run(Runner.(n), f) { f(n) } }
Runner.(3).run(fn (n) { n + 1 })`),
        ).toBe(4);
    });

    it('returns a lens from a method, borrowing and restoring its arguments', () => {
        const source = (which: boolean) => `type Flag := Bool
impl Flag {
    fn pick(Flag.(f), ~a, ~b) ~{ match f { true -> a; false -> b } }
}
fn choose(f: Flag, ~a, ~b) ~{ f.pick(~a, ~b) }
{ let mut x = 1
  let mut y = 2
  choose(Flag.(${which}), ~x, ~y) := 9
  (x, y) }`;
        expect(run(source(true), 'dual')).toEqual([9, 2]);
        expect(run(source(false), 'dual')).toEqual([1, 9]);
    });

    it('consumes a plain receiver in pure mode, as a direct call does', () => {
        expect(
            only(`type Cell := Int
impl Cell { fn take(Cell.(n)) { n } }
fn f() {
    let c = Cell.(4)
    let a = c.take()
    c.take()
}`).code,
        ).toBe('use-after-move');
    });

    it('moves an owned receiver and reads a shared one in dual mode', () => {
        expect(
            run(`type Cell := Int
impl Cell { fn take(mut Cell.(n)) { n } }
{ let mut c = Cell.(4)
  c.take() }`, 'dual'),
        ).toBe(4);
        expect(
            run(`type Cell := Int
impl Cell {
    fn value(Cell.(n)) { n }
    fn add(Cell.(n), m) { n + m }
}
{ let c = Cell.(4)
  (c.value(), c.add(1)) }`, 'dual'),
        ).toEqual([4, 5]);
    });

    it('selects an opaque method on a temporary inside its impl', () => {
        expect(
            run(`type opaque Token := {secret: Int}
impl Token {
    fn make() { Token.{ secret: 3 } }
    fn get(Token.{secret}) { secret }
}
Token.make().get()`),
        ).toBe(3);
    });

    it('reports missing, ineligible and non-nominal receivers', () => {
        expect(
            only(`type Counter := Int
impl Counter { fn step(c, n) n }
fn f(c: Counter) { c.stpe(1) }`).message,
        ).toContain('Did you mean Counter.step?');
        expect(
            only(`type Counter := Int
impl Counter { fn zero() 0 }
fn f(c: Counter) { c.zero() }`).code,
        ).toBe('method-not-callable');
        expect(
            only(`type Counter := Int
impl Counter { fn bump(~c) { c := !c + 1 } }
fn f(c: Counter) { c.bump() }`).code,
        ).toBe('method-not-callable');
        expect(only('fn pair() { (1, 2) }\nfn f() { pair().m() }').code).toBe('method-receiver');
    });

    it('points at the argument as written after the receiver is inserted', () => {
        const source = `type T := Int
impl T { fn take(T.(n), x: String) { n } }
fn f(t: T) { t.take(1) }`;
        const found = only(source);
        expect(found.code).toBe('type-mismatch');
        expect(found.message).toContain('argument 2 of `T.take` must be `String`');
        expect(found.primary?.span.start).toBe(source.lastIndexOf('1'));
    });

    it('lowers to the same direct calls as the qualified form, with no wrapper', () => {
        const callees = (source: string) => {
            const program = checkSource(source);
            const unit = program.units.find((u) => u.id === 'unit/expression/0')!;
            const instructions = unit.entry.instructions as {
                op: string;
                instance?: { definition: string };
            }[];
            return {
                globals: instructions
                    .filter((i) => i.op === 'global')
                    .map((i) => i.instance!.definition)
                    .sort(),
                calls: instructions.filter((i) => i.op === 'call').length,
            };
        };
        const direct = callees(`${counter}\nCounter.make(4).add(3).value()`);
        expect(direct).toEqual({
            globals: [
                'unit/definition/Counter.add',
                'unit/definition/Counter.make',
                'unit/definition/Counter.value',
            ],
            calls: 3,
        });
        expect(callees(`${counter}\nCounter.value(Counter.add(Counter.make(4), 3))`)).toEqual(
            direct,
        );
    });

    it('reports the same failure from a rejects block', () => {
        const [rejection] = runTests(`rejects "type-mismatch" {
    type T := Int
    impl T { fn take(T.(n), x: String) { n } }
    fn f(t: T) { t.take(1) }
}`);
        expect(rejection!.failure).toBeUndefined();
    });
});

describe('record field and method collisions', () => {
    it('refuses a method with the same name as a backing record field', () => {
        const found = only(`type Point := {x: Int, y: Int}
impl Point {
    fn x(p) p
}`);
        expect(found.code).toBe('member-field-collision');
        expect(found.message).toContain('The method `Point.x`');
        expect(found.message).toContain('the field `x` of `Point`');
        expect(found.related).toHaveLength(1);
        expect(found.related[0]!.label).toContain('the field `x` is here');
    });

    it('refuses the collision for an opaque type and a nested one', () => {
        expect(
            only(`type opaque Point := {x: Int}
impl Point {
    fn x(p) p
}`).code,
        ).toBe('member-field-collision');
        expect(
            only(`type Outer := Int
impl Outer {
    type Inner := {value: Int}
    impl Inner {
        fn value(i) i
    }
}`).code,
        ).toBe('member-field-collision');
    });

    it('accepts a name that only a union case or another type uses', () => {
        expect(
            errors(`type P := [Red]
impl P {
    fn red(p) p
}`),
        ).toEqual([]);
        expect(
            errors(`type P := {x: Int}
type Q := {y: Int}
impl P {
    fn y(p) p
}`),
        ).toEqual([]);
    });

    it('is reported from a rejects block', () => {
        const [rejection] = runTests(`rejects "member-field-collision" {
    type Point := {x: Int}
    impl Point {
        fn x(p) p
    }
}`);
        expect(rejection!.failure).toBeUndefined();
    });
});
