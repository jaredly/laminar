// The playground hosts the `demo-io` platform: its examples check in the browser's module host,
// and both runners give programs the same in-memory files.
import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkPlaygroundSource } from '../web/platform.ts';
import { demoIoForeign, demoIoHostOperations, MemoryFiles } from '../web/demo-io-host.ts';
import { startTypedProgram } from '../src/eval-typed.ts';
import { compileTsJavaScript } from '../src/backends/ts/javascript.ts';
import { inspectSource } from '../web/inspect.ts';
import '../web/bundled-platform-files.ts';

const example = (name: string) =>
    readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8');
const demoIoExamples = [
    'errors',
    'flow',
    'guess-my-number',
    'mandelbrot',
    'mandelbrot-pure',
    'snake',
    'tic-tac-toe',
    'tic-tac-toe-pure',
].map((name) => `${name}.lm`);

/** The mandelbrot demo at a size a test can afford. */
const small = (name: string) =>
    example(name)
        .replace('fn width() { 2050 }', 'fn width() { 20 }')
        .replace('fn height() { 2020 }', 'fn height() { 12 }');

/** Header fields of a 24-bit BMP: magic, total size, width and height. */
function bmp(bytes: Uint8Array) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
        magic: String.fromCharCode(bytes[0]!, bytes[1]!),
        size: view.getUint32(2, true),
        width: view.getUint32(18, true),
        height: view.getUint32(22, true),
    };
}

for (const name of demoIoExamples)
    it(`checks ${name} against the bundled demo-io package`, () => {
        const checked = checkPlaygroundSource(example(name));
        expect(checked.platform).toBe(true);
        expect(checked.hosted?.hostOperations.size).toBe(8);
    });

it('runs mandelbrot on the reference evaluator and writes a bitmap to memory', () => {
    const checked = checkPlaygroundSource(small('mandelbrot.lm'));
    const files = new MemoryFiles();
    let output = '';
    const execution = startTypedProgram(checked.program, {
        foreign: demoIoForeign(checked.hosted!.operations, files),
        stdout: (text) => void (output += text),
        maxSteps: Infinity,
    });
    expect(execution.next()).toMatchObject({ done: true, value: 0 });
    expect(output).toBe('wrote mandelbrot.bmp, 20 x 12\n');
    const written = files.read('mandelbrot.bmp')!;
    expect(bmp(written)).toEqual({ magic: 'BM', size: written.length, width: 20, height: 12 });
});

it('runs mandelbrot as compiled TypeScript and writes the same bitmap', () => {
    const source = small('mandelbrot.lm');
    const checked = checkPlaygroundSource(source);
    const reference = new MemoryFiles();
    const referenceRun = startTypedProgram(checked.program, {
        foreign: demoIoForeign(checked.hosted!.operations, reference),
        stdout: () => {},
        maxSteps: Infinity,
    });
    referenceRun.next();

    const files = new MemoryFiles();
    let output = '';
    const compiled = compileTsJavaScript(
        checked.program,
        { suspending: true, hostOperations: checked.hosted!.hostOperations },
        demoIoHostOperations((text) => void (output += text), files),
    );
    const run = compiled.program.startProgram({ stdout: () => {} });
    expect(run.next()).toMatchObject({ done: true });
    expect(output).toBe('wrote mandelbrot.bmp, 20 x 12\n');
    expect(files.read('mandelbrot.bmp')).toEqual(reference.read('mandelbrot.bmp')!);
});

it('pauses for a line of input and reads back a file an earlier run wrote', () => {
    const files = new MemoryFiles();
    files.write('note.txt', new TextEncoder().encode('hi'));
    const checked = checkPlaygroundSource(`// laminar: dual
app { pf: platform "./platforms/demo-io" }
import pf.Console
import pf.File

fn main() {
    let name = Console.getInput("name? ")
    let mut bytes = dup(File.readBytes("note.txt"))
    Console.print("${'$'}{name}: ${'$'}{Vector.size(~bytes)}")
}
`);
    let output = '';
    const execution = startTypedProgram(checked.program, {
        foreign: demoIoForeign(checked.hosted!.operations, files),
        stdout: (text) => void (output += text),
        maxSteps: Infinity,
    });
    expect(execution.next()).toEqual({ done: false, value: { op: 'input' } });
    expect(execution.next('ada')).toMatchObject({ done: true });
    expect(output).toBe('name? ada: 2\n');
});

it('inspects a demo-io app on every backend without a hosted-import error', () => {
    const source = example('mandelbrot.lm');
    for (const backend of ['ts', 'c', 'go', 'wasm'] as const) {
        const inspected = inspectSource(source, backend);
        expect(inspected.error).toBeUndefined();
        expect(inspected.code).not.toBe('');
    }
});
