import { describe, expect, it } from 'bun:test';
import { Checker } from '../src/frontend/check.ts';
import { policyFor, type Mode } from '../src/frontend/mode.ts';
import { prepareFile } from '../src/frontend/dependencies.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { highlightSource } from '../src/highlight.ts';
import { parseSource } from '../src/parse.ts';
import { checkProgram, MemoryModuleHost } from '../src/modules.ts';

/** The printed scheme of every function, checked group by group. */
const schemes = (source: string, mode: Mode = 'pure') => {
    const checker = new Checker(undefined, undefined, policyFor(mode));
    const prepared = prepareFile(
        parseSource(source).items.map((item) => {
            if (item.kind !== 'valid') throw new Error(`Parse failed: ${source}`);
            return item.value;
        }),
    );
    for (const group of prepared.typeGroups) checker.addTypes(group.map((t) => t.item));
    const found: Record<string, string> = {};
    for (const group of prepared.functionGroups) {
        const members = checker.checkGroup(
            group.map((f) => ({ ast: f.item, declaration: f.declaration })),
        );
        checker.publishGroup(members);
        members.forEach((m, i) => (found[group[i]!.name] = printScheme(m.scheme, mode === 'dual')));
    }
    return found;
};
const scheme = (source: string, mode?: Mode) => Object.values(schemes(source, mode)).at(-1)!;
const code = (source: string, mode?: Mode) => {
    try {
        schemes(source, mode);
    } catch (error) {
        if (error instanceof TypeDiagnostic) return error.code;
        throw error;
    }
    return 'accepted';
};

describe('inferred effects', () => {
    it.each([
        ['fn f() 1', '() ={![]}> Int'],
        ['fn f() sleep(1)', '() ={!Sleep}> ()'],
        ['fn f() sleep(1)\nfn g() f()', '() ={!Sleep}> ()'],
        ['fn apply(g) g()', '(() ={a, !e}> b) ={a, !e}> b'],
        ['fn apply(g) g()\nfn h() apply(fn () sleep(1))', '() ={!Sleep}> ()'],
        ['fn apply(g) g()\nfn h() apply(fn () 1)', '() ={![]}> Int'],
        // A builtin used as a value keeps what it does.
        ['fn h() sleep', '() ={![]}> (Int) ={!Sleep}> ()'],
    ])('%s', (source, expected) => expect(scheme(source).split(' where ')[0]).toBe(expected));

    it('shares what a recursion group does', () => {
        const found = schemes(
            'fn a(n) { if !n == 0 then sleep(1) else b(n - 1) }\nfn b(n) { a(n) }',
        );
        expect(found.a).toBe('(Int) ={!Sleep}> ()');
        expect(found.b).toBe('(Int) ={!Sleep}> ()');
    });
    it('follows a dependency to what is injected for it', () => {
        expect(
            scheme('fn go() #log(1)\nfn run() {\n inject log = fn (n) sleep(n)\n go()\n }', 'dual'),
        ).toBe('() ={!Sleep}> mut ()');
    });
    it.each(['dual', 'pure'] as const)('counts `spawn` in %s mode', (mode) => {
        const found = scheme('fn f() { spawn(fn () sleep(1)) }', mode);
        expect(found).toContain('Sleep');
        expect(found).toContain('Spawn');
        expect(scheme('fn f() spawn', mode)).toContain('Spawn');
    });
});

describe('written effects', () => {
    it.each([
        ['f :: () ={!Sleep}> ()\nfn f() sleep(1)', 'accepted'],
        ['f :: () ={![Sleep]}> ()\nfn f() sleep(1)', 'accepted'],
        // Omitted is inferred; `![]` is none.
        ['f :: () => ()\nfn f() sleep(1)', 'accepted'],
        ['f :: () ={![]}> ()\nfn f() sleep(1)', 'undeclared-effect'],
        ['f :: () ={!Random}> ()\nfn f() sleep(1)', 'undeclared-effect'],
        ['f :: () ={!Sleep, !Random}> ()\nfn f() sleep(1)', 'accepted'],
        ['f :: () ={!Nope}> ()\nfn f() 1', 'unknown-effect'],
        ['type Io = [Sleep, Random]\nf :: () ={!Io}> ()\nfn f() sleep(1)', 'accepted'],
        // A limit on what a parameter may be given survives generalization.
        [
            'quiet :: (() ={![]}> ()) => ()\nfn quiet(g) g()\nfn h() quiet(fn () sleep(1))',
            'undeclared-effect',
        ],
        [
            'quiet :: (() ={![]}> ()) => ()\nfn quiet(g) g()\nfn h(g) quiet(g)\nfn i() h(fn () sleep(1))',
            'undeclared-effect',
        ],
        ['type T := [A(() => ())]\n1', 'missing-effects'],
        ['type T := [A(() ={!e}> ())]\n1', 'open-effects'],
        ['type T := [A(() ={![]}> ())]\nfn z() T.A(fn () sleep(1))', 'undeclared-effect'],
        [
            'type T := [A(() ={!Sleep}> ())]\nfn y(t) { match t { T.A(f) -> f() } }\nz :: (T) ={![]}> ()\nfn z(t) y(t)',
            'undeclared-effect',
        ],
    ])('%s', (source, expected) => expect(code(source)).toBe(expected));

    it.each([
        'fn f() 1',
        'fn f() sleep(1)',
        'fn f(g) g()',
        'fn f(g, h) { g()\n h() }',
        'fn f(g) { sleep(1)\n g() }',
        'fn f() sleep',
    ])('reads back the printed type of %s', (definition) => {
        const printed = scheme(definition);
        const signature = printed.split(' where ')[0];
        expect(scheme(`f :: ${signature}\n${definition}`)).toBe(printed);
    });
});

it('keeps limits and effects across module boundaries', () => {
    const lib = `type Lib := Int
impl Lib {
 quiet :: (() ={![]}> ()) => ()
 fn quiet(g) g()
 fn noisy() sleep(1)
}`;
    const check = (main: string) => () =>
        checkProgram(
            { id: '/app/main.lm', path: '/app/main.lm', text: main },
            { host: new MemoryModuleHost({ '/app/Lib.lm': lib }) },
        );
    expect(check('import Lib\nLib.quiet(fn () ())')).not.toThrow();
    expect(check('import Lib\nLib.quiet(fn () sleep(1))')).toThrow('Sleep');
    expect(check('import Lib\nLib.quiet(Lib.noisy)')).toThrow('Sleep');
});

it('highlights effect names as types', () => {
    const source = 'f :: (() ={!e}> a) ={![Sleep, ...e]}> a';
    const spans = highlightSource(source).spans.map((s) => [source.slice(s.start, s.end), s.role]);
    expect(spans).toContainEqual(['Sleep', 'type']);
    expect(spans).toContainEqual(['e', 'type']);
});
