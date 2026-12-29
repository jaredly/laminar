import { describe, expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { isTypeDecl, type Decl, type FlatItem } from '../src/frontend/ast.ts';
import { Checker } from '../src/frontend/check.ts';
import { desugarPlain } from '../src/frontend/desugar-plain.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { syntax } from '../src/frontend/laminar-syntax.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { parseSource } from '../src/parse.ts';
import { checkSource } from './backend/checked-source.ts';
import { checkedEntry, successfulValue } from './backend/checked-entry.ts';
import { legacyTaskSelection, needsLegacyTaskBindings } from './platforms/test-host.ts';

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
alias Outcome(a, e) = [Ok(a), Err(e)]
checked :: (Int) ={InputError}> Int
fn checked(n) {
    if n < 0 { throw Negative(n) } else { n }
}
fn parse(n): Outcome(Int, InputError) { ${parseBody} }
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

/** The printed scheme of the last definition or expression. */
const scheme = (source: string) => {
    const checker = new Checker(
        undefined,
        undefined,
        undefined,
        needsLegacyTaskBindings(source) ? legacyTaskSelection() : undefined,
    );
    let declaration: Decl | undefined,
        last = '';
    for (const node of readLines(source).nodes) {
        const parsed = grammar.parse<FlatItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        const item = parsed.value;
        if (item.type === 'decl') declaration = item;
        else if (isTypeDecl(item)) checker.addType(item);
        else {
            const checked = checker.check(item, declaration);
            declaration = undefined;
            last = printScheme(checked.scheme);
            if (item.type === 'fn' && item.name) checker.publish(checked);
        }
    }
    return last;
};
const typeFailure = (source: string) => {
    try {
        scheme(source);
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e;
        throw e;
    }
    return undefined;
};
const typeCode = (source: string) => typeFailure(source)?.code ?? 'accepted';
const typeMessage = (source: string) => typeFailure(source)?.message ?? 'accepted';
const runCapturing = (source: string, options: { pure?: boolean } = {}) => {
    let output = '';
    const value = successfulValue(
        executeTypedProgram(checkSource(checkedEntry(source, options), options), {
            stdout: (text) => (output += text),
        }),
    );
    return { value, output };
};

describe('short try syntax marker and binding modes', () => {
    it('marks only the short form', () => {
        expect(inFn('try g()').body.short).toBe(true);
        expect(inFn('try g() catch { A -> 1 }').body.short).toBeUndefined();
    });

    it('desugars the synthetic catch arm to move the error into Err', () => {
        const body = desugarPlain(inFn('try g()').body).ast as any;
        expect(body).toMatchObject({
            type: 'try',
            cases: [
                {
                    pat: { type: 'id', text: '$tryError' },
                    body: {
                        type: 'constructor',
                        name: 'Err',
                        args: [{ type: 'id', text: '$tryError' }],
                    },
                },
            ],
        });
        // Binding the caught error plain would rewrite this to `Err(dup(~$tryError))` and copy
        // a linear error payload instead of moving it.
        expect(body.cases[0].body.args[0]).not.toHaveProperty('share');
        expect(body.cases[0].body.args[0]).toMatchObject({ type: 'id', text: '$tryError' });
    });
});

describe('short try semantics', () => {
    it('returns Ok on success and Err for each failure case of a multi-case union', () => {
        const source = `
alias InputError = [Negative(Int), Zero, Bad(String)]
alias Outcome(a, e) = [Ok(a), Err(e)]
checked :: (Int) ={InputError}> Int
fn checked(n) {
    if n < 0 { throw Negative(n) } else if n == 0 { throw Zero } else if n > 10 { throw Bad("too big \${n}") } else { n }
}
fn parse(n): Outcome(Int, InputError) { try checked(n) }
fn show(r) {
    match r {
        Ok(n) -> "ok \${n}"
        Err(Negative(k)) -> "neg \${0 - k}"
        Err(Zero) -> "zero"
        Err(Bad(why)) -> "bad \${why}"
    }
}
(show(parse(3)), show(parse(-2)), show(parse(0)), show(parse(11)))
`;
        expect(run(source)).toEqual(['ok 3', 'neg 2', 'zero', 'bad too big 11']);
    });

    it('leaves Err empty and uninhabited when the body cannot throw', () => {
        expect(scheme('fn plain(n): [Ok(Int), Err([])] { try { n + 1 } }')).toBe(
            '(Int) ={![]}> mut [Err([]), Ok(Int)]',
        );
        expect(scheme('fn plain(n) { try { n + 1 } }')).toBe(
            '(Int) ={![]}> mut [Err([]), Ok(Int), ...a]',
        );
        expect(scheme('fn impossible(e: []) { Err(e) }')).toBe('([]) ={![]}> [Err([]), ...a]');
        expect(typeCode('fn want(r: [Ok(Int), Err([])]) { match r { Ok(_) -> 1 } }')).toBe(
            'non-exhaustive-match',
        );
        const source = `
alias Outcome(a, e) = [Ok(a), Err(e)]
fn plain(n): Outcome(Int, []) { try { n + 1 } }
fn show(r) { match r { Ok(n) -> n\n Err(_) -> 0 - 1 } }
(show(plain(3)), show(plain(-1)))
`;
        expect(run(source)).toEqual([4, 0]);
    });

    it('preserves an open error row through inference and closes it at a concrete call', () => {
        expect(scheme('fn f(g: () ={e}> Int) { try g() }')).toBe(
            '(() ={a, [...b], !e}> Int) ={a, !e}> [Err([...b]), Ok(Int), ...c]',
        );
        expect(
            scheme(
                'fn f(g: () ={e}> Int) { try g() }\nfn one() { throw A\n 1 }\ngo :: () ={![]}> [Ok(Int), Err([A])]\nfn go() { f(one) }',
            ),
        ).toBe('() ={![]}> [Err([A]), Ok(Int)]');
        expect(
            typeCode(
                'fn f(g: () ={e}> Int) { try g() }\nfn one() { throw A\n 1 }\nfn go() { match f(one) { Ok(n) -> n\n Err(A) -> 0 } }',
            ),
        ).toBe('accepted');
        expect(
            scheme(
                'alias Outcome(a, e) = [Ok(a), Err(e)]\nwrap :: (() ={[A, ...e]}> Int) ={[A, ...e]}> Outcome(Int, [A, ...e])\nfn wrap(g) { try g() }',
            ),
        ).toBe(
            '(() ={[A, ...a], !e}> Int) ={[A, ...a], !e}> [Err([A, ...a]), Ok(Int)] where Copyable(a)',
        );
    });
});

describe('short try ownership', () => {
    const linearProgram = (tryExpr: string) => `
type linear Conn = [Conn(Int)]
fn finish(mut c: Conn) { match c { Conn.Conn(n) -> n } }
fn run(n) {
    let mut r = ${tryExpr}
    match r { mut Ok(c) -> finish(c)\n mut Err(Big(c)) -> finish(c) + 100 }
}
(run(1), run(9))
`;

    it('moves a linear success into Ok and a linear error payload into Err', () => {
        const short = linearProgram(`try {
        if n > 5 { throw Big(Conn.Conn(n + 0)) } else { () }
        Conn.Conn(n + 0)
    }`);
        const explicit = linearProgram(`try { Ok({
        if n > 5 { throw Big(Conn.Conn(n + 0)) } else { () }
        Conn.Conn(n + 0)
    }) } catch { mut e -> Err(e) }`);
        expect(run(short)).toEqual([1, 109]);
        expect(run(explicit)).toEqual([1, 109]);
    });

    const cleanupProgram = (tryExpr: string) => `
fn recordOutput(text) { try { print(text) } catch { IoError(_) -> () } }
fn noisy(label, mut n) ~{ lens x <- n\n recordOutput("end \${label} \${x}") }
fn check(n) { if n > 5 { throw Big(n) } else { () } }
fn run(n) {
    let r = ${tryExpr}
    match r { Ok(text) -> text\n Err(Big(_)) -> "err" }
}
{
    let a = run(1)
    let b = run(9)
    (a, b)
}
`;

    it('runs cleanup on a throw before Err like the explicit desugaring', () => {
        const short = runCapturing(
            cleanupProgram(`try {
        let mut c = ~noisy("c", n + 0)
        check(n)
        c = n + 10
        "ok"
    }`),
        );
        const explicit = runCapturing(
            cleanupProgram(`try { Ok({
        let mut c = ~noisy("c", n + 0)
        check(n)
        c = n + 10
        "ok"
    }) } catch { mut e -> Err(e) }`),
        );
        expect(short).toEqual({ value: ['ok', 'err'], output: 'end c 11\nend c 9\n' });
        expect(explicit).toEqual(short);
    });

    const conn = `type linear Conn = Int
fn finish(mut c) { match c { Conn.(_) -> () } }
fn mightThrow(n) { if n < 1 { throw Bad } else { () } }
fn parse(mut n) {
 match n {
 [] -> { throw Bad }
 mut [h, ...t] -> [h, ...t]
 }
 }
`;
    const pairs: [string, string, string][] = [
        [
            'linear-unconsumed',
            'fn f(n) {\n let mut c = Conn.(1)\n try { mightThrow(n)\n finish(c) }\n }',
            'fn f(n) {\n let mut c = Conn.(1)\n try { Ok({ mightThrow(n)\n finish(c)\n () }) } catch { mut e -> Err(e) }\n }',
        ],
        [
            'linear-live-at-throw',
            'fn f(n) {\n let mut c = Conn.(1)\n try { mightThrow(n)\n finish(c)\n mightThrow(n) }\n }',
            'fn f(n) {\n let mut c = Conn.(1)\n try { Ok({ mightThrow(n)\n finish(c)\n mightThrow(n)\n () }) } catch { mut e -> Err(e) }\n }',
        ],
        [
            'unrestored-lens',
            'fn f(mut ~x) { try { x := parse(x) } }',
            'fn f(mut ~x) { try { Ok(x := parse(x)) } catch { e -> Err(e) } }',
        ],
        [
            'use-after-move',
            'fn f(mut c) { try { finish(c)\n finish(c) } }',
            'fn f(mut c) { try { Ok({ finish(c)\n finish(c)\n () }) } catch { mut e -> Err(e) } }',
        ],
    ];

    it.each(pairs)('rejects %s as an explicit try does', (code, short, explicit) => {
        expect(typeCode(conn + short)).toBe(code);
        expect(typeCode(conn + explicit)).toBe(code);
    });

    it('matches a long try whose arms can finish or refill what the body leaves', () => {
        expect(
            typeCode(
                conn +
                    'fn f(n) {\n let mut c = Conn.(1)\n try { mightThrow(n)\n finish(c) } catch { _ -> finish(c) }\n }',
            ),
        ).toBe('accepted');
        expect(
            typeCode(
                conn + 'fn f(mut ~x) { try { x := parse(x) } catch { _ -> { x := [0]\n () } } }',
            ),
        ).toBe('accepted');
    });
});

describe('short try rejects lens and borrowed results', () => {
    const pick = `pick :: (mut Bool, mut ~String, mut ~String) => mut ~String
fn pick(mut f, mut ~a, mut ~b) { ~{ match f { true -> a\n false -> b } } }
`;

    it('rejects a lens-returning call used as a value', () => {
        const call = 'fn f(mut ~x, mut ~y) { try { pick(true, ~x, ~y) } }';
        const explicit =
            'fn f(mut ~x, mut ~y) { try { Ok(pick(true, ~x, ~y)) } catch { e -> Err(e) } }';
        const error = typeFailure(pick + call)!;
        expect(error.code).toBe('mode-mismatch');
        expect(error.message).toContain('differ in who owns the result');
        expect(error.message).not.toMatch(/\bOk\b|\bErr\b|\$tryError/);
        expect(typeCode(pick + explicit)).toBe('mode-mismatch');
        expect(typeMessage(pick + explicit)).toBe(error.message);
    });

    it('rejects moving a borrowed focus into the result', () => {
        const source =
            'fn f(~o: ~Option(String)) { try { match ~o { Some(v) -> v\n None -> "" } } }';
        const explicit =
            'fn f(~o: ~Option(String)) { try { Ok(match ~o { Some(v) -> v\n None -> "" }) } catch { e -> Err(e) } }';
        const error = typeFailure(source)!;
        expect(error.code).toBe('readonly-lens-write');
        expect(error.message).toContain('read-only lens');
        expect(error.message).not.toMatch(/\bOk\b|\bErr\b|\$tryError/);
        expect(typeCode(explicit)).toBe('readonly-lens-write');
        expect(typeMessage(explicit)).toBe(error.message);
    });

    it('rejects a lens-returning result type and a borrowed alias', () => {
        const lensResult = 'fn f(mut ~x): ~Int { try dup(~x) }';
        expect(typeCode(lensResult)).toBe('mode-mismatch');
        expect(typeMessage(lensResult)).toBe('Expected matching value/lens modes');
        expect(typeMessage(lensResult)).not.toMatch(/\bOk\b|\bErr\b|\$tryError/);
        expect(typeCode('fn f(mut ~x): ~Int { try { Ok(dup(~x)) } catch { e -> Err(e) } }')).toBe(
            'mode-mismatch',
        );
        const alias = 'fn f(mut ~x) { try { let h = ~x\n h } }';
        expect(typeCode(alias)).toBe('unrestored-lens');
        expect(typeMessage(alias)).toBe('Lens must contain a value at the end of its lifetime');
        expect(typeMessage(alias)).not.toMatch(/\bOk\b|\bErr\b|\$tryError/);
    });
});

describe('short try and needs, effects and traps', () => {
    it('keeps needs in the surrounding type', () => {
        expect(scheme('fn read() { #x }\nfn f() { try read() }')).toBe(
            '() ={x: a, ...b, ![]}> [Err([]), Ok(a), ...c] where Copyable(a)',
        );
    });

    it('keeps effects in the surrounding type and does not catch them', () => {
        expect(scheme('fn f() { try sleep(1) }')).toBe(
            '() ={![Sleep, Async]}> mut [Err([]), Ok(()), ...a]',
        );
        expect(typeCode('f :: () ={![]}> Int\nfn f() { try sleep(1)\n 1 }')).toBe(
            'undeclared-effect',
        );
        expect(
            scheme(
                'f :: () ={!Sleep, !Async}> [Ok(Int), Err([])]\nfn f() { try { sleep(1)\n 1 } }',
            ),
        ).toBe('() ={![Sleep, Async]}> [Err([]), Ok(Int)]');
    });

    it('does not catch a fatal trap', () => {
        const source = `bad :: (mut Int) => mut Int
fn bad(mut x) { "no" }
fn f() { try bad(1) }
f()`;
        let caught: unknown;
        try {
            executeTypedProgram(checkSource(checkedEntry(source), { typeErrors: 'defer' }), {
                stdout: () => {},
            });
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeDefined();
        expect((caught as { code?: string }).code).toBe('type-mismatch');
        expect((caught as { message: string }).message).toContain('result of `bad`');
    });
});

describe('short try with pure syntax, captures and members', () => {
    it('runs in pure mode', () => {
        const source = `fn checked(n) { if dup(~n) < 0 { throw Neg(n) } else { n } }
fn parse(n) { try checked(n) }
fn show(r) { match r { Ok(n) -> n\n Err(Neg(k)) -> 0 - k } }
(show(parse(3)), show(parse(-2)))`;
        const options = { pure: true };
        expect(
            successfulValue(
                executeTypedProgram(checkSource(checkedEntry(source, options), options)),
            ),
        ).toEqual([3, 2]);
    });

    it('captures values used in the body or its error payloads', () => {
        const source = `fn checked(n) { if n < 0 { throw Neg(n) } else { n } }
fn make(limit) {
    let g = fn (n) { try { if n > limit { throw Big(n) } else { checked(n) } } }
    g
}
fn show(r) { match r { Ok(n) -> n\n Err(Neg(k)) -> 0 - k\n Err(Big(k)) -> 100 + k } }
{
    let f = make(5)
    (show(f(3)), show(f(-2)), show(f(7)))
}`;
        expect(run(source)).toEqual([3, 2, 107]);
    });

    it('works in impl members through method and qualified calls', () => {
        const source = `type Counter = [Counter(Int)]
fn checked(n) { if n < 0 { throw Neg(n) } else { n } }
impl Counter { fn parse(c, n) { try checked(n) } }
fn show(r) { match r { Ok(n) -> n\n Err(Neg(k)) -> 0 - k } }
{
    let c = Counter.Counter(0)
    (show(c.parse(3)), show(Counter.parse(c, -2)))
}`;
        expect(run(source)).toEqual([3, 2]);
    });
});

describe('short try result types', () => {
    it('is structural without an expected type and nominal in a nominal result context', () => {
        expect(scheme('fn f() { try { throw A\n 1 } }')).toBe(
            '() ={![]}> mut [Err([A]), Ok(Int), ...a]',
        );
        expect(scheme('type R = [Ok(Int), Err([A])]\nfn f(): R { try { throw A\n 1 } }')).toBe(
            '() ={![]}> mut R',
        );
        expect(
            run(
                'type R = [Ok(Int), Err([A])]\nfn f(): R { try { throw A\n 1 } }\nmatch f() { R.Ok(n) -> n\n R.Err(A) -> 0 }',
            ),
        ).toBe(0);
        expect(
            run(
                'type R = [Ok(Int), Err([])]\nfn f(): R { try 1 }\nmatch f() { R.Ok(n) -> n\n R.Err(_) -> 0 }',
            ),
        ).toBe(1);
        expect(
            run(`type Api = Int
impl Api { type Outcome = [Ok(Int), Err([A])] }
fn f(): Api.Outcome { try { throw A\n 1 } }
match f() { Api.Outcome.Ok(n) -> n\n Api.Outcome.Err(A) -> 0 }`),
        ).toBe(0);
    });
});
