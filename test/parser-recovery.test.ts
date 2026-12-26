import { expect, test } from 'bun:test';
import { parseSource } from '../src/parse.ts';
import { checkSource, checkTests, CompileError } from './backend/checked-source.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { Linear, Pat } from '../src/frontend/ast.ts';
import { readLines, readLinesTolerant } from '../parser-generator/lexer.ts';
import type { TopItem } from '../src/frontend/ast.ts';

const source = 'fn first(x) { x }\nfn second() { 2 }';

test('valid reports agree with strict ASTs and retain source spans', () => {
    const report = parseSource(source);
    expect(report.complete).toBe(true);
    expect(report.diagnostics).toEqual([]);
    expect(report.recoveries).toEqual([]);
    expect(report.items.map((i) => i.kind === 'valid' && i.value)).toEqual(
        readLines(source).nodes.map((n) => {
            const parsed = grammar.parse<TopItem>('TopItem', n);
            return parsed.type === 'success' && parsed.value;
        }),
    );
    expect(report.items.map((i) => source.slice(i.span.start, i.span.end))).toEqual(
        source.split('\n'),
    );
});

test('parse all items before checking any, including rejects blocks', () => {
    const text =
        'fn typeError() { nope }\nfn bad() { let b 2 }\nfn good() { 1 }\nfn alsoBad() { let c 3 }';
    const report = parseSource(text);
    expect(report.items.map((i) => i.kind)).toEqual(['valid', 'invalid', 'valid', 'invalid']);
    expect(report.diagnostics).toHaveLength(2);
    expect(report.complete).toBe(true);
    for (const check of [checkSource, checkTests]) {
        try {
            check(text);
            throw new Error('compiled invalid file');
        } catch (error) {
            expect(error).toBeInstanceOf(CompileError);
            expect((error as CompileError).diagnostics.map((d) => d.stage)).toEqual([
                'parse',
                'parse',
            ]);
        }
        expect(() => check('rejects "unbound-name" { fn f() { let x 2 } }')).toThrow(CompileError);
    }
});

test('extra closers and unknown code points retain later siblings and invalid gaps', () => {
    const text = 'fn a() { 1 }\n)\n💥\nfn b() { 2 }';
    const report = parseSource(text);
    expect(report.complete).toBe(true);
    expect(report.items.map((i) => i.kind)).toEqual(['valid', 'invalid', 'invalid', 'valid']);
    expect(
        report.recoveries.map((r) => r.kind === 'skipped' && text.slice(r.span.start, r.span.end)),
    ).toEqual([')', '💥']);
    expect(() => checkSource(text)).toThrow(CompileError);
});

test('ancestor closers unwind without consuming them twice for every wrapper pair', () => {
    for (const [open, close] of [
        ['(', ')'],
        ['[', ']'],
        ['{', '}'],
        ['(:', ':)'],
        ['[:', ':]'],
        ['{:', ':}'],
    ]) {
        const inner = open === '[' ? '(' : '[';
        const text = open + inner + 'x' + close + '\nfn later() { 1 }';
        const report = readLinesTolerant(text);
        expect(report.complete).toBe(true);
        expect(report.nodes).toHaveLength(2);
        expect(report.nodes[0].end).toBe(text.indexOf('\n'));
        expect(report.recoveries).toHaveLength(1);
        expect(report.recoveries[0].kind).toBe('missing');
        expect(() => readLines(text)).toThrow();
    }
});

test('nested EOF markers are zero width and repaired syntax cannot execute', () => {
    const text = 'fn good() { 1 }\nfn bad(x) { (x';
    const report = parseSource(text);
    expect(report.items.map((i) => i.kind)).toEqual(['valid', 'invalid']);
    expect(report.recoveries.map((r) => r.kind === 'missing' && [r.expected, r.at])).toEqual([
        [')', text.length],
        ['}', text.length],
    ]);
    expect(report.diagnostics.every((d) => d.primary?.span.start === d.primary?.span.end)).toBe(
        true,
    );
    expect(report.complete).toBe(true);
    expect(() => checkSource(text)).toThrow(CompileError);
});

test('unclosed literal and comment suffixes retain earlier items without guessed restarts', () => {
    for (const suffix of ['"unclosed', '/* unclosed', '"a ${x', '"a ${"nested']) {
        const text = 'fn good() { 1 }\n' + suffix + '\nfn swallowed() { 2 }';
        const report = parseSource(text);
        expect(report.items[0].kind).toBe('valid');
        expect(report.items.slice(1).every((i) => i.kind === 'invalid')).toBe(true);
        expect(report.complete).toBe(false);
        expect(() => checkSource(text)).toThrow(CompileError);
    }
});

test('bounded malformed chars, empty comments, EOF line comments, CRLF and empty files', () => {
    expect(parseSource("'oops\nfn later() { 1 }").items.at(-1)?.kind).toBe('valid');
    for (const text of ['', '// at EOF', '/**/', '  \r\n /* ok */\t']) {
        expect(parseSource(text)).toMatchObject({
            items: [],
            diagnostics: [],
            recoveries: [],
            complete: true,
        });
    }
    expect(parseSource('fn f(x) {\r\n\tx\r\n}\r\nfn g() { 1 }').diagnostics).toEqual([]);
});

test('two bad match/catch arms are diagnosed independently, preserving valid later arms', () => {
    for (const prefix of ['match x', 'try x catch']) {
        const text = `fn f(x) { ${prefix} {\nA => 1\nB 2\nC -> 3\n} }`;
        const report = parseSource(text);
        expect(report.diagnostics.map((d) => d.message)).toEqual([
            'a `match` arm uses `->`',
            'expected `->` after the pattern of this arm',
        ]);
        expect(report.items.map((i) => i.kind)).toEqual(['invalid']);
        expect(() => checkSource(text)).toThrow(CompileError);
    }
});

test('a match prefix retains the local type and qualified tag spans in semicolon-separated arms', () => {
    const text = 'match value Decision.{ Accept -> 1; Decision.Reject(_) -> 2 }';
    const report = parseSource(text);
    expect(report.diagnostics).toEqual([]);
    expect(report.items[0]).toMatchObject({
        kind: 'valid',
        value: {
            type: 'case',
            value: { type: 'id', text: 'value' },
            matchType: {
                type: 'id',
                text: 'Decision',
                loc: text.indexOf('Decision'),
                end: text.indexOf('.{'),
            },
            cases: [
                { pat: { type: 'constructor', name: 'Accept' } },
                {
                    pat: {
                        type: 'constructor',
                        name: 'Reject',
                        of: { text: 'Decision' },
                        tagAt: { loc: text.indexOf('Reject'), end: text.indexOf('(_)') },
                    },
                },
            ],
        },
    });
});

test('a dotted match prefix follows a member call and takes newline-separated arms', () => {
    const text = 'match app.box.get() Api.V1.Decision.{\nAccept -> 1\nReject(_) -> 2\n}';
    const report = parseSource(text);
    expect(report.diagnostics).toEqual([]);
    expect(report.items[0]).toMatchObject({
        kind: 'valid',
        value: {
            type: 'case',
            value: {
                type: 'apply',
                fn: { type: 'field', name: 'get', target: { type: 'field', name: 'box' } },
            },
            matchType: {
                type: 'id',
                text: 'Api.V1.Decision',
                loc: text.indexOf('Api'),
                end: text.indexOf('.{'),
            },
            cases: [{ pat: { name: 'Accept' } }, { pat: { name: 'Reject' } }],
        },
    });
});

test('a prefixed lens-valued match can borrow a field as its scrutinee', () => {
    const report = parseSource('(match ~r.tag Choice.{ A -> left; B -> right }) := 2');
    expect(report.diagnostics).toEqual([]);
    expect(report.items[0]).toMatchObject({
        kind: 'valid',
        value: {
            type: 'assign',
            lens: {
                type: 'case',
                value: { type: 'lens', lens: { type: 'field', name: 'tag' } },
                matchType: { text: 'Choice' },
                cases: [{ body: { text: 'left' } }, { body: { text: 'right' } }],
            },
        },
    });
});

test('a record wrapper still parses inside and outside a prefixed match header', () => {
    const report = parseSource('Point.{ x: 3 }\nmatch Point.{ x: 3 } Choice.{ _ -> 1 }');
    expect(report.diagnostics).toEqual([]);
    const wrappedPoint = {
        type: 'constructor',
        name: 'Point',
        wrapper: true,
        args: [{ type: 'record', fields: [{ name: 'x' }] }],
    };
    expect(report.items).toMatchObject([
        { kind: 'valid', value: wrappedPoint },
        {
            kind: 'valid',
            value: { type: 'case', value: wrappedPoint, matchType: { text: 'Choice' } },
        },
    ]);
});

test('an unfinished match prefix is rejected without losing the following item', () => {
    const header = 'match value Api.Decision.';
    const report = parseSource(header + '\nfn later() { 1 }');
    expect(report.complete).toBe(true);
    expect(report.items.map((item) => item.kind)).toEqual(['invalid', 'valid']);
    expect(report.diagnostics).toMatchObject([
        { stage: 'parse', primary: { span: { start: header.length - 1, end: header.length } } },
    ]);
});

test('diagnostic caps, reader work limits and item limits remain explicit', () => {
    const text = Array.from({ length: 30 }, () => 'fn f() { let x 2 }').join('\n');
    const report = parseSource(text);
    expect(report.diagnostics).toHaveLength(21);
    expect(report.diagnostics.at(-1)?.code).toBe('diagnostic-limit');
    expect(report).toEqual(parseSource(text));
    expect(parseSource(source, { maxSteps: 1 }).complete).toBe(false);
    expect(parseSource(source, { maxItems: 1 }).complete).toBe(false);
    expect(parseSource(source, { grammarLimits: { maxSteps: 1 } })).toMatchObject({
        complete: false,
        diagnostics: [{ code: 'parse-limit' }, { code: 'parse-limit' }],
    });
    expect(parseSource('('.repeat(1000), { maxDepth: 10 }).complete).toBe(false);
    for (const item of report.items)
        if (item.kind === 'invalid')
            for (const id of item.diagnosticIds) expect(report.diagnostics[id]).toBeDefined();
});

test('reader work and nesting limits say which ran out', () => {
    expect(parseSource(source, { maxSteps: 1 }).diagnostics.map((d) => d.message)).toContain(
        'structural reading stopped at its work limit',
    );
    expect(
        parseSource('('.repeat(1000), { maxDepth: 10 }).diagnostics.map((d) => d.message),
    ).toContain('structural reading stopped at its nesting limit');
});

test('delimiter edits terminate with bounded raw spans and deterministic reports', () => {
    for (let i = 0; i < source.length; i++) {
        if (!'(){}'.includes(source[i])) continue;
        for (const text of [
            source.slice(0, i) + source.slice(i + 1),
            source.slice(0, i) + source[i] + source.slice(i),
        ]) {
            const report = parseSource(text);
            expect(report).toEqual(parseSource(text));
            for (const d of report.diagnostics)
                if (d.primary) {
                    expect(d.primary.span.start).toBeGreaterThanOrEqual(0);
                    expect(d.primary.span.end).toBeLessThanOrEqual(text.length);
                }
        }
    }
});

test('invalid signature gaps and unknown action bugs cannot become successful syntax', () => {
    const report = parseSource('f :: () => Int\n)\nfn f() { 1 }');
    expect(report.items.map((i) => i.kind)).toEqual(['valid', 'invalid', 'valid']);
    const original = grammar.rules.TopItem;
    grammar.rules.TopItem = [
        {
            pat: original.find(
                (r) =>
                    r.pat.type === 'rule' &&
                    r.pat.rule.type === 'id' &&
                    r.pat.rule.text === 'FileItem',
            )!.pat,
            res: () => {
                throw new Error('compiler bug');
            },
        },
    ];
    try {
        expect(() => parseSource('1')).toThrow('compiler bug');
    } finally {
        grammar.rules.TopItem = original;
    }
});

test('empty interpolation stays invalid without losing the following item', () => {
    const source = 'fn good() { 1 }\nfn bad() { "a ${} b" }\nfn later() { 2 }';
    const report = parseSource(source);
    expect(report.items.map((i) => i.kind)).toEqual(['valid', 'invalid', 'valid']);
    expect(report.diagnostics).toHaveLength(1);
    expect(report.complete).toBe(true);
    expect(() => checkSource(source)).toThrow(CompileError);
});

test('long whitespace suffixes remain linear and leave no damage', () => {
    const text = 'fn f() { 1 }' + ' \t\r\n'.repeat(25_000);
    const start = performance.now();
    expect(parseSource(text)).toMatchObject({ diagnostics: [], recoveries: [], complete: true });
    expect(performance.now() - start).toBeLessThan(1000);
});

test.each(['untrue', 'falsey', 'true_thing', 'false_positive', 'nottrue'])(
    'boolean keywords do not match inside the identifier %s',
    (name) => {
        const [node] = readLines(name).nodes;
        const expression = grammar.parse<Linear>('Linear', node!);
        const pattern = grammar.parse<Pat>('Pat', node!);
        expect(expression.type).toBe('success');
        expect(pattern.type).toBe('success');
        if (expression.type !== 'success' || pattern.type !== 'success') return;
        expect(expression.value).toMatchObject({ type: 'id', text: name });
        expect(pattern.value).toMatchObject({ type: 'id', text: name });
    },
);

test.each(['true', 'false'])(
    'the boolean literal %s still parses in expressions and patterns',
    (text) => {
        const [node] = readLines(text).nodes;
        const expression = grammar.parse<Linear>('Linear', node!);
        const pattern = grammar.parse<Pat>('Pat', node!);
        expect(expression.type).toBe('success');
        expect(pattern.type).toBe('success');
        if (expression.type !== 'success' || pattern.type !== 'success') return;
        expect(expression.value).toMatchObject({ type: 'bool', value: text === 'true' });
        expect(pattern.value).toMatchObject({ type: 'bool', value: text === 'true' });
    },
);
