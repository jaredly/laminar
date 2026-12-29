import { describe, expect, test } from 'bun:test';
import { alternatives, names, type ArmPat, type Linear, type Pat } from '../src/frontend/ast.ts';
import { Checker } from '../src/frontend/check.ts';
import type { Elaboration } from '../src/frontend/elaborated.ts';
import { verifyElaboration } from '../src/frontend/verify-elaboration.ts';
import { analyzeDocument } from '../src/language-service/analyze.ts';
import { documentSnapshot } from '../src/language-service/documents.ts';
import { lexicalBindings } from '../src/language-service/lexical.ts';
import { renameAt } from '../src/language-service/queries.ts';
import { parseSource } from '../src/parse.ts';
import { checkSource, CompileError } from './backend/checked-source.ts';

type Arm = { pat: ArmPat; body: unknown; mut?: boolean; focus?: { written: ArmPat } };

/** The value of the one item in `source`, which must parse. */
const item = (source: string) => {
    const report = parseSource(source);
    expect({ source, diagnostics: report.diagnostics }).toEqual({ source, diagnostics: [] });
    const [first] = report.items;
    if (first?.kind !== 'valid') throw new Error('expected a valid item');
    return first;
};

/** The arms of the first `match` or `catch` within `root`. */
const armsIn = (root: unknown): Arm[] => {
    const find = (node: unknown): Arm[] | undefined => {
        if (!node || typeof node !== 'object') return undefined;
        if ('cases' in node) return node.cases as Arm[];
        for (const child of Object.values(node)) {
            const found = find(child);
            if (found) return found;
        }
        return undefined;
    };
    return find(root) ?? [];
};
const arms = (source: string): Arm[] => armsIn(item(source).value);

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

const TOKEN = `type linear Token = Int
fn finish(mut token) { match token { mut Token.(n) -> n } }
`;
const THROWS = `fn g(n) {
    if n == 0 { throw A(1) } else if n == 1 { throw B(2) } else if n == 2 { throw C("x") } else { n }
}
`;
const TREE = `type List2 = [Nil, Cons(List2), Wrap(Box)]
type Box = [Box(List2)]
`;

/** What checking `source` finds: a code and where, or nothing. Lowering is not part of it. */
const checked = (source: string): [string, number, string][] => {
    const { diagnostics } = analyzeDocument({
        document: documentSnapshot('untitled:main.lm', 1, source),
        source: { id: '/workspace/main.lm', path: '/workspace/main.lm' },
        configurationRevision: 1,
    });
    return diagnostics.map((d) => [d.code, d.primary?.span.start ?? -1, d.message]);
};

/** The arms of a source with `«A | B» -> body;;` written as an arm for each pattern. */
const writtenOut = (source: string) =>
    source.replace(
        /«(mut )?(.*?)» -> ([^]*?);;/g,
        (_, mut = '', pats, body) =>
            (pats as string)
                .split(' | ')
                .map((pat) => `${mut}${pat} -> ${body}`)
                .join('; ') + ';',
    );
const asOneArm = (source: string) => source.replace(/«|»/g, '').replaceAll(';;', ';');

describe('checking an arm with alternatives', () => {
    // An arm of alternatives that all bind the same names at the same types, and that are all of
    // use, is accepted when, and only when, the arms it stands for are. Each of these is checked
    // both ways, and refused with the same code unless a second one is given.
    const accepted: Record<string, string> = {
        structural: 'fn f(v: [A(Int), B(Int)]) { match v { «A(x) | B(x)» -> x;; } }',
        inferred: 'fn f(v) { match v { «A(x) | B(x)» -> x + 1;; } }\nfn h() { f(B(2)) }',
        'names in another order':
            'fn f(v: [A(Int, String), B(String, Int)]) { match v { «A(n, s) | B(s, n)» -> { let _ = s\n n };; } }',
        nominal:
            'type T<a> = [A(a), B(a), C]\nfn f(v: T<Int>) { match v { «A(x) | T.B(x)» -> x;; C -> 0 } }',
        'a prefixed match':
            'type T<a> = [A(a), B(a), C]\nfn f(v) { match v T.{ «A(x) | B(x)» -> x;; C -> 0 } }',
        'nested patterns':
            'fn f(v: [A(Option<Int>), B({n: Int})]) { match v { «A(Some(x)) | B({n: x})» -> x;; A(None) -> 0 } }',
        'a recursive type':
            'type Tree = [Leaf(Int), Node(Tree, Tree)]\nfn f(t: Tree) { match t { «Node(Leaf(a), _) | Node(_, Leaf(a)) | Leaf(a)» -> a;; Node(l, _) -> f(l) } }',
        literals: 'fn f(v) { match v { «1 | 2 | 3» -> true;; _ -> false } }',
        'lists of some lengths':
            'fn f(v: List<Int>) { match v { «[] | [_]» -> 1;; [_, ..._] -> 2 } }',
        'a wildcard that adds something':
            'fn f(v: [A(Int), B(Int), C]) { match v { «A(1) | _» -> 1;; } }',
        'functions of one type':
            'fn f(v: [A((Int) => Int), B((Int) => Int)]) { match v { «A(g) | B(g)» -> g(1);; } }',
        'a closure that takes a name with it':
            TOKEN +
            'fn f(mut v: [A(Token), B(Token)]) { match v { «mut A(x) | B(x)» -> { let mut g = fn () { finish(x) }\n g() };; } }',
        'a `...rest` arm after it':
            'fn f(v: [A(Int), B(Int), C(Int)]) { match v { «A(x) | B(x)» -> x;; ...r -> match r { C(n) -> n } } }',
        'a linear payload':
            TOKEN +
            'fn f(mut v: [A(Token, Int), B(Int, Token)]) { match v { «mut A(x, _) | B(_, x)» -> finish(x);; } }',
        'an outer linear value':
            TOKEN +
            'fn f(v: [A, B, C], mut t) { match v { «A | B» -> finish(t);; C -> finish(t) } }',
        'a catch, with the rest thrown on':
            THROWS +
            'fn f(n) { try g(n) catch { «A(x) | B(x)» -> x;; } }\nfn h() { try f(1) catch { C(_) -> 0 } }',
        'a catch of part of a payload, thrown on':
            THROWS +
            'fn f(n) { try g(n) catch { «A(1) | B(_)» -> 0;; } }\nfn h() { try f(1) catch { C(_) -> 0; A(_) -> 1 } }',
        'a catch of a payload by several patterns':
            'fn g(n) { if n == 0 { throw A(true) } else { throw B(1) } }\nfn f(n) { try g(n) catch { A(true) -> 1; «A(false) | B(_)» -> 0;; } }\nfn h() { f(1) + 1 }',
        'a catch with `...rest`':
            THROWS +
            'fn f(n) { try g(n) catch { «A(x) | B(x)» -> x;; ...r -> match r { C(_) -> 0 } } }',
        'a catch with `...rest` after part of a payload':
            THROWS +
            'fn f(n) { try g(n) catch { «A(1) | B(_)» -> 1;; ...r -> match r { C(_) -> 0; A(x) -> x } } }',
        'a catch of an open row':
            'fn f(h) { try h() catch { «A(x) | B(x)» -> x;; } }\nfn t() { throw C("x") }\nfn u() { try f(t) catch { C(_) -> 0 } }',
        'a catch around recursion':
            'fn f(n) { if n == 0 { throw A(1) } else if n == 1 { throw B(2) } else { try f(n - 1) catch { «A(x) | B(x)» -> x;; } } }',
        'a borrowed match, with other parts around the names':
            'fn f(mut ~v: mut ~[A(Int, String), B(String, Bool, Int)]) { match ~v { «A(n, s) | B(s, _, n)» -> { n = 1\n s = "x" };; } }',
        'a borrowed match that passes over a linear part':
            TOKEN +
            'fn f(mut ~v: mut ~[A(Token, Int), B(Int, Token)]) { match ~v { «A(_, x) | B(x, _)» -> { x = 3 };; } }',
        'a borrowed match that changes a type':
            'type T<a, b> = [A(a), B(b)]\n{ let mut v = T.A(1)\n match ~v { «A(x) | B(x)» -> { let _ = x := "s"\n () };; }\n v }',
        'a read-only borrowed match':
            'fn f(~v: ~[A(Int), B(Int)]) { match ~v { «A(x) | B(x)» -> !x + 1;; } }',
        'a lens match':
            'fn f(mut ~v: mut ~[A(Int, Int), B(Int)]) ~{ match ~v { «A(_, x) | B(x)» -> x;; } }',
        'a lens match on a value':
            'fn f(b: [A, B, C], mut ~x: mut ~Int, mut ~y: mut ~Int) ~{ match b { «A | B» -> x;; C -> y } }',
        'a recursive part that can be replaced':
            TREE +
            'fn f(mut ~v: mut ~List2) { match ~v { «Cons(r) | Wrap(Box(r))» -> { r = Nil };; Nil -> () } }',
    };
    for (const [name, source] of Object.entries(accepted))
        test(`accepts ${name}`, () => {
            expect(writtenOut(source)).not.toContain('«');
            expect({ source, found: checked(writtenOut(source)) }).toEqual({ source, found: [] });
            expect({ source, found: checked(asOneArm(source)) }).toEqual({ source, found: [] });
        });

    const refused: Record<string, [source: string, code: string, apart?: string]> = {
        'a missing case': [
            'fn f(v: [A(Int), B(Int), C]) { match v { «A(x) | B(x)» -> x;; } }',
            'non-exhaustive-match',
        ],
        'part of a case missing': [
            'fn f(v: [A(Option<Int>), B(Int)]) { match v { «A(Some(x)) | B(x)» -> x;; } }',
            'non-exhaustive-match',
        ],
        'a case left to `...rest` that it takes only part of': [
            'fn f(v: [A(Int), B(Int), C(Int)]) { match v { «A(1) | B(_)» -> 1;; ...r -> match r { C(n) -> n } } }',
            'non-exhaustive-match',
        ],
        'a linear value nothing consumes': [
            TOKEN + 'fn f(mut v: [A(Token), B(Token)]) { match v { «mut A(x) | B(x)» -> ();; } }',
            'linear-unconsumed',
        ],
        'a linear value consumed twice': [
            TOKEN +
                'fn f(mut v: [A(Token), B(Token)]) { match v { «mut A(x) | B(x)» -> finish(x) + finish(x);; } }',
            'use-after-move',
        ],
        'a linear value that only a later pattern drops': [
            TOKEN + 'fn f(mut v: [A(Int), B(Token)]) { match v { «A(_) | B(_)» -> ();; } }',
            'linear-unconsumed',
        ],
        'a linear field that only a later pattern leaves out': [
            TOKEN +
                'fn f(mut v: [A({x: Token}), B({x: Token, y: Token})]) { match v { «mut A({x}) | B({x})» -> finish(x);; } }',
            'linear-unconsumed',
        ],
        'a linear value in an arm that is not `mut`': [
            TOKEN + 'fn f(mut v: [A(Token), B(Token)]) { match v { «A(x) | B(x)» -> ();; } }',
            'linear-plain',
        ],
        'an outer linear value that only this arm consumes': [
            TOKEN + 'fn f(v: [A, B, C], mut t) { match v { «A | B» -> finish(t);; C -> 0 } }',
            'linear-unconsumed',
        ],
        'a throw that would lose what it binds': [
            TOKEN +
                'fn f(mut v: [A(Token), B(Token)]) { match v { «mut A(x) | B(x)» -> { throw Bad\n finish(x) };; } }',
            'linear-live-at-throw',
        ],
        'an error that is never thrown, in a later pattern': [
            THROWS + 'fn f(n) { try g(n) catch { «A(x) | Bb(x)» -> x;; } }',
            'unreachable-catch',
        ],
        'an error whose payload it takes only part of': [
            THROWS +
                'fn f(n) { try g(n) catch { «A(1) | B(_)» -> 0;; } }\nfn h() { try f(1) catch { C(_) -> 0; A(_) -> 0; B(_) -> 0 } }',
            'unreachable-catch',
        ],
        'a borrowed part moved out and not put back': [
            'fn f(mut ~v: mut ~[A(String), B(String)]) { match ~v { «A(x) | B(x)» -> x;; } }',
            'unrestored-lens',
        ],
        'a write to what is only lent to be read': [
            'fn f(~v: ~[A(Int), B(Int)]) { match ~v { «A(x) | B(x)» -> { x = 3 };; } }',
            'readonly-lens-write',
        ],
        'the owner used while a part is borrowed': [
            'fn f(mut ~v: mut ~[A(Int), B(Int)]) { match ~v { «A(x) | B(x)» -> { v = A(1)\n x = 1 };; } }',
            'use-while-borrowed',
        ],
        'one borrowed part lent twice': [
            'fn two(mut ~a, mut ~b) { a = 1\n b = 2 }\nfn f(mut ~v: mut ~[A(Int), B(Int)]) { match ~v { «A(x) | B(x)» -> two(~x, ~x);; } }',
            'alias-conflict',
        ],
        'a type changed that a structural case holds': [
            'fn f(mut ~v: mut ~[A(Int), B(Int)]) { match ~v { «A(x) | B(x)» -> { let _ = x := "s"\n () };; } }',
            'union-borrow-retype',
        ],
        'a type changed that the patterns hold in different places': [
            'type T<a, b> = [A(a), B(b, a)]\n{ let mut v = T.A(1)\n match ~v { «A(x) | B(x, _)» -> { let _ = x := "s"\n () };; }\n v }',
            'type-mismatch',
            'branch-state',
        ],
        'a part of a fixed spine replaced, in the first pattern': [
            TREE +
                '{ let mut b = List2.Nil\n let v = ~List2.Cons(b)\n match ~v { «Cons(r) | Wrap(Box(r))» -> { r = Nil };; Nil -> () } }',
            'not-replaceable',
        ],
        'a part of a fixed spine replaced, in a later pattern': [
            TREE +
                '{ let mut b = List2.Nil\n let v = ~List2.Cons(b)\n match ~v { «Wrap(Box(r)) | Cons(r)» -> { r = Nil };; Nil -> () } }',
            'not-replaceable',
        ],
    };
    for (const [name, [source, code, apart = code]] of Object.entries(refused))
        test(`refuses ${name}`, () => {
            expect(writtenOut(source)).not.toContain('«');
            expect(checked(writtenOut(source)).map(([found]) => found)).toEqual([apart]);
            expect(checked(asOneArm(source)).map(([found]) => found)).toEqual([code]);
        });

    /** `^` is before the place that the message is about. */
    const own: [name: string, marked: string, code: string, message: string][] = [
        [
            'a name of another type',
            'fn f(v: [A(Int), B(Int), C(String)]) { match v { A(x) | B(x) | C(^x) -> 1 } }',
            'type-mismatch',
            '`x` is `String` in this pattern, but `Int` in the first pattern of the arm',
        ],
        [
            'a name of another type in a `catch`',
            THROWS + 'fn f(n) { try g(n) catch { A(x) | C(^x) -> 1 } }',
            'type-mismatch',
            '`x` is `String` in this pattern, but `Int` in the first pattern of the arm',
        ],
        [
            'a name of another type in a borrowed match',
            'fn f(mut ~v: mut ~[A(Int), C(String)]) { match ~v { A(x) | C(^x) -> () } }',
            'type-mismatch',
            '`x` is `String` in this pattern, but `Int` in the first pattern of the arm',
        ],
        [
            'names that trade types',
            'fn f(v: [A(Int, String), B(Int, String)]) { match v { A(n, s) | B(s, ^n) -> 1 } }',
            'type-mismatch',
            '`n` is `String` in this pattern, but `Int` in the first pattern of the arm',
        ],
        [
            'a name only a later pattern binds',
            'fn f(v: [A(Int), B(Int)]) { match v { A(_) | B(^y) -> 1 } }',
            'or-pattern-names',
            'This pattern binds `y`, but the first pattern of the arm does not',
        ],
        [
            'a name only the first pattern binds',
            'fn f(v: [A(Int), B, C(Int)]) { match v { A(x) | C(x) | ^B -> 1 } }',
            'or-pattern-names',
            'This pattern does not bind `x`, but the first pattern of the arm does',
        ],
        [
            'a name that a borrowed match binds once',
            'fn f(mut ~v: mut ~[A(Int), B(Int)]) { match ~v { A(x) | ^B(_) -> () } }',
            'or-pattern-names',
            'This pattern does not bind `x`',
        ],
        [
            'a name twice in one pattern',
            'fn f(mut ~v: mut ~[A(Int), B(Int, Int)]) { match ~v { A(x) | B(x, ^x) -> () } }',
            'duplicate-pattern',
            'Duplicate pattern name x',
        ],
        [
            'a repeated pattern',
            'fn f(v: [A(Int), B(Int)]) { match v { A(x) | B(x) | ^A(x) -> x } }',
            'repeated-pattern',
            'The patterns before this one',
        ],
        [
            'a repeated pattern of a `catch`',
            THROWS + 'fn f(n) { try g(n) catch { A(_) | ^A(1) -> 1 } }',
            'repeated-pattern',
            'The patterns before this one',
        ],
        [
            'a repeated literal',
            'fn f(v: Int) { match v { 1 | 16 | ^0x10 -> 1; _ -> 2 } }',
            'repeated-pattern',
            'The patterns before this one',
        ],
        [
            'a pattern that several others cover between them',
            'fn f(a: Bool, b: Bool) { match (a, b) { (true, _) | (false, true) | ^(_, true) -> 1; _ -> 2 } }',
            'repeated-pattern',
            'The patterns before this one',
        ],
        [
            'an arm whose patterns the arms before it cover',
            'fn f(v: [A(Int), B(Bool)]) { match v { B(true) -> 1; A(_) -> 2; B(false) -> 3; ^A(_) | B(_) -> 4 } }',
            'unreachable-arm',
            'Nothing reaches this arm',
        ],
        [
            'such an arm of a `catch`',
            THROWS + 'fn f(n) { try g(n) catch { A(_) | B(_) -> 1; ^A(1) | B(2) -> 2 } }',
            'unreachable-arm',
            'Nothing reaches this arm',
        ],
        [
            'such an arm of a borrowed match',
            'fn f(mut ~v: mut ~[A(Int), B(Int)]) { match ~v { other -> (); ^A(_) | B(_) -> () } }',
            'unreachable-arm',
            'Nothing reaches this arm',
        ],
    ];
    for (const [name, marked, code, message] of own)
        test(`refuses ${name}`, () => {
            const at = marked.indexOf('^');
            expect(checked(marked.replace('^', ''))).toEqual([
                [code, at, expect.stringContaining(message)],
            ]);
        });

    test('a pattern that an arm before covers is fine beside one that is not', () => {
        for (const source of [
            'fn f(v: [A(Int), B(Int)]) { match v { A(_) -> 1; A(_) | B(_) -> 2 } }',
            'fn f(v: Int) { match v { 1 -> 1; 1 | 2 -> 2; _ -> 3 } }',
            THROWS + 'fn f(n) { try g(n) catch { A(_) -> 1; A(_) | B(_) -> 2 } }',
        ])
            expect(checked(source)).toEqual([]);
    });
});

describe('what the elaboration has of an arm with alternatives', () => {
    const elaborated = (source: string) => {
        const { value } = item(source);
        const elaboration = JSON.parse(
            JSON.stringify(new Checker().check(value as Linear).elaboration),
        ) as Elaboration;
        verifyElaboration(elaboration);
        const nodes = new Map(elaboration.nodes.map((n) => [n.id, n]));
        const at = (id: string | undefined) => nodes.get(id!)!.loc;
        return { elaboration, nodes, at };
    };

    test('one binding for each name, which every pattern refers to', () => {
        const source =
            'fn (v: [A(Int, String), B(String, Int)]) { match v { A(n, s) | B(s, n) -> (s, n) } }';
        const { elaboration, at } = elaborated(source);
        const bound = elaboration.bindings.filter((b) => b.alternatives);
        expect(bound.map((b) => [b.name, at(b.declaration), b.alternatives!.map(at)])).toEqual([
            ['n', source.indexOf('n, s)'), [source.indexOf('n) ->')]],
            ['s', source.indexOf('s) |'), [source.indexOf('s, n) ->')]],
        ]);
        expect(bound.map((b) => [b.kind, b.path])).toEqual([
            ['local', []],
            ['local', []],
        ]);
        const scope = elaboration.scopes.find((s) => s.bindings.includes(bound[0]!.id))!;
        expect(scope.bindings).toEqual(bound.map((b) => b.id));
        expect(elaboration.branches[0]!.arms.length).toBe(1);
    });

    test('a borrowed arm lends one view, of its names in order, and says what each leaves', () => {
        const source =
            'fn (mut ~v: mut ~[A(Int, String), B(String, Bool, Int)]) { match ~v { A(n, s) | B(s, _, n) -> { n = 1 } } }';
        const { elaboration, nodes } = elaborated(source);
        const bound = elaboration.bindings.filter((b) => b.alternatives);
        expect(bound.map((b) => [b.name, b.kind, b.path])).toEqual([
            ['n', 'alias', [0]],
            ['s', 'alias', [1]],
        ]);
        const loans = elaboration.borrows.filter((b) => b.owners);
        expect(loans.length).toBe(1);
        expect(bound.map((b) => [b.place, b.borrow])).toEqual(
            bound.map(() => [loans[0]!.place, loans[0]!.id]),
        );
        const [arm] = armsIn((elaboration.source as Linear & { type: 'fn' }).body);
        const written = arm!.focus!.written as ArmPat & { nodeId: string };
        expect(loans[0]!.node).toBe(written.nodeId);
        const left = [written, ...alternatives(written)].map(
            (p) => nodes.get((p as { nodeId: string }).nodeId)!.type,
        );
        expect(left[0]!.tag).toBe('plain');
        expect(left).toEqual([left[0], left[0], left[0]]);
    });

    test('the verifier refuses one whose patterns do not refer to its bindings', () => {
        const { elaboration } = elaborated(
            'fn (v: [A(Int), B(Int)]) { match v { A(n) | B(n) -> n } }',
        );
        const bound = elaboration.bindings.find((b) => b.alternatives)!;
        const { alternatives: others } = bound;
        delete bound.alternatives;
        expect(() => verifyElaboration(elaboration)).toThrow('bind different names');
        bound.alternatives = others;
        verifyElaboration(elaboration);
        elaboration.nodes.find((n) => n.id === others![0])!.type = {
            tag: 'plain',
            value: { tag: 'con', name: 'Bool', args: [] },
        };
        expect(() => verifyElaboration(elaboration)).toThrow('at different types');
    });
});

test('a name of several patterns is one symbol, renamed everywhere', () => {
    const text = 'fn f(v: [A(Int), B(Int)]) {\n    match v { A(m) | B(m) -> m + 1 }\n}\n';
    const source = { id: '/workspace/main.lm', path: '/workspace/main.lm' };
    const analyze = (text: string) =>
        analyzeDocument({
            document: documentSnapshot('untitled:main.lm', 1, text),
            source,
            configurationRevision: 1,
        });
    const analysis = analyze(text);
    const at = [text.indexOf('m) |'), text.indexOf('m) ->'), text.indexOf('m + 1')];
    for (const offset of at)
        expect(
            renameAt(analysis, analysis.units[0]!, offset, 'held', 1).map(({ span }) => span.start),
        ).toEqual(at);
    const short = 'fn f(v: [A(Int), B({m: Int})]) {\n    match v { A(m) | B({m}) -> m + 1 }\n}\n';
    const other = analyze(short);
    expect(() => renameAt(other, other.units[0]!, short.indexOf('m + 1'), 'held', 1)).toThrow(
        'safely',
    );
});

// Phase 3 of docs/plans/catch-or-patterns-plan.md replaces this with what they do when run.
test('until alternatives are lowered, a program that has them does not compile', () => {
    for (const source of [
        'fn f(v: [A(Int), B(Int)]) { match v { A(x) | B(x) -> x } }',
        THROWS + 'fn f(n) { try g(n) catch { A(x) | B(x) -> x } }',
        'fn f(mut ~v: mut ~[A(Int), B(Int)]) { match ~v { A(x) | B(x) -> { x = 1 } } }',
        'fn f(mut ~v: mut ~[A(Int), B(Int)]) ~{ match ~v { A(x) | B(x) -> x } }',
    ]) {
        let error: unknown;
        try {
            checkSource(source);
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(CompileError);
        expect((error as CompileError).diagnostics.map((d) => [d.stage, d.code])).toEqual([
            ['backend', 'typed-lowering'],
        ]);
    }
});
