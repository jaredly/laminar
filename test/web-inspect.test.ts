import { expect, it } from 'bun:test';
import { inspectSource } from '../web/inspect.ts';

it('inspects the same source across C, Go and Wasm32 emission profiles', () => {
    const source = 'fn identity(x) {x}\n(identity(42), identity(true))';
    const c = inspectSource(source, 'c');
    const go = inspectSource(source, 'go');
    const wasm = inspectSource(source, 'wasm');
    for (const result of [c, go, wasm]) {
        expect(result.error).toBeUndefined();
        expect(JSON.parse(result.typed).units).toHaveLength(2);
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
});

it('retains checked IR when a backend has no entry to emit', () => {
    const result = inspectSource('fn identity(x) {x}', 'go');
    expect(result.error).toContain('No top-level expression');
    expect(JSON.parse(result.typed).units).toHaveLength(1);
    expect(result.code).toBe('');
});

import { playgroundExamples } from '../web/examples.ts';
for (const [name, sample] of Object.entries(playgroundExamples)) {
    it(`checks the ${name} playground example under every backend`, () => {
        for (const backend of ['c', 'go', 'wasm'] as const) {
            const result = inspectSource(sample.source, backend);
            if (name === 'snake' && backend === 'wasm') {
                expect(result.error).toContain('unavailable-capability');
                expect(result.error).toContain('waitKey');
                expect(result.typed).not.toBe('');
            } else {
                expect(result.error).toBeUndefined();
            }
        }
    });
}
