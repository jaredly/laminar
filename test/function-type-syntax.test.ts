import { describe, expect, it } from 'bun:test';
import { syntaxDiagnostic } from '../src/frontend/syntax-errors.ts';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { FileItem, Type } from '../src/frontend/ast.ts';

/** A type as compact text, so the expected trees stay readable. */
const show = (t: Type): string => {
    const all = (items: Type[]) => items.map(show).join(', ');
    switch (t.type) {
        case 'id':
            return t.text;
        case 'mut':
            return `mut[${show(t.value)}]`;
        case 'lens':
            return `${t.access ?? 'bare'}-lens[${show(t.left)}${t.right ? `, ${show(t.right)}` : ''}${t.replaceable === false ? ', fixed' : ''}]`;
        case 'tuple':
            return `tuple[${all(t.items)}]`;
        case 'constr':
            return `${t.name.text}[${all(t.args ?? [])}]`;
        case 'record':
            return `record[${t.fields.map((f) => `${f.name}: ${show(f.type)}`).join(', ')}]`;
        case 'union':
            return `union[${t.cases.map((c) => `${c.name}(${all(c.args)})`).join(', ')}]`;
        case 'borrows':
            return `${show(t.result)} borrows[${t.names.map((n) => n.text).join(', ')}]`;
        case 'fn': {
            const args = t.args.map((a, i) => {
                const label = t.labels?.[i];
                return label ? `${label.text}: ${show(a)}` : show(a);
            });
            const borrows = t.borrows
                ? ` borrows[${t.borrows.names.map((n) => n.text).join(', ')}]`
                : '';
            return `${t.kind ? `${t.kind} ` : ''}fn[${args.join(', ')}]${t.needs ? `={${t.needs.length}}` : ''}[${show(t.body)}]${borrows}`;
        }
    }
};

/** The same written type as a signature and as a type alias. */
const parsed = (written: string): string[] =>
    [`x :: ${written}`, `alias X = ${written}`].map((source) => {
        const result = grammar.parse<FileItem>('FileItem', readLines(source).nodes[0]!);
        if (result.type === 'failure') return syntaxDiagnostic(readLines(source).nodes[0]!).message;
        const item = result.value;
        return show(item.type === 'decl' ? item.ann : (item as { alias: Type }).alias);
    });

describe('written function types', () => {
    it.each([
        // Parameters and results.
        ['(a) => b', 'fn[a][b]'],
        ['(mut a) => mut b', 'fn[mut[a]][mut[b]]'],
        ['() => mut ()', 'fn[][mut[tuple[]]]'],
        ['(a) => mut (a, b)', 'fn[a][mut[tuple[a, b]]]'],
        ['(a) => (a, b)', 'fn[a][tuple[a, b]]'],
        ['(a) => mut Vector(b)', 'fn[a][mut[Vector[b]]]'],
        ['(a) => mut {x: b}', 'fn[a][mut[record[x: b]]]'],
        ['mut (a) => mut b', 'mut[fn[a][mut[b]]]'],
        ['(a, (b) => mut c) => d', 'fn[a, fn[b][mut[c]]][d]'],
        // Lenses.
        ['(~a) => ~b', 'fn[bare-lens[a]][bare-lens[b]]'],
        ['(mut ~a) => mut ~b', 'fn[mut-lens[a]][mut-lens[b]]'],
        ['(own ~a) => own ~b', 'fn[own-lens[a]][own-lens[b]]'],
        ['(own a/=b) => own =c', 'fn[own-lens[a, b, fixed]][own-lens[c, fixed]]'],
        ['(a) => =b', 'fn[a][bare-lens[b, fixed]]'],
        ['(a) => mut =b', 'fn[a][mut-lens[b, fixed]]'],
        ['(a) => a/b', 'fn[a][bare-lens[a, b]]'],
        ['(a) => mut a/b', 'fn[a][mut-lens[a, b]]'],
        ['(a) => a/=b', 'fn[a][bare-lens[a, b, fixed]]'],
        ['(a) => mut a/=b', 'fn[a][mut-lens[a, b, fixed]]'],
        // Lenses of applied types, which lex flat.
        ['(~Box(a)) => ~Box(Box(a))', 'fn[bare-lens[Box[a]]][bare-lens[Box[Box[a]]]]'],
        ['(=Box(a)) => mut ~P(a, b)', 'fn[bare-lens[Box[a], fixed]][mut-lens[P[a, b]]]'],
        ['(a) => Box(a)/b', 'fn[a][bare-lens[Box[a], b]]'],
        ['(a) => a/Box(b)', 'fn[a][bare-lens[a, Box[b]]]'],
        ['(a) => mut Box(a)/=Box(b)', 'fn[a][mut-lens[Box[a], Box[b], fixed]]'],
        ['(a) => Box(a)/=b', 'fn[a][bare-lens[Box[a], b, fixed]]'],
        ['(a) => a/=Box(b)', 'fn[a][bare-lens[a, Box[b], fixed]]'],
        // Needs.
        ['(a) ={}> mut b', 'fn[a]={0}[mut[b]]'],
        ['(a) ={e}> mut ~b', 'fn[a]={1}[mut-lens[b]]'],
        // Functions of functions, and grouping.
        ['(a) => (b) => c', 'fn[a][fn[b][c]]'],
        ['(a) => mut (b) => mut c', 'fn[a][mut[fn[b][mut[c]]]]'],
        ['((a) => b)', 'fn[a][b]'],
        ['(a)', 'a'],
        ['(a, b)', 'tuple[a, b]'],
        // Record fields.
        ['{f: (a) => mut b, g: mut a}', 'record[f: fn[a][mut[b]], g: mut[a]]'],
        ['{f: (a) => mut ~b}', 'record[f: fn[a][mut-lens[b]]]'],
        ['{f: (a) ={}> mut b}', 'record[f: fn[a]={0}[mut[b]]]'],
        ['{f: (a) => (b) => c}', 'record[f: fn[a][fn[b][c]]]'],
        ['{f: mut (a) => b}', 'record[f: mut[fn[a][b]]]'],
        // Kinds, wherever a function type can be.
        ['once (a) => b', 'once fn[a][b]'],
        ['linear () => mut b', 'linear fn[][mut[b]]'],
        ['linear (a) ={}> b', 'linear fn[a]={0}[b]'],
        ['(linear () => a) => once () => b', 'fn[linear fn[][a]][once fn[][b]]'],
        ['mut once () => a', 'mut[once fn[][a]]'],
        ['(linear () => a, Float)', 'tuple[linear fn[][a], Float]'],
        ['Vector(once () => a)', 'Vector[once fn[][a]]'],
        ['Chan(linear () => Float)', 'Chan[linear fn[][Float]]'],
        ['{f: once () => a, g: linear () => a}', 'record[f: once fn[][a], g: linear fn[][a]]'],
        // Parameter labels, which come before `mut` and `own`.
        ['(x: a, b) => c', 'fn[x: a, b][c]'],
        ['(h: own ~a, c: mut ~b) => own ~a', 'fn[h: own-lens[a], c: mut-lens[b]][own-lens[a]]'],
        ['(f: (y: a) => b) => c', 'fn[f: fn[y: a][b]][c]'],
        ['{f: (x: a) => b}', 'record[f: fn[x: a][b]]'],
        ['(x: a) ={}> b', 'fn[x: a]={0}[b]'],
        // `borrows` clauses, which belong to the innermost arrow.
        ['(x: mut ~a) => mut ~b borrows [x]', 'fn[x: mut-lens[a]][mut-lens[b]] borrows[x]'],
        ['(mut ~a) => own ~b borrows []', 'fn[mut-lens[a]][own-lens[b]] borrows[]'],
        ['(x: a, y: b) => ~c![] borrows [x, y]', 'fn[x: a, y: b][bare-lens[c]] borrows[x, y]'],
        ['(a) => mut a/b borrows []', 'fn[a][mut-lens[a, b]] borrows[]'],
        ['(a) => own Box(a)/=b borrows []', 'fn[a][own-lens[Box[a], b, fixed]] borrows[]'],
        ['(a) => own ~((Int) => Int) borrows []', 'fn[a][own-lens[fn[Int][Int]]] borrows[]'],
        ['(a) => own ~G.R![Io] borrows []', 'fn[a][own-lens[G.R]] borrows[]'],
        ['(a) ={![]}> own ~b![] borrows []', 'fn[a]={1}[own-lens[b]] borrows[]'],
        ['(a) => (b) => ~c borrows []', 'fn[a][fn[b][bare-lens[c]] borrows[]]'],
        ['once (a) => own ~b borrows []', 'once fn[a][own-lens[b]] borrows[]'],
        // The word is not reserved.
        ['(borrows) => borrows', 'fn[borrows][borrows]'],
        ['(borrows: a) => ~borrows', 'fn[borrows: a][bare-lens[borrows]]'],
    ])('parses %s', (written, expected) => {
        expect(parsed(written)).toEqual([expected, expected]);
    });

    it.each(['linear Float', 'once linear () => a'])('rejects %s', (written) => {
        for (const message of parsed(written)) expect(message).toContain('before a function type');
    });

    it('reads a `borrows` clause before `where`', () => {
        const result = grammar.parse<FileItem>(
            'FileItem',
            readLines('f :: (x: a) => ~b borrows [x] where [a.show: (a) => String]').nodes[0]!,
        );
        const item = (result as { value: FileItem }).value;
        expect(item.type === 'decl' && show(item.ann)).toBe('fn[x: a][bare-lens[b]] borrows[x]');
        expect(item.type === 'decl' && item.constraints?.length).toBe(1);
    });

    it.each([
        'fn ap(f: (x: mut ~a) => mut ~a borrows [x]) { f }',
        'fn ap(mut f: (x: mut ~a) ={}> own ~a borrows []) { f }',
    ])('annotates a parameter with a clause: %s', (source) => {
        const result = grammar.parse<FileItem>('FileItem', readLines(source).nodes[0]!);
        const item = (result as { value: FileItem }).value;
        const typ = item.type === 'fn' ? item.args[0]!.typ : undefined;
        expect(typ?.type === 'fn' && !!typ.borrows).toBe(true);
    });

    it('takes a kind to mean the parameter is `mut`', () => {
        const result = grammar.parse<FileItem>(
            'FileItem',
            readLines('fn ap(f: once () => a) { f() }').nodes[0]!,
        );
        const item = (result as { value: FileItem }).value;
        expect(item.type === 'fn' && item.args[0]!.mut).toBe(true);
    });

    it.each([
        'fn ap(f: (String) => String) { f("a") }',
        'fn ap(f: ((String) => String)) { f("a") }',
        'fn ap(mut f: (String) => String) { f("a") }',
        'fn ap(f: (String) ={}> String) { f("a") }',
        'fn ap(mut f: (String) ={}> String) { f("a") }',
        'fn ap(f: once (String) => String) { f("a") }',
        'fn ap(mut f: linear (String) => String) { f("a") }',
    ])('annotates a parameter: %s', (source) => {
        const result = grammar.parse<FileItem>('FileItem', readLines(source).nodes[0]!);
        expect(result.type).toBe('success');
        const item = (result as { value: FileItem }).value;
        expect(item.type === 'fn' && item.args[0]!.typ?.type).toBe('fn');
    });
});
