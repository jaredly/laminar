import { describe, expect, it } from 'bun:test';
import { Checker } from '../src/frontend/check.ts';
import { isTypeDecl, type FileItem } from '../src/frontend/ast.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { highlightSource } from '../src/highlight.ts';
import { parseSource } from '../src/parse.ts';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { checkSource } from './backend/checked-source.ts';

const items = (source: string) => {
    const parsed = parseSource(source);
    expect(parsed.diagnostics).toEqual([]);
    return parsed.items.map((item) => {
        if (item.kind !== 'valid') throw Error('invalid item');
        return item.value;
    });
};

describe('alias declaration syntax', () => {
    it('parses scalar and parameterized structural aliases', () => {
        const name = items('alias Point = {x: Int, y: Bool}')[0]!;
        expect(name).toMatchObject({
            type: 'type-alias',
            name: { text: 'Point' },
            alias: { type: 'record' },
        });
        expect(name).not.toHaveProperty('linear');
        expect(name).not.toHaveProperty('opaque');
        expect(items('alias Pair(a, b) = (a, b)')[0]).toMatchObject({
            type: 'type-alias',
            name: { text: 'Pair' },
            args: [{ text: 'a' }, { text: 'b' }],
            alias: { type: 'tuple' },
        });
        expect(items('alias Box<a> = {value: a}')[0]).toMatchObject({
            type: 'type-alias',
            name: { text: 'Box' },
            args: [{ text: 'a' }],
            alias: { type: 'record' },
        });
    });

    it('is equivalent to a structural alias to the checker and evaluator', () => {
        const records =
            'alias P = {x: Int, y: Bool}\nf :: (mut P) => mut Int\nfn f(mut {x, y: _}) { x }\nf({y: false, x: 3})';
        const parameterized =
            'alias Pair(a, b) = (a, b)\nfn first(p: Pair(Int, String)) { match p { (x, _) -> x } }\nfirst((4, "x"))';
        expect(executeTypedProgram(checkSource(records))).toBe(3);
        expect(executeTypedProgram(checkSource(parameterized))).toBe(4);
        // A structural alias is transparent, not a type of its own.
        const checker = new Checker();
        const [alias] = readLines('alias Id = Int').nodes.map((node) => {
            const parsed = grammar.parse<FileItem>('FileItem', node);
            if (parsed.type === 'failure') throw Error('parse failed');
            return parsed.value;
        });
        expect(isTypeDecl(alias!)).toBe(true);
        if (!isTypeDecl(alias!)) throw Error('not a type declaration');
        checker.addType(alias);
        expect(checker.checkedInterface.types.get('Id')).toMatchObject({
            kind: 'alias',
            body: { type: 'id', text: 'Int' },
        });
    });

    it('parses `type Name =` as a nominal type of its own', () => {
        expect(items('type Token = String')[0]).toMatchObject({
            type: 'nominal',
            name: { text: 'Token' },
            backing: { type: 'id', text: 'String' },
        });
        expect(items('type Box(a) = {value: a}')[0]).toMatchObject({
            type: 'nominal',
            name: { text: 'Box' },
            args: [{ text: 'a' }],
            backing: { type: 'record' },
        });
    });

    it('rejects `:=` in type declarations with a migration diagnostic', () => {
        for (const [source, name] of [
            ['type Token := String', 'Token'],
            ['type Token(a) := [Token(a)]', 'Token'],
            ['type linear Fd := Float', 'Fd'],
            ['type opaque Token := String', 'Token'],
            ['type linear opaque Token := String', 'Token'],
        ] as const) {
            const [diagnostic] = parseSource(source).diagnostics;
            expect(diagnostic?.message).toBe(
                `use \`type ${name} =\` for a nominal type or \`alias ${name} =\` for an alias`,
            );
            expect(diagnostic?.help[0]).toContain('`:=` only updates a location');
        }
        const reversed = parseSource('type opaque linear Name := Backing').diagnostics[0];
        expect(reversed?.message).toContain('linear opaque');
        expect(reversed?.help[0]).toContain('type linear opaque Name = Backing');
    });

    it('reserves `alias` and accepts no modifiers on an alias', () => {
        for (const source of [
            'alias linear T = Int',
            'alias opaque T = Int',
            'alias resource T',
            'fn alias() { 1 }',
            'const alias = 1',
        ])
            expect(parseSource(source).diagnostics.length).toBeGreaterThan(0);
    });

    it('highlights the alias keyword, name and alias type', () => {
        const source = 'alias Point = {x: Int}\ntype N = Int';
        const roles = highlightSource(source).spans.map((span) => [
            source.slice(span.start, span.end),
            span.role,
        ]);
        expect(highlightSource(source).grammarComplete).toBe(true);
        expect(roles).toContainEqual(['alias', 'keyword']);
        expect(roles).toContainEqual(['Point', 'type']);
        expect(roles).toContainEqual(['x', 'field']);
        expect(roles).toContainEqual(['type', 'keyword']);
    });
});
