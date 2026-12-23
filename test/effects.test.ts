import { describe, expect, it } from 'bun:test';
import { Checker } from '../src/frontend/check.ts';
import { policyFor, type Mode } from '../src/frontend/mode.ts';
import { prepareFile } from '../src/frontend/dependencies.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { highlightSource } from '../src/highlight.ts';
import { parseSource } from '../src/parse.ts';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import {
    legacySelection,
    legacyTaskSelection,
    needsLegacyBindings,
} from './platforms/test-host.ts';

/** The printed scheme of every function, checked group by group. */
const schemes = (source: string, mode: Mode = 'pure') => {
    const checker = new Checker(
        undefined,
        undefined,
        policyFor(mode),
        undefined,
        needsLegacyBindings(source) ? legacySelection(mode === 'dual') : undefined,
    );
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
        // A variable a caller fills is still printed beside a callee limited to none.
        [
            'u :: (() ={![]}> (() ={!e}> ())) ={!e}> ()\nfn u(p) { p()() }',
            '(() ={![]}> () ={!e}> ()) ={!e}> ()',
        ],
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
        ['f :: () ={!Heap}> ()\nfn f() sleep(1)', 'undeclared-effect'],
        ['f :: () ={!Sleep, !Heap}> ()\nfn f() sleep(1)', 'accepted'],
        ['f :: () ={!Nope}> ()\nfn f() 1', 'unknown-effect'],
        ['type Io = [Sleep, Heap]\nf :: () ={!Io}> ()\nfn f() sleep(1)', 'accepted'],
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

describe('constants', () => {
    // Mark a parsed function as the one that stands for a constant, which the checker takes
    // strictly: no error may escape it.
    const constant = (source: string, mode: Mode) => {
        const checker = new Checker(
            undefined,
            undefined,
            policyFor(mode),
            undefined,
            needsLegacyBindings(source) ? legacySelection(mode === 'dual') : undefined,
        );
        const items = parseSource(source).items.map((item) => {
            if (item.kind !== 'valid') throw new Error(`Parse failed: ${source}`);
            return item.value;
        });
        const { functionGroups } = prepareFile(items);
        try {
            functionGroups.forEach((group, i) => {
                const members = checker.checkGroup(
                    group.map((f) => ({
                        ast:
                            i === functionGroups.length - 1
                                ? ({ ...f.item, constant: true } as typeof f.item)
                                : f.item,
                        declaration: f.declaration,
                    })),
                );
                checker.publishGroup(members);
            });
        } catch (error) {
            if (error instanceof TypeDiagnostic) return error.code;
            throw error;
        }
        return 'accepted';
    };

    describe.each(['pure', 'dual'] as const)('in %s mode', (mode) => {
        it.each([
            ['fn c() 1', 'accepted'],
            // Using a function as a value, or making one, performs nothing.
            ['fn c() sleep', 'accepted'],
            ['fn c() { fn () sleep(1) }', 'accepted'],
            ['fn pure() 1\nfn c() pure()', 'accepted'],
            ['fn c() sleep(1)', 'effect-in-constant'],
            ['fn f() sleep(1)\nfn c() f()', 'effect-in-constant'],
            ['fn apply(g) g()\nfn c() apply(fn () sleep(1))', 'effect-in-constant'],
            ['fn c() { spawn(fn () ())\n 1 }', 'effect-in-constant'],
            ['c :: () => ()\nfn c() sleep(1)', 'effect-in-constant'],
            // A callback that is concrete and pure is no effect, whatever the helper allows.
            ['fn apply(g) g()\nfn c() apply(fn () 1)', 'accepted'],
            ['fn apply(g, n) g(n)\nfn c() apply(sleep, 1)', 'effect-in-constant'],
            // Nothing supplies a dependency to a constant, but an `inject` inside it can.
            ['fn c() #clock', 'effect-in-constant'],
            ['fn c() { inject clock = 1\n #clock }', 'accepted'],
            // No error may escape it, but one that is caught whole is no matter.
            ['fn c() { throw Boom }', 'uncaught-error'],
            ['fn f() { throw Boom }\nfn c() f()', 'uncaught-error'],
            ['fn f() { throw Boom }\nfn c() { try f() catch { Boom -> 0 } }', 'accepted'],
            [
                'fn f() { throw Boom }\nfn g() { throw Bang }\nfn c() { try { f() + g() } catch { Boom -> 0 } }',
                'uncaught-error',
            ],
            ['c :: () => Int\nfn c() { throw Boom }', 'uncaught-error'],
        ])('%s', (source, expected) => expect(constant(source, mode)).toBe(expected));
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
            {
                host: new MemoryModuleHost({ '/app/Lib.lm': lib }),
                platformSelection: legacyTaskSelection(),
            },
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

describe('lens effects', () => {
    /** `noisy`'s cleanup sleeps and `quiet`'s does nothing. */
    const lenses = `fn noisy() ~{
    lens v <- 1
    sleep(1)
}
fn quiet() ~{
    lens v <- 1
    ()
}
fn peek(mut ~c) { let _ = dup(~c)
    () }
fn end(own ~c) { peek(~c) }
fn boom() { throw Boom }
fn defer(own ~c) { fn () end(~c) }
`;
    const last = (source: string) => scheme(lenses + source, 'dual').split(' where ')[0];

    it.each([
        // Creating a lens performs its setup, and not its cleanup.
        ['fn f() ~noisy()', '() ={![]}> own Int/a!Sleep'],
        ['fn f() ~{ lens v <- { sleep(1)\n 1 }\n () }', '() ={!Sleep}> own Int/a![]'],
        // Whoever ends it does.
        ['fn f() { let c = ~noisy()\n peek(~c) }', '() ={!Sleep}> mut ()'],
        ['fn f() peek(~noisy())', '() ={!Sleep}> mut ()'],
        ['fn f() { noisy() := 2\n () }', '() ={!Sleep}> mut ()'],
        ['fn f() { let c = ~(noisy(), quiet())\n () }', '() ={!Sleep}> mut ()'],
        // A moved lens is its new holder's.
        ['fn f(own ~c) end(~c)', '(own ~a!e) ={!e}> mut ()'],
        ['fn f() { let c = ~noisy()\n end(~c) }', '() ={!Sleep}> mut ()'],
        ['fn f() defer(~noisy())', '() ={![]}> linear () ={!Sleep}> mut ()'],
        ['fn f(own ~c) defer(~c)', '(own ~a!e) ={![]}> linear () ={!e}> mut ()'],
        // A returned lens carries what it was given and what its cleanup adds.
        ['fn f(own ~c) ~c', '(own a/b!e) ={![]}> own a/b!e'],
        [
            'fn f(own ~c) ~{ lens v <- dup(~c)\n c := v\n sleep(1) }',
            '(own a/b!e) ={![]}> own a/b![Sleep, ...e]',
        ],
        [
            'fn f(mut ~c) ~{ lens v <- dup(~c)\n c := v\n sleep(1) }',
            '(mut a/b) ={![]}> mut a/b!Sleep',
        ],
        ['fn f() ~{\n let c = ~noisy()\n c\n }', '() ={![]}> own Int/a!Sleep'],
        // What the body still holds ends with the lens it returns.
        ['fn f(own ~a, own ~b) ~a', '(own a/b!e, own ~c!f) ={![]}> own a/b![...e, ...f]'],
        // A throw through a lens's scope ends it, even one that would have moved.
        [
            'fn f() { let c = ~noisy()\n boom()\n defer(~c) }',
            '() ={[Boom], !Sleep}> linear () ={!Sleep}> mut ()',
        ],
        [
            'fn k(own ~c, x) defer(~c)\nfn f() k(~noisy(), boom())',
            '() ={[Boom], !Sleep}> linear () ={!Sleep}> mut ()',
        ],
        [
            'fn f() { let c = ~noisy()\n try { boom()\n let mut g = defer(~c)\n g() } catch {_ -> ()} }',
            '() ={!Sleep}> mut ()',
        ],
        // The branches that keep a lens another moved end it.
        [
            'fn f(b) { let c = ~noisy()\n if b then { let mut g = defer(~c)\n spawn(g) } else () }',
            '(Bool) ={![Sleep, Spawn]}> mut ()',
        ],
        // Lenses that meet are one.
        [
            'fn f(b) ~{ match b { true -> quiet()\n false -> noisy() } }',
            '(Bool) ={![]}> own Int/a!Sleep',
        ],
    ])('%s', (source, expected) => expect(last(source)).toBe(expected));

    it.each([
        ['f :: () ={![]}> ()\nfn f() { let c = ~noisy()\n () }', 'undeclared-effect'],
        ['f :: () ={![]}> ()\nfn f() peek(~noisy())', 'undeclared-effect'],
        ['f :: () ={![]}> ()\nfn f() { let c = ~quiet()\n end(~c) }', 'accepted'],
        // Borrowing a lens ends nothing.
        ['f :: (mut ~Int) ={![]}> ()\nfn f(mut ~c) peek(~c)', 'accepted'],
        ['f :: (own ~Int!Sleep) ={![]}> ()\nfn f(own ~c) ()', 'undeclared-effect'],
        ['f :: (own ~Int!Sleep) ={!Sleep}> ()\nfn f(own ~c) ()', 'accepted'],
        // A limit on a lens survives generalization and reaches through what passes it on.
        ['f :: (own ~Int![]) => ()\nfn f(own ~c) ()\nfn u() f(~noisy())', 'undeclared-effect'],
        [
            'f :: (own ~Int) ={![]}> ()\nfn f(own ~c) ()\nfn h(own ~c) f(~c)\nfn u() h(~noisy())',
            'undeclared-effect',
        ],
        ['f :: () => own ~Int![]\nfn f() ~noisy()', 'undeclared-effect'],
        ['f :: (own ~Int!e) ={![]}> ()\nfn f(own ~c) ()', 'undeclared-effect'],
        ['f :: (mut ~Int![]) => ()\nfn f(mut ~c) ()', 'invalid-effects'],
        ['type T := [A((own ~Int) ={![]}> ())]\n1', 'missing-effects'],
        ['type T := [A(() ={![]}> own ~Int)]\n1', 'missing-effects'],
        ['type T := [A((own ~Int!e) ={![]}> ())]\n1', 'open-effects'],
        ['type T := [A(() ={![]}> own ~Int![])]\nfn z() T.A(fn () ~noisy())', 'undeclared-effect'],
        [
            'type T := [A((own ~Int!Sleep) ={![]}> ())]\nfn z() T.A(fn (own ~c) ())',
            'undeclared-effect',
        ],
        ['type Io = [Sleep]\nf :: (own ~Int!Io) ={!Io}> ()\nfn f(own ~c) ()', 'accepted'],
    ])('%s', (source, expected) => expect(code(lenses + source, 'dual')).toBe(expected));

    it.each([
        'fn f(own ~c) end(~c)',
        'fn f(own ~c) ~c',
        'fn f() ~noisy()',
        'fn f(own ~c) defer(~c)',
        'fn f(own ~c) ~{ lens v <- dup(~c)\n c := v\n sleep(1) }',
        'fn f(own ~a, own ~b) ~(a, b)',
    ])('reads back the printed type of %s', (definition) => {
        const printed = scheme(lenses + definition, 'dual');
        const signature = printed.split(' where ')[0];
        expect(scheme(`${lenses}f :: ${signature}\n${definition}`, 'dual')).toBe(printed);
    });

    it.each([
        '~File!X',
        '~File!x',
        '~File![X, Y]',
        '~File![]',
        '=File!X',
        '~File(a)!X',
        '=File(a)![...e]',
        'File/Int!X',
        'File/=Int!X',
        'File(a)/=Int(b)!X',
        '~G.R!X',
        '~G.R!G.E',
        '=G.R(a)!X',
        'G.R(a)/=G.S!X',
        '~(a, b)!X',
        '~{a: Int}!X',
        'mut ~File![X, ...e]',
    ])('parses %s', (type) => {
        const report = parseSource(`f :: () => ${type}`);
        expect(report.items[0]?.kind).toBe('valid');
        expect(JSON.stringify(report.items)).toContain('"effects"');
    });
});

it('keeps lens effects across module boundaries', () => {
    const lib = `type Lib := Int
impl Lib {
 fn noisy() ~{
  lens v <- 1
  sleep(1)
 }
 quiet :: (own ~Int![]) => ()
 fn quiet(own ~c) ()
}`;
    const check = (main: string) => () =>
        checkProgram(
            { id: '/app/main.lm', path: '/app/main.lm', text: main },
            {
                host: new MemoryModuleHost({ '/app/Lib.lm': lib }),
                mode: 'dual',
                platformSelection: legacyTaskSelection(true),
            },
        );
    expect(check('import Lib\n{ let c = ~Lib.noisy()\n () }')).not.toThrow();
    expect(check('import Lib\nLib.quiet(~Lib.noisy())')).toThrow('Sleep');
});
