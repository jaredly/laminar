import { fileURLToPath } from 'node:url';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { ItemCache, sessionOf } from '../src/item-cache.ts';
import { checkPlaygroundSource, playgroundPromptChecker } from '../web/platform.ts';
import { hotConstants, mountNumbers, observeInitializers } from './hot-constants.ts';
import { expect, it } from 'bun:test';
import type { HotEvent, HotRequest } from '../src/hot/protocol.ts';
import type { ReplWorkerMessage, ReplWorkerRequest } from '../web/repl-protocol.ts';
import type { HotDriverWorker } from '../web/hot-driver.ts';
import type { ReplDriverWorker } from '../web/repl-driver.ts';
import { ReplSession } from '../web/repl-session.ts';
import { starterExamples } from '../web/starter-examples.ts';
// Registers the bundled platforms the main-thread strict check and both workers resolve.
import { bundledPlaygroundFiles } from '../web/bundled-platform-files.ts';
import { inProcessChecker } from './web-checker-support.ts';

/** The one-shot worker bundle: the run path for an explicit Run. */
const replBundle = Bun.build({
    entrypoints: [fileURLToPath(new URL('../web/repl.worker.ts', import.meta.url))],
    target: 'browser',
    format: 'iife',
}).then((build) => {
    if (!build.success) throw new Error('the REPL worker bundle failed to build');
    return build.outputs[0]!.text();
});

/** The persistent worker bundle: the live reference program. */
const hotBundle = Bun.build({
    entrypoints: [fileURLToPath(new URL('../web/hot.worker.ts', import.meta.url))],
    target: 'browser',
    format: 'iife',
}).then((build) => {
    if (!build.success) throw new Error('the hot worker bundle failed to build');
    return build.outputs[0]!.text();
});

/** A one-shot worker executed in-process: replies arrive as microtasks, like a real one's. */
function simulatedReplWorker(bundle: string) {
    let stopped = false;
    const messages: ReplWorkerMessage[] = [];
    const requests: ReplWorkerRequest[] = [];
    const worker: ReplDriverWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(request) {
            requests.push(request);
            if (!stopped) self.onmessage?.({ data: structuredClone(request) });
        },
        terminate() {
            stopped = true;
        },
    };
    const self = {
        onmessage: null as ((event: { data: ReplWorkerRequest }) => void) | null,
        postMessage(message: ReplWorkerMessage) {
            const cloned = structuredClone(message);
            messages.push(cloned);
            queueMicrotask(() => worker.onmessage?.({ data: cloned }));
        },
    };
    new Function('self', bundle)(self);
    return { worker, messages, requests, terminated: () => stopped };
}

/** A persistent hot worker executed in-process, with the same delivery rules. */
function simulatedHotWorker(bundle: string) {
    let stopped = false;
    const messages: HotEvent[] = [];
    const requests: HotRequest[] = [];
    const worker: HotDriverWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(request) {
            requests.push(request);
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
            messages.push(cloned);
            queueMicrotask(() => worker.onmessage?.({ data: cloned }));
        },
    };
    new Function('self', bundle)(self);
    return { worker, messages, requests, terminated: () => stopped };
}

/** Wait for a session condition, letting worker messages, pumps and debounce timers run. */
async function waitFor(condition: () => boolean, message: string, timeoutMs = 8_000) {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${message}`);
        await Bun.sleep(1);
    }
}

const sessionFor = async (debounceMs = 0) => {
    const repl = await replBundle;
    const hot = await hotBundle;
    const replWorkers: ReturnType<typeof simulatedReplWorker>[] = [];
    const hotWorkers: ReturnType<typeof simulatedHotWorker>[] = [];
    const checker = inProcessChecker();
    const session = new ReplSession({
        createPreparer: checker.createPreparer,
        createWorker: () => {
            const made = simulatedReplWorker(repl);
            replWorkers.push(made);
            return made.worker;
        },
        createHotWorker: () => {
            const made = simulatedHotWorker(hot);
            hotWorkers.push(made);
            return made.worker;
        },
        debounceMs,
        timeoutMs: 5_000,
    });
    return { session, replWorkers, hotWorkers, checker };
};

const tickPath = '/playground/tick.lm';

/** A demo-io program that prints a label and pauses for a key; a long wait keeps it suspended. */
const tickSource = (label: string) => `app { pf: platform "./platforms/demo-io" }
import pf.Console

fn tick(n) {
    Console.print("${label} \${!n}")
    Console.waitKey(60000)
    tick(n + 1)
}

fn main() {
    tick(0)
}
`;

/** The same program with a Float parameter, so its scheme no longer agrees with the live one. */
const floatTickSource = (label: string) => `app { pf: platform "./platforms/demo-io" }
import pf.Console

fn tick(n: Float) {
    Console.print("${label} \${!n}")
    Console.waitKey(60000)
    tick(n + 1.0)
}

fn main() {
    tick(0.0)
}
`;

/** A program that prints once and ends, so its live program is finished (idle). */
const finishSource = (label: string) => `app { pf: platform "./platforms/demo-io" }
import pf.Console

fn tick(n) {
    Console.print("${label} \${!n}")
}

fn main() {
    tick(0)
}
`;

/** The finished program with a Float parameter: a type change against the live definition. */
const finishFloatSource = (label: string) => `app { pf: platform "./platforms/demo-io" }
import pf.Console

fn tick(n: Float) {
    Console.print("${label} \${!n}")
}

fn main() {
    tick(0.0)
}
`;

/** A tick program with an extra document function a prompt cell can reference. */
const dropSource = (withF: boolean) => `app { pf: platform "./platforms/demo-io" }
import pf.Console
${withF ? 'fn f(n) { n + 1 }\n' : ''}
fn tick(n) {
    Console.print("tick \${!n}")
    Console.waitKey(60000)
    tick(n + 1)
}

fn main() {
    tick(0)
}
`;

const liveTick = (session: ReplSession) =>
    session.getState().hot && session.getState().output.includes('tick 0');

const lastOutcome = (session: ReplSession) => {
    const result = session.getState().cells.at(-1)?.result;
    return result?.kind === 'outcome' ? result.outcome : undefined;
};

it('runs a reference document on a persistent worker and evaluates cells against it', async () => {
    const { session, hotWorkers } = await sessionFor();
    session.setDocumentPath(tickPath);
    expect(await session.runDocument(tickSource('tick'), { engine: 'reference' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(() => liveTick(session), 'the live program');
    expect(session.getState().status).toBe('key');
    expect(session.getState().document.status).toBe('running');
    expect(hotWorkers).toHaveLength(1);
    // The worker loaded the checker's program instead of checking the document itself.
    expect(hotWorkers[0]!.requests.find((request) => request.kind === 'load')).toMatchObject({
        checked: { platform: true, summary: { entry: true } },
    });

    // A declaration, then an expression, both checked and run against the live tables.
    expect(await session.submit('fn twice(n) { n * 2 }')).toBe('accepted');
    expect(await session.submit('twice(21)')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '42', type: 'Int' });
    expect(session.ledger).toHaveLength(1);
    // Cells append to the console; the running program was not restarted.
    expect(session.getState().output).toContain('tick 0');
    expect(session.getState().hot).toBe(true);
    expect(session.getState().status).toBe('key');
    session.dispose();
});

it('hot-swaps an automatic body edit without restarting the program', async () => {
    const { session, hotWorkers } = await sessionFor();
    session.setDocumentPath(tickPath);
    await session.runDocument(tickSource('tick'));
    await waitFor(() => liveTick(session), 'the live program');

    const edited = tickSource('step');
    session.setEditorSource(edited);
    await waitFor(() => session.getState().activeSource === edited, 'the hot swap');
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().hot).toBe(true);
    // The suspended frame resumes into the swapped body on the next iteration.
    session.sendKey('a');
    await waitFor(() => session.getState().output.includes('step 1'), 'the swapped body');
    expect(session.getState().output).toContain('tick 0');
    expect(hotWorkers).toHaveLength(1);
    session.dispose();
});

it('offers a restart on a type change; Cancel keeps the program, Continue restarts it', async () => {
    const { session, hotWorkers } = await sessionFor();
    session.setDocumentPath(tickPath);
    await session.runDocument(tickSource('tick'));
    await waitFor(() => liveTick(session), 'the live program');

    session.setEditorSource(floatTickSource('float'));
    await waitFor(() => session.getState().proposal?.kind === 'hot-full', 'the restart proposal');
    expect(session.getState().proposal!.disagreements).toContainEqual(
        expect.objectContaining({ name: 'tick' }),
    );
    session.cancelProposal();
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().hot).toBe(true);
    expect(session.getState().status).toBe('key');
    expect(session.getState().output).toContain('tick 0');

    // A genuinely new revision is offered again; Continue discards state and restarts fresh.
    session.setEditorSource(floatTickSource('float2'));
    await waitFor(
        () => session.getState().proposal?.kind === 'hot-full',
        'the second restart proposal',
    );
    expect(session.continueProposal()).toEqual({ kind: 'activated', entry: true });
    await waitFor(() => session.getState().output.includes('float2'), 'the restarted program');
    expect(session.getState().output).not.toContain('tick 0');
    expect(session.getState().status).toBe('key');
    expect(session.getState().hot).toBe(true);
    // The restart is a fresh worker; the previous one was released.
    expect(hotWorkers.length).toBeGreaterThan(1);
    session.dispose();
});

it('restarts a finished program on a type change without a prompt, and announces it', async () => {
    const { session, hotWorkers } = await sessionFor();
    session.setDocumentPath(tickPath);
    await session.runDocument(finishSource('done'));
    await waitFor(
        () => session.getState().status === 'idle' && session.getState().output.includes('done 0'),
        'the finished program',
    );
    const before = hotWorkers.length;

    session.setEditorSource(finishFloatSource('float'));
    await waitFor(() => session.getState().output.includes('float'), 'the restarted program');
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().announcement).toBe('Reloaded and restarted');
    expect(session.getState().output).not.toContain('done 0');
    expect(hotWorkers.length).toBeGreaterThan(before);
    session.dispose();
});

it('proposes dropping a prompt cell the new document breaks, then keeps the program running', async () => {
    const { session } = await sessionFor();
    session.setDocumentPath('/playground/drop.lm');
    await session.runDocument(dropSource(true));
    await waitFor(() => liveTick(session), 'the live program');
    expect(await session.submit('fn useF(n) { f(n) }')).toBe('accepted');
    expect(session.ledger).toHaveLength(1);

    session.setEditorSource(dropSource(false));
    await waitFor(() => session.getState().proposal?.kind === 'hot-drop', 'the drop proposal');
    const proposal = session.getState().proposal!;
    expect(proposal.drops.map((drop) => drop.names)).toContainEqual(['useF']);
    expect(proposal.disagreements ?? []).toEqual([]);
    // Until Continue, the running program and both definitions are still active.
    expect(session.ledger).toHaveLength(1);
    expect(session.getState().output).toContain('tick 0');

    expect(session.continueProposal()).toEqual({ kind: 'activated', entry: true });
    await waitFor(() => session.ledger.length === 0, 'the dropped ledger');
    expect(session.getState().hot).toBe(true);
    expect(session.getState().status).toBe('key');
    expect(session.getState().output).toContain('tick 0');
    expect(session.getState().proposal).toBeUndefined();
    session.dispose();
});

it('an explicit Run while the program runs restarts it and keeps the ledger', async () => {
    const { session, hotWorkers } = await sessionFor();
    session.setDocumentPath(tickPath);
    await session.runDocument(tickSource('tick'));
    await waitFor(() => liveTick(session), 'the live program');
    expect(await session.submit('fn base() { 40 }')).toBe('accepted');
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['1']);
    const before = hotWorkers.length;

    expect(await session.runDocument(tickSource('rerun'))).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(() => session.getState().output.includes('rerun 0'), 'the restarted run');
    // A restart clears the console and runs the new entry once.
    expect(session.getState().output).not.toContain('tick 0');
    expect(session.getState().hot).toBe(true);
    // The surviving prompt declaration was replayed into the fresh runtime.
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['1']);
    expect(await session.submit('base() + 2')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '42' });
    expect(hotWorkers.length).toBeGreaterThan(before);
    session.dispose();
});

it('hot-reloads the compiled TypeScript engine with cells and an automatic body swap', async () => {
    const { session, hotWorkers } = await sessionFor();
    session.setDocumentPath(tickPath);
    expect(await session.runDocument(tickSource('tick'), { engine: 'ts' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(() => liveTick(session), 'the live TS program');
    expect(session.getState().status).toBe('key');
    expect(session.getState().engine).toBe('ts');
    expect(session.getState().hot).toBe(true);
    expect(hotWorkers).toHaveLength(1);

    // Cells run on the live TS table and append to the program's console.
    expect(await session.submit('fn twice(n) { n * 2 }', 'ts')).toBe('accepted');
    expect(await session.submit('twice(21)', 'ts')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '42', type: 'Int' });
    expect(session.getState().engine).toBe('ts');
    expect(session.getState().output).toContain('tick 0');
    expect(session.getState().hot).toBe(true);

    // An automatic body edit swaps in place; the suspended frame prints the new body next.
    const edited = tickSource('step');
    session.setEditorSource(edited, 'ts');
    await waitFor(() => session.getState().activeSource === edited, 'the TS hot swap');
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().hot).toBe(true);
    session.sendKey('a');
    await waitFor(() => session.getState().output.includes('step 1'), 'the swapped TS body');
    expect(session.getState().output).toContain('tick 0');
    expect(hotWorkers).toHaveLength(1);

    // A parameter type change cannot agree with the live definition: it is a full reload proposal.
    session.setEditorSource(floatTickSource('float'), 'ts');
    await waitFor(() => session.getState().proposal?.kind === 'hot-full', 'the TS type proposal');
    expect(session.getState().proposal!.disagreements).toContainEqual(
        expect.objectContaining({ name: 'tick' }),
    );
    expect(session.getState().engine).toBe('ts');
    session.dispose();
});

it('does not auto-reload a Wasm document; only an explicit Run restarts it', async () => {
    const { session, replWorkers, checker } = await sessionFor();
    const hello = starterExamples.hello.source;
    expect(await session.runDocument(hello, { engine: 'wasm' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(
        () => session.getState().status === 'idle' && session.getState().output.includes('world'),
        'the Wasm run',
    );
    // A run is a document request to a worker; a preparation is a check request to the checker.
    const operations = () => [
        ...replWorkers.flatMap((worker) =>
            worker.requests.flatMap((request) => (request.kind === 'document' ? ['document'] : [])),
        ),
        ...checker.requests.flatMap((request) => (request.kind === 'check' ? ['check'] : [])),
    ];
    const before = operations().length;

    // An edit on a backend with no hot reload only explains how to restart; nothing is posted.
    session.setEditorSource(hello.replace('world', 'again'), 'wasm');
    await waitFor(
        () => session.getState().hotUnsupported !== undefined,
        'the unsupported-hot note',
    );
    expect(session.getState().hotUnsupported).toBe(
        'Direct Wasm has no hot reload; an edit does not reload the running program. Press Run to restart and discard its state.',
    );
    await Bun.sleep(50);
    expect(operations()).toHaveLength(before);
    expect(session.getState().activeSource).toBe(hello);
    expect(session.getState().output).toContain('Hello, world!');

    // Run is the explicit full reload: it clears the note and starts the edited document.
    expect(await session.runDocument(hello.replace('world', 'again'), { engine: 'wasm' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(
        () => session.getState().output.includes('Hello, again!'),
        'the explicit restart',
    );
    expect(session.getState().hotUnsupported).toBeUndefined();
    expect(operations().length).toBeGreaterThan(before);
    session.dispose();
});

it('Stop ends the live program but keeps its console and scope', async () => {
    const { session } = await sessionFor();
    session.setDocumentPath(tickPath);
    await session.runDocument(tickSource('tick'));
    await waitFor(() => liveTick(session), 'the live program');

    session.stop();
    await waitFor(
        () => !session.getState().hot && session.getState().status === 'idle',
        'the program to stop',
    );
    expect(session.getState().output).toContain('tick 0');
    expect(session.getState().document.status).toBe('stopped');
    expect(session.getState().scope.document.map((item) => item.name)).toContain('tick');

    // A later Run reattaches a fresh worker to the same driver and starts a new live program.
    expect(await session.runDocument(tickSource('again'))).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(
        () => session.getState().hot && session.getState().output.includes('again 0'),
        'the second live run',
    );
    session.dispose();
});

it('reruns and reports an uncaught error after main starts throwing', async () => {
    const { session } = await sessionFor();
    session.setDocumentPath('/playground/bump.lm');
    await session.runDocument('fn main() {()}\n', { engine: 'reference' });
    await waitFor(
        () => session.getState().document.status === 'finished',
        'the first run to finish',
    );

    session.setEditorSource('fn main() {throw Foo}\n');
    await waitFor(
        () =>
            session.getState().proposal !== undefined ||
            session.getState().document.status === 'failed',
        'the reload',
    );
    // A finished program restarts without a prompt; a live one asks first.
    if (session.getState().proposal) session.continueProposal();
    await waitFor(() => session.getState().document.status === 'failed', 'the rerun to fail');
    const { result } = session.getState().document;
    expect(result?.kind).toBe('error');
    expect(JSON.stringify(result)).toContain('Foo');
    expect(JSON.stringify(result)).not.toContain('throws-mismatch');
    session.dispose();
}, 20_000);

it('Continue on a restart prompt reruns a main that now throws and reports the error', async () => {
    const { session } = await sessionFor();
    session.setDocumentPath(tickPath);
    await session.runDocument(tickSource('tick'));
    await waitFor(() => liveTick(session), 'the live program');

    const throwing = tickSource('tick').replace(
        'tick(0)\n}',
        'Console.print("boom")\n    throw Foo\n}',
    );
    session.setEditorSource(throwing);
    await waitFor(() => session.getState().proposal?.kind === 'hot-full', 'the restart proposal');
    expect(session.continueProposal()).toEqual({ kind: 'activated', entry: true });
    await waitFor(() => session.getState().document.status === 'failed', 'the rerun to fail');
    expect(session.getState().output).toContain('boom');
    expect(JSON.stringify(session.getState().document.result)).toContain('Foo');
    session.dispose();
}, 20_000);

// D2 of docs/plans/repl-feedback.md: a main-less document's expressions are transcript cells,
// marked as coming from the document.
const cellDocument = `fn show(x) { Console.print(x) }

show("one")
Console.print("two")
`;

it('shows the document expressions as transcript cells marked from the document', async () => {
    const { session } = await sessionFor();
    session.setDocumentPath('/playground/cells.lm');
    expect(await session.runDocument(cellDocument, { engine: 'reference' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(
        () => session.getState().document.status === 'finished',
        'the document run to finish',
    );
    expect(session.getState().output).toBe('one\ntwo\n');
    const cells = session.getState().cells;
    expect(cells.map((entry) => [entry.origin?.kind, entry.origin?.line, entry.text])).toEqual([
        ['document', 3, 'show("one")'],
        ['document', 4, 'Console.print("two")'],
    ]);
    // A unit result shows the input alone, as the CLI prints nothing for it.
    expect(cells[0]!.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', type: '()' },
    });
    // Document cells do not use up prompt numbers.
    expect(await session.submit('1 + 1')).toBe('accepted');
    const prompt = session.getState().cells.at(-1);
    expect(prompt?.cell).toBe('1');
    expect(prompt?.origin).toBeUndefined();
    session.dispose();
}, 20_000);

// The checker worker's strict check covers a main-less document's declarations only, so Run
// reaches the hot worker even with a value cell and a broken cell, and each shows in the transcript.
const valueCellDocument = `fn f(x) { x + 1 }

f(1)
nope
f(2)
`;

it('runs a document with a value cell and a failing cell through the checker', async () => {
    const { session } = await sessionFor();
    session.setDocumentPath('/playground/value-cells.lm');
    expect(await session.runDocument(valueCellDocument, { engine: 'reference' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(
        () => session.getState().document.status === 'finished',
        'the document run to finish',
    );
    const cells = session.getState().cells;
    expect(cells.map((entry) => [entry.origin?.kind, entry.origin?.line, entry.text])).toEqual([
        ['document', 3, 'f(1)'],
        ['document', 4, 'nope'],
        ['document', 5, 'f(2)'],
    ]);
    expect(cells[0]!.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '2', type: 'Int' },
    });
    const failed = cells[1]!.result;
    expect(failed).toMatchObject({ kind: 'outcome', outcome: { kind: 'error' } });
    const outcome = failed?.kind === 'outcome' ? failed.outcome : undefined;
    expect(outcome?.kind === 'error' && outcome.diagnostics[0]?.primary).toMatchObject({
        source: { kind: 'document' },
        line: 4,
    });
    expect(cells[2]!.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '3', type: 'Int' },
    });
    session.dispose();
}, 20_000);

it('shows document expressions as cells on the compiled TypeScript engine', async () => {
    const { session } = await sessionFor();
    session.setDocumentPath('/playground/cells-ts.lm');
    expect(await session.runDocument(cellDocument, { engine: 'ts' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(
        () => session.getState().document.status === 'finished',
        'the TS document run to finish',
    );
    expect(session.getState().output).toBe('one\ntwo\n');
    const cells = session.getState().cells;
    expect(cells.map((entry) => [entry.origin?.kind, entry.origin?.line, entry.text])).toEqual([
        ['document', 3, 'show("one")'],
        ['document', 4, 'Console.print("two")'],
    ]);
    expect(cells[0]!.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', type: '()' },
    });
    // Prompt cells run against the live TS table after the document's cells.
    expect(await session.submit('1 + 1', 'ts')).toBe('accepted');
    const prompt = session.getState().cells.at(-1);
    expect(prompt?.cell).toBe('1');
    expect(prompt?.result).toMatchObject({ kind: 'outcome', outcome: { value: '2' } });
    session.dispose();
}, 20_000);

it('runs value and failing cells on the compiled TypeScript engine', async () => {
    const { session } = await sessionFor();
    session.setDocumentPath('/playground/value-cells-ts.lm');
    expect(await session.runDocument(valueCellDocument, { engine: 'ts' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(
        () => session.getState().document.status === 'finished',
        'the TS cell run to finish',
    );
    const cells = session.getState().cells;
    expect(cells.map((entry) => [entry.origin?.kind, entry.origin?.line, entry.text])).toEqual([
        ['document', 3, 'f(1)'],
        ['document', 4, 'nope'],
        ['document', 5, 'f(2)'],
    ]);
    expect(cells[0]!.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '2', type: 'Int' },
    });
    expect(cells[1]!.result).toMatchObject({ kind: 'outcome', outcome: { kind: 'error' } });
    expect(cells[2]!.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '3', type: 'Int' },
    });
    session.dispose();
}, 20_000);

// D3 of docs/plans/repl-feedback.md: editing a main-less document replaces its cells.
const reloadDocument = (...expressions: string[]) =>
    `fn f(x) { x + 1 }\n\n${expressions.join('\n')}\n`;

const documentCells = (session: ReplSession) =>
    session
        .getState()
        .cells.filter((entry) => entry.origin)
        .map((entry) => [entry.text, entry.origin!.line] as const);

const finishedCells = async (source: string) => {
    const made = await sessionFor();
    made.session.setDocumentPath('/playground/reload-cells.lm');
    await made.session.runDocument(source, { engine: 'reference' });
    await waitFor(
        () => made.session.getState().document.status === 'finished',
        'the document run to finish',
    );
    return made;
};

it('replaces an edited expression cell in place when the document is edited', async () => {
    const { session, hotWorkers } = await finishedCells(reloadDocument('f(1)', 'f(2)', 'f(3)'));
    expect(documentCells(session)).toEqual([
        ['f(1)', 3],
        ['f(2)', 4],
        ['f(3)', 5],
    ]);

    session.setEditorSource(reloadDocument('f(1)', 'f(20)', 'f(3)'));
    await waitFor(
        () => documentCells(session).some(([text]) => text === 'f(20)'),
        'the edited cell to run',
    );
    // The old result is gone, the new one sits where the expression is, and only it ran again.
    expect(documentCells(session)).toEqual([
        ['f(1)', 3],
        ['f(20)', 4],
        ['f(3)', 5],
    ]);
    const edited = session.getState().cells.find((entry) => entry.text === 'f(20)');
    expect(edited?.result).toMatchObject({ kind: 'outcome', outcome: { value: '21' } });
    // Nothing was discarded, so there is no prompt, but the reload is announced and the document
    // finishes again.
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().announcement).toBe('Definitions reloaded; document cells 1 edited');
    await waitFor(() => session.getState().document.status === 'finished', 'the document to end');
    expect(hotWorkers).toHaveLength(1);
    session.dispose();
});

it('replaces an edited expression cell in place on the compiled TypeScript engine', async () => {
    const { session, hotWorkers } = await sessionFor();
    session.setDocumentPath('/playground/reload-cells-ts.lm');
    await session.runDocument(reloadDocument('f(1)', 'f(2)', 'f(3)'), { engine: 'ts' });
    await waitFor(
        () => session.getState().document.status === 'finished',
        'the TS document run to finish',
    );
    expect(documentCells(session)).toEqual([
        ['f(1)', 3],
        ['f(2)', 4],
        ['f(3)', 5],
    ]);

    session.setEditorSource(reloadDocument('f(1)', 'f(20)', 'f(3)'), 'ts');
    await waitFor(
        () => documentCells(session).some(([text]) => text === 'f(20)'),
        'the edited TS cell to run',
    );
    expect(documentCells(session)).toEqual([
        ['f(1)', 3],
        ['f(20)', 4],
        ['f(3)', 5],
    ]);
    const edited = session.getState().cells.find((entry) => entry.text === 'f(20)');
    expect(edited?.result).toMatchObject({ kind: 'outcome', outcome: { value: '21' } });
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().announcement).toBe('Definitions reloaded; document cells 1 edited');
    await waitFor(
        () => session.getState().document.status === 'finished',
        'the TS document to end',
    );
    expect(hotWorkers).toHaveLength(1);
    session.dispose();
});

it('drops a removed expression cell, keeps the others and follows their lines', async () => {
    const { session } = await finishedCells(reloadDocument('f(1)', 'f(2)', 'f(3)'));
    // Removing the first expression and adding one at the end: the kept ones move up a line.
    session.setEditorSource(reloadDocument('f(2)', 'f(3)', 'f(4)'));
    await waitFor(
        () => documentCells(session).some(([text]) => text === 'f(4)'),
        'the added cell to run',
    );
    expect(documentCells(session)).toEqual([
        ['f(2)', 3],
        ['f(3)', 4],
        ['f(4)', 5],
    ]);
    expect(session.getState().announcement).toBe(
        'Definitions reloaded; document cells 1 added, 1 removed',
    );
    // Prompt cells are untouched and numbered as before.
    expect(await session.submit('1 + 1')).toBe('accepted');
    expect(session.getState().cells.at(-1)?.cell).toBe('1');
    session.dispose();
});

it('does not run the document again when only declarations change', async () => {
    const { session } = await finishedCells(reloadDocument('f(1)'));
    session.setEditorSource('fn f(x) { x + 2 }\n\nf(1)\n');
    await waitFor(
        () => session.getState().announcement === 'Definitions reloaded',
        'the definitions to reload',
    );
    expect(documentCells(session)).toEqual([['f(1)', 3]]);
    const first = session.getState().cells[0]!;
    expect(first.result).toMatchObject({ kind: 'outcome', outcome: { value: '2' } });
    session.dispose();
});

it('lists the cell changes in a reload proposal and replaces the cells on Continue', async () => {
    const { session } = await finishedCells(reloadDocument('f(1)'));
    expect(await session.submit('fn useF(n) { f(n) }')).toBe('accepted');

    // Removing `f` breaks the prompt cell, so the reload asks; the expression changes with it.
    session.setEditorSource('2 + 2\n');
    await waitFor(() => session.getState().proposal?.kind === 'hot-drop', 'the drop proposal');
    const proposal = session.getState().proposal!;
    expect(proposal.drops.map((drop) => drop.names)).toContainEqual(['useF']);
    expect(proposal.cells).toEqual([{ kind: 'edited', text: '2 + 2', oldText: 'f(1)', line: 1 }]);
    // Nothing changed until Continue.
    expect(documentCells(session)).toEqual([['f(1)', 3]]);

    expect(session.continueProposal()).toEqual({ kind: 'activated', entry: true });
    await waitFor(
        () => documentCells(session).some(([text]) => text === '2 + 2'),
        'the replacement cell',
    );
    expect(documentCells(session)).toEqual([['2 + 2', 1]]);
    expect(session.ledger).toHaveLength(0);
    session.dispose();
});

it('replaces the document cells instead of appending when the document restarts', async () => {
    const { session } = await finishedCells(reloadDocument('f(1)', 'f(2)'));
    expect(
        await session.runDocument(reloadDocument('f(1)', 'f(2)'), { engine: 'reference' }),
    ).toMatchObject({ kind: 'activated' });
    await waitFor(() => session.getState().document.status === 'finished', 'the rerun to finish');
    expect(documentCells(session)).toEqual([
        ['f(1)', 3],
        ['f(2)', 4],
    ]);
    session.dispose();
});

it('shares the supplied session across playground document and prompt checks', () => {
    const options = { session: sessionOf(new ItemCache()) };
    observeInitializers((take) => {
        function load(source: string, expected: string[], value: number, fallback = true) {
            expect(checkPlaygroundSource(source, options, fallback).diagnostics).toEqual([]);
            expect(take()).toEqual(expected);
            const prompt = playgroundPromptChecker(source, options, fallback);
            const cell = { id: '1', text: 'pair' };
            const result = prompt({
                source: cell.text,
                segments: [{ ...cell, start: 0, end: cell.text.length }],
                cell,
                accepted: [],
                retained: '',
                declarations: [],
                offset: 0,
            });
            expect(result.diagnostics).toEqual([]);
            expect(executeTypedProgram(result.program)).toEqual([value, 6]);
            expect(take()).toEqual([]);
        }
        mountNumbers(5);
        load(hotConstants(0), ['pair', 'sibling'], 5);
        load(hotConstants(1), [], 5);
        mountNumbers(9);
        load(hotConstants(1), ['pair'], 9);
        for (const fallback of [true, false]) {
            const source = 'const pair = (4, 6)\n';
            load(source, ['pair'], 4, fallback);
            load(source + 'fn other() { 1 }', [], 4, fallback);
        }
    });
});

it('hot-swaps an overlay-only edit and keeps a pending drop scoped to that snapshot', async () => {
    const { session, hotWorkers } = await sessionFor(1);
    try {
        const path = '/playground/platforms/demo-io/Console.lm';
        const base = bundledPlaygroundFiles[path]!.trimEnd().slice(0, -1);
        const overlay = (label: string, keep = true) => ({
            [path]:
                base +
                '\n    fn prefix(): String { "' +
                label +
                '" }\n' +
                (keep ? '    fn retained(): Int { 42 }\n' : '') +
                '}\n',
        });
        const source = tickSource('overlay').replace(
            'Console.print("overlay',
            'Console.print("\${Console.prefix()}',
        );
        const first = overlay('first');
        session.setDocumentPath(tickPath);
        expect(await session.runDocument(source, { overlay: first })).toMatchObject({
            kind: 'activated',
        });
        await waitFor(() => session.getState().output.includes('first 0'), 'initial overlay run');
        expect(await session.submit('fn usesPeer() { Console.retained() }')).toBe('accepted');

        session.setEditorSource(source, 'reference', overlay('discarded', false));
        await waitFor(() => session.getState().proposal !== undefined, 'overlay proposal');
        session.setEditorSource(source, 'reference', overlay('latest'));
        expect(session.getState().proposal).toBeUndefined();
        await waitFor(
            () => session.getState().announcement.includes('reloaded'),
            'new overlay swap',
        );
        expect(hotWorkers).toHaveLength(1);
        expect(session.ledger).toHaveLength(1);
        expect(await session.submit('Console.prefix()')).toBe('accepted');
        expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '"latest"' });
    } finally {
        session.dispose();
    }
}, 20_000);
