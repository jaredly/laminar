import { expect, it } from 'bun:test';
import { inspectSource } from '../web/inspect.ts';

it('inspects the same source across C, Go and Wasm32 emission profiles', () => {
    const source = 'fn identity(x) {x}\n(identity(42), identity(true))';
    const c = inspectSource(source, 'c');
    const go = inspectSource(source, 'go');
    const wasm = inspectSource(source, 'wasm');
    for (const result of [c, go, wasm]) {
        expect(result.error).toBeUndefined();
        expect(result.typed).toStartWith('typed-ir 1');
        expect(result.typed).toContain('unit unit/definition/identity');
        expect(result.linear).toContain('identity');
        expect(result.linearError).toBeUndefined();
        expect(result.concrete).toContain('concrete-ir 1');
    }
    expect(c.code).toContain('#include');
    expect(go.code).toStartWith('package main');
    expect(wasm.concrete).toContain('32bit little c11 emscripten-browser');
    expect(c.concrete).toContain('64bit little c11 native');
    expect(c.typed).toBe(go.typed);
});

it('reports invalid source without retaining compiled output', () => {
    const result = inspectSource('1 + true', 'c');
    expect(result.error).toContain('type');
    expect(result.code).toBe('');
    expect(result.typed).toBe('');
    expect(result.linear).toBe('');
});

it('retains checked IR when a backend has no entry to emit', () => {
    const result = inspectSource('fn identity(x) {x}', 'go');
    expect(result.error).toContain('No top-level expression');
    expect(result.typed).toContain('unit unit/definition/identity');
    expect(result.linear).toContain('identity');
    expect(result.code).toBe('');
});

import { starterExamples as playgroundExamples } from '../web/starter-examples.ts';
for (const [name, sample] of Object.entries(playgroundExamples)) {
    it(`checks the ${name} playground example under every backend`, () => {
        for (const backend of ['c', 'go', 'wasm'] as const) {
            const result = inspectSource(sample.source, backend);
            expect(result.error).toBeUndefined();
        }
    });
}

it('summarizes each top-level item with its inferred type and source position', () => {
    const source = 'fn identity(x) {x}\n(identity(42), identity(true))';
    const result = inspectSource(source, 'c');
    expect(result.items).toEqual([
        { name: 'identity', kind: 'function', type: '(a) => a', loc: 0 },
        {
            name: 'entry',
            kind: 'entry',
            type: '(Int, Bool)',
            loc: source.indexOf('(identity'),
        },
    ]);
    const constant = inspectSource('const answer = 42\n{answer}', 'c');
    expect(constant.items[0]).toEqual({ name: 'answer', kind: 'constant', type: 'Int', loc: 0 });
    const invalid = inspectSource('1 + true', 'c');
    expect(invalid.items).toEqual([]);
});

it('abbreviates a closed row of thrown errors and keeps its cases', () => {
    const result = inspectSource('fn fail() { throw Boom }\n{0}', 'c');
    const item = result.items[0]!;
    expect(item.type).toBe('() ={[1 Exception]}> a');
    expect(item.throws).toEqual(['Boom']);
    expect(item.type.slice(item.throwsSpan![0], item.throwsSpan![1])).toBe('[1 Exception]');
    const many = inspectSource('fn fail() { throw Boom }\nfn again() { fail() }\n{0}', 'c');
    expect(many.items[1]!.type).toBe('() ={[1 Exception]}> a');
});

it('honors pure, dual and default-pure source modes', () => {
    const pure = 'fn bump(~x) {x := dup(~x) + 1}\n{let x = 1\nbump(~x)\nx}';
    for (const source of [pure, `// laminar: pure\n${pure}`]) {
        expect(inspectSource(source, 'c').error).toBeUndefined();
    }
    const dual = '// laminar: dual\n{let mut x = 1\nx := 2\nx}';
    const dualResult = inspectSource(dual, 'go');
    expect(dualResult.error).toBeUndefined();
    expect(dualResult.linear).toBe('');
    expect(dualResult.linearError).toBeUndefined();
    expect(dualResult.typed).toContain('typed-ir 1');
    expect(inspectSource('// laminar: unknown\n42', 'c').error).toContain('unknown-mode');
});
