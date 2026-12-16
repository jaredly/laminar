// The playground hosts the `demo-io` platform: its examples check in the browser's module host,
// and both runners give programs the same in-memory files.
import { expect, it } from 'bun:test';
import { browserPlatform, defaultPlatformId } from '../web/browser-platforms.ts';
import { readFileSync } from 'node:fs';
import { checkPlaygroundSource, playgroundPromptChecker } from '../web/platform.ts';
import { registerBundledPlatform } from '../web/bundled-platforms.ts';
import {
    demoIoOperations,
    demoIoPlatformId,
    MemoryFiles,
} from '../examples/platforms/demo-io/host/browser/host.ts';
import { createBrowserHostAdapter } from '../src/browser-host-adapter.ts';
import { startTypedProgram } from '../src/eval-typed.ts';
import { compileTsJavaScript } from '../src/backends/ts/javascript.ts';
import { checkReplCell, runReplCell } from '../src/repl.ts';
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

/** Both engines' bindings for the demo-io operations over `files`, writing console text to `out`. */
function demoIoAdapter(
    checked: ReturnType<typeof checkPlaygroundSource>,
    files: MemoryFiles,
    out: (text: string) => void = () => {},
) {
    return createBrowserHostAdapter(demoIoOperations(out, files), {
        hosted: checked.hosted,
        program: checked.program,
    });
}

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
        expect(checked.hosted?.platform).toBe(demoIoPlatformId);
    });

it('registers browser hosts by manifest ID with explicit engine support', () => {
    expect(browserPlatform(defaultPlatformId)?.id).toBe('laminar:default');
    expect(browserPlatform(demoIoPlatformId)?.engines).toEqual(['reference', 'ts']);
    expect(browserPlatform('demo-io')).toBeUndefined();
});

it('runs mandelbrot on the reference evaluator and writes a bitmap to memory', () => {
    const checked = checkPlaygroundSource(small('mandelbrot.lm'));
    const files = new MemoryFiles();
    let output = '';
    const execution = startTypedProgram(checked.program, {
        foreign: demoIoAdapter(checked, files, (text) => void (output += text)).foreign,
        stdout: () => {},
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
        foreign: demoIoAdapter(checked, reference).foreign,
        stdout: () => {},
        maxSteps: Infinity,
    });
    referenceRun.next();

    const files = new MemoryFiles();
    let output = '';
    const compiled = compileTsJavaScript(
        checked.program,
        { suspending: true, hostOperations: checked.hosted!.hostOperations },
        demoIoAdapter(checked, files, (text) => void (output += text)).hostOperations,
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
        foreign: demoIoAdapter(checked, files, (text) => void (output += text)).foreign,
        stdout: () => {},
        maxSteps: Infinity,
    });
    expect(execution.next()).toEqual({ done: false, value: { op: 'input' } });
    expect(execution.next('ada')).toMatchObject({ done: true });
    expect(output).toBe('name? ada: 2\n');
});

// A small bundled contract whose one module has a type error, so a diagnostic's origin is a
// file the editor does not show.
registerBundledPlatform('repl-origin-test', {
    'platform.json': JSON.stringify({
        schemaVersion: 1,
        id: 'local:repl-origin-test',
        root: '.',
        modules: ['Thing'],
        entries: [],
        adapters: [
            {
                id: 'local:repl-origin-test/ts-node',
                profile: 'ts-node',
                abiVersion: 1,
                exports: {},
            },
        ],
    }),
    'platform.lm':
        'platform "local:repl-origin-test"\nrequires { main :: () => () }\nexposes [Thing]\n',
    'Thing.lm': 'type Thing := {}\nfn oops(): Int { 1 + "x" }\n',
});

/** A demo-io document with an observable entry and a non-exported helper. */
const promptDocument = `// laminar: dual
app { pf: platform "./platforms/demo-io" }
import pf.Console

fn helper(n: Int) { n + 1 }

fn main() {
    Console.print("EDITOR")
}
`;

it('checks a prompt against a bundled document with its names, aliases and policy', () => {
    const checker = playgroundPromptChecker(promptDocument);
    // A cell import resolves through the same bundled module host the document uses.
    const imported = checkReplCell(
        [],
        { id: 'import', text: 'import pf.File' },
        { check: checker },
    );
    expect(imported.kind).toBe('checked');
    const accepted = [{ id: 'import', text: 'import pf.File' }];

    let runs = 0;
    const cell = {
        id: 'cell',
        // The `mut` binding is dual-only: the document's `// laminar: dual` must be inherited.
        text: 'fn bump(n: Int): Int { let mut x = dup(n)\n x := x + 1\n x }\nbump(helper(1))',
    };
    const checked = checkReplCell(accepted, cell, {
        check: checker,
        onProgram: () => runs++,
    });
    expect(checked.kind).toBe('checked');
    if (checked.kind !== 'checked') return;
    expect(checked.expression).toEqual({ type: 'Int' });
    expect(checked.declared).toMatchObject([{ name: 'bump', kind: 'function' }]);
    expect(runs).toBe(0);

    const documentChecked = checkPlaygroundSource(promptDocument);
    let output = '';
    const outcome = runReplCell(accepted, cell, {
        check: checker,
        onProgram: () => runs++,
        runtime: {
            stdout: (text) => void (output += text),
            foreign: demoIoAdapter(documentChecked, new MemoryFiles()).foreign,
        },
    });
    expect(outcome.kind).toBe('value');
    if (outcome.kind !== 'value') return;
    expect(outcome.value).toBe('3');
    expect(outcome.type).toBe('Int');
    expect(runs).toBe(1);
    // The document's `main` would have written EDITOR; the prompt program never calls it.
    expect(output).toBe('');
});

it('inherits a pure document policy rather than the dual one', () => {
    const cell = {
        id: 'probe',
        text: 'fn bump(n: Int): Int { let mut x = dup(n)\n x := x + 1\n x }\nbump(1)',
    };
    expect(checkReplCell([], cell, { check: playgroundPromptChecker(promptDocument) }).kind).toBe(
        'checked',
    );
    const pure = checkReplCell([], cell, {
        check: playgroundPromptChecker(promptDocument.replace('// laminar: dual\n', '')),
    });
    expect(pure.kind).toBe('error');
    if (pure.kind === 'error')
        expect(pure.diagnostics.some((one) => /dual/.test(one.message))).toBe(true);
});

it('reports a missing prompt import in its cell', () => {
    const missing = checkReplCell(
        [],
        { id: 'missing', text: 'import pf.Nope' },
        {
            check: playgroundPromptChecker(promptDocument),
        },
    );
    expect(missing.kind).toBe('error');
    if (missing.kind === 'error') expect(missing.diagnostics[0]!.primary?.cell).toBe('missing');
});

it('keeps an imported module as a diagnostic origin', () => {
    const document = 'app { p: platform "./platforms/repl-origin-test" }\nfn main() { () }\n';
    const error = checkReplCell(
        [],
        { id: 'probe', text: '1' },
        {
            check: playgroundPromptChecker(document),
        },
    );
    expect(error.kind).toBe('error');
    if (error.kind !== 'error') return;
    const primary = error.diagnostics[0]!.primary;
    expect(primary?.source?.kind).toBe('module');
    expect(primary?.source?.path).toContain('Thing.lm');
});

it(
    'inspects a demo-io app on every backend with an adapter without a hosted-import error',
    () => {
        const source = example('mandelbrot.lm');
        for (const backend of ['ts', 'c', 'go'] as const) {
            const inspected = inspectSource(source, backend);
            expect(inspected.error).toBeUndefined();
            expect(inspected.code).not.toBe('');
        }
        // There is no Emscripten adapter, as on the CLI; the checked views still show.
        const wasm32 = inspectSource(source, 'c-wasm32');
        expect(wasm32.error).toContain('unsupported-adapter');
        expect(wasm32.typed).toContain('typed-ir 1');
        // Direct Wasm has no demo I/O adapter; it says so and keeps the checked views.
        const direct = inspectSource(source, 'wasm');
        expect(direct.error).toContain('demo-io');
        expect(direct.typed).toContain('typed-ir 1');
        expect(direct.code).toBe('');
    },
    // Several full backend inspections of mandelbrot sit close to Bun's 5-second default.
    20_000,
);
