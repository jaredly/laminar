import { describe, expect, it } from 'bun:test';
import { checkSource, CompileError } from './backend/checked-source.ts';
import { MemoryModuleHost } from '../src/modules.ts';
import type { Diagnostic } from '../src/diagnostics.ts';

const check = (text: string, files: Record<string, string> = {}): Diagnostic[] => {
    const host = new MemoryModuleHost({ '/app/Lib.lm': text, ...files });
    try {
        checkSource(text, {
            host,
            source: { id: '/app/Lib.lm', path: '/app/Lib.lm' },
            published: true,
        });
    } catch (error) {
        if (error instanceof CompileError) return [...error.diagnostics];
        throw error;
    }
    return [];
};

/** The signature each diagnostic offers, by the member it is for. */
const offered = (diagnostics: Diagnostic[]) =>
    new Map(
        diagnostics.map((d) => {
            expect(`${d.code}: ${d.message} ${d.primary?.span.start}`).toStartWith(
                'inferred-export',
            );
            const signature = /^write the signature `(.*)`$/s.exec(d.help[0]!)![1]!;
            return [signature.slice(0, signature.indexOf(' :: ')), signature] as const;
        }),
    );

/** Put each offered signature before the member it names. */
const pasted = (text: string, signatures: ReadonlyMap<string, string>) =>
    text.replace(/^( *)(?:fn|const) ([a-zA-Z_]\w*)/gm, (line, indent, name) => {
        const signature = signatures.get(name);
        return signature ? `${indent}${signature}\n${line}` : line;
    });

/** Every export is reported, and what is offered for each one checks. */
const roundTrip = (members: string[], before = '') => {
    const names = members.map((m) => /^(?:fn|const) (\w+)/.exec(m)![1]!);
    const text = `${before}type Lib = Int\nimpl Lib {\n${members.join('\n')}\n}`;
    const first = check(text);
    const signatures = offered(first);
    expect([...signatures.keys()].sort()).toEqual([...names].sort());
    const signed = pasted(text, signatures);
    expect(check(signed).map((d) => `${d.code}: ${d.message}\n${signed}`)).toEqual([]);
    return signatures;
};

describe('published libraries', () => {
    it('offers signatures that check: values, callbacks, errors, effects and needs', () => {
        const found = roundTrip([
            'fn one() 1',
            'fn nap(n) { sleep(n)\n 2 }',
            'fn apply(f, x) f(x)',
            'fn both(f, g) { f()\n g() }',
            'fn logged(f) { print("calling")\n f() }',
            'fn nested(p) { p()() }',
            'fn quietly(g) 1',
            'fn boom(x) { if x == 0 { throw Boom } else { throw Bad(x) } }',
            'fn recover(f) { try f() catch { Boom -> 0 } }',
            'fn needy() #log(1)',
            'fn provide() {\n inject log = fn (n) Task.detach(~async (fn () ())())\n needy()\n }',
            'fn start() { Task.detach(~async sleep(1)) }',
            'fn builtin() sleep',
            'fn field(r) r.size',
            'fn make(x) { fn () { print("x")\n x } }',
            'fn tagged(x) Some(x)',
            'fn wrap(n) { Lib.(n) }',
            'fn same(a, b) { a == b }',
        ]);
        expect(found.get('nap')).toBe('nap :: (Int) ={![Sleep, Async]}> mut Int');
        expect(found.get('nested')).toContain('!');
    });

    it('offers signatures that check for constants, which only dual mode has', () => {
        const found = roundTrip(['const limit = 10', 'const pair = (1, "two")']);
        expect(found.get('limit')).toBe('limit :: Int');
    });

    it('offers signatures for unused arguments and spawned callbacks', () => {
        roundTrip(['fn size(xs) { 1 }', 'fn spawns(f) Task.detach(~async f())']);
    });

    it('offers signatures with lenses that check', () => {
        roundTrip([
            'fn noisy() ~{\n lens v <- 1\n sleep(1)\n }',
            'fn quiet() ~{\n lens v <- 1\n ()\n }',
            'fn peek(mut ~c) { let _ = dup(~c)\n () }',
            'fn finish(own ~c) { let _ = dup(~c)\n () }',
            'fn later(own ~c) { fn () finish(~c) }',
            'fn back(own ~c) ~c',
            'fn view(mut ~c) ~{ lens v <- dup(~c)\n c := v\n sleep(1) }',
            'fn use() { finish(~noisy()) }',
            // A callee known only by its calls is written as returning an owned lens.
            'fn assign(p) { p() := 2\n () }',
        ]);
    });

    it('offers one signature for each member of a recursion group', () => {
        roundTrip([
            'fn even(n) { if n == 0 { true } else { sleep(1)\n odd(n - 1) } }',
            'fn odd(n) { if n == 0 { false } else { even(n - 1) } }',
        ]);
    });

    it('says which requirements cannot be written, and leaves them out', () => {
        const [found] = check('type Lib = Int\nimpl Lib {\nfn same(a, b) { a == b }\n}');
        expect(found?.help).toEqual([
            'write the signature `same :: (a, a) ={![]}> mut Bool`',
            '`where Copyable(a), Comparable(a)` is left out of it: that cannot be written, and is still inferred',
        ]);
    });

    it('says when an offered type has no name here', () => {
        const [found] = check('import Mid\ntype Lib = Int\nimpl Lib {\nfn g() Mid.m()\n}', {
            '/app/Mid.lm':
                'import Dep\ntype Mid = Int\nimpl Mid {\nm :: () ={![]}> Dep\nfn m() Dep.d()\n}',
            '/app/Dep.lm': 'type Dep = Int\nimpl Dep {\nd :: () ={![]}> Dep\nfn d() Dep.(1)\n}',
        });
        expect(found?.help[1]).toContain('`Dep` has no name in this file');
    });

    const library = (body: string) => `type Lib = Int\nimpl Lib {\n${body}\n}`;

    it.each([
        ['f :: () => Int\nfn f() 1', '`=>`'],
        ['f :: () ={}> Int\nfn f() 1', 'no `!` term'],
        ['f :: (() ={![]}> (() => Int)) ={![]}> Int\nfn f(g) 1', '`=>`'],
        ['f :: ({k: Int, ..._}) ={![]}> Int\nfn f(r) r.k', '`..._`'],
        ['f :: () ={log: (Int) => (), ![]}> Int\nfn f() 1', '`=>`'],
    ])('refuses a partial signature: %s', (member, reason) => {
        const [found] = check(library(member));
        expect(found?.code).toBe('inferred-export');
        expect(found?.message).toContain(reason);
        expect(found?.help[0]).toStartWith('write the signature `f :: ');
    });

    it.each([
        ['f :: (own ~Int) ={![]}> ()\nfn f(own ~c) { let _ = dup(~c)\n () }', '`own ~` parameter'],
        ['f :: () ={![]}> own ~Int\nfn f() ~{\n lens v <- 1\n () }', 'lens result'],
    ])('refuses a lens that leaves its effects out: %s', (member, reason) => {
        expect(check(library(member))[0]?.message).toContain(reason);
    });

    it('counts what a structural alias leaves out, where an export uses it', () => {
        const text = `alias Job = () => ()\n${library('f :: (Job) ={![]}> ()\nfn f(j) ()')}`;
        expect(check(text)[0]?.message).toContain('in the alias `Job`');
        const nested = library('alias Job = () => ()');
        expect(check(nested)[0]?.message).toStartWith('Published `Lib.Job`');
    });

    it('accepts a fully specified library, and leaves private definitions to infer', () => {
        const text = `alias Job = () ={![]}> ()
fn helper() sleep(1)
type Lib = Int
impl Lib {
    type Held = [Held(() ={!Sleep}> ())]
    f :: (Job) ={!Sleep, !Async}> ()
    fn f(j) helper()
}`;
        expect(check(text)).toEqual([]);
    });

    it('checks the nested members and the modules a library imports', () => {
        const dependency = 'type Dep = Int\nimpl Dep {\n fn g() 1\n}';
        const text = `import Dep\n${library('type Inner = Int\nimpl Inner {\n fn h() 1\n }')}`;
        const found = check(text, { '/app/Dep.lm': dependency });
        expect(found.map((d) => d.message.split('`')[1])).toEqual(['Dep.g']);
        const own = check(text, { '/app/Dep.lm': 'type Dep = Int' });
        expect(own.map((d) => d.message.split('`')[1])).toEqual(['Lib.Inner.h']);
    });
});
