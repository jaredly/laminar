import { describe, expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/laminar-parser.ts';
import type { Decl, FileItem } from '../src/ast.ts';
import { Checker } from '../src/check.ts';
import { policyFor, type Mode } from '../src/mode.ts';
import { TypeDiagnostic, printScheme } from '../src/types.ts';

/** The scheme of the last definition or expression. */
const scheme = (source: string, mode: Mode = 'dual') => {
    const checker = new Checker(undefined, undefined, undefined, policyFor(mode));
    let declaration: Decl | undefined,
        last = '';
    for (const node of readLines(source).nodes) {
        const parsed = grammar.parse<FileItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        const item = parsed.value;
        if (item.type === 'decl') declaration = item;
        else if (item.type === 'union' || item.type === 'type-alias') checker.addType(item);
        else {
            const checked = checker.check(item, declaration);
            declaration = undefined;
            last = printScheme(checked.scheme, mode === 'dual');
            if (item.type === 'fn' && item.name) checker.publish(checked);
        }
    }
    return last;
};
const code = (source: string, mode: Mode = 'dual') => {
    try {
        scheme(source, mode);
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e.code;
        throw e;
    }
    return 'accepted';
};

const errors = 'type HttpError = [NotFound(Number), Unauthorized(String)]\n';
const both = '[NotFound(Number), Unauthorized(String)]';

describe('throws: signatures', () => {
    it.each([
        [
            `${errors}f :: (Number) ={HttpError}> Number\nfn f(x) { x }`,
            `(Number) ={${both}}> Number`,
        ],
        ['f :: (Number) ={}> Number\nfn f(x) { x }', '(Number) => Number'],
        ['f :: (Number) ={[]}> Number\nfn f(x) { x }', '(Number) => Number'],
        // A row only the signature's own arrow mentions brings nothing.
        ['f :: (Number) ={[Timeout, ...r]}> Number\nfn f(x) { x }', '(Number) ={[Timeout]}> Number'],
    ])('%s', (source, expected) => expect(scheme(source)).toBe(expected));

    it('lists needs and errors together', () => {
        const source = `${errors}type Clock = {now: () => Number}\nf :: (Number) ={Clock, HttpError}> Number\nfn f(x) { x + #now() }`;
        expect(scheme(source)).toBe(`(Number) ={now: () => Number, ...a, ${both}}> Number`);
    });
    it('merges unions, which may share no case', () => {
        expect(scheme(`${errors}f :: () ={HttpError, [Gone]}> Number\nfn f() { 1 }`)).toBe(
            '() ={[Gone, NotFound(Number), Unauthorized(String)]}> Number',
        );
        expect(code(`${errors}f :: () ={HttpError, [NotFound]}> Number\nfn f() { 1 }`)).toBe(
            'duplicate-case',
        );
        expect(code('f :: () ={[...a], [...b]}> Number\nfn f() { 1 }')).toBe('invalid-needs');
    });
});

describe('throws: calls', () => {
    it('adds what a callee throws to what its caller does', () => {
        expect(scheme('f :: (() ={[A]}> Number) => Number\nfn f(g) { g() }')).toBe(
            '(() ={[A]}> Number) ={[A]}> Number',
        );
    });
    it('lets a caller throw more than what it calls', () => {
        const source =
            'f :: (() ={[A]}> Number, () ={[B]}> Number) => Number\nfn f(g, h) { g() + h() }';
        expect(scheme(source)).toBe(
            '(() ={[A]}> Number, () ={[B]}> Number) ={[A, B]}> Number',
        );
    });
    it('holds a body to the errors its signature lists', () => {
        expect(code('f :: (() ={[A]}> Number) ={}> Number\nfn f(g) { g() }')).toBe(
            'undeclared-throw',
        );
        expect(code('f :: (() ={[A]}> Number) ={[A, B]}> Number\nfn f(g) { g() }')).toBe(
            'accepted',
        );
    });
    it('catches nothing at the top of the program', () => {
        expect(code('f :: () ={[A]}> Number\nfn f() { 1 }\nf()')).toBe('uncaught-error');
    });
    it('passes a definition that throws less where more may be thrown', () => {
        const apply = 'apply :: (() ={[A, B]}> Number) => Number\nfn apply(g) { 1 }\n';
        expect(code(`${apply}fn one() { 1 }\nfn go() { apply(one) }`)).toBe('accepted');
        expect(
            code(`${apply}two :: () ={[A]}> Number\nfn two() { 1 }\nfn go() { apply(two) }`),
        ).toBe('accepted');
    });
});

describe('throws: printed types', () => {
    it.each([
        // A lone variable links what is needed and what is thrown.
        ['f :: (() ={e}> a) ={e}> a\nfn f(g) { g() }', '(() ={a}> b) ={a}> b where Copyable(b)'],
        // The callback may need anything, and throws nothing.
        [
            'f :: (() ={e, []}> a) ={e}> a\nfn f(g) { g() }',
            '(() ={a, []}> b) ={a}> b where Copyable(b)',
        ],
        [
            'f :: (() ={e, [...x]}> a) ={e, [A, ...x]}> a\nfn f(g) { g() }',
            '(() ={a, [...b]}> c) ={a, [A, ...b]}> c where Copyable(c)',
        ],
    ])('%s', (source, expected) => {
        expect(scheme(source)).toBe(expected);
        // What is printed means the same when it is written. `where` clauses do not parse.
        const [name, definition] = ['f', source.slice(source.indexOf('\n') + 1)];
        const [written] = expected.split(' where ');
        expect(scheme(`${name} :: ${written}\n${definition}`)).toBe(expected);
    });
});

const example = `${errors}someFn :: (Number) ={HttpError}> Number
fn someFn(input) {
    if input < 12 then throw NotFound(23) else ()
    15
}
`;
const handled = `try {
    someFn(5)
} catch {
    NotFound(value) -> 10
    Unauthorized(value) -> 14
}`;
/** A function that throws `A` or `B`. */
const two = `fn two(n) {
    if n < 1 then throw A else throw B
}
`;

describe('throws: throw', () => {
    it.each([
        ['fn f() { throw A }', '() ={[A]}> a'],
        ['fn f(x) { if x then throw NotFound(23) else 1 }', '(Bool) ={[NotFound(Number)]}> Number'],
        [
            'fn f(x, y) {\n if x then throw A else ()\n if y then throw B("no") else 2\n }',
            '(Bool, Bool) ={[A, B(String)]}> Number',
        ],
        // Creating a closure throws nothing: calling it does.
        ['fn f() { fn () { throw A } }', '() => () ={[A]}> a'],
        ['fn f(g) { g() }\nfn go() { f(fn () { throw A }) }', '() ={[A]}> a'],
    ])('%s', (source, expected) => expect(scheme(source, 'pure')).toBe(expected));

    it('takes a union held in a variable', () => {
        const source = 'f :: ([A, B]) => Number\nfn f(e) { throw e }';
        expect(code(source)).toBe('accepted');
        expect(scheme('fn f(e) { throw e }', 'pure')).toBe('([...a]) ={[...a]}> b');
    });
    it('takes only structural unions', () => {
        expect(code('fn f() { throw 1 }')).toBe('throw-not-union');
        expect(code('type E {\n Gone\n }\nfn f() { throw Gone }')).toBe('throw-not-union');
        expect(code('type E {\n Gone\n }\nfn f() { throw Failed(Gone) }')).toBe('accepted');
    });
    it('gives one name one payload', () => {
        expect(code('fn f(x) { if x then throw A(1) else throw A("a") }')).toBe('type-mismatch');
    });
    it('holds a body to its signature', () => {
        expect(code('f :: () ={[A]}> Number\nfn f() { throw B }')).toBe('undeclared-throw');
        expect(code('f :: () ={}> Number\nfn f() { throw B }')).toBe('undeclared-throw');
        expect(code('f :: () => Number\nfn f() { throw B }')).toBe('accepted');
    });
    it('reserves the three words', () => {
        expect(code('fn f(throw) { 1 }')).toBe('reserved-word');
        expect(code('fn catch() { 1 }')).toBe('reserved-word');
    });
});

describe('throws: try and catch', () => {
    it('checks the example at the top of the plan', () => {
        expect(scheme(`${example}${handled}`)).toBe('Number');
    });
    it('knows without a signature that Unauthorized is never thrown', () => {
        const unsigned = example.replace(/someFn ::.*\n/, '');
        expect(code(`${unsigned}${handled}`)).toBe('unreachable-catch');
    });
    it('rejects a call that nothing catches', () => {
        expect(code(`${example}someFn(5)`)).toBe('uncaught-error');
        expect(code('throw A')).toBe('uncaught-error');
    });
    it('throws on what no arm matches', () => {
        const source = `${two}fn f(n) {
    try {
        two(n)
    } catch {
        A -> 0
    }
}`;
        expect(scheme(source, 'pure')).toBe('(Number) ={[B]}> Number');
    });
    it('keeps a case that an arm only takes sometimes', () => {
        const source = `fn f(x) {
    try {
        if x then throw A(1) else 2
    } catch {
        A(1) -> 0
    }
}`;
        expect(scheme(source, 'pure')).toBe('(Bool) ={[A(Number)]}> Number');
    });
    it('narrows a `...rest` arm and rethrows it', () => {
        const source = `${two}fn f(n) {
    try {
        two(n)
    } catch {
        A -> 0
        ...rest -> throw rest
    }
}`;
        expect(scheme(source, 'pure')).toBe('(Number) ={[B]}> Number');
    });
    it('catches everything with a catch-all', () => {
        expect(
            scheme(`${two}fn f(n) {\n try { two(n) } catch {\n _ -> 0\n }\n }`, 'pure'),
        ).toBe('(Number) => Number');
    });
    it('sends a throw in an arm outward', () => {
        const source = `fn f() {
    try {
        throw A
    } catch {
        A -> throw B
    }
}`;
        expect(scheme(source, 'pure')).toBe('() ={[B]}> a');
    });
    it('catches what a callback throws, and passes on the rest', () => {
        const source = `fn safe(g) {
    try {
        g()
    } catch {
        A -> 0
    }
}
`;
        expect(scheme(source, 'pure')).toBe('(() ={a, [A, ...b]}> Number) ={a, [...b]}> Number');
        expect(
            scheme(`${source}fn go() { safe(fn () { throw B }) }`, 'pure'),
        ).toBe('() ={[B]}> Number');
        expect(scheme(`${source}safe(fn () { 1 })`, 'pure')).toBe('Number');
    });
    it('joins the types of the body and the arms', () => {
        expect(code('try { if true then throw A else 1 } catch {\n A -> "no"\n }')).toBe(
            'type-mismatch',
        );
    });
    it('cannot throw from the cleanup of a lens', () => {
        const source = `fn held(n) ~{
    lens x <- n
    throw A
}`;
        expect(code(source)).toBe('throw-in-cleanup');
    });
});
