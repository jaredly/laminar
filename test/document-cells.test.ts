// D1 of docs/plans/repl-feedback.md: a main-less document's top-level expressions run as REPL
// cells in the hot session, on the CLI and in the web worker.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { splitDocumentCells } from '../src/document-cells.ts';
import { createHotSession, type HotStep } from '../src/hot/session.ts';
import { checkPlaygroundSource, playgroundPromptChecker } from '../web/platform.ts';
import { HotDriver, type HotDriverWorker } from '../web/hot-driver.ts';
import type { HotEvent, HotRequest } from '../src/hot/protocol.ts';
// Registers the bundled platforms the worker's checker resolves.
import '../web/bundled-platform-files.ts';

setDefaultTimeout(60_000);

const document = `// helpers
fn f(x) { x + 1 }

// the cells
f(1)
Console.print("hi")  // trailing note
const two = 2
f(two)
`;

describe('splitDocumentCells', () => {
    it('blanks each expression in place and records its span', () => {
        const split = splitDocumentCells(document)!;
        expect(split.declarations.length).toBe(document.length);
        // Line breaks and every declaration survive at their authored offsets.
        expect(split.declarations.split('\n').length).toBe(document.split('\n').length);
        expect(split.declarations).toContain('fn f(x) { x + 1 }');
        expect(split.declarations).toContain('const two = 2');
        expect(split.declarations).not.toContain('Console.print');
        expect(split.cells.map((cell) => cell.text)).toEqual([
            'f(1)',
            'Console.print("hi")',
            'f(two)',
        ]);
        for (const cell of split.cells)
            expect(document.slice(cell.span.start, cell.span.end)).toBe(cell.text);
        expect(split.cells.map((cell) => cell.id)).toEqual(['doc-0', 'doc-1', 'doc-2']);
    });

    it('declines documents that are not eligible', () => {
        // No expressions.
        expect(splitDocumentCells('fn f(x) { x }\n')).toBeUndefined();
        // A defined `main` keeps the platform's own diagnostics for expressions beside it.
        expect(splitDocumentCells('fn main() { () }\n1 + 1\n')).toBeUndefined();
        // Does not parse.
        expect(splitDocumentCells('fn f(x) {\n1 + 1\n')).toBeUndefined();
    });
});

/** Drive a session to the end, collecting what each cell reported. */
function runDocument(source: string) {
    const output: string[] = [];
    const session = createHotSession({
        loadDocument: (text, path) => {
            const checked = checkPlaygroundSource(text, { path, typeErrors: 'defer', cells: true });
            if (checked.diagnostics.length)
                return { ok: false, message: checked.diagnostics.map((d) => d.message).join('\n') };
            return {
                ok: true,
                info: {
                    program: checked.program,
                    sources: checked.sources,
                    entry: checked.cells.length > 0,
                    cells: checked.cells,
                    checkSource: checked.checkSource,
                },
            };
        },
        makeCellChecker: (text, path) =>
            playgroundPromptChecker(text, { typeErrors: 'defer', path }),
        stdout: (text) => output.push(text),
    });
    const started = session.start(source, '/playground/main.lm');
    expect(started).toMatchObject({ ok: true });
    const steps: HotStep[] = [];
    for (let step = session.advance(); ; step = session.advance()) {
        if (step.kind === 'poll') continue;
        steps.push(step);
        if (step.kind === 'complete' || step.kind === 'error' || step.kind === 'idle') break;
    }
    return { steps, output: output.join('') };
}

describe('the hot session', () => {
    it('runs the expressions as cells, in source order, then completes', () => {
        const { steps, output } = runDocument(document);
        const cells = steps.flatMap((step) => (step.kind === 'cell' ? [step] : []));
        expect(cells.map((step) => step.cell.id)).toEqual(['doc-0', 'doc-1', 'doc-2']);
        expect(cells[0]!.outcome).toMatchObject({ kind: 'value', value: '2', type: 'Int' });
        expect(cells[1]!.outcome).toMatchObject({ kind: 'value', type: '()' });
        expect(cells[2]!.outcome).toMatchObject({ kind: 'value', value: '3' });
        expect(output).toBe('hi\n');
        expect(steps.at(-1)).toMatchObject({ kind: 'complete' });
    });

    it('shows a failing cell and still runs the rest', () => {
        const { steps, output } = runDocument(
            'fn f(x) { x + 1 }\nf(1)\nf("x")\nConsole.print("after")\nf(2)\n',
        );
        const cells = steps.flatMap((step) => (step.kind === 'cell' ? [step] : []));
        expect(cells.map((step) => step.outcome.kind)).toEqual([
            'value',
            'error',
            'value',
            'value',
        ]);
        const failed = cells[1]!.outcome;
        if (failed.kind !== 'error') throw new Error('expected an error outcome');
        expect(failed.diagnostics[0]!.code).toBe('type-mismatch');
        expect(output).toBe('after\n');
        expect(cells[3]!.outcome).toMatchObject({ kind: 'value', value: '3' });
    });

    it('does not let a broken expression fail the declarations or other cells', () => {
        const { steps } = runDocument('fn f(x) { x + 1 }\nnoSuchName\nf(1)\n');
        const cells = steps.flatMap((step) => (step.kind === 'cell' ? [step] : []));
        expect(cells.map((step) => step.outcome.kind)).toEqual(['error', 'value']);
    });
});

const cli = join(import.meta.dir, '../cli/laminar.ts');
const root = join(import.meta.dir, '..');
const directory = mkdtempSync(join(tmpdir(), 'laminar-document-cells-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const laminar = (args: string[], input?: string) =>
    spawnSync(process.execPath, [cli, ...args], {
        cwd: root,
        encoding: 'utf8',
        ...(input !== undefined ? { input } : {}),
    });

describe('the hot CLI', () => {
    it('prints each cell in order, places a failure in the document, and exits 1', () => {
        const file = join(directory, 'script.lm');
        writeFileSync(file, 'fn f(x) { x + 1 }\nf(1)\nf("x")\nConsole.print("tail")\nf(2)\n');
        const result = laminar(['run', file, '--hot-reload']);
        expect(result.stdout).toBe('2 : Int\ntail\n3 : Int\n');
        expect(result.stderr).toContain('[type-mismatch]');
        expect(result.stderr).toContain('script.lm:3:3');
        expect(result.status).toBe(1);
    });

    it('exits 0 when every cell succeeds, and keeps the REPL going afterwards', () => {
        const file = join(directory, 'ok.lm');
        writeFileSync(file, 'fn f(x) { x + 1 }\nf(1)\n');
        expect(laminar(['run', file, '--hot-reload']).status).toBe(0);
        const repl = laminar(['run', file, '--repl'], 'f(41)\n:quit\n');
        expect(repl.stdout).toContain('2 : Int');
        expect(repl.stdout).toContain('42 : Int');
        expect(repl.status).toBe(0);
    });
});

describe('the web worker', () => {
    it('runs the expressions as cells and reports their results on the console', async () => {
        const bundle = await Bun.build({
            entrypoints: [new URL('../web/hot.worker.ts', import.meta.url).pathname],
            target: 'browser',
            format: 'iife',
        }).then((build) => {
            if (!build.success) throw new Error('the hot worker bundle failed to build');
            return build.outputs[0]!.text();
        });
        let stopped = false;
        const worker: HotDriverWorker = {
            onmessage: null,
            onerror: null,
            onmessageerror: null,
            postMessage(request) {
                if (!stopped) self.onmessage?.({ data: structuredClone(request) });
            },
            terminate() {
                stopped = true;
            },
        };
        const self = {
            onmessage: null as ((event: { data: HotRequest }) => void) | null,
            postMessage(message: HotEvent) {
                const cloned = structuredClone(message);
                queueMicrotask(() => worker.onmessage?.({ data: cloned }));
            },
        };
        new Function('self', bundle)(self);
        const driver = new HotDriver({ createWorker: () => worker });
        const ends: unknown[] = [];
        driver.start(document, (end) => ends.push(end), { path: '/playground/cells.lm' });
        for (let attempts = 0; attempts < 2_000 && !ends.length; attempts++)
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(driver.getState().output).toBe('2 : Int\nhi\n3 : Int\n');
        expect(ends).toHaveLength(1);
        driver.dispose();
    });
});
