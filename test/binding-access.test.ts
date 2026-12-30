import { describe, expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import type { Linear, TopItem } from '../src/frontend/ast.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { rewritePure } from '../src/frontend/pure.ts';
import { Checker } from '../src/frontend/check.ts';
import type { BindingAccess, Elaboration } from '../src/frontend/elaborated.ts';
import { verifyElaboration } from '../src/frontend/verify-elaboration.ts';
import { elaborateSource } from './backend/typed-program.ts';

/** The access of each binding the source names, in the order they are declared. */
function accesses(source: string): Record<string, BindingAccess[]> {
    return collect(elaborateSource(source, new Checker(undefined, 'access')));
}

function collect(results: Elaboration[]): Record<string, BindingAccess[]> {
    const found: Record<string, BindingAccess[]> = {};
    for (const e of results) {
        verifyElaboration(e);
        for (const b of e.bindings)
            if (b.kind !== 'global' && !b.name.startsWith('$'))
                (found[b.name] ??= []).push(b.access);
    }
    return found;
}

function parse(source: string): TopItem[] {
    return readLines(source).nodes.map((node) => {
        const result = grammar.parse<TopItem>('FileItem', node);
        if (result.type === 'failure') throw new Error(`Invalid test source: ${source}`);
        return result.value;
    });
}

/** A function that returns a lens it owns. */
const open = 'fn open() ~{\n lens v <- 1\n () }\n';

describe('the access a binding records', () => {
    it('is shared for `let` and mut for `let mut`', () => {
        expect(accesses('{ let x = 1\n let mut y = 2\n (x, y) }')).toEqual({
            x: ['shared'],
            y: ['mut'],
        });
    });

    it('follows how a plain parameter is written', () => {
        expect(accesses('fn f(x, mut y) { (x, y) }')).toEqual({
            x: ['shared'],
            y: ['mut'],
        });
    });

    it('follows the mode of a lens parameter', () => {
        expect(accesses('fn f(~a, mut ~b, own ~c) { b = 1\n c = 2\n dup(~a) }')).toEqual({
            a: ['lens'],
            b: ['mut-lens'],
            c: ['own-lens'],
        });
    });

    it('is a read-only lens of shared storage', () => {
        expect(accesses('{ let x = 1\n let v = ~x\n (x, dup(~v)) }')).toEqual({
            x: ['shared'],
            v: ['lens'],
        });
    });

    it('is a writable lens of mut storage', () => {
        expect(accesses('{ let mut x = 1\n { let v = ~x\n v = 2 }\n x }')).toEqual({
            x: ['mut'],
            v: ['mut-lens'],
        });
    });

    it('is owned for a lens a function returns, but not for a reborrow of it', () => {
        expect(
            accesses(`${open}{ let f = ~open()\n { let r = ~f\n r = 2 }\n dup(~f) }`),
        ).toMatchObject({ f: ['own-lens'], r: ['mut-lens'] });
    });

    it('is a lens for the names of `match ~v`, writable as the storage is', () => {
        const match = (binder: string) =>
            `{ ${binder} v = Some(1)\n match ~v {\n Some(a) -> dup(~a)\n None -> 0\n } }`;
        expect(accesses(match('let'))).toEqual({ v: ['shared'], a: ['lens'] });
        expect(accesses(match('let mut'))).toEqual({ v: ['mut'], a: ['mut-lens'] });
    });

    it('is a lens for the names of `let (a, b) = ~pair`', () => {
        const parts = (binder: string) =>
            `{ ${binder} pair = (1, 2)\n let (a, b) = ~pair\n (dup(~a), dup(~b)) }`;
        expect(accesses(parts('let'))).toEqual({
            pair: ['shared'],
            a: ['lens'],
            b: ['lens'],
        });
        expect(accesses(parts('let mut'))).toEqual({
            pair: ['mut'],
            a: ['mut-lens'],
            b: ['mut-lens'],
        });
    });

    it('is kept by a closure capture', () => {
        // A plain name is captured as a copy, which the body binds plain again under its name.
        expect(accesses('{ let x = 1\n let f = fn () { x }\n f() }').x).toEqual([
            'shared',
            'shared',
        ]);
        expect(accesses('{ let mut x = 1\n let f = fn () { x }\n f() }').x).toEqual(['mut', 'mut']);
        expect(
            accesses(`${open}{ let g = ~open()\n let mut f = fn () { dup(~g) }\n f() }`).g,
        ).toEqual(['own-lens', 'own-lens']);
    });

    it('stays owned once an owned lens has moved', () => {
        expect(
            accesses(`${open}fn end(own ~t) { () }\n{ let f = ~open()\n end(~f) }`),
        ).toMatchObject({ f: ['own-lens'], t: ['own-lens'] });
    });

    it('is shared for a named function inside a body', () => {
        expect(accesses('{ fn g() { 1 }\n g() }').g).toEqual(['shared']);
    });

    it('is mut for every value of a pure program', () => {
        const { ast, diagnostics } = rewritePure(parse('fn f(x) { let y = x\n y }'));
        expect(diagnostics).toEqual([]);
        const checked = new Checker().check(ast[0] as Linear);
        expect(collect([checked.elaboration])).toEqual({ x: ['mut'], y: ['mut'] });
    });
});
