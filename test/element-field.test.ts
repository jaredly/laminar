import { describe, expect, it } from 'bun:test';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { runWasm } from '../src/backends/wasm/run.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { checkedEntry, successfulValue } from './backend/checked-entry.ts';
import { CompileError, checkSource, compileWasmSource } from './backend/checked-source.ts';
import { elementFieldSamples } from './backend/element-field-samples.ts';

// `v[i].x` is a place: a view of the element and then of its field, which ends with the expression.

for (const backend of selectedBackends())
    describe.skipIf(!backendAvailable(backend))(`fields of elements on ${backend}`, () => {
        for (const sample of elementFieldSamples)
            it(sample.name, () => expectRun(backend, sample.source, sample), 120_000);
    });

const failure = (source: string): { code: string; message: string } => {
    try {
        checkSource(source);
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return { code: error.code, message: error.message };
    }
    return { code: 'ok', message: '' };
};
const owned = (body: string) =>
    failure(`fn f() {\n    let mut v = [:{x: 1, y: "a"}, {x: 2, y: "b"}:]\n    ${body}\n}`);

describe('a field of an element', () => {
    it('can be read of a constant', () => {
        const source = `const table = [:{x: 4, at: {y: 1}}, {x: 5, at: {y: 2}}:]
try { (dup(~table[1].x), !table[1].at.y) } catch { IndexOutOfBounds(_) -> (0, 0) }`;
        expect(executeTypedProgram(checkSource(source))).toEqual([5, 2] as never);
        expect(failure(`const table = [:{x: 4}:]\nfn f() { table[0].x = 3 }`).code).toBe(
            'constant-place',
        );
    });

    it('is not a value of its own, as an element is not', () => {
        const found = owned('v[0].x');
        expect(found.code).toBe('index-value');
        expect(found.message).toContain('dup(~v[i].x)');
        expect(owned('v[0]').code).toBe('index-value');
    });

    it('needs a vector that can be written', () => {
        expect(failure('fn f() {\n    let v = [:{x: 1}:]\n    v[0].x = 2\n}').code).toBe(
            'plain-lens',
        );
        const found = failure('fn f(~v) { v[0].x = 2 }');
        expect(found.code).toBe('readonly-lens-write');
        expect(found.message).toContain('Cannot write through `v[...].x`');
    });

    it('borrows the whole vector, like an element', () => {
        const swap = 'fn swap(mut ~a, mut ~b) { () }\n';
        const found = failure(`${swap}fn f(mut ~v) { swap(~v[0].x, ~v[1].x) }`);
        expect(found.code).toBe('use-while-borrowed');
        expect(owned('let x = ~v[0].x\n    !v[1].x').code).toBe('use-while-borrowed');
    });

    it('has to be put back', () => {
        expect(owned('{\n let y = ~v[0].y\n let taken = y\n ()\n }\n v').code).toBe(
            'unrestored-lens',
        );
    });

    it('has to exist, and keeps its type', () => {
        expect(owned('!v[0].z').code).toBe('unknown-field');
        expect(owned('v[0].z = 1').code).toBe('unknown-field');
        const found = owned('v[0].x = "s"');
        expect(found.code).toBe('type-mismatch');
        expect(found.message).toBe(
            'when assigning `"s"` to `v[...].x`: the value assigned here must be `Int`, but it is `String`',
        );
    });

    it('takes a value that is owned', () => {
        expect(owned('let s = "s"\n    v[0].y = s').code).toBe('shared-into-mut');
        expect(owned('let s = "s"\n    v[0].y = dup(s)').code).toBe('ok');
    });

    it('may throw what its element does', () => {
        const throwing = (row: string, body: string) =>
            failure(`f :: (mut ~Vector({x: Int})) ={${row}}> Int\nfn f(mut ~v) { ${body}\n 1 }`)
                .code;
        for (const body of ['v[0].x = 1', 'v[0].x := 1', '!v[0].x']) {
            expect(throwing('', body)).toBe('undeclared-throw');
            const row = '[IndexOutOfBounds({index: Int, length: Int})]';
            expect(throwing(row, body)).toBe('ok');
        }
    });
});

it('uses no more memory for each write on optimized Wasm', () => {
    // No lens leaves the view of the element, which would take memory that lasts until the end.
    const source = `{
    let mut v = [:{x: 0}:]
    for i in 0..1000000 { v[0].x = !v[0].x + 1 }
    !v[0].x
}`;
    const { bytes } = compileWasmSource(checkedEntry(source), { optimization: { optimize: true } });
    expect(successfulValue(runWasm(bytes).results[0])).toBe(1000000 as never);
}, 60_000);

it('gives the value of an assignment evaluated ahead the type of an element too', () => {
    // It reads the vector, so it is evaluated before the element is borrowed.
    expect(
        failure(`type Mood = [Calm, Angry]
type Hue = [Calm, Red]
fn f() {
    let mut v = [:{mood: Mood.Angry, n: 1}:]
    v[0] = {mood: Calm, n: !v[0].n}
    v
}`).code,
    ).toBe('ok');
});
