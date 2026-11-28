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
