import { readFileSync } from 'node:fs';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { describe, expect, it } from 'bun:test';
import { checkSource } from '@/src/compiler-core.ts';
import { CompileError } from '@/src/core/errors.ts';
import { runTests } from '@/src/test-runner.ts';
import { rewritePure } from '@/src/frontend/pure.ts';
import { parseSource } from '@/src/parse.ts';
import { legacySelection } from './platforms/legacy-host.ts';

function check(text: string) {
    return checkSource(text, { platform: legacySelection(), pure: true });
}

const run = (text: string) => executeTypedProgram(check(text)) as unknown;

it('marks parameters and lets as mut, leaves the parsed tree alone, and chooses the words of written lenses', () => {
    const parsed = parseSource(
        'f :: (Int, ~Int, a/b) => ~Int\nfn f(x, ~y): ~Int ~{ let z = x\n y }\nmake :: (Int) => ~Int',
    );
    expect(parsed.diagnostics).toEqual([]);
    const source = parsed.items.flatMap((i) => (i.kind === 'valid' ? [i.value] : []));
    const before = structuredClone(source);
    const { ast, diagnostics: rejected } = rewritePure(source);
    expect(rejected).toEqual([]);
    expect(source).toEqual(before);
    expect(ast).toMatchObject([
        {
            ann: {
                args: [
                    { type: 'mut' },
                    { type: 'lens', access: 'mut' },
                    { type: 'lens', access: 'mut' },
                ],
                body: { type: 'lens', access: 'mut' },
            },
        },
        {
            args: [
                { pat: { text: 'x' }, mut: true },
                { pat: { type: 'lens' }, mut: true },
            ],
            ann: { type: 'lens', access: 'mut' },
            body: { type: 'lens', lens: { type: 'let', mut: true } },
        },
        // It borrows no lens, so the one it gives is owned.
        { ann: { body: { type: 'lens', access: 'own' } } },
    ]);
});

describe('lenses are writable borrows', () => {
    it('writes through a parameter, written or not', () => {
        for (const parameter of ['~x', '~x: ~Int'])
            expect(run(`fn inc(${parameter}) { x := x + 1 }\n{ let n = 1\n inc(~n)\n n }`)).toBe(2);
        expect(
            run('inc :: (~Int) => ()\nfn inc(~x) { x := x + 1 }\n{ let n = 1\n inc(~n)\n n }'),
        ).toBe(2);
    });

    it('takes a parameter that is only read, and lends it to one that only reads', () => {
        const source = 'fn double(~x) { dup(~x) * 2 }\n{ let n = 4\n let d = double(~n)\n (d, n) }';
        expect(run(source)).toEqual([8, 4]);
        // It is still a writable lens, which is how the type is printed.
        expect(diagnostics(`${source}\ndouble(1)`)[0]!.message).toContain('mut ~');
    });

    it('changes the type of what a lens holds', () => {
        for (const source of [
            'show :: (Int/String) => ()\nfn show(~x) { x := "${x}" }',
            'fn show(~x: Int/String) { x := "${x}" }',
        ])
            expect(run(`${source}\n{ let n = 1\n show(~n)\n n }`)).toBe('1');
    });

    it('gives a borrowed lens from a function that borrows one', () => {
        for (const source of [
            'first :: (~(Int, Int)) => ~Int\nfn first(~(a, b)) ~a',
            'fn first(~(a, b)): ~Int ~a',
        ])
            expect(run(`${source}\n{ let p = (1, 2)\n first(~p) := 5\n p }`)).toEqual([5, 2]);
    });

    it('gives an owned lens from a function that borrows none', () => {
        for (const source of [
            'fresh :: (Int) => ~Int\nfn fresh(n) ~{ lens v <- n\n v }',
            'fn fresh(n): ~Int ~{ lens v <- n\n v }',
        ])
            expect(run(`${source}\n{ let c = ~fresh(3)\n c := c + 1\n dup(~c) }`)).toBe(4);
    });

    it('writes a lens in the type of a callback', () => {
        const apply = 'apply :: ((~Int) => (), ~Int) => ()\nfn apply(f, ~x) { f(~x) }';
        expect(run(`${apply}\n{ let n = 1\n apply(fn (~x) { x := x + 1 }, ~n)\n n }`)).toBe(2);
        expect(
            run(
                'use :: ((~(Int, Int)) => ~Int) => Int\nfn use(f) { let p = (1, 2)\n f(~p) := 7\n let (a, b) = p\n a + b }\nuse(fn (~(a, b)) ~a)',
            ),
        ).toBe(9);
    });
});

it('passes local closures to user and library callbacks but refuses to copy one', () => {
    check('fn ap(f) { f(1) }\nap(fn (x) { x })');
    check('fn ap(f: (Int) => Int) { f(1) }\nap(fn (x) { x })');
    check('fn start() { spawn(fn () { () }) }');
    expect(() => check('{ fn local(x) { x }\n dup(~local) }')).toThrow(
        /cannot be shared or copied/,
    );
});

it('copies dependency values and infers owned parameters for injected functions', () => {
    check('fn read() { let a = #k\n a }\n{ inject k = 1\n read() }');
    for (const body of ['#k(1)', 'let f = #k\n f(1)', '#k.f(1)']) {
        const entry = body.includes('.f') ? '{f: id}' : 'id';
        check(`fn id(x) { x }\nfn read() { ${body} }\n{ inject k = ${entry}\n read() }`);
    }
    check('read :: () ={k: (Int) => Int}> Int\nfn read() { #k(1) }');
});

function diagnostics(text: string) {
    try {
        check(text);
    } catch (error) {
        if (error instanceof CompileError) return error.diagnostics;
        throw error;
    }
    throw new Error('Expected a pure source error');
}

it('rejects dual-only forms and imports before module resolution', () => {
    for (const [source, form] of [
        ['{ let mut n = 1\n n }', 'mut'],
        ['const limit = 10', 'const'],
        ['type linear T := [A]', 'type linear'],
        ['fn f(g: once (Int) => Int) { g(1) }', 'once'],
        ['fn f(g: linear (Int) => Int) { g(1) }', 'linear'],
        ['type T := [A]\nimpl T { derive schema }', 'derive schema'],
        ['import Stack', 'single-file'],
        ['f :: (a) => b where [a.get : (a) => b]\nfn f(x) { x.get() }', 'where'],
        ['fn f(mut ~x) { x := 1 }', '`mut`'],
        ['fn f(own ~x) { () }', '`own`'],
        ['fn f(~x: mut ~Int) { x := 1 }', '`mut`'],
        ['f :: (mut ~Int) => ()', '`mut`'],
        ['f :: (own ~Int) => ()', '`own`'],
        ['f :: (~Int) => mut ~Int', '`mut`'],
        ['f :: (Int) => own ~Int', '`own`'],
        ['f :: ((mut a/b) => ()) => ()', '`mut`'],
    ] as const) {
        expect(diagnostics(source)).toMatchObject([
            { code: 'pure-syntax', message: expect.stringContaining(form) },
        ]);
    }
});

it('points at both reads in the original source after rewriting binders', () => {
    const source = 'fn twice(x) {\n    let n = x\n    n + n\n}';
    const read = source.indexOf('n + n');
    expect(diagnostics(source)[0]).toMatchObject({
        code: 'use-after-move',
        primary: { span: { start: read + 4, end: read + 5 } },
        related: [{ span: { start: read, end: read + 1 } }],
    });
});

it('checks test bodies using the requested syntax', () => {
    const options = { platform: legacySelection(), pure: true };
    expect(() => runTests('test "bad" { let mut n = 3\n () }', options)).toThrow(/pure syntax/);
    expect(runTests('test "ok" { let n = 3\n let result = !n + n\n () }', options)).toMatchObject([
        { name: 'ok', output: '' },
    ]);
});

it('runs the single-file teaching examples with the pure rewrite', () => {
    const run = (name: string) =>
        executeTypedProgram(
            check(readFileSync(new URL(`../examples/pure/${name}.lm`, import.meta.url), 'utf8')),
        );
    expect(run('1-plain-fns')).toEqual([25, 15]);
    expect(run('2-little-lens')).toBe(4);
    expect(run('mandelbrot-pure')).toMatchObject({ name: 'Image', items: [66, 77, 16, 12] });
    expect(run('tic-tac-toe-pure')).toMatchObject({ name: 'Won', items: [{ name: 'X' }] });
});
