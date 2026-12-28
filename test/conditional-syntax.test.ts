import { describe, expect, it } from 'bun:test';
import { parseSource } from '../src/parse.ts';
import { highlightSource } from '../src/highlight.ts';
import { checkSource } from './backend/checked-source.ts';

const parsed = (source: string) => {
    const result = parseSource(source);
    expect({ source, diagnostics: result.diagnostics }).toEqual({ source, diagnostics: [] });
    expect(result.items.map((item) => item.kind)).toEqual(['valid']);
    const item = result.items[0];
    if (item.kind !== 'valid') throw Error('expected a valid item');
    return item.value as any;
};

const diagnostics = (source: string) => parseSource(source).diagnostics;

describe('braced conditional syntax', () => {
    it('parses else-if chains and nests them in the else branch', () => {
        for (const source of [
            'fn f(a, b) { if a { 1 } else if b { 2 } else { 3 } }',
            'fn f(a, b) {\n if a { 1 }\n else if b { 2 }\n else { 3 }\n}',
        ]) {
            const fn = parsed(source);
            expect(fn.body).toMatchObject({
                type: 'case',
                value: { type: 'id', text: 'a' },
                cases: [
                    { pat: { type: 'bool', value: true }, body: { type: 'number', value: 1 } },
                    {
                        pat: { type: 'bool', value: false },
                        body: {
                            type: 'case',
                            value: { type: 'id', text: 'b' },
                            cases: [
                                {
                                    pat: { type: 'bool', value: true },
                                    body: { type: 'number', value: 2 },
                                },
                                {
                                    pat: { type: 'bool', value: false },
                                    body: { type: 'number', value: 3 },
                                },
                            ],
                        },
                    },
                ],
            });
        }
    });

    it('lets else and else if start on the line after the closing brace', () => {
        for (const source of [
            'fn f(c) { if c { 1 }\nelse { 2 } }',
            'fn f(c) {\n if c {\n  1\n }\n else {\n  2\n }\n}',
            'fn f(c) {\n if c { 1 }\n else { 2 }\n 3\n}',
            'fn f(c) { let x = if c { 1 }\nelse { 2 }\n x }',
            'fn f(c) { (if c { 1 }\nelse { 2 }) }',
            'fn f(c) { g(if c { 1 }\nelse { 2 }) }',
            'if a { 1 }\nelse { 2 }',
            'if a { 1 }\nelse if b { 2 }\nelse { 3 }',
        ])
            parsed(source);
        // The statement after the conditional is not swallowed by it.
        const fn = parsed('fn f(c) {\n if c { 1 }\n else { 2 }\n 3\n}');
        expect(fn.body).toMatchObject({
            type: 'let',
            pat: { type: 'drop' },
            value: { type: 'case' },
            body: { type: 'number', value: 3 },
        });
        // Nor is a statement after an `if` without `else`.
        const withoutElse = parsed('fn f(c) {\n if c { 1 }\n 2\n}');
        expect(withoutElse.body).toMatchObject({
            type: 'let',
            pat: { type: 'drop' },
            value: { type: 'case' },
            body: { type: 'number', value: 2 },
        });
    });

    it('parses nested conditionals in both branches', () => {
        for (const source of [
            'fn f(a, b) { if a { if b { 1 } else { 2 } } else { if b { 3 } else { 4 } } }',
            'fn f(a, b) {\n if a {\n  if b { 1 }\n  else { 2 }\n }\n else {\n  if b { 3 }\n  else { 4 }\n }\n}',
        ])
            parsed(source);
    });

    it('parses conditionals in expression positions, with parentheses where needed', () => {
        for (const source of [
            'fn f(c) { (if c { 1 } else { 2 }) + 1 }',
            'fn f(c) { 1 + (if c { 1 } else { 2 }) }',
            'fn f(c) { g(if c { 1 } else { 2 }) }',
            'fn f(c) { [if c { 1 } else { 2 }] }',
            'fn f(c) { {a: if c { 1 } else { 2 }} }',
            'fn f(c) { (if c { 1 } else { 2 }).x }',
            'fn f(c) { let x = if c { 1 } else { 2 }\n x }',
            'fn f(c, d) { if (if c { d } else { false }) { 1 } else { 2 } }',
        ])
            parsed(source);
        // An unparenthesized `if` is not an operand of an infix expression or a postfix suffix.
        expect(diagnostics('fn f(c) { 1 + if c { 1 } else { 2 } }')).not.toEqual([]);
        expect(diagnostics('fn f(c) { if c { 1 } else { 2 }.x }')).not.toEqual([]);
    });

    it('requires braces on both branches', () => {
        expect(diagnostics('fn f(c) { if c { 1 } else 2 }').map((d) => d.message)).toEqual([
            '`else` here needs a `{...}` block or another `if`',
        ]);
        expect(diagnostics('fn f(c) { if c 1 else { 2 } }').map((d) => d.message)).toEqual([
            '`if` needs a `{...}` block after its condition',
        ]);
        for (const source of [
            'fn f(c) { if c 1 }',
            'fn f(c) { if c }',
            'fn f(c) { if c { 1 } else if c 2 }',
        ])
            expect(diagnostics(source).length).toBeGreaterThan(0);
    });

    it('gives a targeted error for stray `then` and keeps `then` as an ordinary name', () => {
        for (const source of [
            'fn f(c) { if c then 1 else 2 }',
            'fn f(c) { if c then { 1 } }',
            'fn f(c) { if c then { 1 } else { 2 } }',
            'fn f(c) { let x = if c then 1 else 2\n x }',
        ]) {
            const [diagnostic] = diagnostics(source);
            expect(diagnostic?.message).toBe('`if` branches use braces, not `then`');
            expect(diagnostic?.help[0]).toBe('write `if condition { ... } else { ... }`');
            const span = diagnostic!.primary!.span;
            expect(source.slice(span.start, span.end)).toBe('then');
        }
        expect(() => checkSource('fn f(then) { if then { 1 } else { 2 } }')).not.toThrow();
        expect(() => checkSource('{let then = true\n if then { 1 } else { 2 }}')).not.toThrow();
    });

    it('allows an omitted else only when the branch gives unit or never returns', () => {
        expect(() => checkSource('fn f(x) { if x { () } }')).not.toThrow();
        expect(() => checkSource('type E = [Oops]\nfn f(x) { if x { throw Oops } }')).not.toThrow();
        expect(() => checkSource('fn f(x) { if x { 1 } }')).toThrow(
            /an `if` without `else` gives `\(\)`, but its block gives `Int`/,
        );
    });

    it('highlights a conditional whose else is on the next line', () => {
        const source = 'fn f(c) {\n if c { 1 }\n else { 2 }\n}';
        const highlighted = highlightSource(source);
        expect(highlighted.grammarComplete).toBe(true);
        const roles = highlighted.spans.map((span) => [
            source.slice(span.start, span.end),
            span.role,
        ]);
        expect(roles).toContainEqual(['if', 'keyword']);
        expect(roles).toContainEqual(['else', 'keyword']);
        expect(roles).toContainEqual(['c', 'identifier']);
    });
});
