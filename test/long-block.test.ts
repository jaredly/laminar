// A block's statements are parsed as a flat list and folded, so parser depth does not grow with
// the number of statements. 2,000 `let` lines are past the old parser nesting limits (378 for
// `maxDepth: 768`, 494 for the fixed depth 1000).
import { expect, it } from 'bun:test';
import { parseSource } from '../src/parse.ts';
import { backendAvailable, expectRun } from './backend/backends.ts';

const statements = 2_000;

/** `x0 = 1`, then `x1 = x0 + 1`, ..., and finally `x1999`, which is 2000. */
const lines = ['fn run() {', 'let x0 = 1'];
for (let i = 1; i < statements; i++) lines.push(`let x${i} = x${i - 1} + 1`);
lines.push(`x${statements - 1}`, '}', 'run()');
const source = lines.join('\n');

/** The same chain as a block expression in a call argument, where each binding needs no scope. */
const argumentLines = ['fn run() {', 'hold({', 'let x0 = 1'];
for (let i = 1; i < statements; i++) argumentLines.push(`let x${i} = x${i - 1} + 1`);
argumentLines.push(`x${statements - 1}`, '})', '}', 'fn hold(value) {', 'value', '}', 'run()');
const argumentSource = argumentLines.join('\n');

it('parses a block of 2,000 statements into the nested AST', () => {
    const report = parseSource(source);
    expect(report.complete).toBe(true);
    expect(report.diagnostics).toEqual([]);
    const item = report.items[0];
    expect(item?.kind).toBe('valid');
    if (item?.kind !== 'valid' || item.value.type !== 'fn')
        throw new Error('expected the function');
    let body = item.value.body;
    let lets = 0;
    while (body.type === 'let') {
        lets++;
        body = body.body;
    }
    expect(lets).toBe(statements);
    expect(body.type).toBe('id');
});

it('reports the matcher nesting limit as a parse-limit diagnostic', () => {
    const report = parseSource('fn f() { 1 }\nfn g() { 2 }', {
        grammarLimits: { maxDepth: 5 },
    });
    expect(report.complete).toBe(false);
    expect(report.diagnostics.length).toBeGreaterThan(0);
    for (const diagnostic of report.diagnostics) {
        expect(diagnostic).toMatchObject({ stage: 'parse', code: 'parse-limit' });
        expect(diagnostic.message).toContain('nesting limit');
    }
});

for (const backend of ['reference', 'linear', 'ts', 'wasm', 'native', 'go'] as const) {
    const available =
        backend === 'reference' ||
        backend === 'linear' ||
        backend === 'ts' ||
        backend === 'wasm' ||
        backendAvailable(backend);
    (available ? it : it.skip)(
        `checks and runs a block of 2,000 statements on ${backend}`,
        () => expectRun(backend, source, { expected: statements }),
        180_000,
    );
    (available ? it : it.skip)(
        `checks and runs a block expression of 2,000 statements on ${backend}`,
        () => expectRun(backend, argumentSource, { expected: statements }),
        180_000,
    );
}
