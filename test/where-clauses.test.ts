import { describe, expect, it } from 'bun:test';
import { parseSource } from '../src/parse.ts';
import { checkSource, CompileError } from '../src/frontend.ts';
import { prepareFile } from '../src/frontend/dependencies.ts';
import { analyzeProgram, MemoryModuleHost } from '../src/modules.ts';
import { runTests } from '../src/test-runner.ts';
import { formatSource } from '../web/format-source.ts';
import type { TopItem } from '../src/frontend/ast.ts';

const parsed = (source: string): TopItem[] => {
    const report = parseSource(source);
    expect(report.diagnostics).toEqual([]);
    return report.items.map((item) => {
        if (item.kind !== 'valid') throw new Error('Expected valid syntax');
        return item.value;
    });
};
const code = (source: string) => {
    try {
        checkSource(source, { typeErrors: 'strict' });
    } catch (e) {
        if (e instanceof CompileError) return e.diagnostics.map((d) => d.code);
        throw e;
    }
    return [];
};
const withoutLocations = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value, (key, v) => (key === 'loc' || key === 'end' ? undefined : v)));

describe('where clause syntax and signatures (phase 1)', () => {
    it('snapshots one and several constraints', () => {
        expect(
            withoutLocations(parsed('f :: (a) => String where [a.show : (a) => String]')),
        ).toMatchSnapshot();
        expect(
            withoutLocations(
                parsed('f :: (a) => String where [a.show : (a) => String, a.visit : (a) => ()]'),
            ),
        ).toMatchSnapshot();
    });
    it('supports multiline bracket contents and stable formatting', () => {
        const source = `f :: (a) => String where [
    a.show : (a) => String
    a.visit : (a) => ()
]
fn f(a) a.show()
`;
        const formatted = formatSource(source);
        expect(withoutLocations(parsed(formatted))).toEqual(withoutLocations(parsed(source)));
        expect(formatSource(formatted)).toBe(formatted);
        expect(formatted).toMatchSnapshot();
        expect(
            parseSource('f :: (a) => String\n    where [a.show : (a) => String]').diagnostics
                .length,
        ).toBeGreaterThan(0);
    });
    it('leaves where as an ordinary value, type variable and member name', () => {
        expect(code('fn where(x) x\nwhere(1)')).toEqual([]);
        expect(code('f :: (where) => where\nfn f(x) x')).toEqual([]);
        expect(code('type N := Int\nimpl N { fn where(n) n }\nN.(1).where()')).toEqual([]);
    });
    it('retains clauses and renames referenced types during impl expansion', () => {
        const file = prepareFile(
            parsed(`type N := Int
impl N {
    type Result := String
    show :: (a) => Result where [a.show : (a) => Result]
    fn show(a) Result.(a.show())
}`),
        );
        expect(file.errors).toEqual([]);
        const decl = [...file.functions.values()].find((f) => f.name === 'N.show')!.declaration!;
        expect(decl.name.text).toBe('N.show');
        expect(decl.constraints![0]!.ann).toMatchObject({ type: 'fn', body: { text: 'N.Result' } });
        expect(decl.constraints![0]!.receiver).toMatchObject({ text: 'a' });
    });
    it('refuses valid clauses before checking bodies or publishing recovery signatures', () => {
        for (const source of [
            'f :: (a) => String where [a.show : (a) => String]\nfn f(a) a.show()',
            'f :: (c) => item where [c.get : (c, Int) => item, item.show : (item) => String]\nfn f(c) c.get(0)',
            'f :: (a) ={e}> () where [a.visit : (a) ={e}> ()]\nfn f(a) a.visit()',
        ])
            expect(code(source)).toEqual(['where-not-supported']);
        expect(code('f :: (a) => a where [a.show : (a) => String]\nfn f(a) missing(a)')).toEqual([
            'where-not-supported',
        ]);
    });
    it('validates rejected signature shapes through rejects blocks', () => {
        const cases = [
            'f :: Int where [a.show : (a) => String]\nfn f() 1',
            'f :: (a) => a where [Int.show : (Int) => String]\nfn f(a) a',
            'f :: (a) => a where [b.show : (b) => String]\nfn f(a) a',
            'f :: ({x: Int, ...r}) => Int where [r.show : (r) => String]\nfn f(x) 1',
            'f :: (a) ={dep: b}> a where [b.show : (b) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : Int]\nfn f(a) a',
            'f :: (a) => a where [a.show : () => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (~a) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (mut a) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (b) => String]\nfn f(a) a',
            'f :: (a) => a where [a.show : (a) => String, a.show : (a) => Int]\nfn f(a) a',
            'f :: (a) => a where [a.show : (a) => String]\nconst f = 1',
        ];
        for (const source of cases) {
            expect(code(source)).toEqual(['invalid-where-clause']);
            const result = runTests(`rejects "invalid-where-clause" {\n${source}\n}`);
            expect(result).toHaveLength(1);
            expect(result[0]!.failure).toBeUndefined();
        }
    });
    it('orders concrete types used only in clauses before their signatures', () => {
        expect(
            code('f :: (a) => a where [a.show : (a) => Result]\nfn f(a) a\ntype Result := String'),
        ).toEqual(['where-not-supported']);
    });
    it('rejects unsupported placements and applied receivers in syntax', () => {
        for (const source of [
            'type N := Int where [a.show : (a) => String]',
            'const f = 1 where [a.show : (a) => String]',
            'fn f(x: a where [a.show : (a) => String]) x',
            'f :: (a) => a where [List(a).show : (a) => String]',
        ])
            expect(parseSource(source).diagnostics.length).toBeGreaterThan(0);
    });
    it('keeps imported clauses visible to validation after module rewriting', () => {
        const host = new MemoryModuleHost({
            '/main.lm':
                'import Text\nf :: (a) => Text.Name where [a.show : (a) => Text.Name]\nfn f(a) a.show()',
            '/Text.lm': 'type Text := String\nimpl Text { type Name := String }',
        });
        try {
            analyzeProgram(
                {
                    id: '/main.lm',
                    path: '/main.lm',
                    text: 'import Text\nf :: (a) => Text.Name where [a.show : (a) => Text.Name]\nfn f(a) a.show()',
                },
                { host, typeErrors: 'strict' },
            );
            throw new Error('Expected a phase 1 diagnostic');
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            expect(error.diagnostics.map((d) => d.code)).toEqual(['where-not-supported']);
        }
    });
});
