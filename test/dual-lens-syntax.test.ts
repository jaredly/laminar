import { describe, expect, it } from 'bun:test';
import { parseSource } from '../src/parse.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { inspectSource } from '../web/inspect.ts';
import { checkSource } from './backend/checked-source.ts';
import type { Type } from '../src/frontend/ast.ts';

/** Every lens type and lens parameter written in `source`, as the parser read them. */
function written(source: string): { types: (string | undefined)[]; args: string[] } {
    const report = parseSource(source);
    expect(report.diagnostics).toEqual([]);
    const types: (string | undefined)[] = [];
    const args: string[] = [];
    const walk = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) return node.forEach(walk);
        const n = node as Record<string, unknown>;
        if (n.type === 'lens' && 'left' in n) types.push((n as Type & { type: 'lens' }).access);
        if (n.type === 'fn' && Array.isArray(n.args))
            for (const a of n.args as { pat?: { type: string }; mut?: boolean; own?: boolean }[])
                if (a.pat?.type === 'lens') args.push(a.own ? 'own' : a.mut ? 'mut' : 'bare');
        Object.values(n).forEach(walk);
    };
    for (const item of report.items) if (item.kind === 'valid') walk(item.value);
    return { types, args };
}

const typesOf = (source: string, backend: 'c' = 'c') => {
    const result = inspectSource(source, backend, false);
    expect(result.error).toBeUndefined();
    return Object.fromEntries(result.items.map((item) => [item.name, item.type]));
};

const run = (source: string, mode: 'dual' | 'pure' = 'dual') =>
    executeTypedProgram(checkSource(source, { mode })) as unknown;

const codeOf = (source: string, mode: 'dual' | 'pure' = 'dual'): string => {
    try {
        checkSource(source, { mode });
        return 'ok';
    } catch (error) {
        return (error as { diagnostics?: { code: string }[] }).diagnostics?.[0]?.code ?? 'throw';
    }
};

describe('lens syntax', () => {
    it('keeps which words a lens type and a lens parameter were written with', () => {
        expect(
            written(
                'f :: (~A, mut ~B, own ~C, mut a/b, mut =D, own a/=b, own =E) => ~F\n' +
                    'fn g(~x, mut ~y, own ~z: own ~Int![]) { 1 }',
            ),
        ).toEqual({
            types: [undefined, 'mut', 'own', 'mut', 'mut', 'own', 'own', undefined, 'own'],
            args: ['bare', 'mut', 'own'],
        });
    });

    it('takes `own` only in front of a lens', () => {
        expect(parseSource('fn f(own x) { x }').diagnostics.length).toBeGreaterThan(0);
        expect(parseSource('f :: (own Int) => Int').diagnostics.length).toBeGreaterThan(0);
    });

    it('leaves `own` an ordinary name everywhere else', () => {
        const source = [
            '// laminar: dual',
            'fn own(x) { x + 1 }',
            'fn keep(own, other) { (own, other) }',
            '{ let mine = 2\n (own(mine), keep(1, 3)) }',
        ].join('\n');
        expect(run(source)).toEqual([3, [1, 3]]);
    });
});

describe('lens modes in dual mode', () => {
    it('says what a lens may do in each spelling', () => {
        const types = typesOf(
            [
                '// laminar: dual',
                'fn step(mut ~state) { state := state + 1 }',
                'fn draw(~state) { dup(~state) }',
                'fn take(own ~c) { 0 }',
                'fn make() ~{ lens x <- 1\n x }',
                'fn pair(mut ~p) ~{ fst(~p) }',
                '{0}',
            ].join('\n'),
        );
        expect(types.step).toBe('(mut ~Int) ={![]}> mut ()');
        expect(types.draw).toBe('(~a) ={![]}> mut a where Copyable(a)');
        expect(types.take).toBe('(own ~a!e) ={!e}> mut Int');
        expect(types.make).toBe('() ={![]}> own Int/a![]');
        expect(types.pair).toBe('(mut (a, b)/(c, b)) ={![]}> mut a/c![]');
    });

    it('writes the same spellings in a signature', () => {
        const types = typesOf(
            [
                '// laminar: dual',
                'step :: (mut ~Int) => ()',
                'fn step(mut ~x) { x := 1\n () }',
                'read :: (~Int) => Int',
                'fn read(~x) { dup(~x) }',
                'end :: (own ~Int![]) => ()',
                'fn end(own ~x) { x := 1\n () }',
                '{0}',
            ].join('\n'),
        );
        expect(types.step).toBe('(mut ~Int) ={![]}> ()');
        expect(types.read).toBe('(~Int) ={![]}> Int');
        expect(types.end).toBe('(own ~Int![]) ={![]}> ()');
    });

    it('passes a writable place to a read-only parameter', () => {
        const source = [
            '// laminar: dual',
            'fn step(mut ~state) { state := state + 1 }',
            'fn draw(~state) { dup(~state) }',
            'fn loop() {',
            '    let mut state = 0',
            '    step(~state)',
            '    let seen = draw(~state)',
            '    step(~state)',
            '    (seen, draw(~state))',
            '}',
            'loop()',
        ].join('\n');
        expect(run(source)).toEqual([1, 2]);
    });

    it('forwards a read-only lens, through a field and into a recursive call', () => {
        const source = [
            '// laminar: dual',
            'fn total(~xs) {',
            '    match ~xs {',
            '        [] -> 0',
            '        [head, ...tail] -> dup(~head) + total(~tail)',
            '    }',
            '}',
            'fn firstOf(~p: ~(Int, Int)) { dup(~p) }',
            'fn both(~p: ~(Int, Int)) { firstOf(~p) }',
            '{',
            '    let mut xs = [1, 2, 3]',
            '    let mut p = (4, 5)',
            '    (total(~xs), both(~p))',
            '}',
        ].join('\n');
        expect(run(source)).toEqual([6, [4, 5]]);
    });

    it('takes a read-only lens in a closure parameter', () => {
        const source = [
            '// laminar: dual',
            '{',
            '    let mut x = 7',
            '    let peek = fn (~y) { dup(~y) }',
            '    peek(~x)',
            '}',
        ].join('\n');
        expect(run(source)).toBe(7);
    });

    it('refuses a read-only lens that would change its type', () => {
        expect(codeOf('// laminar: dual\nf :: (Int/Bool) => ()\nfn f(~x) { () }\n{0}')).toBe(
            'lens-access-mismatch',
        );
        expect(
            codeOf(
                '// laminar: dual\nf :: (mut Int/Bool) => ()\nfn f(mut ~x) { x := true\n () }\n{0}',
            ),
        ).toBe('ok');
    });
});

describe('lens modes in pure mode', () => {
    it('keeps `~A` writable and `mut ~A` owned', () => {
        const types = typesOf(
            [
                'makeunit :: (()) => mut ~()',
                'fn makeunit(()) ~()',
                'fn inc(~x) { x := x + 1 }',
                '{0}',
            ].join('\n'),
        );
        expect(types.inc).toBe('(~Int) ={![]}> ()');
        expect(types.makeunit).toBe('(()) ={![]}> mut ~()![]');
    });

    it('refuses `mut` and `own` on a lens parameter as dual-only', () => {
        expect(codeOf('fn f(mut ~x) { () }\n{0}', 'pure')).toBe('dual-only');
        expect(codeOf('fn f(own ~x) { () }\n{0}', 'pure')).toBe('dual-only');
    });

    it('refuses `own` on a lens type as dual-only', () => {
        expect(codeOf('f :: (own ~Int![]) => ()\nfn f(~x) { () }\n{0}', 'pure')).toBe('dual-only');
    });
});
