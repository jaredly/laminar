import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { syntax } from '../../src/frontend/laminar-syntax.ts';
import { isDocLine } from '../../src/frontend/doc-comments.ts';
import { b, re, type Pat } from '../grammar-lexer.ts';
import { defaultConfig, scanSource, type SourceToken } from '../lexer.ts';
import type { SyntaxDescription } from '../highlight-metadata.ts';
import { buildTokenTable, type TokenTable } from './tokens.ts';

// The Laminar doc-comment spelling. The generator takes it from the caller.
const docComment = { prefix: '///', notFollowedBy: '/' };
const table = buildTokenTable(defaultConfig, syntax, { docComment });

type Token = { kind: SourceToken['kind']; cls: string; start: number; end: number };

// The tokenizer below reads only `table`. It is a second reader of the lexical rules, so it must
// agree with `scanSource`, and it uses no part of lexer.ts except to compare with it.
const sticky = new Map<string, RegExp>();
const at = (source: string, text: string, i: number): string | undefined => {
    let rx = sticky.get(source);
    if (!rx) sticky.set(source, (rx = new RegExp(source, 'uy')));
    rx.lastIndex = i;
    const match = rx.exec(text);
    return match && match[0].length ? match[0] : undefined;
};
const whole = (source: string, text: string) => new RegExp(`^(?:${source})$`, 'u').test(text);

/** Tokenize from the table alone, in scanSource's vocabulary plus a finer `cls`. */
export function tokenize(t: TokenTable, text: string): Token[] {
    const tokens: Token[] = [];
    const emit = (start: number, end: number, kind: Token['kind'], cls: string) => {
        if (end > start) tokens.push({ kind, cls, start, end });
        return end;
    };
    const strings = t.strings;
    const braceWrapper = t.wrappers.find((w) => w.close === strings?.interpolation.close);
    type Mode = { code: boolean; braces: number; closers: string[] };
    const modes: Mode[] = [{ code: true, braces: 0, closers: [] }];
    const closeDelimiter = (mode: Mode, expected: string) => {
        const index = mode.closers.lastIndexOf(expected);
        if (index !== -1) mode.closers.length = index;
    };
    const commentClass = (start: number) => {
        const doc = t.comments.doc;
        if (!doc || !text.startsWith(doc.prefix, start)) return 'comment';
        if (text.startsWith(doc.notFollowedBy, start + doc.prefix.length)) return 'comment';
        const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        return /^\s*$/.test(text.slice(lineStart, start)) ? 'doc-comment' : 'comment';
    };
    let i = 0;
    while (i < text.length) {
        const mode = modes.at(-1)!;
        if (!mode.code) {
            const s = strings!;
            if (text.startsWith(s.escape.prefix, i)) {
                const escape = at(s.escape.source, text, i);
                let end: number;
                if (escape) end = i + escape.length;
                else {
                    const next = text.codePointAt(i + 1);
                    end = Math.min(
                        text.length,
                        i + 1 + (next !== undefined && next > 0xffff ? 2 : 1),
                    );
                }
                i = emit(i, end, 'escape', 'escape');
            } else if (text.startsWith(s.interpolation.open, i)) {
                i = emit(i, i + s.interpolation.open.length, 'punctuation', 'interpolation-open');
                modes.push({ code: true, braces: 0, closers: [] });
            } else if (text.startsWith(s.quote, i)) {
                i = emit(i, i + s.quote.length, 'string', 'quote');
                modes.pop();
            } else {
                let end = i;
                while (end < text.length) {
                    const run = at(s.text.source, text, end);
                    if (!run || s.text.stopBefore.some((stop) => text.startsWith(stop, end))) break;
                    end += run.length;
                }
                i = emit(i, Math.max(end, i + 1), 'string', 'text');
            }
            continue;
        }
        const ch = text[i];
        const space = at(t.whitespace, text, i);
        if (space) {
            let end = i;
            while (end < text.length && at(t.whitespace, text, end))
                end += at(t.whitespace, text, end)!.length;
            i = emit(i, end, 'whitespace', 'whitespace');
            continue;
        }
        const line = t.comments.line && at(t.comments.line.source, text, i);
        if (line) {
            i = emit(i, i + line.length, 'comment', commentClass(i));
            continue;
        }
        const block = t.comments.block;
        if (block && text.startsWith(block.start, i)) {
            const closed = at(block.source, text, i);
            if (closed) {
                i = emit(i, i + closed.length, 'comment', commentClass(i));
                continue;
            }
            if (block.unterminated === 'end-of-file') {
                i = emit(i, text.length, 'comment', 'comment');
                continue;
            }
        }
        if (strings && text.startsWith(strings.quote, i)) {
            i = emit(i, i + strings.quote.length, 'string', 'quote');
            modes.push({ code: false, braces: 0, closers: [] });
            continue;
        }
        if (
            strings &&
            ch === strings.interpolation.close &&
            modes.length > 1 &&
            mode.braces === 0
        ) {
            i = emit(i, i + 1, 'punctuation', 'interpolation-close');
            modes.pop();
            continue;
        }
        const pairOpen = t.wrappers.find((w) => w.paired?.open === text.slice(i, i + 2));
        if (pairOpen) {
            mode.closers.push(pairOpen.paired!.close);
            if (pairOpen.open === braceWrapper?.open) mode.braces++;
            i = emit(i, i + 2, 'punctuation', 'wrapper');
            continue;
        }
        const pairClose = t.wrappers.find((w) => w.paired?.close === text.slice(i, i + 2));
        if (pairClose) {
            closeDelimiter(mode, pairClose.paired!.close);
            if (pairClose.close === braceWrapper?.close) mode.braces--;
            i = emit(i, i + 2, 'punctuation', 'wrapper');
            continue;
        }
        if (t.punctuation.includes(ch)) {
            const opener = t.wrappers.find((w) => w.open === ch);
            const closer = t.wrappers.find((w) => w.close === ch);
            if (opener) mode.closers.push(opener.close);
            else if (closer) closeDelimiter(mode, ch);
            if (ch === braceWrapper?.open) mode.braces++;
            if (ch === braceWrapper?.close) mode.braces--;
            i = emit(i, i + 1, 'punctuation', 'punctuation');
            continue;
        }
        if (ch === ':' && !at(t.operators.colonOperator.followedBy, text, i + 1)) {
            i = emit(i, i + 1, 'punctuation', 'colon');
            continue;
        }
        if (t.angles && ch === t.angles.close && mode.closers.at(-1) === t.angles.close) {
            mode.closers.pop();
            i = emit(i, i + 1, 'punctuation', 'angle-close');
            continue;
        }
        const name = at(t.names.source, text, i);
        let op: string | undefined;
        if (!name) {
            const run = at(t.operators.source, text, i);
            if (run) {
                let length = run.length;
                for (let k = i + 1; k < i + run.length; k++)
                    if (t.operators.cutBefore.some((cut) => text.startsWith(cut, k))) {
                        length = k - i;
                        break;
                    }
                op = text.slice(i, i + length);
            }
        }
        if (op && t.angles) {
            const { open, prefixes } = t.angles;
            const opensAngle =
                op === open ||
                (op.startsWith(open) && prefixes.some((p) => op!.startsWith(p, open.length)));
            const last = tokens.at(-1);
            if (
                opensAngle &&
                last?.kind === 'identifier' &&
                last.end === i &&
                new RegExp(`^[${t.angles.afterName.first}]`).test(text.slice(last.start, last.end))
            ) {
                mode.closers.push(t.angles.close);
                i = emit(i, i + open.length, 'punctuation', 'angle-open');
                continue;
            }
        }
        if (name) {
            const cls = t.names.classes.find(
                (c) =>
                    (!c.whole || whole(c.whole, name)) &&
                    (!c.first || new RegExp(`^[${c.first}]`, 'u').test(name)),
            );
            i = emit(
                i,
                i + name.length,
                cls?.kind === 'number' ? 'number' : 'identifier',
                cls?.id ?? 'name',
            );
            continue;
        }
        if (op) {
            i = emit(i, i + op.length, 'operator', 'operator');
            continue;
        }
        if (t.chars && ch === t.chars.quote) {
            const valid = at(t.chars.source, text, i);
            const length = valid ? valid.length : at(t.chars.fallback, text, i)!.length;
            i = emit(i, i + length, 'string', 'char');
            continue;
        }
        i = emit(i, i + (text.codePointAt(i)! > 0xffff ? 2 : 1), 'unknown', 'unknown');
    }
    return tokens;
}

// scanSource and the table use the same kinds, except for the differences listed here.
const intentional = [
    {
        cls: 'hex',
        scan: 'identifier',
        table: 'number',
        reason:
            'scanSource calls only decimal digit runs numbers. The grammar treats 0x hex literals ' +
            'as numbers, so the table does too.',
    },
] as const;

type Difference = { start: number; end: number; expected: string; actual: string; cls: string };

/** Compare the table's tokens with scanSource, offset by offset. Returns the differences. */
const compare = (source: string) => {
    const expected = scanSource(source);
    const actual = tokenize(table, source);
    const problems: string[] = [];
    const differences: Difference[] = [];
    if (expected.length !== actual.length) {
        problems.push(`token count ${actual.length}, scanSource ${expected.length}`);
        const first = expected.findIndex(
            (t, k) => t.start !== actual[k]?.start || t.end !== actual[k]?.end,
        );
        if (first >= 0) problems.push(`first offset difference at token ${first}`);
        return { problems, differences };
    }
    expected.forEach((want, k) => {
        const got = actual[k];
        if (want.start !== got.start || want.end !== got.end) {
            problems.push(`offsets ${want.start}-${want.end} vs ${got.start}-${got.end}`);
            return;
        }
        if (want.kind !== got.kind) {
            const listed = intentional.find(
                (d) => d.cls === got.cls && d.scan === want.kind && d.table === got.kind,
            );
            if (!listed)
                problems.push(
                    `${JSON.stringify(source.slice(want.start, want.end))} is ${got.kind} ` +
                        `(${got.cls}), scanSource says ${want.kind}`,
                );
            else differences.push({ ...want, expected: want.kind, actual: got.kind, cls: got.cls });
        }
        if (want.kind === 'comment' && isDocLine(source, want) !== (got.cls === 'doc-comment'))
            problems.push(`doc classification differs at ${want.start}`);
    });
    return { problems, differences };
};

const expectAgreement = (source: string) => {
    const { problems } = compare(source);
    expect(problems).toEqual([]);
};

/** Explicit expectations for unit cases: the kind and text of each token. */
const shape = (source: string) =>
    tokenize(table, source).map((t) => [t.kind, source.slice(t.start, t.end)] as const);
const tokens = (source: string, expected: [SourceToken['kind'], string][]) => {
    expect(shape(source)).toEqual(expected);
    expectAgreement(source);
};

// Every tracked .lm file in the repository, read as the corpus.
const root = resolve(import.meta.dir, '../..');
const corpus = execFileSync('git', ['ls-files', '--', '*.lm'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);

describe('token table against scanSource', () => {
    test('agrees with scanSource over every tracked .lm file', () => {
        // A floor, not the exact count, so that adding a program does not break this test.
        expect(corpus.length).toBeGreaterThan(400);
        const failures: string[] = [];
        const counts = new Map<string, number>();
        let tokenCount = 0;
        let docs = 0;
        for (const file of corpus) {
            const source = readFileSync(resolve(root, file), 'utf8');
            const { problems, differences } = compare(source);
            for (const problem of problems) failures.push(`${file}: ${problem}`);
            for (const d of differences) {
                const key = `${d.cls}: scanSource ${d.expected}, table ${d.actual}`;
                counts.set(key, (counts.get(key) ?? 0) + 1);
            }
            const actual = tokenize(table, source);
            tokenCount += actual.length;
            docs += actual.filter((t) => t.cls === 'doc-comment').length;
        }
        console.log(
            `token table: ${corpus.length} files, ${tokenCount} tokens, ${docs} doc-comment tokens`,
        );
        for (const [key, n] of counts) console.log(`listed difference: ${key} x ${n}`);
        expect(failures.slice(0, 20)).toEqual([]);
        expect(failures.length).toBe(0);
    });

    test('lists the hex literal difference and nothing else', () => {
        const hits = corpus.flatMap(
            (file) => compare(readFileSync(resolve(root, file), 'utf8')).differences,
        );
        expect(hits.length).toBeGreaterThan(0);
        expect(new Set(hits.map((d) => d.cls))).toEqual(new Set(['hex']));
    });
});

describe('unit cases', () => {
    test('colon and colon operators', () => {
        tokens('a:-1', [
            ['identifier', 'a'],
            ['punctuation', ':'],
            ['operator', '-'],
            ['number', '1'],
        ]);
        tokens('a::b', [
            ['identifier', 'a'],
            ['operator', '::'],
            ['identifier', 'b'],
        ]);
        tokens('r := 3', [
            ['identifier', 'r'],
            ['whitespace', ' '],
            ['operator', ':='],
            ['whitespace', ' '],
            ['number', '3'],
        ]);
        tokens('a: b', [
            ['identifier', 'a'],
            ['punctuation', ':'],
            ['whitespace', ' '],
            ['identifier', 'b'],
        ]);
    });

    test('operators stop before comment starts', () => {
        tokens('a+//c', [
            ['identifier', 'a'],
            ['operator', '+'],
            ['comment', '//c'],
        ]);
        tokens('x-/*c*/y', [
            ['identifier', 'x'],
            ['operator', '-'],
            ['comment', '/*c*/'],
            ['identifier', 'y'],
        ]);
        tokens('a/b', [
            ['identifier', 'a'],
            ['operator', '/'],
            ['identifier', 'b'],
        ]);
    });

    test('compound operators keep maximal munch', () => {
        tokens('x<=y', [
            ['identifier', 'x'],
            ['operator', '<='],
            ['identifier', 'y'],
        ]);
        tokens('a=>b', [
            ['identifier', 'a'],
            ['operator', '=>'],
            ['identifier', 'b'],
        ]);
    });

    test('nested angles close one `>` at a time', () => {
        tokens('Box<Box<a>>', [
            ['identifier', 'Box'],
            ['punctuation', '<'],
            ['identifier', 'Box'],
            ['punctuation', '<'],
            ['identifier', 'a'],
            ['punctuation', '>'],
            ['punctuation', '>'],
        ]);
        tokens('Box<~a>', [
            ['identifier', 'Box'],
            ['punctuation', '<'],
            ['operator', '~'],
            ['identifier', 'a'],
            ['punctuation', '>'],
        ]);
        tokens('Box<a>=b', [
            ['identifier', 'Box'],
            ['punctuation', '<'],
            ['identifier', 'a'],
            ['punctuation', '>'],
            ['operator', '='],
            ['identifier', 'b'],
        ]);
    });

    test('an angle needs a tight name before it', () => {
        tokens('f <a>', [
            ['identifier', 'f'],
            ['whitespace', ' '],
            ['operator', '<'],
            ['identifier', 'a'],
            ['operator', '>'],
        ]);
        tokens('12<a', [
            ['number', '12'],
            ['operator', '<'],
            ['identifier', 'a'],
        ]);
    });

    test('interpolated strings', () => {
        tokens('"a${b}c"', [
            ['string', '"'],
            ['string', 'a'],
            ['punctuation', '${'],
            ['identifier', 'b'],
            ['punctuation', '}'],
            ['string', 'c'],
            ['string', '"'],
        ]);
        tokens('"${"x"}"', [
            ['string', '"'],
            ['punctuation', '${'],
            ['string', '"'],
            ['string', 'x'],
            ['string', '"'],
            ['punctuation', '}'],
            ['string', '"'],
        ]);
        tokens('"a $ b"', [
            ['string', '"'],
            ['string', 'a $ b'],
            ['string', '"'],
        ]);
    });

    test('doc comments are `///` at the start of a line, and only those', () => {
        const source = '/// doc\n//// plain\nx /// trailing\n  /// indented\n';
        const actual = tokenize(table, source).filter((t) => t.kind === 'comment');
        expect(actual.map((t) => [t.cls, source.slice(t.start, t.end)])).toEqual([
            ['doc-comment', '/// doc\n'],
            ['comment', '//// plain\n'],
            ['comment', '/// trailing\n'],
            ['doc-comment', '/// indented\n'],
        ]);
        expectAgreement(source);
    });

    test('character literals and their damaged forms', () => {
        tokens("'a'", [['string', "'a'"]]);
        tokens("'\\n'", [['string', "'\\n'"]]);
        tokens("'\\u{1F600}'", [['string', "'\\u{1F600}'"]]);
        tokens("','", [['string', "','"]]);
        tokens("''", [['string', "''"]]);
        tokens("'ab'", [['string', "'ab'"]]);
        tokens("'\\q'", [['string', "'\\q'"]]);
    });

    test('escapes in strings, valid and damaged', () => {
        tokens('"\\q"', [
            ['string', '"'],
            ['escape', '\\q'],
            ['string', '"'],
        ]);
        tokens('"\\u{110000}"', [
            ['string', '"'],
            ['escape', '\\u'],
            ['string', '{110000}'],
            ['string', '"'],
        ]);
        tokens('"\\u{10FFFF}\\x41\\u0041"', [
            ['string', '"'],
            ['escape', '\\u{10FFFF}'],
            ['escape', '\\x41'],
            ['escape', '\\u0041'],
            ['string', '"'],
        ]);
    });

    test('names may contain a quote after the first character', () => {
        tokens("x' + y'z", [
            ['identifier', "x'"],
            ['whitespace', ' '],
            ['operator', '+'],
            ['whitespace', ' '],
            ['identifier', "y'z"],
        ]);
    });

    test('name classes: numbers, hex, words, upper and lower', () => {
        const classOf = (source: string) => tokenize(table, source).map((t) => [t.kind, t.cls]);
        expect(classOf('12ab 12 0x1F true Box _x')).toEqual([
            ['identifier', 'name'],
            ['whitespace', 'whitespace'],
            ['number', 'decimal'],
            ['whitespace', 'whitespace'],
            ['number', 'hex'],
            ['whitespace', 'whitespace'],
            ['identifier', 'word-set'],
            ['whitespace', 'whitespace'],
            ['identifier', 'upper'],
            ['whitespace', 'whitespace'],
            ['identifier', 'lower'],
        ]);
        expectAgreement('12ab 12 true Box _x');
    });

    test('wrapper pairs, paired and plain', () => {
        tokens('(: a :)', [
            ['punctuation', '(:'],
            ['whitespace', ' '],
            ['identifier', 'a'],
            ['whitespace', ' '],
            ['punctuation', ':)'],
        ]);
        tokens('f(a, b)', [
            ['identifier', 'f'],
            ['punctuation', '('],
            ['identifier', 'a'],
            ['punctuation', ','],
            ['whitespace', ' '],
            ['identifier', 'b'],
            ['punctuation', ')'],
        ]);
    });

    test('a backslash outside a string is unknown', () => {
        tokens('a\\b', [
            ['identifier', 'a'],
            ['unknown', '\\'],
            ['identifier', 'b'],
        ]);
    });
});

describe('the table', () => {
    test('round-trips through JSON', () => {
        const copy = JSON.parse(JSON.stringify(table)) as TokenTable;
        expect(copy).toEqual(table);
        for (const file of corpus.slice(0, 40)) {
            const source = readFileSync(resolve(root, file), 'utf8');
            expect(tokenize(copy, source)).toEqual(tokenize(table, source));
        }
    });

    test('keeps no RegExp or undefined values', () => {
        expect(JSON.parse(JSON.stringify(table))).toStrictEqual(table);
    });

    test('a regex the table cannot express throws and names it', () => {
        const withRegex = (pat: Pat): SyntaxDescription => ({
            rules: { X: [pat] },
            reserved: [],
            keywords: [],
            captures: [],
        });
        expect(() =>
            buildTokenTable(defaultConfig, withRegex(re(/true|false/)), { docComment: null }),
        ).toThrow('/true|false/');
        expect(() =>
            buildTokenTable(defaultConfig, withRegex(b('name', /^[a-z]+$/)), { docComment: null }),
        ).toThrow('/^[a-z]+$/');
        expect(() =>
            buildTokenTable(defaultConfig, withRegex(re(/^true$|^false$/i)), { docComment: null }),
        ).toThrow('/^true$|^false$/i');
    });

    test('every literal in the grammar lexes as one token of its own text', () => {
        const literals = new Set<string>();
        const walk = (pat: Pat): void => {
            switch (pat.type) {
                case 'literal':
                    literals.add(pat.text.text);
                    return;
                case 'wrapper':
                    if (pat.child) walk(pat.child);
                    return;
                case 'list':
                case 'many-items':
                    pat.items.forEach(walk);
                    return;
                default:
                    return;
            }
        };
        for (const pats of Object.values(syntax.rules)) pats.forEach(walk);
        expect(literals.size).toBeGreaterThan(0);
        for (const literal of literals) {
            const got = tokenize(table, literal);
            expect(got.length).toBe(1);
            expect(got[0].kind).not.toBe('unknown');
            expect(literal.slice(got[0].start, got[0].end)).toBe(literal);
        }
    });
});
