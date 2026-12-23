// D1 of docs/plans/repl-feedback.md: a main-less document's top-level expressions run as REPL
// cells in the hot session, on the CLI and in the web worker.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blankExpressions, matchDocumentCells, splitDocumentCells } from '../src/document-cells.ts';
import { runHotCli } from '../src/hot/cli.ts';
import { createHotSession } from '../src/hot/session.ts';
import type { HotDocumentLoader, HotStep } from '../src/hot/session-core.ts';
import { createTsHotSession } from '../src/hot/ts-session.ts';
import { checkPlaygroundSource, playgroundPromptChecker } from '../web/platform.ts';
import { HotDriver, type HotDriverEnd, type HotDriverWorker } from '../web/hot-driver.ts';
import type { HotEvent, HotRequest } from '../src/hot/protocol.ts';
// Registers the bundled platforms the worker's checker resolves.
import '../web/bundled-platform-files.ts';

setDefaultTimeout(60_000);

const document = `// helpers
fn f(x) { x + 1 }

// the cells
f(1)
Console.print("hi")  // trailing note
fn two() { 2 }
f(two())
`;

// Phase 3 of docs/done/retire-implicit-main.md (decision 4): `laminar test` ignores
// top-level expressions by checking a copy with them blanked.
describe('blankExpressions', () => {
    const helpers = `// helpers
fn f(x) { x + 1 }
`;
    const expressions = `f(1)

Console.print("hi")
fn two() { 2 }
f(two())
`;
    const appHeader = 'app { pf: platform "../" }\n';
    const link = 'fn platformRun() { driver() }\n()\n';

    it('blanks the expressions, keeps every offset, and keeps platform text', () => {
        const authored = helpers + expressions;
        const blanked = blankExpressions(authored, authored.length);
        // Only the expression region differs, character for character in place.
        expect(blanked).toBe(helpers + '    \n\n                   \nfn two() { 2 }\n        \n');
        expect(blanked.length).toBe(authored.length);
        const withPlatform = blankExpressions(
            appHeader + authored + link,
            appHeader.length + authored.length,
        );
        expect(withPlatform).toBe(appHeader + blanked + link);
    });

    it('leaves a source that does not parse cleanly as written', () => {
        const source = 'fn f(x) { x\nf(1)\n';
        expect(blankExpressions(source, source.length)).toBe(source);
        expect(blankExpressions('fn f(x) { x }\n', 'fn f(x) { x }\n'.length)).toBe(
            'fn f(x) { x }\n',
        );
    });
});

describe('splitDocumentCells', () => {
    it('blanks each expression in place and records its span', () => {
        const split = splitDocumentCells(document)!;
        expect(split.declarations.length).toBe(document.length);
        // Line breaks and every declaration survive at their authored offsets.
        expect(split.declarations.split('\n').length).toBe(document.split('\n').length);
        expect(split.declarations).toContain('fn f(x) { x + 1 }');
        expect(split.declarations).toContain('fn two() { 2 }');
        expect(split.declarations).not.toContain('Console.print');
        expect(split.cells.map((cell) => cell.text)).toEqual([
            'f(1)',
            'Console.print("hi")',
            'f(two())',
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

const engines = ['reference', 'ts'] as const;

/** Drive a session to the end, collecting what each cell reported. */
function runDocument(source: string, engine: (typeof engines)[number] = 'reference') {
    const output: string[] = [];
    const options = {
        loadDocument: (text: string, path?: string): ReturnType<HotDocumentLoader> => {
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
        makeCellChecker: (text: string, path?: string) =>
            playgroundPromptChecker(text, { typeErrors: 'defer', path }),
        stdout: (text: string) => output.push(text),
    };
    const session =
        engine === 'ts'
            ? createTsHotSession({ ...options, hostOperations: {} })
            : createHotSession(options);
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

for (const engine of engines)
    describe(`the hot session (${engine})`, () => {
        it('runs the expressions as cells, in source order, then completes', () => {
            const { steps, output } = runDocument(document, engine);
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
                engine,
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
            const { steps } = runDocument('fn f(x) { x + 1 }\nnoSuchName\nf(1)\n', engine);
            const cells = steps.flatMap((step) => (step.kind === 'cell' ? [step] : []));
            expect(cells.map((step) => step.outcome.kind)).toEqual(['error', 'value']);
        });
    });

// D3 of docs/plans/repl-feedback.md: reloading a document replaces its cells.
describe('matchDocumentCells', () => {
    const match = (before: string[], after: string[]) =>
        matchDocumentCells(
            before.map((text, i) => ({ id: `doc-${i}`, text, span: { start: 0, end: 0 } })),
            after.map((text, i) => ({ id: `doc-${i}`, text, span: { start: 0, end: 0 } })),
        );

    it('keeps unchanged text, pairs edits in place and reports the rest', () => {
        expect(match(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual({
            kept: [
                [0, 0],
                [2, 2],
            ],
            edited: [[1, 1]],
            removed: [],
            added: [],
        });
        expect(match(['a', 'b'], ['a', 'b', 'c'])).toMatchObject({ added: [2], removed: [] });
        expect(match(['a', 'b', 'c'], ['a', 'c'])).toMatchObject({ removed: [1], edited: [] });
        // An insertion does not disturb the cells after it.
        expect(match(['a', 'b'], ['a', 'n', 'b']).kept).toEqual([
            [0, 0],
            [1, 2],
        ]);
    });
});

for (const engine of engines)
    describe(`reloading a document with cells (${engine})`, () => {
        const declarations = 'fn f(x) { x + 1 }\n';
        const hotSession = () => {
            const output: string[] = [];
            const options = {
                loadDocument: (text: string, path?: string): ReturnType<HotDocumentLoader> => {
                    const checked = checkPlaygroundSource(text, {
                        path,
                        typeErrors: 'defer',
                        cells: true,
                    });
                    if (checked.diagnostics.length)
                        return {
                            ok: false,
                            message: checked.diagnostics.map((d) => d.message).join('\n'),
                        };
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
                makeCellChecker: (text: string, path?: string) =>
                    playgroundPromptChecker(text, { typeErrors: 'defer', path }),
                stdout: (text: string) => output.push(text),
            };
            const session =
                engine === 'ts'
                    ? createTsHotSession({ ...options, hostOperations: {} })
                    : createHotSession(options);
            const path = '/playground/main.lm';
            /** Advance to the next cell or the end; polls are skipped. */
            const next = (): HotStep => {
                for (let step = session.advance(); ; step = session.advance())
                    if (step.kind !== 'poll') return step;
            };
            const swap = (source: string) => {
                const checked = session.checkSwap(source, path, []);
                if (!checked.ok) throw new Error(checked.message);
                return { checked, applied: session.applySwap(checked.token) };
            };
            return { session, path, next, swap, output };
        };
        const run = (next: () => HotStep): { id: string; value: string }[] => {
            const ran: { id: string; value: string }[] = [];
            for (let step = next(); step.kind === 'cell'; step = next())
                ran.push({
                    id: step.cell.id,
                    value: step.outcome.kind === 'value' ? step.outcome.value : step.outcome.kind,
                });
            return ran;
        };

        it('reruns only the edited expression, with a new cell and the old one stale', () => {
            const { session, path, next, swap } = hotSession();
            session.start(`${declarations}f(1)\nf(2)\nf(3)\n`, path);
            expect(run(next).map((one) => one.value)).toEqual(['2', '3', '4']);
            expect(session.status().kind).toBe('exited');

            const { checked, applied } = swap(`${declarations}f(1)\nf(20)\nf(3)\n`);
            // Only cells changed: nothing to discard.
            expect(checked).toMatchObject({ drops: [], disagreements: [] });
            expect(checked.cells).toEqual([
                { kind: 'edited', text: 'f(20)', oldText: 'f(2)', line: 3 },
            ]);
            if (!applied.ok) throw new Error('swap failed');
            expect(applied.cells).toMatchObject({
                stale: ['doc-1'],
                resumed: true,
                layout: [
                    { id: 'doc-0', line: 2 },
                    { id: 'doc-3', line: 3 },
                    { id: 'doc-2', line: 4 },
                ],
            });
            // The document starts again for the edited expression alone.
            expect(session.status().kind).toBe('running');
            expect(run(next)).toEqual([{ id: 'doc-3', value: '21' }]);
            expect(session.status().kind).toBe('exited');
        });

        it('does not start a document again when only declarations change', () => {
            const { session, path, next, swap } = hotSession();
            session.start(`${declarations}f(1)\n`, path);
            run(next);
            const { checked, applied } = swap('fn f(x) { x + 2 }\nf(1)\n');
            expect(checked.cells).toBeUndefined();
            if (!applied.ok) throw new Error('swap failed');
            expect(applied.cells).toMatchObject({ changes: [], stale: [], resumed: false });
            expect(session.status().kind).toBe('exited');
            expect(next().kind).toBe('idle');
        });

        it('replaces queued cells: removed ones never run, added ones do', () => {
            const { session, path, next, swap } = hotSession();
            session.start(`${declarations}f(1)\nf(2)\nf(3)\n`, path);
            const first = next();
            expect(first).toMatchObject({ kind: 'cell', cell: { id: 'doc-0' } });

            const { checked, applied } = swap(`${declarations}f(1)\nf(3)\nf(30)\n`);
            expect(checked.cells).toEqual([
                { kind: 'removed', text: 'f(2)', line: 3 },
                { kind: 'added', text: 'f(30)', line: 4 },
            ]);
            if (!applied.ok) throw new Error('swap failed');
            // The document was still running, so it has not started again; nothing ran, so nothing
            // is stale.
            expect(applied.cells).toMatchObject({ stale: [], resumed: false });
            expect(run(next)).toEqual([
                { id: 'doc-2', value: '4' },
                { id: 'doc-3', value: '31' },
            ]);
        });

        it('lets a document with no expressions gain them', () => {
            const { session, path, next, swap } = hotSession();
            session.start(declarations, path);
            expect(session.status().kind).toBe('idle');
            const { applied } = swap(`${declarations}f(1)\n`);
            if (!applied.ok) throw new Error('swap failed');
            expect(applied.cells).toMatchObject({ resumed: true });
            expect(run(next).map((one) => one.value)).toEqual(['2']);
        });

        it('stops reporting the cells of a stopped document', () => {
            const { session, path, next, swap } = hotSession();
            session.start(`${declarations}f(1)\nf(2)\n`, path);
            next();
            session.stop();
            const { applied } = swap(`${declarations}f(1)\nf(2)\nf(3)\n`);
            if (!applied.ok) throw new Error('swap failed');
            expect(applied.cells).toBeUndefined();
            expect(next().kind).toBe('idle');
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

describe('reloading in the hot CLI', () => {
    it('reports the cell changes and runs only the replaced expression', () => {
        const before = 'fn f(x) { x + 1 }\nf(1)\nf(2)\n';
        const after = 'fn f(x) { x + 1 }\nf(1)\nf(20)\n';
        const watched = { text: before, version: 0 };
        let out = '';
        const lines: (string | undefined)[] = [
            () => {
                watched.text = after;
                watched.version += 1;
                return ':reload';
            },
            ':quit',
        ] as never;
        const status = runHotCli({
            file: '/app/main.lm',
            source: before,
            repl: true,
            hotReload: true,
            host: {
                loadDocument: (text, path) => {
                    const checked = checkPlaygroundSource(text, {
                        path,
                        typeErrors: 'defer',
                        cells: true,
                    });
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
                readSource: () => watched.text,
                sourceVersion: () => watched.version,
            },
            input: {
                line: () => {
                    const next = lines.shift() as unknown;
                    return typeof next === 'function' ? (next as () => string)() : (next as string);
                },
                key: () => undefined,
                frame: () => undefined,
            },
            output: {
                write: (chunk) => (out += chunk),
                error: (chunk) => (out += chunk),
            },
        });
        expect(status).toBe(0);
        expect(out).toContain('document cells: 1 edited');
        // f(1) and f(2) ran at the start, and only f(20) ran after the reload.
        expect(out.match(/^2 : Int$/gm)).toHaveLength(1);
        expect(out.match(/^3 : Int$/gm)).toHaveLength(1);
        expect(out.match(/^21 : Int$/gm)).toHaveLength(1);
    });
});

/** The hot worker, bundled once and run in-process, as a `HotDriver` worker. */
const hotWorkerBundle = Bun.build({
    entrypoints: [new URL('../web/hot.worker.ts', import.meta.url).pathname],
    target: 'browser',
    format: 'iife',
}).then((build) => {
    if (!build.success) throw new Error('the hot worker bundle failed to build');
    return build.outputs[0]!.text();
});

async function workerFor(): Promise<HotDriverWorker> {
    const bundle = await hotWorkerBundle;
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
    return worker;
}

/** Start a document on a fresh driver and wait for its entry to end. */
async function runOnWorker(source: string, path: string) {
    const worker = await workerFor();
    const driver = new HotDriver({ createWorker: () => worker });
    const ends: HotDriverEnd[] = [];
    driver.start(source, (end) => ends.push(end), { path });
    for (
        let attempts = 0;
        attempts < 2_000 && !ends.some((end) => end.kind === 'document');
        attempts++
    )
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
    return { driver, ends };
}

describe('the web worker', () => {
    it('reports each expression as a document cell and keeps its output on the console', async () => {
        const { driver, ends } = await runOnWorker(document, '/playground/cells.lm');
        // The cells' values are transcript entries, not console text; only the print is output.
        expect(driver.getState().output).toBe('hi\n');
        const cells = ends.flatMap((end) => (end.kind === 'document-cell' ? [end] : []));
        expect(cells.map((end) => [end.cell.id, end.cell.line, end.cell.text])).toEqual([
            ['doc-0', 5, 'f(1)'],
            ['doc-1', 6, 'Console.print("hi")'],
            ['doc-2', 8, 'f(two())'],
        ]);
        expect(cells[0]!.outcome).toMatchObject({ kind: 'value', value: '2', type: 'Int' });
        expect(ends.at(-1)).toMatchObject({ kind: 'document' });
        driver.dispose();
    });

    it('places a failing cell at its line in the document and still completes', async () => {
        const { driver, ends } = await runOnWorker(
            'fn f(x) { x + 1 }\n\nf(1)\nnope\n',
            '/playground/failing.lm',
        );
        const failed = ends.find(
            (end): end is Extract<HotDriverEnd, { kind: 'document-cell' }> =>
                end.kind === 'document-cell' && end.cell.id === 'doc-1',
        );
        expect(failed?.cell).toEqual({ id: 'doc-1', text: 'nope', line: 4 });
        expect(failed?.outcome).toMatchObject({ kind: 'error' });
        const outcome = failed?.outcome;
        expect(outcome?.kind === 'error' && outcome.diagnostics[0]?.primary).toMatchObject({
            source: { kind: 'document' },
            line: 4,
        });
        expect(ends.at(-1)).toMatchObject({ kind: 'document' });
        driver.dispose();
    });
});
