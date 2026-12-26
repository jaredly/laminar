import { describe, expect, it } from 'bun:test';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { syntax } from '../src/frontend/laminar-syntax.ts';
import { parseSource } from '../src/parse.ts';
import { checkSource } from './backend/checked-source.ts';
import { checkedEntry, successfulValue } from './backend/checked-entry.ts';

const parsed = (source: string) => {
    const result = parseSource(source);
    expect({ source, diagnostics: result.diagnostics }).toEqual({ source, diagnostics: [] });
    expect(result.items.map((item) => item.kind)).toEqual(['valid']);
    const item = result.items[0];
    if (item.kind !== 'valid') throw Error('expected a valid item');
    return item.value as any;
};

const diagnostics = (source: string) => parseSource(source).diagnostics.map((d) => d.message);

const inFn = (expression: string) => {
    const source = `fn f() { ${expression} }`;
    return { source, body: parsed(source).body };
};

/** The synthetic `Ok` wrapper and catch arm a short `try` builds, all at `loc`. */
const shortTryAt = (loc: number, value: any) => ({
    type: 'try',
    loc,
    body: { type: 'constructor', name: 'Ok', args: [value], loc },
    cases: [
        {
            pat: { type: 'id', text: '$tryError', loc },
            body: {
                type: 'constructor',
                name: 'Err',
                args: [{ type: 'id', text: '$tryError', loc }],
                loc,
            },
        },
    ],
});

describe('short try syntax', () => {
    it('desugars `try e` to the Ok/Err catch and locates its synthetic nodes at the try', () => {
        const { source, body } = inFn('try g()');
        const at = source.indexOf('try');
        expect(at).toBeGreaterThan(0);
        expect(body).toMatchObject(
            shortTryAt(at, { type: 'apply', fn: { type: 'id', text: 'g' }, args: [] }),
        );
    });

    it('accepts a braced body, including statements', () => {
        const { source, body } = inFn('try { g() }');
        expect(body).toMatchObject(
            shortTryAt(source.indexOf('try'), {
                type: 'apply',
                fn: { type: 'id', text: 'g' },
                args: [],
            }),
        );

        const block = inFn('try {\n    let x = 1\n    g(x)\n}');
        expect(block.body).toMatchObject(
            shortTryAt(block.source.indexOf('try'), {
                type: 'let',
                pat: { type: 'id', text: 'x' },
                value: { type: 'number', value: 1 },
                body: { type: 'apply', fn: { type: 'id', text: 'g' } },
            }),
        );
    });

    it('wraps a whole postfix chain in the short try', () => {
        for (const [expression, value] of [
            ['try g().x', { type: 'field', name: 'x', target: { type: 'apply' } }],
            ['try g()[0]', { type: 'index', index: { type: 'number', value: 0 } }],
            ['try g().x[1].h()', { type: 'apply', fn: { type: 'field', name: 'h' } }],
            ['try -x', { type: 'apply', fn: { type: 'id', text: '~-' } }],
            ['try !x', { type: 'apply', fn: { type: 'id', text: 'dup' } }],
            ['try #need', { type: 'need', name: 'need' }],
            ['try Foo(1)', { type: 'constructor', name: 'Foo' }],
        ] as const) {
            const { source, body } = inFn(expression);
            expect({ expression, body }).toMatchObject({
                expression,
                body: shortTryAt(source.indexOf('try'), value),
            });
        }
    });

    it('accepts parenthesized and braced expressions that are not tight operands', () => {
        for (const expression of [
            'try (g() + h())',
            'try { g() + h() }',
            'try (if c { 1 } else { 2 })',
            'try { if c { 1 } else { 2 } }',
            'try (match x { A -> 1 })',
        ]) {
            const { body } = inFn(expression);
            expect({ expression, type: body.type }).toEqual({ expression, type: 'try' });
        }
    });

    it('keeps the long `try ... catch` form when a catch follows', () => {
        for (const source of [
            'fn f() { try g() catch { A -> 1 } }',
            'fn f() { try { g() } catch { A -> 1 } }',
        ]) {
            const body = parsed(source).body;
            expect({ source, body }).toMatchObject({
                source,
                body: {
                    type: 'try',
                    body: { type: 'apply', fn: { type: 'id', text: 'g' } },
                    cases: [{ pat: { type: 'constructor', name: 'A' } }],
                },
            });
            // The body is what was written, not the short form's `Ok(...)` wrapper.
            expect(body.body.type).not.toBe('constructor');
        }
    });

    it('does not consume `catch` as a short-try operand', () => {
        expect(diagnostics('fn f() { try catch }')).toEqual([
            '`catch` is a keyword, so it cannot be the operand of `try`',
        ]);
        expect(diagnostics('fn f() { try catch { A -> 1 } }').length).toBeGreaterThan(0);
        expect(diagnostics('fn f() { try g() catch }').length).toBeGreaterThan(0);
    });

    it('parses `try g() + h()` as an infix expression whose left is the short try', () => {
        const { source, body } = inFn('try g() + h()');
        const at = source.indexOf('try');
        expect(body).toMatchObject({
            type: 'apply',
            fn: { type: 'op', text: '+' },
            args: [
                shortTryAt(at, { type: 'apply', fn: { type: 'id', text: 'g' } }),
                { type: 'apply', fn: { type: 'id', text: 'h' } },
            ],
        });
        expect(body.args[0].type).toBe('try');
        expect(body.args[0].body.args[0]).toMatchObject({
            type: 'apply',
            fn: { type: 'id', text: 'g' },
        });
    });

    it('keeps infix precedence and associativity outside the short try', () => {
        const { body } = inFn('try g() * h() + i()');
        expect(body).toMatchObject({
            type: 'apply',
            fn: { type: 'op', text: '+' },
            args: [
                {
                    type: 'apply',
                    fn: { type: 'op', text: '*' },
                    args: [{ type: 'try' }, { type: 'apply', fn: { type: 'id', text: 'h' } }],
                },
                { type: 'apply', fn: { type: 'id', text: 'i' } },
            ],
        });
        expect(body.args[0].args[0].body.args[0]).toMatchObject({
            type: 'apply',
            fn: { type: 'id', text: 'g' },
        });
    });

    it('keeps logical operators outside the short try', () => {
        const { body } = inFn('try g() && h()');
        expect(body).toMatchObject({
            type: 'case',
            value: shortTryAt(body.value.loc, {
                type: 'apply',
                fn: { type: 'id', text: 'g' },
            }),
            cases: [
                { pat: { type: 'bool', value: true }, body: { type: 'apply' } },
                { pat: { type: 'bool', value: false }, body: { type: 'bool', value: false } },
            ],
        });
    });

    it('keeps assignment outside the short try rather than using it as the operand', () => {
        const { body } = inFn('try x := 1');
        expect(body).toMatchObject({
            type: 'apply',
            fn: { type: 'op', text: ':=' },
            args: [
                shortTryAt(body.args[0].loc, { type: 'id', text: 'x' }),
                { type: 'number', value: 1 },
            ],
        });
        expect(body.type).not.toBe('try');
    });

    it('rejects statement and low-precedence forms as unbraced operands', () => {
        for (const source of [
            'fn f() { try let x = 1 }',
            'fn f() { try if c { 1 } else { 2 } }',
            'fn f() { try match x { A -> 1 } }',
            'fn f() { try fn (x) { x } }',
            'fn f() { try g() + }',
        ])
            expect({ source, diagnostics: diagnostics(source) }).not.toEqual({
                source,
                diagnostics: [],
            });
    });

    it('nests short tries through braces, parentheses, call arguments and the operand', () => {
        const braced = inFn('try { try g() }');
        expect(braced.body).toMatchObject({
            type: 'try',
            body: {
                type: 'constructor',
                name: 'Ok',
                args: [{ type: 'try', body: { type: 'constructor', name: 'Ok' } }],
            },
        });
        const parenthesized = inFn('try (try g())');
        expect(parenthesized.body).toMatchObject({
            type: 'try',
            body: {
                type: 'constructor',
                name: 'Ok',
                args: [{ type: 'tuple', items: [{ type: 'try' }] }],
            },
        });
        const argument = inFn('try g(try h())');
        expect(argument.body).toMatchObject({
            type: 'try',
            body: {
                type: 'constructor',
                name: 'Ok',
                args: [{ type: 'apply', args: [{ type: 'try' }] }],
            },
        });
        expect(diagnostics('fn f() { try try g() }')).toEqual([
            '`try` is a keyword, so it cannot be the operand of `try`',
        ]);
    });

    it('uses a separate editor label for the short and long alternatives, long first', () => {
        const labels = syntax.labels?.Linear ?? [];
        const long = labels.indexOf('try_expression');
        const short = labels.indexOf('short_try_expression');
        expect(long).toBeGreaterThanOrEqual(0);
        expect(short).toBeGreaterThan(long);
    });

    it('leaves a future infix operator outside the short try', () => {
        // `??` is not an operator yet; `partition` refuses it. It still reaches the infix
        // operator scan after the tight operand, which is the path any future operator takes.
        // The shape test above uses a real infix operator (`+`) for the AST.
        expect(diagnostics('fn f() { try g() ?? h() }')).toEqual(['`??` is not an operator']);
    });
});

const program = (parseBody: string) => `
alias InputError = [Negative(Int)]
alias Result(a, e) = [Ok(a), Err(e)]
checked :: (Int) ={InputError}> Int
fn checked(n) {
    if n < 0 { throw Negative(n) } else { n }
}
fn parse(n): Result(Int, InputError) { ${parseBody} }
(match parse(-2) {
    Err(Negative(n)) -> 0 - n
    Ok(n) -> n
}, match parse(3) {
    Err(_) -> -1
    Ok(n) -> n
})
`;

const run = (source: string) =>
    successfulValue(executeTypedProgram(checkSource(checkedEntry(source)), { stdout: () => {} }));

describe('short try through check and lowering', () => {
    it('returns Ok on success and Err with the escaping error union', () => {
        expect(run(program('try checked(n)'))).toEqual([2, 3]);
        expect(run(program('try { checked(n) }'))).toEqual([2, 3]);
    });

    it('matches the explicit Ok/Err desugaring', () => {
        expect(run(program('try checked(n)'))).toEqual(
            run(program('try { Ok(checked(n)) } catch { error -> Err(error) }')),
        );
    });

    it('lowers nested short tries', () => {
        const source = `
alias InputError = [Negative(Int)]
checked :: (Int) ={InputError}> Int
fn checked(n) {
    if n < 0 { throw Negative(n) } else { n }
}
fn parse(n) { try { try checked(n) } }
(match parse(-2) {
    Ok(Err(Negative(n))) -> 0 - n
    Ok(Ok(n)) -> n
    Err(_) -> 99
}, match parse(3) {
    Ok(Err(Negative(n))) -> 0 - n
    Ok(Ok(n)) -> n
    Err(_) -> 99
})
`;
        expect(run(source)).toEqual([2, 3]);
    });
});
