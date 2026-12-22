import { readFileSync } from 'node:fs';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { expect, it } from 'bun:test';
import { checkSource } from '@/src/compiler-core.ts';
import { CompileError } from '@/src/core/errors.ts';
import { runTests } from '@/src/test-runner.ts';
import { rewritePure } from '@/src/frontend/pure.ts';
import { parseSource } from '@/src/parse.ts';
import { legacySelection } from './platforms/legacy-host.ts';

function check(text: string) {
    return checkSource(text, { platform: legacySelection(true), pure: true });
}

it('reports insertion points for written binders and owned types, excluding borrowed lenses and generated patterns', () => {
    const text = 'f :: (Int, ~Int) => Int\nfn f(x, ~y) { let z = x\n if true then z else 0 }';
    const parsed = parseSource(text);
    expect(parsed.diagnostics).toEqual([]);
    const source = parsed.items.flatMap((i) => (i.kind === 'valid' ? [i.value] : []));
    const result = rewritePure(source);
    expect([...result.binderOffsets].map((i) => text.slice(i).match(/^\w+/)?.[0])).toEqual([
        'Int',
        'Int',
        'x',
        'z',
    ]);
    expect(source[1]).toMatchObject({
        type: 'fn',
        args: [{ pat: { text: 'x' } }, { pat: { type: 'lens' } }],
    });
    check(text);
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
    const options = { platform: legacySelection(true), pure: true };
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
