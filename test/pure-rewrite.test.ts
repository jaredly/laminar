import { expect, it } from 'bun:test';
import { splitOptions } from '@/src/check-options.ts';
import { analyzeProgram, lowerCheckedProgram } from '@/src/module-check.ts';
import { rewritePure } from '@/src/frontend/pure.ts';
import { parseSource } from '@/src/parse.ts';
import { legacySelection } from './platforms/legacy-host.ts';

function check(text: string) {
    const split = splitOptions({ platform: legacySelection(true) });
    split.graph.pure = true;
    return lowerCheckedProgram(analyzeProgram({ text, id: 'source', path: 'main.lm' }, split));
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
