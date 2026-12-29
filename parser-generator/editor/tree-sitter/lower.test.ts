import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { syntax as laminar } from '../../../src/frontend/laminar-syntax.ts';
import { grammar as laminarStrict } from '../../../src/frontend/laminar-parser.ts';
import { defaultConfig } from '../../lexer.ts';
import { buildTokenTable } from '../tokens.ts';
import { LayoutOrderError } from './contexts.ts';
import { Interpreter, flatten } from './form-interpreter.ts';
import {
    compare,
    cst,
    fixture,
    layouts,
    loweredAccepts,
    read,
    strictAccepts,
    type Fixture,
} from './lower-fixtures.ts';
import {
    lowerGrammar,
    nullable,
    showForm,
    walkRefs,
    UnsupportedPattern,
    type LoweredGrammar,
} from './lower.ts';

/** The alternatives of one specialized rule, as text. */
const forms = (g: LoweredGrammar, id: string) => {
    const rule = g.rules.find((r) => r.id === id);
    if (!rule) throw new Error(`no rule ${id} among ${g.rules.map((r) => r.id).join(', ')}`);
    return rule.alternatives.map((alt) => showForm(alt.form));
};

/** What a lowered grammar and the strict matcher each say about a text, for several texts. */
const verdicts = (f: Fixture, entry: string, texts: string[]) => {
    const lowered = new Interpreter(f.lower(entry));
    return texts.map((text) => ({
        text,
        strict: strictAccepts(f, entry, text),
        lowered: loweredAccepts(lowered, text),
    }));
};

/** Both matchers accept exactly `accepted` and reject `rejected`, and agree on random variations. */
function expectSame(
    f: Fixture,
    entry: string,
    accepted: string[],
    rejected: string[],
    { exact = true, seed = 1, minAccepted = 3 } = {},
) {
    for (const v of verdicts(f, entry, accepted))
        expect(v).toEqual({ ...v, strict: true, lowered: true });
    for (const v of verdicts(f, entry, rejected))
        expect(v).toEqual({ ...v, strict: false, lowered: false });
    const result = compare(f, entry, { seed });
    // The lowered form must accept everything that the strict matcher does.
    expect(result.missed).toEqual([]);
    if (exact) expect(result.extra).toEqual([]);
    // The comparison must not be vacuous.
    expect(result.strictAccepted).toBeGreaterThanOrEqual(minAccepted);
}

describe('lists and layouts', () => {
    const statement = fixture(
        cst({
            Let: ['[" " "let" x:Seg "=" y:Seg]'],
            Seg: ['[":" a:id b:id]', 'x:id'],
        }),
    );

    test('a list joins its items with the separator, each in the tighter context', () => {
        const g = statement.lower('Let');
        expect(forms(g, 'Let__all')).toEqual([
            '"let" ~" " x:@Seg__colon_tight ~" " "=" ~" " y:@Seg__colon_tight',
        ]);
        // Colon binds tighter than space under the statement layout, so a segment may hold one.
        expect(forms(g, 'Seg__colon_tight')).toEqual(['a:<name> ~":" b:<name>', 'x:<name>']);
        expectSame(
            statement,
            'Let',
            ['let x = y', 'let a: b = c', 'let a: b = c: d'],
            ['let x', 'let a b = c', 'let a: b: c = d', 'let x = y z', 'let'],
        );
    });

    test('under the value layout, colon is looser than space and a segment cannot hold one', () => {
        const value = fixture(
            cst(
                {
                    Let: ['[" " "let" x:Seg "=" y:Seg]'],
                    Seg: ['[":" a:id b:id]', 'x:id'],
                    Field: ['[":" k:id v:Pair]'],
                    Pair: ['[" " a:id b:id]'],
                },
                layouts.replace('defaultLayout: statement', 'defaultLayout: value'),
            ),
        );
        const g = value.lower('Let');
        // Items of a space list get only the tight class, which has no colon list.
        expect(forms(g, 'Seg__tight')).toEqual(['x:<name>']);
        expect(g.dropped.map((d) => [d.id, d.alternative, d.reason])).toContainEqual([
            'Seg__tight',
            0,
            'separator-not-in-context',
        ]);
        // A colon list holds space lists.
        expect(forms(value.lower('Field'), 'Field__all')).toEqual([
            'k:<name> ~":" v:@Pair__space_tight',
        ]);
        expectSame(value, 'Field', ['a: b c', 'a: b\tc'], ['a: b', 'a b c', 'a: b c d'], {
            minAccepted: 1,
        });
        expectSame(value, 'Let', ['let a = b'], ['let a: b = c'], { minAccepted: 1 });
    });

    test('a rule of the value layout called from the statement layout, and the other way round', () => {
        const mixed = fixture(
            cst({
                // Statement layout calls value layout: `a: b` is one item of the space list.
                Outer: ['[" " "f" x:Inner]', '[" " "g" x:Both]'],
                Inner: ['[":" a:id b:id]'],
                // The value layout rule sees a space list inside its colon list.
                Both: ['[":" a:id b:Stmt]'],
                Stmt: ['[" " "do" c:id]'],
                Value: ['[":" k:id v:Stmt]'],
            })
                .replace('Inner {', 'Inner @layout(value) {')
                .replace('Both {', 'Both @layout(value) {')
                .replace('Value {', 'Value @layout(value) {'),
        );
        const g = mixed.lower('Outer');
        // The classes pass to the callee unchanged: a space list needs a space gap, and the item of
        // `Outer` cannot hold one.
        expect(g.rules.map((r) => r.id)).toContain('Inner__colon_tight');
        expect(forms(g, 'Inner__colon_tight')).toEqual(['a:<name> ~":" b:<name>']);
        // Under the value layout the item of a colon list holds no space gap, so `Stmt` has no
        // list, `Both` which needs one has no alternative, and `Outer` loses the one that uses it.
        const lost = g.dropped.find((d) => d.rule === 'Outer');
        expect(lost).toMatchObject({ alternative: 1, reason: 'no-viable-reference' });
        expect(lost?.detail).toMatch(/Both__colon_tight .*no-viable-reference x1/);
        expectSame(mixed, 'Outer', ['f a: b'], ['f a b', 'f a: b c', 'g a: do b', 'g a: b'], {
            minAccepted: 1,
        });
        expectSame(mixed, 'Value', ['k: do x'], ['k: x', 'k do x'], { minAccepted: 1 });
    });
});

describe('repeated items', () => {
    test('...x:R takes items greedily and a fixed item after it gets what R does not match', () => {
        const f = fixture(cst({ R: ['[" " ...xs:W "end"]'], W: ['re"^[A-Z]"'] }));
        expect(forms(f.lower('R'), 'R__all')).toEqual([
            'xs:@W__colon_tight (~" " xs:@W__colon_tight)* ~" " "end"',
            // The matcher also lets the repeat take every entry and then asks nothing of "end".
            'xs:@W__colon_tight (~" " xs:@W__colon_tight)+',
        ]);
        expectSame(
            f,
            'R',
            ['A end', 'A B end', 'A B C', 'A B'],
            ['end', 'A', 'A end end', 'a end'],
            {
                exact: true,
            },
        );
    });

    test('...x:R before a ...y:*R2 leaves the rest to R2 once R stops matching', () => {
        const f = fixture(
            cst({
                R: ['[" " ...xs:W ...rest:*Tail]'],
                W: ['re"^[A-Z]"'],
                Tail: ['"end"', '[" " "end" y:id]'],
            }),
        );
        const g = f.lower('R');
        expect(forms(g, 'R__all')).toEqual([
            // The repeat may take nothing, and then the tail is the whole list.
            '(xs:@W__colon_tight (~" " xs:@W__colon_tight)* ~" " rest:@Tail__space_colon_tight | rest:@Tail__space_colon_tight)',
            // Without a tail: the repeat has taken every entry.
            'xs:@W__colon_tight (~" " xs:@W__colon_tight)+',
        ]);
        expectSame(
            f,
            'R',
            ['A end', 'A B end', 'A B end x', 'A B end end', 'A B', 'A B C', 'end x'],
            ['A end x y', 'A b', 'A B end x y'],
            { exact: false },
        );
        // A tail may cover several entries, which the form cannot tell from one, so a lone
        // `end` is accepted where the matcher wants a list of two. This is the one known excess.
        expect(strictAccepts(f, 'R', 'end')).toBe(false);
        expect(loweredAccepts(g, 'end')).toBe(true);
    });

    test('a single entry is not a list, so the repeat needs two', () => {
        const f = fixture(cst({ R: ['[" " ...xs:id]'] }));
        expect(forms(f.lower('R'), 'R__all')).toEqual(['xs:<name> (~" " xs:<name>)+']);
        expectSame(f, 'R', ['a b', 'a b c'], ['a', '']);
    });

    test('...x:*R gives R the rest, including its own lists', () => {
        const f = fixture(
            cst({
                Let: ['[" " "let" x:id "=" ...v:*Expr]'],
                Expr: ['[" " a:id op:op b:id]', 'x:id'],
            }),
        );
        const g = f.lower('Let');
        expect(forms(g, 'Let__all')).toEqual([
            '"let" ~" " x:<name> ~" " "=" ~" " v:@Expr__space_colon_tight',
        ]);
        // R sees the classes of the rest: the space gaps that join its items are among them.
        expect(forms(g, 'Expr__space_colon_tight')).toEqual([
            'a:<name> ~" " op:<operator> ~" " b:<name>',
            'x:<name>',
        ]);
        expectSame(f, 'Let', ['let x = a', 'let x = a + b'], ['let x =', 'let x = a +', 'let = a']);
    });

    test('...x:*R with a list of one rule is the tail, not a list', () => {
        const f = fixture(
            cst({
                R: ['["{\\n" ...a:*W]'],
                W: ['[" " "k" x:id]', 'x:id', '["\\n" ...x:id]'],
            }),
        );
        // The contents of the wrapper take one entry or several, and R gets all of them.
        expect(forms(f.lower('R'), 'R__all')).toEqual(['open({) a:@W__all close({)']);
        expectSame(f, 'R', ['{a}', '{k a}', '{a\nb}'], ['{}', '{k a\nb}', '{a, b}']);
    });

    test('...x:**R takes runs of several items, each read by a list alternative of R', () => {
        const f = fixture(
            cst({
                R: ['["" h:id ...ops:**Op]'],
                Op: ['["" "." n:id]', '["" ["(," ...args:id]]', '["" ["[" i:id]]'],
            }),
        );
        const g = f.lower('R');
        // `.name` is two entries and a call or index is one.
        expect(forms(g, 'Op_run__tight')).toEqual(['"." ~"" n:<name>']);
        expect(forms(g, 'Op_one__none')).toEqual([
            'open(() (args:<name> (~"," args:<name>)*)? close(()',
            'open([) i:<name> close([)',
        ]);
        expect(forms(g, 'R__all')).toEqual([
            'h:<name> (~"" ops:(@Op_one__none | @Op_run__tight))+',
        ]);
        expectSame(
            f,
            'R',
            ['a.b', 'a.b(c).d', 'a(b)', 'a()', 'a[x].b', 'a.b.c(d)[e]'],
            ['a.', 'a', 'a(b', 'a. b', 'a .b', 'a[x y]'],
        );
    });

    test('...x:**R as a whole list needs two entries, from one run or two', () => {
        const f = fixture(
            cst({
                R: ['["" ...parts:**Part]'],
                Part: ['["" "!" n:id]', '["" n:id]', '["" ["[" i:id]]'],
            }),
        );
        const g = f.lower('R');
        expect(forms(g, 'R__all')).toHaveLength(1);
        // A lone entry is not a list, so `a` and `[b]` alone are out, though each is a run.
        expectSame(f, 'R', ['!a', 'a[b]', '!a!b', '!a[b]', 'a[b][c]'], ['a', '[b]', '!', '!a!'], {
            minAccepted: 1,
        });
    });

    test('a run of lone spread items reads one entry in one unit and several in a run', () => {
        const f = fixture(
            cst({
                R: ['["" h:id ...ops:**Op]'],
                Op: ['["" ...calls:Call]', '["" "." n:id]'],
                Call: ['["(," ...args:id]'],
            }),
        );
        const g = f.lower('R');
        expect(forms(g, 'Op_one__none')).toEqual(['calls:@Call__none']);
        expect(forms(g, 'Op_run__tight')).toEqual([
            'calls:@Call__none (~"" calls:@Call__none)+',
            '"." ~"" n:<name>',
        ]);
        expectSame(f, 'R', ['a(b)', 'a(b)(c)', 'a.b(c)', 'a(b).c(d)(e)'], ['a.', 'a(b', 'a.(b)'], {
            minAccepted: 2,
        });
    });

    test('...x:(a b) repeats a group, as the infix tail of an operator does', () => {
        const f = fixture(cst({ R: ['[" " l:id ...r:(op:op x:id)]'] }));
        expect(forms(f.lower('R'), 'R__all')).toEqual([
            'l:<name> (~" " op:<operator> ~" " x:<name>)+',
        ]);
        expectSame(
            f,
            'R',
            ['a + b', 'a + b - c', 'a + b - c * d'],
            ['a', 'a b', 'a +', 'a + b -', 'a + b c'],
            { minAccepted: 1 },
        );
    });

    test('...x:(a b) before other items repeats until its first item does not match', () => {
        const f = fixture(cst({ R: ['[" " l:id ...r:("+" x:id) "->" ...y:*S]'], S: ['x:id'] }));
        expect(forms(f.lower('R'), 'R__all')).toEqual([
            'l:<name> (~" " "+" ~" " x:<name>)* ~" " "->" ~" " y:@S__space_colon_tight',
        ]);
        expectSame(
            f,
            'R',
            ['a -> b', 'a + b -> c', 'a + b + c -> d'],
            ['a', 'a + b', 'a + -> b', 'a + b c -> d', '+ a -> b', 'a b -> c', 'a + b + c'],
        );
    });
});

describe('wrappers', () => {
    test('every kind has its tokens, including the angle and the paired forms', () => {
        const f = fixture(
            cst({
                Any: ['r:Round', 'r:Square', 'r:Curly', 'r:Vec', 'r:Generic'],
                Round: ['["(," ...a:id]'],
                Square: ['["[" a:id]'],
                Curly: ['["{" a:id]'],
                Vec: ['["[:" ["," ...a:id]]'],
                Generic: ['["" n:id ["<," ...a:id]]'],
            }),
        );
        const g = f.lower('Any');
        expect(forms(g, 'Vec__all')).toEqual(['open([:) (a:<name> (~"," a:<name>)*)? close([:)']);
        expect(forms(g, 'Generic__all')).toEqual([
            'n:<name> ~"" open(<) (a:<name> (~"," a:<name>)*)? close(<)',
        ]);
        expectSame(
            f,
            'Any',
            ['(a)', '(a, b)', '()', '[a]', '{a}', '[:a, b:]', '[: :]', 'Box<a>', 'Box<a, b>'],
            ['[a, b]', '{a, b}', 'Box <a>', '(a b)', '<a>', 'Box<>'],
        );
    });

    test('a wrapper that holds one spread list takes none, one or many items', () => {
        const f = fixture(
            cst({
                R: ['["(," ...args:Item]'],
                Item: ['[" " "k" x:id]', 'x:id'],
            }),
        );
        const g = f.lower('R');
        expect(forms(g, 'R__all')).toEqual([
            'open(() (args:@Item__space_colon_tight (~"," args:@Item__space_colon_tight)*)? close(()',
        ]);
        expectSame(
            f,
            'R',
            ['()', '(a)', '(a, b)', '(k a)', '(k a, b, k c)', '(a,)', '(,)', '( )'],
            ['(a\nb)', '(a; b)', '(k a b)', '(a b)', '(a'],
        );
    });

    test('an empty wrapper is an open and a close, with only gaps and strays between', () => {
        const f = fixture(cst({ R: ['["("]'], S: ['["{" x:id]', '["{"]'] }));
        expect(forms(f.lower('R'), 'R__all')).toEqual(['open(() close(()']);
        expectSame(
            f,
            'R',
            ['()', '( )', '(\n)', '(/* c */)', '(// c\n)', '(,)', '(;)', '(,,)'],
            ['(a)', '[]', '('],
            { minAccepted: 1 },
        );
    });

    test('a list in a wrapper with fixed items needs a real list', () => {
        const f = fixture(cst({ R: ['["{," first:id ...rest:id]'] }));
        expect(forms(f.lower('R'), 'R__all')).toEqual([
            'open({) first:<name> (~"," rest:<name>)+ close({)',
        ]);
        expectSame(f, 'R', ['{a, b}', '{a, b, c}'], ['{a}', '{}', '{a b}']);
    });

    test('a wrapper around a rule or a nested list gives its contents every class again', () => {
        const f = fixture(
            cst({
                R: ['[" " "x" w:Wrap]'],
                Wrap: ['["{" body:Body]'],
                Body: ['[" " a:id b:id]', '[";" a:id b:id]', 'a:id'],
            }),
        );
        const g = f.lower('R');
        // The outside holds no `;`, but the contents may.
        expect(forms(g, 'Wrap__colon_tight')).toEqual(['open({) body:@Body__all close({)']);
        expect(forms(g, 'Body__all')).toHaveLength(3);
        expectSame(f, 'R', ['x {a}', 'x {a b}', 'x {a; b}'], ['x a', 'x {a, b}', 'x {a\nb}']);
    });
});

describe('the fixed order of newline, semicolon and comma', () => {
    test('nests newline, then ; then , and then whatever the layout says', () => {
        const f = fixture(
            cst({
                File: ['["\\n" ...lines:Line]', 'one:Line'],
                Line: ['[";" ...groups:Group]', 'one:Group'],
                Group: ['["," ...items:Item]', 'one:Item'],
                Item: ['[" " a:id b:id]', 'x:id'],
            }),
        );
        const g = f.lower('File');
        // Each level joins items of the next with its own gap, however the others are met.
        expect(forms(g, 'File__all')[0]).toBe('lines:@Line__all (~"\\n" lines:@Line__all)+');
        expect(forms(g, 'Line__all')[0]).toBe('groups:@Group__all (~";" groups:@Group__all)+');
        expect(forms(g, 'Group__all')[0]).toBe('items:@Item__all (~"," items:@Item__all)+');
        // `Item` needs no gap of the loose classes, so every context it is in gives the same rule.
        expect(g.rules.find((r) => r.id === 'Item__all')?.merged).toContain(
            'Item__space_colon_tight',
        );
        expectSame(
            f,
            'File',
            ['a', 'a b', 'a, b; c d, e\nf', 'a; b\nc, d', 'a b, c; d'],
            ['a b c', 'a b; c d e', 'a; b c d'],
        );
    });
});

describe('lists that are not lists', () => {
    test('a pattern of one item cannot be a list, and says why', () => {
        const f = fixture(cst({ R: ['[" " one:W]', '[" " a:id b:id]', 'x:id'], W: ['x:id'] }));
        const g = f.lower('R');
        expect(forms(g, 'R__all')).toEqual(['a:<name> ~" " b:<name>', 'x:<name>']);
        expect(g.dropped).toContainEqual(
            expect.objectContaining({ id: 'R__all', alternative: 0, reason: 'one-item-list' }),
        );
        // The ranks are those of the source, so the gap at 0 shows.
        expect(g.rules[0].alternatives.map((a) => a.rank)).toEqual([1, 2]);
        expect(g.rules[0].count).toBe(3);
        expectSame(f, 'R', ['a b', 'a'], ['a b c', '']);
    });

    test('a list of a kind that the input cannot hold is dropped', () => {
        const f = fixture(
            cst({
                R: ['[" " "go" x:Inner]'],
                Inner: ['[";" a:id b:id]', '["," a:id b:id]', 'a:id'],
            }),
        );
        const g = f.lower('R');
        expect(forms(g, 'Inner__colon_tight')).toEqual(['a:<name>']);
        const reasons = g.dropped
            .filter((d) => d.rule === 'Inner')
            .map((d) => [d.alternative, d.reason]);
        expect(reasons).toEqual([
            [0, 'separator-not-in-context'],
            [1, 'separator-not-in-context'],
        ]);
        expectSame(f, 'R', ['go a'], ['go a; b', 'go a, b'], { minAccepted: 1 });
    });

    test('a rule with no alternative left removes what needs it, and so on up', () => {
        const f = fixture(
            cst({
                Top: ['[" " "t" x:Mid]', 'x:id'],
                Mid: ['[" " "m" y:Leaf]', 'y:Leaf'],
                Leaf: ['[";" a:id b:id]'],
            }),
        );
        const g = f.lower('Top');
        expect(g.rules.map((r) => r.rule)).toEqual(['Top']);
        const dropped = g.dropped.filter((d) => d.rule === 'Top');
        expect(dropped).toEqual([
            expect.objectContaining({ alternative: 0, reason: 'no-viable-reference' }),
        ]);
        expect(dropped[0].detail).toMatch(/Mid__colon_tight/);
        expectSame(f, 'Top', ['a'], ['t m a; b'], { minAccepted: 1 });
    });

    test('an alternative that lowers to the same form as an earlier one is reported', () => {
        const f = fixture(cst({ R: ['[" " a:id b:id]', '[" " a:id b:id]', 'x:id'] }));
        const g = f.lower('R');
        expect(forms(g, 'R__all')).toHaveLength(2);
        expect(g.dropped).toContainEqual(
            expect.objectContaining({
                alternative: 1,
                reason: 'duplicate',
                detail: 'the same as alternative 0',
            }),
        );
    });
});

describe('strings and tokens', () => {
    test('a string is its quotes, text and interpolated code', () => {
        const f = fixture(
            cst({
                S: ['["\\"" t:chars]', '["\\"" h:chars ...i:**Interp]'],
                Interp: ['["\\"" v:Code t:chars]'],
                Code: ['x:id', '[" " a:id b:id]'],
            }),
        );
        const g = f.lower('S');
        expect(forms(g, 'S__all')).toEqual([
            '<quote> t:<text>? <quote>',
            '<quote> h:<text>? i:(<${> v:@Code__all <}> t:<text>?)* <quote>',
        ]);
        expectSame(
            f,
            'S',
            ['"abc"', '""', '"a${x}b"', '"${x}"', '"a${x y}b${z}c"', '"a ${x} b"'],
            ['"a${x y z}b"', '"a${}b"', '"abc', 'abc'],
        );
    });

    test('a string whose parts cannot alternate between text and code is dropped', () => {
        const f = fixture(
            cst({ S: ['["\\"" v:Code]', '["\\""]', '["\\"" t:chars]'], Code: ['x:id'] }),
        );
        const g = f.lower('S');
        expect(forms(g, 'S__all')).toEqual(['<quote> t:<text>? <quote>']);
        expect(g.dropped.map((d) => [d.alternative, d.reason])).toEqual([
            [0, 'entry-count'],
            [1, 'entry-count'],
        ]);
    });

    test('regex patterns become token classes, and literals know whether they are words or operators', () => {
        const f = fixture(
            cst({
                R: [
                    '["" "-" n:re"^[0-9]+$"]',
                    '[" " u:re"^[A-Z]" "::" l:re"^[a-z_]"]',
                    're"^0x[0-9a-fA-F]+$"',
                    '[" " "is" b:re"^true$|^false$"]',
                    '[" " "~>" o:op k:id]',
                ],
            }),
        );
        const g = f.lower('R');
        expect(forms(g, 'R__all')).toEqual([
            '"-" ~"" n:<decimal>',
            'u:<upper> ~" " "::" ~" " l:<lower>',
            '<hex>',
            '"is" ~" " b:<word-set>',
            '"~>" ~" " o:<operator> ~" " k:<name>',
        ]);
        const tokens: string[][] = [];
        const visit = (form: any): void => {
            if (form.k === 'token' && form.token.t === 'literal')
                tokens.push([form.token.text, form.token.lexeme]);
            for (const child of form.items ?? form.alternatives ?? (form.item ? [form.item] : []))
                visit(child);
        };
        g.rules[0].alternatives.forEach((a) => visit(a.form));
        expect(tokens).toEqual([
            ['-', 'operator'],
            ['::', 'operator'],
            ['is', 'word'],
            ['~>', 'operator'],
        ]);
        expectSame(
            f,
            'R',
            ['-1', 'A :: x', '0x1f', 'is true', 'is false', '~> + a'],
            ['-a', 'a :: A', 'is maybe', '~> a b'],
        );
    });
});

describe('what cannot be lowered', () => {
    const throwsFor = (rules: Record<string, string[]>, entry: string, what: RegExp) => {
        const f = fixture(cst(rules));
        let error: unknown;
        try {
            f.lower(entry);
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(UnsupportedPattern);
        expect((error as UnsupportedPattern).message).toMatch(what);
        return error as UnsupportedPattern;
    };

    test('builtin rules without a token form', () => {
        const error = throwsFor({ R: ['[" " "a" x:any]'] }, 'R', /builtin rule any/);
        expect(error).toMatchObject({ rule: 'R', alternative: 0 });
    });

    test('text outside a string', () => {
        throwsFor({ R: ['[" " "a" x:chars]'] }, 'R', /`chars` outside a string/);
    });

    test('items after a spread that takes every entry', () => {
        throwsFor({ R: ['[" " ...a:*R2 "x"]'], R2: ['x:id'] }, 'R', /after a spread/);
    });

    test('two repeated items, and a repeat before a spread', () => {
        throwsFor({ R: ['[" " ...a:id ...b:id]'] }, 'R', /two repeated items/);
        throwsFor(
            { R: ['[" " ...a:id ...b:**R2]'], R2: ['["" x:id]'] },
            'R',
            /before a \*\* spread/,
        );
    });

    test('a * or ** spread over the entries of a , or ; list', () => {
        throwsFor({ R: ['["," "a" ...b:*R2]'], R2: ['x:id'] }, 'R', /spread in a "," list/);
    });

    test('a list of only a * spread, which cannot require two entries', () => {
        throwsFor({ R: ['["" ...a:*R2]'], R2: ['x:id'] }, 'R', /only a `...x:\*R` spread/);
    });

    test('a literal that is neither a name nor an operator', () => {
        throwsFor({ R: ['[" " "a b" x:id]'] }, 'R', /neither a name nor an operator/);
    });

    test('a spread outside a list, and a group of no items', () => {
        throwsFor({ R: ['[" " "a" ...x:()]'] }, 'R', /no items/);
    });

    test('a regex with no token class', () => {
        const f = fixture(cst({ R: ['[" " "a" x:re"^[0-9]+$"]'] }));
        const other = buildTokenTable(
            defaultConfig,
            { ...f.syntax, rules: { R: [] } },
            { docComment: null },
        );
        expect(() => lowerGrammar(f.syntax, other, { entry: 'R' })).toThrow(
            /no class in the token table/,
        );
    });

    test('a rule that does not exist', () => {
        const f = fixture(cst({ R: ['[" " "a" x:Missing]'] }));
        expect(() => f.lower('R')).toThrow(/unknown rule Missing/);
        expect(() => f.lower('Nope')).toThrow(/entry rule Nope does not exist/);
    });

    test('a layout that breaks the fixed order of newline, semicolon and comma', () => {
        const bad = '@layout loose = "" < "\\n" < (":" | " ")\n@config {defaultLayout: loose}';
        const f = fixture(cst({ R: ['[" " "a" x:id]'] }, bad));
        expect(() => f.lower('R')).toThrow(LayoutOrderError);
        const aliased = '@layout same = ("\\n" | " ") < ":"\n@config {defaultLayout: same}';
        expect(() => fixture(cst({ R: ['[" " "a" x:id]'] }, aliased)).lower('R')).toThrow(
            /newline first and alone/,
        );
    });
});

describe('aliased layouts', () => {
    test('a tight alias splits a list together with space', () => {
        const header = '@layout loose = "\\n" < ":" < (" " | "")\n@config {defaultLayout: loose}';
        const f = fixture(cst({ R: ['["" a:id b:id]', '[":" k:id v:R]', 'x:id'] }, header));
        const g = f.lower('R');
        expect(forms(g, 'R__all')).toEqual([
            'a:<name> (~" " | ~"") b:<name>',
            'k:<name> ~":" v:@R__space_tight',
            'x:<name>',
        ]);
        expectSame(f, 'R', ['a b', 'a: b', 'a: b c'], ['a b c']);
    });
});

describe('the result', () => {
    const f = fixture(
        cst({
            File: ['["\\n" ...items:Item]', 'item:Item'],
            Item: ['[" " "fn" s:Sig "=" ...body:*Expr]', '[" " "let" x:id "=" ...v:*Expr]'],
            Sig: ['["" n:id a:Args]'],
            Args: ['["(," ...args:id]'],
            Expr: ['[" " l:Expr ...r:(op:op x:Atom)]', 'x:Atom', '[" " "if" c:Atom ["{" t:Atom]]'],
            Atom: ['x:id', '["(" e:Expr]', '["" f:Atom a:Args]'],
        }),
    );
    const g = f.lower('File');

    test('has plain data, every reference resolves and no rule can match nothing', () => {
        expect(JSON.parse(JSON.stringify(g))).toEqual(g);
        const ids = new Set(g.rules.map((r) => r.id));
        expect(ids.has(g.entry)).toBe(true);
        for (const rule of g.rules) {
            expect(rule.alternatives.length).toBeGreaterThan(0);
            for (const alt of rule.alternatives) {
                expect(nullable(alt.form)).toBe(false);
                expect(alt.rank).toBeGreaterThanOrEqual(0);
                expect(alt.rank).toBeLessThan(rule.count);
                walkRefs(alt.form, (ref) => expect(ids.has(ref)).toBe(true));
            }
        }
        expect(g.rules.map((r) => r.id)).toEqual([...g.rules.map((r) => r.id)].sort());
    });

    test('counts every alternative it considered once, lowered or dropped', () => {
        const lowered = g.rules.reduce((n, r) => n + r.alternatives.length, 0);
        expect(g.stats.alternatives.lowered).toBe(lowered);
        expect(g.stats.alternatives.dropped).toBe(g.dropped.filter((d) => !d.part).length);
        expect(g.stats.alternatives.considered).toBe(lowered + g.stats.alternatives.dropped);
        const byReason = g.dropped.filter((d) => !d.part).length;
        expect(Object.values(g.stats.droppedByReason).reduce((n, v) => n + (v ?? 0), 0)).toBe(
            byReason,
        );
        expect(g.stats.specializations.requested).toBeGreaterThanOrEqual(
            g.stats.specializations.viable,
        );
        expect(g.stats.specializations.viable).toBeGreaterThanOrEqual(
            g.stats.specializations.final,
        );
        expect(g.stats.specializations.final).toBe(g.rules.length);
        // Every alternative of a final rule is either lowered or reported.
        for (const rule of g.rules) {
            const seen = new Set([
                ...rule.alternatives.map((a) => a.rank),
                ...g.dropped.filter((d) => d.id === rule.id && !d.part).map((d) => d.alternative),
            ]);
            const candidates = rule.mode === 'rule' ? rule.count : seen.size;
            expect(seen.size).toBe(candidates);
        }
        expectSame(
            f,
            'File',
            ['fn f(a, b) = a + b', 'let x = (a)', 'let x = f(a)\nfn g() = 1'],
            ['fn f = a', 'let = a'],
        );
    });

    test('keeps the order of alternatives as ranks', () => {
        for (const rule of g.rules)
            expect(rule.alternatives.map((a) => a.rank)).toEqual(
                [...rule.alternatives.map((a) => a.rank)].sort((a, b) => a - b),
            );
    });

    test('is the same when the rules are written in another order', () => {
        const reversed = {
            ...f.syntax,
            rules: Object.fromEntries(Object.entries(f.syntax.rules).reverse()),
        };
        expect(lowerGrammar(reversed, f.table, { entry: 'File' })).toEqual(g);
    });

    test('merges specializations that came out the same, and says which', () => {
        const merged = g.rules.filter((r) => r.merged.length);
        expect(merged.length).toBeGreaterThan(0);
        for (const rule of merged) {
            expect(rule.merged).not.toContain(rule.id);
            for (const id of rule.merged) expect(g.rules.some((r) => r.id === id)).toBe(false);
        }
        expect(g.stats.specializations.final).toBeLessThan(g.stats.specializations.viable);
    });
});

describe('the Laminar grammar', () => {
    const table = buildTokenTable(defaultConfig, laminar, {
        docComment: { prefix: '///', notFollowedBy: '/' },
    });
    const g = lowerGrammar(laminar, table, { entry: 'File' });
    const root = resolve(import.meta.dir, '..', '..', '..');

    test('lowers, and every alternative it did not lower has a reason', () => {
        const reasons = new Set([
            'separator-not-in-context',
            'one-item-list',
            'entry-count',
            'no-viable-item',
            'no-viable-reference',
            'duplicate',
        ]);
        expect(g.rules.length).toBeGreaterThan(20);
        expect(g.stats.alternatives.lowered).toBeGreaterThan(g.stats.alternatives.dropped);
        for (const d of g.dropped) {
            expect(reasons.has(d.reason)).toBe(true);
            expect(d.detail.length).toBeGreaterThan(0);
            expect(d.alternative).toBeLessThan(laminar.rules[d.rule].length);
        }
        const ids = new Set(g.rules.map((r) => r.id));
        for (const rule of g.rules)
            for (const alt of rule.alternatives) {
                expect(nullable(alt.form)).toBe(false);
                walkRefs(alt.form, (ref) => expect(ids.has(ref)).toBe(true));
            }
    });

    test('gives every grammar rule that is reachable at least one specialization', () => {
        const rules = new Set(g.rules.map((r) => r.rule));
        for (const name of [
            'File',
            'TopItem',
            'Linear',
            'Type',
            'Pat',
            'Lens',
            'BraceBlock',
            'FnArg',
        ])
            expect(rules.has(name)).toBe(true);
    });

    test('is the same when the rules are written in another order', () => {
        const reversed = {
            ...laminar,
            rules: Object.fromEntries(Object.entries(laminar.rules).reverse()),
        };
        expect(lowerGrammar(reversed, table, { entry: 'File' })).toEqual(g);
    });

    test('lowers a smaller entry on its own', () => {
        const small = lowerGrammar(laminar, table, { entry: 'Exposures' });
        expect(small.rules.map((r) => r.rule)).toEqual(['Exposures']);
    });

    test('accepts every file that the strict matcher accepts', () => {
        const files = execFileSync('git', ['ls-files', '*.lm'], { cwd: root, encoding: 'utf8' })
            .trim()
            .split('\n');
        const interpreter = new Interpreter(g);
        let accepted = 0;
        const missed: string[] = [];
        for (const file of files) {
            const parsed = read(readFileSync(resolve(root, file), 'utf8'));
            if (!parsed || laminarStrict.parseSource('File', parsed).type !== 'success') continue;
            accepted++;
            if (!interpreter.accepts(flatten(parsed))) missed.push(file);
        }
        expect(missed).toEqual([]);
        // The comparison must cover most of the corpus.
        expect(accepted).toBeGreaterThan(files.length / 2);
    });

    test('accepts what the strict matcher accepts of sampled and damaged text, rule by rule', () => {
        for (const entry of [
            'TopItem',
            'Linear',
            'Type',
            'Pat',
            'Lens',
            'FileItem',
            'RecordItem',
        ]) {
            const lowered = lowerGrammar(laminar, table, { entry });
            const f = {
                syntax: laminar,
                strict: laminarStrict,
                table,
                lower: () => lowered,
            } as Fixture;
            const result = compare(f, entry, { seed: 5, samples: 120 });
            expect(result.missed).toEqual([]);
            expect(result.strictAccepted).toBeGreaterThan(20);
        }
    });

    test('holds no rule name of the grammar it reads', () => {
        const names = [
            'Linear',
            'BraceBlock',
            'TopItem',
            'FnArg',
            'RecordItem',
            'PatField',
            'LensOp',
        ];
        for (const file of [
            'contexts.ts',
            'lower.ts',
            'form-interpreter.ts',
            'factor.ts',
            'subsume.ts',
            'emit.ts',
            'make.ts',
        ]) {
            const text = readFileSync(resolve(import.meta.dir, file), 'utf8');
            for (const name of names) expect(text).not.toContain(name);
        }
    });
});
