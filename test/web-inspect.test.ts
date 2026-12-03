import { expect, it } from 'bun:test';
import { throwProvenancePaths } from '../src/compiler-core.ts';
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
        {
            name: 'identity',
            kind: 'function',
            type: '(a) => a',
            loc: 0,
            id: 'unit/definition/identity',
        },
        {
            name: 'entry',
            kind: 'entry',
            type: '(Int, Bool)',
            loc: source.indexOf('(identity'),
        },
    ]);
    const constant = inspectSource('const answer = 42\n{answer}', 'c');
    expect(constant.items[0]).toEqual({
        name: 'answer',
        kind: 'constant',
        type: 'Int',
        loc: 0,
        id: 'unit/definition/answer',
    });
    const invalid = inspectSource('1 + true', 'c');
    expect(invalid.items).toEqual([]);
});

it('abbreviates a closed row of thrown errors and keeps its cases', () => {
    const result = inspectSource('fn fail() { throw Boom }\n{0}', 'c');
    const item = result.items[0]!;
    expect(item.type).toBe('() ={[1 Exception]}> a');
    expect(item.throws).toEqual([{ name: 'Boom', type: 'Boom' }]);
    expect(item.type.slice(item.throwsSpan![0], item.throwsSpan![1])).toBe('[1 Exception]');
    const many = inspectSource('fn fail() { throw Boom }\nfn again() { fail() }\n{0}', 'c');
    expect(many.items[1]!.type).toBe('() ={[1 Exception]}> a');
});

it('traces a directly thrown case to its throw line', () => {
    const result = inspectSource('fn fail() { throw Boom }\n{0}', 'c');
    const item = result.items[0]!;
    expect(item.id).toBe('unit/definition/fail');
    const paths = throwProvenancePaths(result.throwProvenance, item.id!, 'Boom');
    expect(paths).toHaveLength(1);
    expect(paths[0]!.end).toEqual({ kind: 'throw', definition: 'unit/definition/fail' });
    expect(paths[0]!.steps).toMatchObject([
        { owner: 'unit/definition/fail', site: { kind: 'throw', line: 1, column: 13 } },
    ]);
});

it('follows a call edge to the definition that throws', () => {
    const source = 'fn f() { throw Boom }\nfn g() { f() }\n{0}';
    const result = inspectSource(source, 'c');
    const g = result.items[1]!;
    const paths = throwProvenancePaths(result.throwProvenance, g.id!, 'Boom');
    expect(paths).toHaveLength(1);
    expect(paths[0]!.steps.map((step) => step.site.kind)).toEqual(['call', 'throw']);
    expect(paths[0]!.steps[0]!.site).toMatchObject({
        kind: 'call',
        line: 2,
        callee: { kind: 'definition', id: 'unit/definition/f', name: 'f' },
    });
    expect(paths[0]!.end).toEqual({ kind: 'throw', definition: 'unit/definition/f' });
});

it('ends a builtin call at the builtin and keeps its call line', () => {
    const result = inspectSource('fn f(x) { panic(x) }\n{0}', 'c');
    const item = result.items[0]!;
    expect(item.throws).toEqual([{ name: 'Panic', type: 'Panic(String)' }]);
    const paths = throwProvenancePaths(result.throwProvenance, item.id!, 'Panic');
    expect(paths).toHaveLength(1);
    expect(paths[0]!.steps[0]!.site).toMatchObject({ kind: 'call', line: 1 });
    expect(paths[0]!.end).toEqual({ kind: 'builtin', id: 'native/panic', name: 'panic' });
});

it('names an operator builtin by its spelling', () => {
    for (const [source, id, name] of [
        ['fn f() { 7 % 4 }\n{0}', 'native/%', '%'],
        ['fn f(x, y) { x / y }\n{0}', 'native//', '/'],
    ] as const) {
        const result = inspectSource(source, 'c');
        const item = result.items[0]!;
        expect(item.throws).toEqual([{ name: 'DivisionByZero', type: 'DivisionByZero' }]);
        const paths = throwProvenancePaths(result.throwProvenance, item.id!, 'DivisionByZero');
        expect(paths).toHaveLength(1);
        expect(paths[0]!.steps[0]!.site).toMatchObject({
            kind: 'call',
            callee: { kind: 'builtin', id, name },
        });
        expect(paths[0]!.end).toEqual({ kind: 'builtin', id, name });
    }
});

it('reports a declared case with no throw site', () => {
    const source =
        'fail :: (Bool) ={[Boom, Zap]}> Int\nfn fail(x) { if x then throw Boom else 1 }\n{0}';
    const result = inspectSource(source, 'c');
    const item = result.items[0]!;
    expect(item.throws?.map((thrown) => thrown.name)).toEqual(['Boom', 'Zap']);
    const paths = throwProvenancePaths(result.throwProvenance, item.id!, 'Zap');
    expect(paths).toEqual([
        { case: 'Zap', steps: [], end: { kind: 'declared', definition: 'unit/definition/fail' } },
    ]);
});

it('follows an uncaught `try` back to the original throw', () => {
    const source =
        'fn two(n) { if n < 1 then throw A else throw B }\nfn f(n) {\n try { two(n) } catch {\n A -> 0\n }\n}\n{0}';
    const result = inspectSource(source, 'c');
    const f = result.items[1]!;
    expect(f.throws).toEqual([{ name: 'B', type: 'B' }]);
    const paths = throwProvenancePaths(result.throwProvenance, f.id!, 'B');
    expect(paths).toHaveLength(1);
    expect(paths[0]!.steps.map((step) => step.site.kind)).toEqual(['call', 'throw']);
    expect(paths[0]!.steps[0]!.site).toMatchObject({ kind: 'call', line: 3 });
    expect(paths[0]!.end).toEqual({ kind: 'throw', definition: 'unit/definition/two' });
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
