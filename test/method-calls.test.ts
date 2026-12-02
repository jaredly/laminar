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

    it('does not read a leading `~` as borrowing the receiver', () => {
        // A lens result is still written as the qualified lens call, which the grammar keeps.
        expect(parseSource('fn f(r) { ~r.m() }').diagnostics).not.toEqual([]);
        expect(candidates(parseSource('fn f(r) { ~T.m(~r) }').items[0])).toEqual([]);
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
