import { describe, expect, test } from 'bun:test';
import { alternatives, names, type ArmPat, type Pat } from '../src/frontend/ast.ts';
import { lexicalBindings } from '../src/language-service/lexical.ts';
import { parseSource } from '../src/parse.ts';
import { checkSource, CompileError } from './backend/checked-source.ts';

type Arm = { pat: ArmPat; body: unknown; mut?: boolean };

/** The value of the one item in `source`, which must parse. */
const item = (source: string) => {
    const report = parseSource(source);
    expect({ source, diagnostics: report.diagnostics }).toEqual({ source, diagnostics: [] });
    const [first] = report.items;
    if (first?.kind !== 'valid') throw new Error('expected a valid item');
    return first;
};

/** The arms of the first `match` or `catch` in `source`. */
const arms = (source: string): Arm[] => {
    const find = (node: unknown): Arm[] | undefined => {
        if (!node || typeof node !== 'object') return undefined;
        if ('cases' in node) return node.cases as Arm[];
        for (const child of Object.values(node)) {
            const found = find(child);
            if (found) return found;
        }
        return undefined;
    };
    return find(item(source).value) ?? [];
};

/** What the source has where each alternative of a pattern says it is. */
const written = (source: string, pat: ArmPat) =>
    alternatives(pat).map((p) => source.slice(p.loc, (p as Pat & { end?: number }).end));

describe('parsing an arm with alternatives', () => {
    const layouts: [string, (arms: string[]) => string][] = [
        ['a semicolon block', (a) => `{ ${a.join('; ')} }`],
        ['a multiline block', (a) => `{\n    ${a.join('\n    ')}\n}`],
    ];
    const heads: [string, (block: string) => string][] = [
        ['match', (block) => `fn f(v) { match v ${block} }`],
        ['a prefixed match', (block) => `fn f(v) { match v T.${block} }`],
        ['catch', (block) => `fn f(v) { try g(v) catch ${block} }`],
        ['a lens match', (block) => `fn f(~v) ~{ match ~v ${block} }`],
        ['a prefixed lens match', (block) => `fn f(~v) ~{ match ~v T.${block} }`],
    ];
    for (const [head, around] of heads)
        for (const [layout, block] of layouts)
            test(`${head} with ${layout}`, () => {
                const source = around(
                    block(['A(x) | B.C(_, x) | x -> x', 'mut [y] | (y, 1) -> y', '...z -> z']),
                );
                const [first, second, last, ...more] = arms(source);
                expect(more).toEqual([]);
                expect(first!.pat).toMatchObject({ type: 'or', loc: source.indexOf('A(x)') });
                expect(written(source, first!.pat)).toEqual(['A(x)', 'B.C(_, x)', 'x']);
                expect(first).not.toHaveProperty('mut');
                expect(first!.body).toMatchObject({ type: 'id', text: 'x' });
                expect(written(source, second!.pat)).toEqual(['[y]', '(y, 1)']);
                expect(second!.mut).toBe(true);
                expect(last!.pat.type).toBe('others');
            });

    test('one arm on a line', () => {
        const source = 'fn f(v) { try g(v) catch { Constraint(m) | Failed(m) -> m } }';
        const [only, ...more] = arms(source);
        expect(more).toEqual([]);
        expect(written(source, only!.pat)).toEqual(['Constraint(m)', 'Failed(m)']);
        expect(names(only!.pat)).toEqual(['m']);
    });

    test('an arm with one pattern holds that pattern itself', () => {
        const [plain, mut] = arms('fn f(v) { match v { A(x) -> x; mut y -> y } }');
        expect(plain!.pat).toMatchObject({ type: 'constructor', name: 'A' });
        expect(mut).toMatchObject({ pat: { type: 'id', text: 'y' }, mut: true });
        expect(alternatives(mut!.pat)).toEqual([mut!.pat as Pat]);
    });

    test('every alternative binds in the scope of the arm, for the language service', () => {
        const source = 'fn f(v) { match v { A(m) | B(_, m) -> m } }';
        const { value, span } = item(source);
        const found = lexicalBindings(value, span).filter((b) => b.name === 'm');
        expect(found.map((b) => b.selection.start)).toEqual([
            source.indexOf('m) |'),
            source.indexOf('m) ->'),
        ]);
    });
});

describe('what is wrong with a list of patterns', () => {
    const nested = '`|` only goes between the whole patterns of a `match` or `catch` arm';
    const rest = '`...` cannot be one of several patterns of an arm';
    const arrow = 'expected `->` after the patterns of this arm';
    const spaces = 'the `|` between two patterns has a space on each side';
    /** An arm in which `^` is before the place that the message is about. */
    const cases: [string, string][] = [
        ['A(x) ^| -> x', 'a pattern is missing after this `|`'],
        ['A | B ^| -> 1', 'a pattern is missing after this `|`'],
        ['A ^| | B -> 1', 'a pattern is missing after this `|`'],
        ['^| A -> 1', 'a pattern is missing before this `|`'],
        ['mut ^| A -> 1', 'a pattern is missing before this `|`'],
        ['A ^|| B -> 1', 'the patterns of an arm are separated by a single `|`'],
        ['A(x)^|B(x) -> x', spaces],
        ['Some(A(x) ^| B(x)) -> x', nested],
        ['Some(A) | Some(B ^| C) -> 1', nested],
        ['(A ^| B, c) -> 1', nested],
        ['[A ^| B] -> 1', nested],
        ['{f: A ^| B} -> 1', nested],
        ['~(A ^| B) -> 1', nested],
        ['A | ^...rest -> 1', rest],
        ['^...rest | A -> 1', rest],
        ['A | ^mut B -> 1', '`mut` goes before the first pattern of an arm'],
        ['A | B ^1', arrow],
        ['A | B^', arrow],
    ];
    const around: [string, (arm: string) => string][] = [
        ['match', (arm) => `fn f(v) {\n    match v {\n        Q -> 0\n        ${arm}\n    }\n}`],
        ['catch', (arm) => `fn f(v) { try g(v) catch { ${arm} } }`],
        ['lens match', (arm) => `fn f(~v) ~{ match ~v { Q -> v; ${arm}; _ -> v } }`],
    ];
    for (const [marked, message] of cases)
        test(marked, () => {
            for (const [where, make] of around) {
                const source = make(marked),
                    at = source.indexOf('^');
                const found = parseSource(source.replace('^', '')).diagnostics;
                expect({
                    where,
                    found: found.map((d) => [d.code, d.message, d.primary!.span.start]),
                }).toEqual({ where, found: [['syntax', message, at]] });
            }
        });

    test('a pattern continued on the next line', () => {
        const [found] = parseSource(
            'fn f(v) {\n    match v {\n        A |\n        B -> 1\n    }\n}',
        ).diagnostics;
        expect(found!.message).toBe('a pattern is missing after this `|`');
        expect(found!.help.join()).toContain('on one line');
    });

    test('a `|` in the pattern of a `let`', () => {
        const [found] = parseSource('fn f(v) { let Some(A | B) = v\n1 }').diagnostics;
        expect(found!.message).toBe(nested);
    });

    test('a `|` or a missing arrow in a body is not taken for a list of patterns', () => {
        const messages = (arm: string) =>
            parseSource(`fn f(v) { match v { ${arm} } }`).diagnostics.map((d) => d.message);
        expect(messages('A | B -> 1 | 2')).toEqual(['`|` is not an operator']);
        expect(messages('A(x) x || y')).toEqual(['expected `->` after the pattern of this arm']);
        expect(messages('A | B => 1')).toEqual(['a `match` arm uses `->`']);
    });
});

// Phase 2 of docs/plans/catch-or-patterns-plan.md replaces these with checks of each alternative.
describe('until alternatives are checked, an arm that has them is refused', () => {
    const cases: Record<string, string> = {
        match: 'fn f(v: [A(Int), B(Int)]) { match v { ^A(x) | B(x) -> x } }',
        'mut arm': 'fn f(mut v: [A(Int), B(Int)]) { match v { mut ^A(x) | B(x) -> x } }',
        'later arm': 'fn f(v: [A(Int), B(Int), C]) { match v { C -> 0; ^A(x) | B(x) -> x } }',
        'different names': 'fn f(v: [A(Int), B(Int)]) { match v { ^A(x) | B(y) -> x } }',
        catch: 'fn g(n: Int) { if n == 0 { throw A(1) } else { throw B(2) } }\nfn f(n: Int) { try g(n) catch { ^A(x) | B(x) -> x } }',
        'borrowed match': 'fn f(mut ~v) { match ~v { ^A(x) | B(x) -> { x := 1 } } }',
        'lens match': 'fn f(mut ~v) ~{ match ~v { ^A(x) | B(x) -> x } }',
        'nested in an arm':
            'fn f(v: [A(Int), B(Int)]) { match 1 { 1 -> match v { ^A(x) | B(x) -> x }; _ -> 0 } }',
    };
    for (const [name, marked] of Object.entries(cases))
        test(name, () => {
            const at = marked.indexOf('^');
            let error: unknown;
            try {
                checkSource(marked.replace('^', ''));
            } catch (caught) {
                error = caught;
            }
            expect(error).toBeInstanceOf(CompileError);
            const found = (error as CompileError).diagnostics;
            expect(found.map((d) => [d.stage, d.code, d.primary!.span.start])).toEqual([
                ['type', 'unsupported-or-pattern', at],
            ]);
        });

    test('the same arms written out are accepted', () => {
        for (const source of [
            'fn f(v: [A(Int), B(Int)]) { match v { A(x) -> x; B(x) -> x } }',
            'fn f(mut ~v) { match ~v { A(x) -> { x := 1 }; B(x) -> { x := 1 } } }',
        ])
            expect(() => checkSource(source)).not.toThrow();
    });
});
