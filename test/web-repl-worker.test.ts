import { expect, it, jest } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runReplCell } from '../src/repl.ts';
import type {
    ReplCellCompleteMessage,
    ReplCellRequest,
    ReplDocumentRequest,
    ReplWorkerMessage,
    ReplWorkerRequest,
} from '../web/repl-protocol.ts';
import { ReplSession, type ReplWorkerLike } from '../web/repl-session.ts';
import { ReplDriver, suspendedDelayMs, type ReplDriverWorker } from '../web/repl-driver.ts';
import { demoIoFiles } from '../examples/platforms/demo-io/host/browser/state.ts';
import { demoIoPlatformId } from '../examples/platforms/demo-io/host/browser/host.ts';
import { registerBrowserPlatform } from '../web/browser-platforms.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import {
    playgroundMainPath,
    playgroundSourcePath,
    prepareBundledPlatform,
    registerBundledPlatform,
} from '../web/bundled-platforms.ts';
import { starterExamples } from '../web/starter-examples.ts';
import { formatWasmDocumentValue } from '../web/wasm-program.ts';
// Registers the bundled platforms the main-thread strict document check resolves.
import { bundledPlaygroundFiles } from '../web/bundled-platform-files.ts';
import { bundledChecker, inProcessChecker } from './web-checker-support.ts';
import { CheckerClient, checkerPreparer } from '../web/checker-client.ts';
import { asteroidsTouchScenario, type FrameActions } from './platforms/game-2d-touch-scenarios.ts';

/** A worker that answers with the real cell runner, or holds its request for the test to answer. */
class FakeWorker implements ReplWorkerLike {
    onmessage: ReplWorkerLike['onmessage'] = null;
    onerror: ReplWorkerLike['onerror'] = null;
    onmessageerror: ReplWorkerLike['onmessageerror'] = null;
    terminated = false;
    requests: ReplCellRequest[] = [];
    constructor(readonly answers: boolean) {}
    postMessage(request: ReplWorkerRequest) {
        if (request.kind !== 'cell') return;
        this.requests.push(request);
        if (this.answers) this.reply(request);
    }
    reply(request: ReplCellRequest, patch: Partial<ReplCellCompleteMessage> = {}) {
        const outcome = runReplCell(request.accepted, request.cell);
        this.onmessage?.({
            data: { kind: 'cell-complete', operation: request.operation, outcome, ...patch },
        });
    }
    terminate() {
        this.terminated = true;
    }
}

const sessionWith = (answers: boolean, timeoutMs?: number) => {
    const workers: FakeWorker[] = [];
    const session = new ReplSession({
        createPreparer: inProcessChecker().createPreparer,
        createWorker: () => {
            const worker = new FakeWorker(answers);
            workers.push(worker);
            return worker;
        },
        timeoutMs,
    });
    return { session, workers };
};

/** The worker bundle, built once: importing `bundled-platform-files.ts` registers demo-io. */
const workerBundle = Bun.build({
    entrypoints: [fileURLToPath(new URL('../web/repl.worker.ts', import.meta.url))],
    target: 'browser',
    format: 'iife',
}).then((build) => {
    if (!build.success) throw new Error('the REPL worker bundle failed to build');
    return build.outputs[0]!.text();
});

/** A worker executed in-process: its replies are delivered as microtasks, like a real one's. */
function simulatedWorker(bundle: string) {
    let stopped = false;
    const messages: ReplWorkerMessage[] = [];
    /** Requests the client posted, so a test can see which snapshot was prepared. */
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
            // Messages already posted are delivered even if the worker is then terminated.
            queueMicrotask(() => worker.onmessage?.({ data: cloned }));
        },
    };
    new Function('self', bundle)(self);
    return { worker, messages, requests, terminated: () => stopped };
}

/** A raw worker for driving the protocol directly, without a client. */
function rawWorker(bundle: string) {
    const messages: ReplWorkerMessage[] = [];
    const self = {
        onmessage: null as ((event: { data: ReplWorkerRequest }) => void) | null,
        postMessage: (message: ReplWorkerMessage) => messages.push(message),
    };
    new Function('self', bundle)(self);
    const send = (request: ReplWorkerRequest) => self.onmessage?.({ data: request });
    return { send, messages };
}

const dialogId = 'local:worker-test-dialog';
const dialogFixture = `
import { registerBundledPlatform } from './bundled-platforms.ts';
import { registerBrowserPlatform } from './browser-platforms.ts';

registerBundledPlatform('dialog-fixture', {
    'platform.json': JSON.stringify({
        schemaVersion: 2, id: '${dialogId}', modules: ['Panel'], entries: ['platformRun'],
        adapters: { 'ts-node': { assembly: { operations: 'host.ts' } } },
    }),
    'platform.lm': 'platform "${dialogId}"\\nrequires { main :: () ={!Panel.Dialog}> Int }\\nexposes [Panel]\\n',
    'Panel.lm': 'type Panel = {}\\nimpl Panel {\\n effect Dialog\\n hosted choose :: () ={!Dialog}> Int\\n}',
    'entry.lm': 'fn platformRun() { main() }',
});
registerBrowserPlatform({
    id: '${dialogId}',
    createHost({ args, emit, suspend }) {
        function* choose() {
            emit({ options: args.options });
            const reply = yield suspend('choose-option', { options: args.options });
            emit({ chosen: reply.choice });
            return reply.choice.length;
        }
        return {
            operations: { 'Panel.choose': function* () { return yield* choose(); } },
        };
    },
});
`;

it('routes arbitrary events and replies for a host selected by its canonical manifest ID', async () => {
    const path = fileURLToPath(new URL('../web/repl.worker.ts', import.meta.url));
    const bundle = await Bun.build({
        entrypoints: [path],
        target: 'browser',
        format: 'iife',
        plugins: [
            {
                name: 'fake-browser-platform',
                setup(build) {
                    build.onLoad({ filter: /repl\.worker\.ts$/ }, async ({ path }) => ({
                        loader: 'ts',
                        contents: (await Bun.file(path).text()) + dialogFixture,
                    }));
                },
            },
        ],
    });
    expect(bundle.success).toBe(true);
    const code = await bundle.outputs[0]!.text();
    // The checker needs the same platform registrations as the run worker.
    const checkerBundle = await Bun.build({
        entrypoints: [fileURLToPath(new URL('../web/checker.worker.ts', import.meta.url))],
        target: 'browser',
        format: 'iife',
        plugins: [
            {
                name: 'fake-browser-platform',
                setup(build) {
                    build.onLoad({ filter: /checker\.worker\.ts$/ }, async ({ path }) => ({
                        loader: 'ts',
                        contents: (await Bun.file(path).text()) + dialogFixture,
                    }));
                },
            },
        ],
    });
    expect(checkerBundle.success).toBe(true);
    const session = new ReplSession({
        createPreparer: bundledChecker(await checkerBundle.outputs[0]!.text()).createPreparer,
        createWorker: () => simulatedWorker(code).worker,
        platformReducer: (id) =>
            id === dialogId
                ? {
                      initial: () => [],
                      begin: () => [],
                      reduce: (state, event) => [...(state as unknown[]), event],
                  }
                : undefined,
    });
    const source =
        'app { pf: platform "./platforms/dialog-fixture" }\nimport pf.Panel\nfn main() { Panel.choose() }';
    const args = { options: ['one', 'three'] };
    let oldToken: NonNullable<ReturnType<typeof session.getState>['suspension']> | undefined;
    for (const engine of ['reference', 'ts'] as const) {
        expect(await session.runDocument(source, { engine, args })).toMatchObject({
            kind: 'activated',
        });
        await until(() => session.getState().suspension !== undefined);
        // The status reads `suspended` only once the wait outlasts the debounce.
        await Bun.sleep(suspendedDelayMs + 50);
        const { suspension } = session.getState();
        expect(session.getState()).toMatchObject({
            platform: dialogId,
            platformState: [{ options: args.options }],
        });
        expect(suspension).toMatchObject({ kind: 'choose-option', payload: args });
        if (oldToken) session.send(oldToken, { choice: 'wrong operation' });
        expect(session.getState().status).toBe('suspended');
        session.send(suspension!, { choice: 'three' });
        await until(() => session.getState().status === 'idle');
        expect(session.getState()).toMatchObject({
            document: {
                status: 'finished',
                result: { kind: 'platform' },
                typeErrors: '',
            },
            platformState: [{ options: args.options }, { chosen: 'three' }],
        });
        oldToken = suspension;
    }
    session.dispose();
});

it('loads a compile-only platform document and disables running and prompting', async () => {
    const bundle = await workerBundle;
    const session = new ReplSession({
        createPreparer: inProcessChecker().createPreparer,
        createWorker: () => simulatedWorker(bundle).worker,
    });
    const path = playgroundSourcePath('examples/servers/server.lm');
    const source = readFileSync(new URL('../examples/servers/server.lm', import.meta.url), 'utf8');
    session.setDocumentPath(path);
    expect(await session.runDocument(source, { engine: 'ts' })).toEqual({
        kind: 'activated',
        entry: false,
    });
    const state = session.getState();
    expect(state.hostMessage).toBe(
        '`local:demo-net` has no browser host; Generated source and the IR tabs still work',
    );
    expect(state).toMatchObject({ platform: 'local:demo-net', running: false, status: 'idle' });
    expect(state.document).toMatchObject({ status: 'idle', result: null });
    session.setDraft('1 + 1');
    expect(await session.submit('1 + 1', 'ts')).toBe('rejected');
    expect(session.getState().cells).toEqual([]);
    // A runnable document clears the message again.
    session.setDocumentPath(undefined);
    expect(
        await session.runDocument(starterExamples.hello!.source, { engine: 'ts' }),
    ).toMatchObject({ kind: 'activated' });
    expect(session.getState().hostMessage).toBeUndefined();
    session.dispose();
});

const documentCompletion = (worker: ReturnType<typeof simulatedWorker>) =>
    worker.messages.find((message) => message.kind === 'document-complete');

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Wait for a driver condition, allowing worker messages and timers to run. */
async function until(condition: () => boolean, message = 'condition') {
    for (let attempts = 0; attempts < 200; attempts++) {
        if (condition()) return;
        await tick();
    }
    throw new Error(`timed out waiting for ${message}`);
}

const driverFor = async (timeoutMs = 5_000) => {
    const bundle = await workerBundle;
    const workers: ReturnType<typeof simulatedWorker>[] = [];
    const driver = new ReplDriver({
        createPreparer: inProcessChecker().createPreparer,
        createWorker: () => {
            const made = simulatedWorker(bundle);
            workers.push(made);
            return made.worker;
        },
        timeoutMs,
    });
    return { driver, workers };
};

// --- Phase 1: the cell session on the shared protocol -----------------------------------------

it('starts the REPL worker bundle and runs a cell without native dependencies', async () => {
    const responses: ReplWorkerMessage[] = [];
    const worker = {
        onmessage: undefined as undefined | ((event: { data: ReplWorkerRequest }) => void),
        postMessage: (response: ReplWorkerMessage) => responses.push(response),
    };
    new Function('self', await workerBundle)(worker);
    worker.onmessage!({
        data: {
            kind: 'cell',
            engine: 'reference',
            operation: 7,
            accepted: [],
            cell: { id: '1', text: '1 + 2' },
        },
    });
    expect(responses.map((message) => message.kind)).toEqual([
        'platform-selected',
        'cell-complete',
    ]);
    const response = responses[1]!;
    expect(response.kind).toBe('cell-complete');
    if (response.kind !== 'cell-complete') return;
    expect(response.operation).toBe(7);
    expect(response.outcome).toMatchObject({ kind: 'value', value: '3' });
});

it('commits declarations from a matching success and reuses them in later cells', async () => {
    const { session } = sessionWith(true);
    expect(await session.submit('fn inc(n) { n + 1 }')).toBe('accepted');
    expect(await session.submit('inc(41)')).toBe('accepted');
    const last = session.getState().cells.at(-1)!.result;
    expect(last).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '42' },
    });
    expect(session.ledger).toHaveLength(1);
    // An error commits nothing.
    expect(await session.submit('fn bad(')).toBe('rejected');
    expect(session.ledger).toHaveLength(1);
});

it('terminates the worker on Stop, and the next cell sees the old declarations only', async () => {
    const { session, workers } = sessionWith(true);
    await session.submit('fn base() { 40 }');
    const { session: held, workers: heldWorkers } = sessionWith(false);
    const pending = held.submit('fn loop(n) { loop(n) }\nloop(1)');
    expect(held.getState().running).toBe(true);
    // One in flight at a time.
    expect(await held.submit('1')).toBe('rejected');
    held.stop();
    expect(await pending).toBe('rejected');
    expect(heldWorkers[0].terminated).toBe(true);
    expect(held.getState().running).toBe(false);
    expect(held.ledger).toHaveLength(0);
    expect(held.getState().cells[0].result).toEqual({
        kind: 'stopped',
        reason: 'stop',
    });
    // A late reply from the terminated worker is ignored.
    heldWorkers[0].reply(heldWorkers[0].requests[0]!);
    expect(held.ledger).toHaveLength(0);
    // A fresh worker serves the next submission with the same ledger.
    expect(workers).toHaveLength(1);
    expect(await session.submit('base() + 2')).toBe('accepted');
    expect(workers).toHaveLength(2);
    expect(workers[1]!.requests[0]!.accepted).toHaveLength(1);
});

it('drops stale replies after Reset and mismatched operation IDs', async () => {
    const { session, workers } = sessionWith(false);
    const first = session.submit('fn a() { 1 }');
    const request = workers[0]!.requests[0]!;
    // A reply with the wrong operation ID does not settle or commit anything.
    workers[0]!.reply(request, { operation: request.operation + 1 });
    workers[0]!.onmessage?.({ data: { kind: 'output', operation: request.operation, text: 'x' } });
    expect(session.getState().running).toBe(true);
    expect(session.ledger).toHaveLength(0);
    session.reset();
    expect(await first).toBe('rejected');
    workers[0]!.reply(request);
    expect(session.ledger).toHaveLength(0);
    expect(session.getState().cells).toHaveLength(0);
    expect(session.generation).toBe(1);
    // The new session accepts a cell under the new generation.
    const second = session.submit('fn a() { 1 }');
    workers[1]!.reply(workers[1]!.requests[0]!);
    expect(await second).toBe('accepted');
    expect(session.ledger).toHaveLength(1);
});

it('does not commit when the worker crashes or the wall-clock limit passes', async () => {
    const crash = sessionWith(false);
    const crashed = crash.session.submit('fn a() { 1 }');
    crash.workers[0]!.onerror?.({ message: 'boom' });
    expect(await crashed).toBe('rejected');
    expect(crash.workers[0]!.terminated).toBe(true);
    expect(crash.session.ledger).toHaveLength(0);
    expect(crash.session.getState().cells[0]!.result).toMatchObject({
        kind: 'failed',
    });

    const slow = sessionWith(false, 10);
    expect(await slow.session.submit('fn a() { 1 }')).toBe('rejected');
    expect(slow.workers[0]!.terminated).toBe(true);
    expect(slow.session.getState().cells[0]!.result).toEqual({
        kind: 'stopped',
        reason: 'timeout',
    });
    expect(slow.session.getState().running).toBe(false);
});

it('disposes the worker on unmount and bounds the transcript', async () => {
    const { session, workers } = sessionWith(false);
    const pending = session.submit('1');
    session.dispose();
    expect(await pending).toBe('rejected');
    expect(workers[0]!.terminated).toBe(true);

    const small = new ReplSession({
        createPreparer: inProcessChecker().createPreparer,
        createWorker: () => new FakeWorker(true),
        maxEntries: 2,
    });
    for (const text of ['1', '2', '3']) await small.submit(text);
    expect(small.getState().cells.map((e) => e.text)).toEqual(['2', '3']);
    expect(small.getState().omitted).toBe(1);
});

// --- Phase 2: the document driver on the shared worker ----------------------------------------

const demoDocument = (body: string) => `app { pf: platform "./platforms/demo-io" }
import pf.Console
import pf.File

fn main() {
${body}
}
`;

it('streams stdout from the document and finishes with an idle console', async () => {
    const { driver } = await driverFor();
    driver.startDocument(demoDocument('    Console.print("hello")'));
    expect(driver.getState().status).toBe('running');
    await until(() => driver.getState().status === 'idle', 'the run to finish');
    expect(driver.getState().output).toBe('hello\n');
    expect(driver.getState().platformState).toMatchObject({ exitStatus: 0 });
    driver.dispose();
});

it('applies clear-screen output and keeps the visible screen', async () => {
    const { driver } = await driverFor();
    driver.startDocument(
        demoDocument(
            '    Console.write("old")\n    Console.write("\\e[H\\e[2J")\n    Console.print("new")',
        ),
    );
    await until(() => driver.getState().status === 'idle', 'the run to finish');
    expect(driver.getState().output).toBe('new\n');
    driver.dispose();
});

it('persists completed writes across runs and clears them on Reset', async () => {
    const { driver } = await driverFor();
    driver.startDocument(
        demoDocument('    File.writeBytes("note.txt", [:104, 105:])\n    Console.print("written")'),
    );
    await until(() => driver.getState().status === 'idle', 'the write to finish');
    expect(driver.getState().output).toBe('written\n');
    expect(
        new TextDecoder().decode(
            demoIoFiles(driver.getPlatformState(demoIoPlatformId)).get('note.txt'),
        ),
    ).toBe('hi');

    driver.startDocument(
        demoDocument(
            '    let mut bytes = dup(File.readBytes("note.txt"))\n    Console.print("${Vector.size(~bytes)}")',
        ),
    );
    await until(() => driver.getState().status === 'idle', 'the read to finish');
    expect(driver.getState().output).toBe('2\n');
    driver.reset();
    expect(demoIoFiles(driver.getState().platformState).size).toBe(0);
    expect(driver.getState().output).toBe('');
    expect(driver.getState().platformState).not.toHaveProperty('exitStatus');
    driver.dispose();
});

it('answers getInput and echoes the submitted line', async () => {
    const { driver } = await driverFor();
    driver.startDocument(
        demoDocument(
            '    let name = Console.getInput("name? ")\n    Console.print("hello ${name}")',
        ),
    );
    await until(() => driver.getState().status === 'input', 'the input request');
    expect(driver.getState().output).toBe('name? ');
    driver.sendLine('ada');
    await until(() => driver.getState().status === 'idle', 'the run to finish');
    expect(driver.getState().output).toBe('name? ada\nhello ada\n');
    driver.dispose();
});

it('resumes waitKey with "" at the timeout', async () => {
    const { driver } = await driverFor();
    driver.startDocument(
        demoDocument('    let key = Console.waitKey(5)\n    Console.print("key:[${key}]")'),
    );
    await until(() => driver.getState().status === 'key', 'the key request');
    await until(() => driver.getState().status === 'idle', 'the timeout');
    expect(driver.getState().output).toBe('key:[]\n');
    driver.dispose();
});

it('buffers keys pressed before waitKey and delivers them on demand', async () => {
    const { driver } = await driverFor();
    driver.startDocument(
        demoDocument('    let key = Console.waitKey(5)\n    Console.print("key:[${key}]")'),
    );
    // A stale terminal callback cannot queue input in the next operation.
    const operation = driver.getState().operation!;
    driver.sendKey('z', operation - 1);
    // A key pressed while still computing is buffered, as a terminal would.
    driver.sendKey('x', operation);
    await until(() => driver.getState().status === 'idle', 'the run to finish');
    expect(driver.getState().output).toBe('key:[x]\n');
    driver.dispose();
});

it('stops a run suspended at input, releasing the console', async () => {
    const { driver, workers } = await driverFor();
    const settle = jest.fn();
    driver.startDocument(
        demoDocument('    let name = Console.getInput("name? ")\n    Console.print(name)'),
        settle,
    );
    await until(() => driver.getState().status === 'input', 'the input request');
    driver.stop();
    expect(driver.getState().status).toBe('idle');
    expect(workers[0]!.terminated()).toBe(true);
    // The console owns input again; sending a line does nothing.
    driver.sendLine('ignored');
    await tick();
    expect(settle).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledWith({
        kind: 'stopped',
        reason: 'stop',
        message: 'Stopped',
    });
    expect(driver.getState().output).toBe('name? ');
    driver.dispose();
});

it('clears a pending key timer on Stop', async () => {
    const replies: ReplWorkerRequest[] = [];
    const worker: ReplDriverWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(request) {
            replies.push(request);
            if (request.kind === 'document') {
                queueMicrotask(() =>
                    worker.onmessage?.({
                        data: {
                            kind: 'suspended',
                            operation: request.operation,
                            request: 1,
                            suspension: { kind: 'key', payload: { milliseconds: 30 } },
                        },
                    }),
                );
            }
        },
        terminate() {},
    };
    const driver = new ReplDriver({
        createPreparer: inProcessChecker().createPreparer,
        createWorker: () => worker,
    });
    driver.startDocument('fn main() { () }');
    await until(() => driver.getState().status === 'key', 'the key request');
    driver.stop();
    await new Promise((resolve) => setTimeout(resolve, 60));
    // The 30ms terminal timer was cleared: no reply resumed the stopped operation.
    expect(replies.filter((request) => request.kind === 'reply')).toEqual([]);
    driver.dispose();
});

it('keeps already-posted files on Stop even if platform selection is still queued', async () => {
    const { driver, workers } = await driverFor();
    driver.startDocument(demoDocument('    File.writeFile("note.txt", [:65:])'));
    const deliver = workers[0]!.worker.onmessage!;
    // The worker has posted its messages, but none have reached the client yet.
    driver.stop();
    await tick();
    expect(demoIoFiles(driver.getPlatformState(demoIoPlatformId)).get('note.txt')).toEqual(
        Uint8Array.of(65),
    );
    driver.startDocument(demoDocument('    File.writeFile("note.txt", [:66:])'));
    await until(() => driver.getState().status === 'idle');
    deliver({
        data: {
            kind: 'platform',
            operation: 1,
            event: { kind: 'file', path: 'note.txt', bytes: Uint8Array.of(65) },
        },
    });
    expect(demoIoFiles(driver.getPlatformState(demoIoPlatformId)).get('note.txt')).toEqual(
        Uint8Array.of(66),
    );
    driver.dispose();
});

it('ignores duplicate suspensions and late replies in the driver', async () => {
    const replies: ReplWorkerRequest[] = [];
    const worker: ReplDriverWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(request) {
            replies.push(request);
        },
        terminate() {},
    };
    const driver = new ReplDriver({
        createPreparer: inProcessChecker().createPreparer,
        createWorker: () => worker,
    });
    const settle = jest.fn();
    driver.startDocument('fn main() { () }', settle);
    const operation = 1;
    const suspension = {
        kind: 'suspended' as const,
        operation,
        request: 1,
        suspension: { kind: 'input' },
    };
    worker.onmessage?.({ data: suspension });
    // A duplicate suspension for the same request is ignored, not shown twice.
    worker.onmessage?.({ data: suspension });
    expect(driver.getState().status).toBe('input');
    driver.sendLine('first');
    expect(replies.filter((request) => request.kind === 'reply')).toHaveLength(1);
    // A stale suspension for the request already answered is ignored too.
    worker.onmessage?.({ data: suspension });
    expect(driver.getState().status).toBe('running');
    expect(replies.filter((request) => request.kind === 'reply')).toHaveLength(1);
    // A completion for a previous operation is ignored.
    worker.onmessage?.({
        data: {
            kind: 'document-complete',
            operation: 2,
            result: { kind: 'value', value: 'x' },
            typeErrors: '',
        },
    });
    expect(driver.getState().status).toBe('running');
    worker.onmessage?.({
        data: {
            kind: 'document-complete',
            operation,
            result: { kind: 'value', value: 'done' },
            typeErrors: '',
        },
    });
    expect(driver.getState().status).toBe('idle');
    expect(settle).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledWith({
        kind: 'document',
        result: { kind: 'value', value: 'done' },
        typeErrors: '',
    });
    driver.dispose();
});

it('pauses the compute watchdog while waiting for input, then re-arms it', async () => {
    let stopped = false;
    const worker: ReplDriverWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage() {},
        terminate() {
            stopped = true;
        },
    };
    // A 10ms compute limit: waiting for the user must not count against it.
    const driver = new ReplDriver({
        createPreparer: inProcessChecker().createPreparer,
        createWorker: () => worker,
        timeoutMs: 10,
    });
    const settle = jest.fn();
    driver.startDocument('fn main() { () }', settle);
    worker.onmessage?.({
        data: { kind: 'suspended', operation: 1, request: 1, suspension: { kind: 'input' } },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(driver.getState().status).toBe('input');
    driver.sendLine('ada');
    // Resumed, the watchdog runs again and ends a worker that never replies.
    await until(() => driver.getState().status === 'idle', 'the compute timeout');
    expect(settle).toHaveBeenCalledWith(
        expect.objectContaining({
            kind: 'stopped',
            reason: 'timeout',
            message: expect.stringContaining('ran past'),
        }),
    );
    expect(stopped).toBe(true);
    driver.dispose();
});

it('runs a prompt cell against a document in the worker', async () => {
    const { send, messages } = rawWorker(await workerBundle);
    const document = `app { pf: platform "./platforms/demo-io" }
import pf.Console

fn helper(n: Int) { n + 1 }

fn main() {
    Console.print("EDITOR")
}
`;
    send({
        kind: 'cell',
        engine: 'reference',
        operation: 21,
        accepted: [],
        cell: { id: '1', text: 'helper(41)' },
        document,
    });
    const value = messages.find((message) => message.kind === 'cell-complete');
    expect(value?.kind === 'cell-complete' && value.outcome).toMatchObject({
        kind: 'value',
        value: '42',
    });

    send({
        kind: 'cell',
        engine: 'reference',
        operation: 22,
        accepted: [],
        // The platform driver catches errors in the document; a prompt cell handles its own.
        cell: { id: '2', text: 'try { Console.print("PROMPT") } catch { IoError(_) -> () }' },
        document,
    });
    expect(
        messages.filter((message) => message.operation === 22).map((message) => message.kind),
    ).toEqual(['platform-selected', 'output', 'cell-complete']);
    const printed = messages.find(
        (message) => message.operation === 22 && message.kind === 'output',
    );
    expect(printed?.kind === 'output' && printed.text).toBe('PROMPT\n');
    // The document entry never ran.
    expect(
        messages.some((message) => message.kind === 'output' && message.text.includes('EDITOR')),
    ).toBe(false);
});

it('accepts exactly one reply for a pending input request in the worker', async () => {
    const { send, messages } = rawWorker(await workerBundle);
    const request: ReplDocumentRequest = {
        kind: 'document',
        engine: 'reference',
        operation: 11,
        source: demoDocument(
            '    let name = Console.getInput("name? ")\n    Console.print("hi ${name}")',
        ),
    };
    send(request);
    expect(messages.map((message) => message.kind)).toEqual([
        'platform-selected',
        'output',
        'suspended',
    ]);
    const suspended = messages[2]!;
    if (suspended.kind !== 'suspended') return;
    expect(suspended.operation).toBe(11);
    expect(suspended.suspension).toEqual({ kind: 'input', payload: { prompt: 'name? ' } });
    expect(suspended.request).toBe(1);

    // A wrong operation, a wrong request, and a duplicate answer change nothing.
    const before = messages.length;
    send({ kind: 'reply', operation: 12, request: suspended.request, value: 'no' });
    send({ kind: 'reply', operation: 11, request: suspended.request + 1, value: 'no' });
    expect(messages).toHaveLength(before);
    send({ kind: 'reply', operation: 11, request: suspended.request, value: 'ada' });
    send({ kind: 'reply', operation: 11, request: suspended.request, value: 'again' });
    expect(messages.slice(before).map((message) => message.kind)).toEqual([
        'output',
        'platform',
        'document-complete',
    ]);
    const output = messages
        .slice(before)
        .flatMap((message) => (message.kind === 'output' ? [message.text] : []))
        .join('');
    expect(output).toBe('hi ada\n');
});

/** Wait for a worker message, allowing the async direct Wasm loader to resolve. */
async function waitForMessage(
    messages: readonly ReplWorkerMessage[],
    predicate: (message: ReplWorkerMessage) => boolean,
    what: string,
    timeoutMs = 60_000,
) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        if (messages.some(predicate)) return;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await Bun.sleep(2);
    }
}

const gameFrame = (quit = false) => ({
    keysDown: [],
    keysPressed: [],
    keysReleased: [],
    mouseX: 0,
    mouseY: 0,
    mouseDown: [],
    mousePressed: [],
    mouseReleased: [],
    touchesDown: [],
    touchesPressed: [],
    touchesReleased: [],
    wheel: 0,
    quit,
});

type TouchPoint = { id: number; x: number; y: number };

/** Apply one scenario frame's actions with the browser host's pointer and key semantics. */
function scenarioFrameInput(
    actions: FrameActions,
    activeTouches: Map<number, TouchPoint>,
    activeKeys: Set<string>,
) {
    const pressed: TouchPoint[] = [];
    const released: TouchPoint[] = [];
    const keysPressed: string[] = [];
    const keysReleased: string[] = [];
    for (const action of actions) {
        if (action.kind === 'down') {
            const touch = { id: action.id, x: action.x, y: action.y };
            activeTouches.set(action.id, touch);
            pressed.push({ ...touch });
        } else if (action.kind === 'move') {
            const touch = activeTouches.get(action.id);
            if (!touch) throw new Error(`touch move for inactive id ${action.id}`);
            touch.x = action.x;
            touch.y = action.y;
        } else if (action.kind === 'up' || action.kind === 'cancel') {
            const touch = activeTouches.get(action.id);
            if (!touch) throw new Error(`touch release for inactive id ${action.id}`);
            released.push({ ...touch });
            activeTouches.delete(action.id);
        } else if (action.kind === 'keydown') {
            activeKeys.add(action.key);
            keysPressed.push(action.key);
        } else {
            activeKeys.delete(action.key);
            keysReleased.push(action.key);
        }
    }
    return {
        ...gameFrame(),
        keysDown: [...activeKeys],
        keysPressed,
        keysReleased,
        touchesDown: [...activeTouches.values()].map((touch) => ({ ...touch })),
        touchesPressed: pressed,
        touchesReleased: released,
    };
}

type GameColor = { r: number; g: number; b: number; a: number };
type GameCommand = unknown[];
const commandColor = (command: GameCommand) => command[6] as GameColor | undefined;
const isColor = (color: GameColor | undefined, r: number, g: number, b: number) =>
    color?.r === r && color?.g === g && color?.b === b;
const hasThrustLine = (commands: GameCommand[]) =>
    commands.some(
        (command) =>
            command[0] === 'line' &&
            command[5] === 3 &&
            isColor(commandColor(command), 255, 150, 40),
    );
const bulletCount = (commands: GameCommand[]) =>
    commands.filter(
        (command) =>
            command[0] === 'rect' &&
            command[3] === 3 &&
            command[4] === 3 &&
            isColor(commandColor(command), 255, 255, 0),
    ).length;
const commandTexts = (commands: GameCommand[]) =>
    commands.filter((command) => command[0] === 'text').map((command) => String(command[4]));

/** Ship heading from the three white ship lines, or null while the ship blinks off. */
function shipHeading(commands: GameCommand[]): number | null {
    const lines = commands.filter(
        (command) =>
            command[0] === 'line' &&
            command[5] === 2 &&
            isColor(commandColor(command), 255, 255, 255),
    );
    if (lines.length < 3) return null;
    const nose = lines[0]!;
    const base = lines[2]!;
    const noseX = nose[1] as number;
    const noseY = nose[2] as number;
    const baseX = ((base[1] as number) + (base[3] as number)) / 2;
    const baseY = ((base[2] as number) + (base[4] as number)) / 2;
    return Math.atan2(noseY - baseY, noseX - baseX);
}
function headingsIn(frames: GameCommand[][], range: { start: number; end: number }) {
    const headings: number[] = [];
    for (let frame = range.start; frame <= range.end; frame++) {
        const heading = shipHeading(frames[frame]!);
        if (heading !== null) headings.push(heading);
    }
    return headings;
}
function expectStopped(headings: number[]) {
    expect(headings.length).toBeGreaterThanOrEqual(1);
    for (const heading of headings) expect(heading).toBeCloseTo(headings[0]!, 5);
}

it.each(['reference', 'ts', 'wasm'] as const)(
    'runs the 2D game contract to completion on %s and publishes the final frame',
    async (engine) => {
        const file = 'examples/platforms/game-2d/apps/empty.lm';
        const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
            .replace(
                'state.ticks = state.ticks + 1',
                'if Input.held(_input, "d") { state.ticks = state.ticks + 1 }',
            )
            .replace(
                'Draw.clear(Draw.rgb(0, 0, 0))',
                'Draw.clear(if dup(~state.ticks) == 3 { Draw.red() } else { Draw.black() })',
            );
        const { send, messages } = rawWorker(await workerBundle);
        send({ kind: 'document', operation: 1, engine, source, path: playgroundSourcePath(file) });

        for (let request = 1; request <= 4; request++) {
            await waitForMessage(
                messages,
                (message) =>
                    message.kind === 'suspended' &&
                    message.operation === 1 &&
                    message.request === request,
                `frame ${request} on ${engine}`,
            );
            expect(messages.at(-1)).toMatchObject({
                kind: 'suspended',
                suspension: { kind: 'frame' },
                request,
            });
            send({
                kind: 'reply',
                operation: 1,
                request,
                value: {
                    ...gameFrame(),
                    keysDown: request === 1 ? [] : ['d'],
                },
            });
        }
        await waitForMessage(
            messages,
            (message) => message.kind === 'document-complete' && message.operation === 1,
            `completion on ${engine}`,
        );

        expect(
            messages.flatMap((message) => (message.kind === 'platform' ? [message.event] : [])),
        ).toEqual([
            {
                kind: 'configure',
                config: {
                    width: 640,
                    height: 480,
                    title: 'empty',
                    fps: 60,
                    touch: { tag: 'Off' },
                },
            },
            ...Array.from({ length: 4 }, () => ({
                kind: 'frame',
                commands: [['clear', { r: 0, g: 0, b: 0, a: 255 }]],
            })),
            { kind: 'frame', commands: [['clear', { r: 255, g: 0, b: 0, a: 255 }]] },
            { kind: 'exit', status: 0 },
        ]);
        expect(messages.at(-1)).toMatchObject({ kind: 'document-complete' });
    },
    60_000,
);

const touchTraceSource = `app { pf: platform "../platform" }

type State = {
    downCount: Int,
    downX: Float,
    downY: Float,
    downId: Float,
    pressedCount: Int,
    pressedX: Float,
    pressedY: Float,
    pressedId: Float,
    releasedCount: Int,
    releasedX: Float,
    releasedY: Float,
    releasedId: Float,
    lookup: Float,
    ticks: Int,
}

width :: U32
const width = 320
height :: U32
const height = 240
title :: String
const title = "touch-trace"
fps :: U32
const fps = 60
touch :: Input.TouchMode
const touch = Input.TouchMode.Native

fn totals(touches: List(Input.Touch)): (Int, Float, Float, Float) {
    match touches {
        [] -> (0, 0.0, 0.0, 0.0)
        [touch, ...rest] -> {
            let tx = touch.x
            let ty = touch.y
            let tid = Float.fromInt(touch.id)
            let (count, x, y, id) = totals(rest)
            (count + 1, x + tx, y + ty, id + tid)
        }
    }
}

fn optionId(found: Option(Input.Touch)): Float {
    match found {
        Option.Some(touch) -> Float.fromInt(touch.id)
        Option.None -> 0.0
    }
}

fn init(): State {
    State.{
        downCount: 0,
        downX: 0.0,
        downY: 0.0,
        downId: 0.0,
        pressedCount: 0,
        pressedX: 0.0,
        pressedY: 0.0,
        pressedId: 0.0,
        releasedCount: 0,
        releasedX: 0.0,
        releasedY: 0.0,
        releasedId: 0.0,
        lookup: 0.0,
        ticks: 0,
    }
}

fn step(mut ~state: mut ~State, input: Input) {
    let (downCount, downX, downY, downId) = totals(input.touchesDown)
    let (pressedCount, pressedX, pressedY, pressedId) = totals(input.touchesPressed)
    let (releasedCount, releasedX, releasedY, releasedId) = totals(input.touchesReleased)
    let lookDown = optionId(Input.touchDown(input, 2))
    let lookPressed = optionId(Input.touchPressed(input, 2))
    let lookReleased = optionId(Input.touchReleased(input, 2))
    let lookTap = optionId(Input.touchReleased(input, 3))
    state.downCount = downCount
    state.downX = downX
    state.downY = downY
    state.downId = downId
    state.pressedCount = pressedCount
    state.pressedX = pressedX
    state.pressedY = pressedY
    state.pressedId = pressedId
    state.releasedCount = releasedCount
    state.releasedX = releasedX
    state.releasedY = releasedY
    state.releasedId = releasedId
    state.lookup = lookDown + lookPressed * 10.0 + lookReleased * 100.0 + lookTap * 1000.0
    state.ticks = state.ticks + 1
    ()
}

fn draw(~state: ~State) {
    Draw.clear(Draw.black())
    Draw.rect(Float.fromInt(state.downCount), state.downX, state.downY, state.downId, true, Draw.white())
    Draw.rect(Float.fromInt(state.pressedCount), state.pressedX, state.pressedY, state.pressedId, true, Draw.white())
    Draw.rect(Float.fromInt(state.releasedCount), state.releasedX, state.releasedY, state.releasedId, true, Draw.white())
    Draw.line(state.lookup, 0.0, 0.0, 1.0, 1.0, Draw.white())
}

fn done(~state: ~State): Bool { state.ticks >= 4 }
`;

it.each(['reference', 'ts', 'wasm'] as const)(
    'carries touch records through Input on %s',
    async (engine) => {
        const file = 'examples/platforms/game-2d/apps/empty.lm';
        const { send, messages } = rawWorker(await workerBundle);
        send({
            kind: 'document',
            operation: 1,
            engine,
            source: touchTraceSource,
            path: playgroundSourcePath(file),
        });
        const inputs = [
            {
                touchesDown: [
                    { id: 1, x: 10, y: 20 },
                    { id: 2, x: 30, y: 40 },
                ],
                touchesPressed: [
                    { id: 1, x: 10, y: 20 },
                    { id: 2, x: 30, y: 40 },
                ],
                touchesReleased: [],
            },
            {
                touchesDown: [{ id: 1, x: 15, y: 25 }],
                touchesPressed: [],
                touchesReleased: [{ id: 2, x: 30, y: 40 }],
            },
            {
                touchesDown: [],
                touchesPressed: [{ id: 3, x: 50, y: 60 }],
                touchesReleased: [{ id: 3, x: 50, y: 60 }],
            },
            { touchesDown: [], touchesPressed: [], touchesReleased: [] },
        ];
        for (let request = 1; request <= inputs.length; request++) {
            await waitForMessage(
                messages,
                (message) =>
                    message.kind === 'suspended' &&
                    message.operation === 1 &&
                    message.request === request,
                `touch frame ${request} on ${engine}`,
            );
            expect(messages.at(-1)).toMatchObject({
                kind: 'suspended',
                suspension: { kind: 'frame' },
                request,
            });
            send({
                kind: 'reply',
                operation: 1,
                request,
                value: { ...gameFrame(), ...inputs[request - 1]! },
            });
        }
        await waitForMessage(
            messages,
            (message) => message.kind === 'document-complete' && message.operation === 1,
            `touch completion on ${engine}`,
        );
        const events = messages.flatMap((message) =>
            message.kind === 'platform' ? [message.event] : [],
        );
        const frames = events.flatMap((event) =>
            (event as { kind?: string }).kind === 'frame'
                ? [(event as { commands: unknown[] }).commands]
                : [],
        );
        const black = { r: 0, g: 0, b: 0, a: 255 };
        const white = { r: 255, g: 255, b: 255, a: 255 };
        const frame = (down: number[], pressed: number[], released: number[], lookup: number) => [
            ['clear', black],
            ['rect', ...down, true, white],
            ['rect', ...pressed, true, white],
            ['rect', ...released, true, white],
            ['line', lookup, 0, 0, 1, 1, white],
        ];
        const zero = [0, 0, 0, 0];
        expect(frames).toEqual([
            frame(zero, zero, zero, 0),
            frame([2, 40, 60, 3], [2, 40, 60, 3], zero, 22),
            frame([1, 15, 25, 1], zero, [1, 30, 40, 2], 200),
            frame(zero, [1, 50, 60, 3], [1, 50, 60, 3], 3000),
            frame(zero, zero, zero, 0),
        ]);
        expect(events.at(-1)).toEqual({ kind: 'exit', status: 0 });
        expect(messages.at(-1)).toMatchObject({
            kind: 'document-complete',
            result: { kind: 'platform' },
        });
    },
    60_000,
);

it.each(['reference', 'ts', 'wasm'] as const)(
    'pong quits with status 0 and publishes the quit frame on %s',
    async (engine) => {
        const file = 'examples/platforms/game-2d/apps/pong.lm';
        const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        const { send, messages } = rawWorker(await workerBundle);
        send({ kind: 'document', operation: 1, engine, source, path: playgroundSourcePath(file) });
        await waitForMessage(
            messages,
            (message) =>
                message.kind === 'suspended' && message.operation === 1 && message.request === 1,
            `first frame on ${engine}`,
        );
        send({
            kind: 'reply',
            operation: 1,
            request: 1,
            value: { ...gameFrame(), quit: true },
        });
        await waitForMessage(
            messages,
            (message) => message.kind === 'document-complete' && message.operation === 1,
            `completion on ${engine}`,
        );
        const events = messages.flatMap((message) =>
            message.kind === 'platform' ? [message.event] : [],
        );
        expect(events[0]).toEqual({
            kind: 'configure',
            config: {
                width: 800,
                height: 600,
                title: 'Pong',
                fps: 120,
                touch: { tag: 'Keys', items: [['ArrowUp', 'ArrowDown']] },
            },
        });
        // The initial frame is presented before the suspension; finishDocument publishes the frame
        // the quit input produced.
        expect(
            events.filter((event) => (event as { kind?: string }).kind === 'frame'),
        ).toHaveLength(2);
        expect(events.at(-1)).toEqual({ kind: 'exit', status: 0 });
        expect(messages.at(-1)).toMatchObject({
            kind: 'document-complete',
            result: { kind: 'platform' },
        });
    },
    60_000,
);

it('runs several hundred asteroids frames on wasm without exhausting the arena', async () => {
    const file = 'examples/platforms/game-2d/apps/asteroids.lm';
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const { send, messages } = rawWorker(await workerBundle);
    const frames = 300;
    send({
        kind: 'document',
        operation: 1,
        engine: 'wasm',
        source,
        path: playgroundSourcePath(file),
    });
    for (let request = 1; request <= frames; request++) {
        await waitForMessage(
            messages,
            (message) =>
                message.kind === 'suspended' &&
                message.operation === 1 &&
                message.request === request,
            `asteroids frame ${request}`,
            120_000,
        );
        send({
            kind: 'reply',
            operation: 1,
            request,
            value: gameFrame(request === frames),
        });
    }
    await waitForMessage(
        messages,
        (message) => message.kind === 'document-complete' && message.operation === 1,
        'asteroids completion',
        120_000,
    );
    const events = messages.flatMap((message) =>
        message.kind === 'platform' ? [message.event] : [],
    );
    expect(
        events.filter((event) => (event as { kind?: string }).kind === 'frame').length,
    ).toBeGreaterThanOrEqual(frames);
    expect(events.at(-1)).toEqual({ kind: 'exit', status: 0 });
    expect(messages.at(-1)).toMatchObject({
        kind: 'document-complete',
        result: { kind: 'platform' },
    });
    expect(
        messages.some(
            (message) => message.kind === 'document-complete' && message.result.kind === 'error',
        ),
    ).toBe(false);
}, 180_000);

it.each(['reference', 'ts', 'wasm'] as const)(
    'plays asteroids touch controls through game over, gestures, slides and cancel on %s',
    async (engine) => {
        const file = 'examples/platforms/game-2d/apps/asteroids.lm';
        const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
        const dt = 0.05;
        const scenario = asteroidsTouchScenario(dt);
        const realNow = performance.now;
        let fakeNow = 0;
        performance.now = () => fakeNow;
        let messages: ReplWorkerMessage[] = [];
        try {
            const { send, messages: received } = rawWorker(await workerBundle);
            messages = received;
            send({
                kind: 'document',
                operation: 1,
                engine,
                source,
                path: playgroundSourcePath(file),
            });
            const activeTouches = new Map<number, TouchPoint>();
            const activeKeys = new Set<string>();
            for (let i = 0; i < scenario.frames.length; i++) {
                const request = i + 1;
                await waitForMessage(
                    messages,
                    (message) =>
                        message.kind === 'suspended' &&
                        message.operation === 1 &&
                        message.request === request,
                    `asteroids touch frame ${request} on ${engine}`,
                    120_000,
                );
                fakeNow += dt * 1000;
                send({
                    kind: 'reply',
                    operation: 1,
                    request,
                    value: scenarioFrameInput(scenario.frames[i]!, activeTouches, activeKeys),
                });
            }
            const quitRequest = scenario.frames.length + 1;
            await waitForMessage(
                messages,
                (message) =>
                    message.kind === 'suspended' &&
                    message.operation === 1 &&
                    message.request === quitRequest,
                `asteroids touch quit frame on ${engine}`,
                120_000,
            );
            fakeNow += dt * 1000;
            send({
                kind: 'reply',
                operation: 1,
                request: quitRequest,
                value: { ...gameFrame(), quit: true },
            });
            await waitForMessage(
                messages,
                (message) => message.kind === 'document-complete' && message.operation === 1,
                `asteroids touch completion on ${engine}`,
                120_000,
            );
        } finally {
            performance.now = realNow;
        }

        const platformEvents = messages.flatMap((message) =>
            message.kind === 'platform' ? [message.event] : [],
        );
        expect(platformEvents[0]).toEqual({
            kind: 'configure',
            config: {
                width: 1200,
                height: 800,
                title: 'Asteroids',
                fps: 60,
                touch: { tag: 'Native' },
            },
        });
        const frames = platformEvents.flatMap((event) =>
            (event as { kind?: string }).kind === 'frame'
                ? [(event as { commands: GameCommand[] }).commands]
                : [],
        );
        expect(eventsExit(platformEvents)).toEqual({ kind: 'exit', status: 0 });

        const m = scenario.marks;
        expect(commandTexts(frames[0]!)).toContain('LIVES 3  WAVE 1  BOIDS 0  [2] STRESS');

        const overCommands = frames[m.restartTap - 1]!;
        const overTexts = commandTexts(overCommands);
        expect(overTexts).toContain('GAME OVER - TAP TO RESTART');
        expect(overTexts.join('\n')).not.toContain('PRESS ENTER');
        expect(overTexts.some((text) => text.includes('[2] STRESS'))).toBe(false);

        const restartCommands = frames[m.restartTap]!;
        const restartTexts = commandTexts(restartCommands);
        expect(restartTexts).toContain('SCORE 0');
        expect(restartTexts).toContain('LIVES 3  WAVE 1  BOIDS 0');
        expect(restartTexts.join('\n')).not.toContain('GAME OVER');
        expect(restartTexts.join('\n')).not.toContain('[2] STRESS');

        // Steering drags up (left/counter-clockwise, negative) and down (right/positive), then stop.
        const baseline = headingsIn(frames, m.steerBaseline);
        expect(baseline.length).toBeGreaterThan(0);
        const base = baseline.at(-1)!;
        const up = headingsIn(frames, m.steerUp);
        expect(up.length).toBeGreaterThan(0);
        const upEnd = up.at(-1)!;
        expect(upEnd).toBeLessThan(base - 0.15);
        const upStop = headingsIn(frames, m.steerUpRelease);
        expectStopped(upStop);
        const down = headingsIn(frames, m.steerDown);
        expect(down.length).toBeGreaterThan(0);
        const downEnd = down.at(-1)!;
        expect(downEnd).toBeGreaterThan(upStop.at(-1)! + 0.15);
        const downStop = headingsIn(frames, m.steerDownRelease);
        expectStopped(downStop);

        // Steering, thrust and fire held together with two contacts.
        let holdCommands: GameCommand[] | undefined;
        for (let frame = m.holdAll.start; frame <= m.holdAll.end; frame++) {
            const commands = frames[frame]!;
            if (
                shipHeading(commands) !== null &&
                hasThrustLine(commands) &&
                bulletCount(commands) > 0
            ) {
                holdCommands = commands;
                break;
            }
        }
        expect(holdCommands).toBeDefined();
        expect(shipHeading(holdCommands!)!).toBeGreaterThan(-Math.PI / 2 + 0.1);
        expect(hasThrustLine(holdCommands!)).toBe(true);
        expect(bulletCount(holdCommands!)).toBeGreaterThanOrEqual(1);

        // Cancelling every contact clears all three actions.
        const cancelCommands = frames[m.cancelAll]!;
        let previousBullets = bulletCount(cancelCommands);
        for (let frame = m.afterCancel.start; frame <= m.afterCancel.end; frame++) {
            const commands = frames[frame]!;
            const bullets = bulletCount(commands);
            expect(bullets).toBeLessThanOrEqual(previousBullets);
            previousBullets = bullets;
            if (shipHeading(commands) !== null) expect(hasThrustLine(commands)).toBe(false);
        }
        expectStopped(headingsIn(frames, m.afterCancel));

        // A steering finger thrusts only in the second quarter, and never fires from the right.
        const slideBefore = headingsIn(frames, m.slideBefore);
        expect(slideBefore.length).toBeGreaterThan(0);
        for (const range of [m.slideOutside, m.slideRight]) {
            const headings = headingsIn(frames, range);
            expect(headings.at(-1)!).toBeGreaterThan(slideBefore.at(-1)! + 0.15);
            for (let frame = range.start; frame <= range.end; frame++) {
                const commands = frames[frame]!;
                expect(bulletCount(commands)).toBe(0);
                expect(hasThrustLine(commands)).toBe(false);
            }
        }

        // A fire tap pressed and released between frames still fires once.
        const tapCommands = frames[m.fireTap]!;
        expect(bulletCount(tapCommands)).toBe(1);
        for (let frame = m.afterFireTap.start; frame <= m.afterFireTap.end; frame++) {
            const commands = frames[frame]!;
            expect(bulletCount(commands)).toBeLessThanOrEqual(1);
        }
    },
    120_000,
);

function eventsExit(events: readonly unknown[]) {
    return events.find((event) => (event as { kind?: string }).kind === 'exit') as
        | { kind: 'exit'; status: number }
        | undefined;
}

it('runs classic and scripted stress to the advertised maximum on wasm in the browser worker', async () => {
    const file = 'examples/platforms/game-2d/apps/asteroids.lm';
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const { send, messages } = rawWorker(await workerBundle);
    send({
        kind: 'document',
        operation: 1,
        engine: 'wasm',
        source,
        path: playgroundSourcePath(file),
    });
    const frameText = (items: readonly ReplWorkerMessage[]): string =>
        items
            .flatMap((message) =>
                message.kind === 'platform' && (message.event as { kind?: string }).kind === 'frame'
                    ? ((message.event as { commands: unknown[] }).commands ?? [])
                    : [],
            )
            .flatMap((command) =>
                Array.isArray(command) && command[0] === 'text' ? [String(command[4])] : [],
            )
            .join(' | ');
    await waitForMessage(
        messages,
        (message) =>
            message.kind === 'suspended' && message.operation === 1 && message.request === 1,
        'classic frame 0 on wasm',
        120_000,
    );
    // The classic draw output is unchanged from the app's expectations.
    expect(frameText(messages)).toContain('SCORE 0');
    expect(frameText(messages)).toContain('LIVES 3  WAVE 1  BOIDS 0  [2] STRESS');

    const steps: { keysPressed?: string[]; quit?: boolean; asteroidCount?: number }[] = [
        { keysPressed: ['2'], asteroidCount: 2000 },
        { keysPressed: ['='], asteroidCount: 4000 },
        { keysPressed: ['='], asteroidCount: 8000 },
        { keysPressed: ['='], asteroidCount: 16000 },
        // At the advertised maximum, "=" does not exceed 16,000 or trap the arena.
        { keysPressed: ['='], asteroidCount: 16000 },
        { quit: true },
    ];
    for (let index = 0; index < steps.length; index++) {
        const step = steps[index]!;
        const request = index + 1;
        messages.length = 0;
        send({
            kind: 'reply',
            operation: 1,
            request,
            value: { ...gameFrame(step.quit ?? false), keysPressed: step.keysPressed ?? [] },
        });
        const last = index === steps.length - 1;
        await waitForMessage(
            messages,
            (message) =>
                last
                    ? message.kind === 'document-complete' && message.operation === 1
                    : message.kind === 'suspended' &&
                      message.operation === 1 &&
                      message.request === request + 1,
            `stress frame ${request} on wasm`,
            120_000,
        );
        if (step.asteroidCount !== undefined)
            expect(frameText(messages)).toContain(`STRESS  ${step.asteroidCount} ASTEROIDS`);
    }
    const events = messages.flatMap((message) =>
        message.kind === 'platform' ? [message.event] : [],
    );
    expect(events.at(-1)).toEqual({ kind: 'exit', status: 0 });
    expect(messages.at(-1)).toMatchObject({
        kind: 'document-complete',
        result: { kind: 'platform' },
    });
}, 240_000);

it('rejects a function-valued State on direct Wasm while reference and ts still run it', async () => {
    const file = 'examples/platforms/game-2d/apps/empty.lm';
    const original = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const source = original
        .replace('type State = {ticks: Int}', 'type State = {ticks: Int, bump: (Int) ={![]}> Int}')
        .replace(
            'fn init(): State { State.{ticks: 0} }',
            'fn init(): State { State.{ticks: 0, bump: fn (n) { n + 1 }} }',
        );
    expect(source).not.toBe(original);

    for (const engine of ['reference', 'ts'] as const) {
        const { send, messages } = rawWorker(await workerBundle);
        send({ kind: 'document', operation: 1, engine, source, path: playgroundSourcePath(file) });
        await waitForMessage(
            messages,
            (message) =>
                message.kind === 'suspended' && message.operation === 1 && message.request === 1,
            `first frame on ${engine}`,
        );
        send({ kind: 'reply', operation: 1, request: 1, value: gameFrame(true) });
        await waitForMessage(
            messages,
            (message) => message.kind === 'document-complete' && message.operation === 1,
            `completion on ${engine}`,
        );
        expect(messages.at(-1)).toMatchObject({
            kind: 'document-complete',
            result: { kind: 'platform' },
        });
        expect(
            messages.flatMap((message) => (message.kind === 'platform' ? [message.event] : [])),
        ).toContainEqual({ kind: 'exit', status: 0 });
    }

    const { send, messages } = rawWorker(await workerBundle);
    send({
        kind: 'document',
        operation: 1,
        engine: 'wasm',
        source,
        path: playgroundSourcePath(file),
    });
    await waitForMessage(
        messages,
        (message) => message.kind === 'document-complete' && message.operation === 1,
        'the direct Wasm boundary failure',
    );
    const completions = messages.filter((message) => message.kind === 'document-complete');
    expect(completions).toHaveLength(1);
    const complete = completions[0]!;
    expect(complete).toMatchObject({ kind: 'document-complete', result: { kind: 'error' } });
    if (complete.kind !== 'document-complete' || complete.result.kind !== 'error') return;
    expect(complete.result.message).toContain('boundary/function-field');
    expect(complete.result.message).toContain('function values cannot cross the foreign boundary');
    expect(complete.result.message).toContain('bump');

    // The terminal error releases the worker's slot for the next operation.
    send({
        kind: 'cell',
        engine: 'reference',
        operation: 2,
        accepted: [],
        cell: { id: '1', text: '1 + 1' },
    });
    const cell = messages.find(
        (message) => message.kind === 'cell-complete' && message.operation === 2,
    );
    expect(cell?.kind === 'cell-complete' && cell.outcome).toMatchObject({
        kind: 'value',
        value: '2',
    });
}, 60_000);

// The manual browser check: snake repaints while waiting for keys, and Stop releases the console.
it('runs snake through key waits and stops it while suspended', async () => {
    const snake = readFileSync(new URL('../examples/programs/snake.lm', import.meta.url), 'utf8');
    const { driver, workers } = await driverFor();
    driver.startDocument(
        snake,
        undefined,
        'reference',
        undefined,
        playgroundSourcePath('examples/programs/snake.lm'),
    );
    await until(() => driver.getState().status === 'key', 'snake to wait for a key');
    // The board and score are visible while the key request is pending.
    expect(driver.getState().output).toContain('score: 0');
    expect(driver.getState().output).toContain('(w/a/s/d to steer, q to quit)');
    driver.sendKey('q');
    await until(() => driver.getState().status === 'idle', 'snake to quit');
    expect(driver.getState().output).toContain('game over, score 0');

    // A later run stops while suspended at a key; the console is released.
    driver.startDocument(
        snake,
        undefined,
        'reference',
        undefined,
        playgroundSourcePath('examples/programs/snake.lm'),
    );
    await until(() => driver.getState().status === 'key', 'snake to wait for a key');
    driver.stop();
    expect(driver.getState().status).toBe('idle');
    expect(workers.at(-1)!.terminated()).toBe(true);
    driver.dispose();
});

// --- Phase 3: the unified session --------------------------------------------------------------

const sessionFor = async (timeoutMs = 5_000, debounceMs = 500) => {
    const bundle = await workerBundle;
    const workers: ReturnType<typeof simulatedWorker>[] = [];
    const checker = inProcessChecker();
    const session = new ReplSession({
        createPreparer: checker.createPreparer,
        createWorker: () => {
            const made = simulatedWorker(bundle);
            workers.push(made);
            return made.worker;
        },
        timeoutMs,
        debounceMs,
    });
    return { session, workers, checker };
};

/** A default-platform document with an explicit entry, so a Run really executes it once. */
const defaultDocument = `fn main() {
    Console.print("editor ran")
}
`;

it('Run activates a document and runs its entry once', async () => {
    const { session, workers, checker } = await sessionFor();
    const result = await session.runDocument(defaultDocument);
    expect(result).toEqual({ kind: 'activated', entry: true });
    expect(session.getState().activeSource).toBe(defaultDocument);
    // Scope is derived from the checked document, not from the transcript.
    expect(session.getState().scope.document.map((item) => item.name)).toContain('main');
    await until(() => session.getState().status === 'idle', 'the document run to finish');
    expect(session.getState().output).toBe('editor ran\n');
    // The checker prepared the reload (check-only) and one worker ran the entry exactly once.
    expect(checker.requests.map((request) => request.kind)).toEqual(['check']);
    expect(workers).toHaveLength(1);
    // The run worker was handed the checker's program, so it ran without checking it again.
    expect(workers[0]!.requests[0]).toMatchObject({
        kind: 'document',
        checked: { platform: true, summary: { entry: true } },
    });
    expect(
        workers
            .flatMap((worker) => worker.messages)
            .filter((message) => message.kind === 'output' && message.text.includes('editor ran')),
    ).toHaveLength(1);
    session.dispose();
});

it('replaces document errors on each attempt without replaying or trimming prompt history', async () => {
    const { session, workers } = await sessionFor(5_000, 0);
    await session.runDocument(defaultDocument, { engine: 'ts' });
    await until(() => session.getState().document.status === 'finished');
    expect(await session.submit('fn retained() { 21 }', 'ts')).toBe('accepted');
    const cells = session.getState().cells;

    const hosted = demoDocument('    Console.print("not run on Wasm")');
    const run = session.runDocument(hosted, { engine: 'wasm' });
    expect(session.getState().document).toEqual({
        result: null,
        typeErrors: '',
        status: 'preparing',
    });
    expect(await run).toEqual({ kind: 'activated', entry: true });
    await until(() => session.getState().document.status === 'failed');
    expect(session.getState().document.result).toMatchObject({ kind: 'error' });
    expect(session.getState().output).toBe('');
    expect(session.getState().platformState).not.toHaveProperty('exitStatus');
    const engineFailure = session.getState().document;

    session.setEditorSource('fn main() {', 'ts');
    await until(
        () =>
            session.getState().document.status === 'failed' &&
            session.getState().document !== engineFailure,
    );
    expect(session.getState().document.result).toEqual({
        kind: 'error',
        message: expect.stringContaining('expected `}`'),
    });
    expect(session.getState().activeSource).toBe(hosted);
    expect(session.getState().cells).toBe(cells);

    session.setEditorSource(defaultDocument, 'ts');
    await until(() => session.getState().document.status === 'finished');
    const finished = session.getState().document;
    expect(finished).toEqual({
        result: { kind: 'platform' },
        typeErrors: '',
        status: 'finished',
    });
    expect(session.getState().platformState).toMatchObject({ exitStatus: 0 });
    expect(session.getState().output).toBe('editor ran\n');
    expect(session.getState().cells).toBe(cells);
    expect(session.getState().omitted).toBe(0);
    expect(cellRequests(workers)).toHaveLength(1);
    expect(await session.submit('retained() * 2', 'ts')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({
        kind: 'value',
        value: '42',
        type: 'Int',
    });
    expect(session.getState().document).toBe(finished);
    session.dispose();
});

it('keeps deferred errors and document values separate and clears both at the next Run', async () => {
    const { session, workers } = sessionWith(false);
    // The checker prepares each Run (operations 1 and 3); the fake worker holds the document run.
    await session.runDocument(defaultDocument);
    const value = { kind: 'value', value: '"Runtime error"' } as const;
    workers[0]!.onmessage!({
        data: {
            kind: 'document-complete',
            operation: 2,
            result: value,
            typeErrors: 'deferred error',
        },
    });
    expect(session.getState().document).toEqual({
        result: value,
        typeErrors: 'deferred error',
        status: 'finished',
    });
    await session.runDocument(defaultDocument);
    expect(session.getState().document).toEqual({
        result: null,
        typeErrors: '',
        status: 'running',
    });
    workers[1]!.onmessage!({
        data: { kind: 'document-complete', operation: 4, result: { kind: 'unit' }, typeErrors: '' },
    });
    expect(session.getState().document).toEqual({
        result: { kind: 'unit' },
        typeErrors: '',
        status: 'finished',
    });
    expect(session.getState().cells).toEqual([]);
    session.dispose();
});

it('a declarations-only document changes scope without running anything', async () => {
    const { session, workers, checker } = await sessionFor();
    const result = await session.runDocument('fn helper(n: Int) { n + 1 }\n');
    expect(result).toEqual({ kind: 'activated', entry: false });
    // Only the check-only preparation ran; there was no entry for a document worker.
    expect(workers).toHaveLength(0);
    expect(checker.requests.map((request) => request.kind)).toEqual(['check']);
    expect(session.getState().status).toBe('idle');
    expect(session.getState().scope.document).toMatchObject([{ name: 'helper', kind: 'function' }]);
    expect(session.getState().cells).toEqual([]);
    expect(session.getState().document).toEqual({
        result: null,
        typeErrors: '',
        status: 'idle',
    });

    // The new scope is usable from the prompt.
    expect(await session.submit('helper(41)')).toBe('accepted');
    expect(session.getState().cells.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '42' },
    });
    session.dispose();
});

it('a failed strict check keeps the old document, ledger and scope usable', async () => {
    const { session } = await sessionFor();
    const good = 'fn helper(n: Int) { n + 1 }\n';
    expect(await session.runDocument(good)).toEqual({ kind: 'activated', entry: false });
    expect(await session.submit('fn twice(n: Int) { helper(n) * 2 }')).toBe('accepted');
    expect(session.ledger).toHaveLength(1);

    const bad = 'fn helper(n: Int) { n +\n';
    const rejected = await session.runDocument(bad);
    expect(rejected.kind).toBe('rejected');
    expect(session.getState().document).toMatchObject({
        status: 'failed',
        result: { kind: 'error' },
    });
    // The snapshot was not activated, and the previous scope and ledger still work.
    expect(session.getState().activeSource).toBe(good);
    expect(session.ledger).toHaveLength(1);
    expect(session.getState().scope.document.map((item) => item.name)).toEqual(['helper']);
    expect(session.getState().cells).toHaveLength(1);
    expect(await session.submit('twice(3)')).toBe('accepted');
    expect(session.getState().cells.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '8' },
    });
    session.dispose();
});

it('a Run drops only the prompt cells the new document breaks', async () => {
    const { session } = await sessionFor();
    const before = 'type Mouse = {name: String}\n';
    expect(await session.runDocument(before)).toEqual({ kind: 'activated', entry: false });
    expect(await session.submit('fn june() { Mouse.{name: "June"} }')).toBe('accepted');
    expect(await session.submit('fn mouseName(m: Mouse) { m.name }')).toBe('accepted');
    expect(session.ledger).toHaveLength(2);

    const after = 'type Mouse = {name: String, age: Int}\n';
    expect(await session.runDocument(after)).toEqual({ kind: 'proposed' });
    const proposal = session.getState().proposal!;
    expect(proposal.drops.map((drop) => drop.cell)).toEqual(['1']);
    expect(proposal.drops[0]!.names).toEqual(['june']);
    // Until Continue, the old document and both cells are still active.
    expect(session.getState().activeSource).toBe(before);
    expect(session.ledger).toHaveLength(2);

    expect(session.continueProposal()).toEqual({ kind: 'activated', entry: false });
    expect(session.getState().activeSource).toBe(after);
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['2']);
    expect(session.getState().scope.prompt.map((item) => item.name)).toEqual(['mouseName']);
    expect(session.getState().cells.map((cell) => cell.cell)).toEqual(['1', '2']);
    // The removed name is gone, while the compatible cell still works.
    expect(await session.submit('june()')).toBe('rejected');
    expect(await session.submit('mouseName(Mouse.{name: "Ada", age: 36})')).toBe('accepted');
    expect(session.getState().cells.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '"Ada"' },
    });
    session.dispose();
});

it('Reset clears the prompt ledger and history but keeps the document scope', async () => {
    const { session } = await sessionFor();
    const document = 'fn helper(n: Int) { n + 1 }\n';
    expect(await session.runDocument(document)).toEqual({ kind: 'activated', entry: false });
    expect(await session.submit('fn answer() { helper(41) }')).toBe('accepted');
    expect(session.ledger).toHaveLength(1);

    session.reset();
    expect(session.ledger).toEqual([]);
    expect(session.getState().cells).toEqual([]);
    expect(session.getState().scope.prompt).toEqual([]);
    // The active document is untouched, and its definitions remain usable.
    expect(session.getState().activeSource).toBe(document);
    expect(session.getState().scope.document.map((item) => item.name)).toEqual(['helper']);
    expect(await session.submit('helper(1)')).toBe('accepted');
    session.dispose();
});

it('shares one execution slot between document runs and prompt cells', async () => {
    const { session } = await sessionFor();
    const waiting = demoDocument('    let key = Console.waitKey(5000)\n    Console.print(key)');
    expect(await session.runDocument(waiting)).toEqual({ kind: 'activated', entry: true });
    await until(() => session.getState().status === 'key', 'the document to wait for a key');

    // A document run and a cell are both rejected while the slot is busy.
    expect(await session.runDocument(waiting)).toEqual({ kind: 'busy' });
    expect(await session.submit('1 + 2')).toBe('rejected');
    expect(session.getState().status).toBe('key');
    // Nothing was appended for the rejected submissions.
    expect(session.getState().cells).toHaveLength(0);

    session.stop();
    await until(() => session.getState().status === 'idle', 'the run to stop');
    expect(session.getState().document).toMatchObject({
        status: 'stopped',
        result: { kind: 'error', message: 'Stopped' },
    });
    expect(await session.submit('1 + 2')).toBe('accepted');
    session.dispose();
});

it.each(['reference', 'ts'] as const)('suspends a %s prompt cell at waitKey', async (engine) => {
    const { session } = await sessionFor();
    const document = `app { pf: platform "./platforms/demo-io" }
import pf.Console

fn main() {
    ()
}
`;
    expect(await session.runDocument(document, { engine })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await until(() => session.getState().status === 'idle', 'the document to finish');

    const pending = session.submit(
        'try { Console.waitKey(5000) } catch { IoError(_) -> "" }',
        engine,
    );
    await until(() => session.getState().status === 'key', 'the cell to wait for a key');
    // The key answers the suspension; keys never reach the prompt draft.
    session.sendKey('q');
    expect(await pending).toBe('accepted');
    await until(() => session.getState().status === 'idle', 'the cell to finish');
    expect(session.getState().cells.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '"q"' },
    });
    session.dispose();
});

it('runs snake from the prompt after a document Run', async () => {
    const snake = readFileSync(new URL('../examples/programs/snake.lm', import.meta.url), 'utf8');
    const { session } = await sessionFor();
    session.setDocumentPath(playgroundSourcePath('examples/programs/snake.lm'));
    expect(await session.runDocument(snake)).toEqual({ kind: 'activated', entry: true });
    await until(() => session.getState().status === 'key', 'the document to wait for a key');
    expect(session.getState().output).toContain('score: 0');
    session.sendKey('q');
    await until(() => session.getState().status === 'idle', 'the document to finish');

    // The document's definitions are in the prompt's scope, and the cell suspends at waitKey.
    const pending = session.submit('game()');
    await until(() => session.getState().status === 'key', 'the prompt game to wait for a key');
    // A steering key resumes the suspension and the game asks for the next one.
    session.sendKey('a');
    await until(() => session.getState().status === 'key', 'the prompt game to wait again');
    expect(session.getState().output).toContain('score: 0');
    session.sendKey('q');
    expect(await pending).toBe('accepted');
    await until(() => session.getState().status === 'idle', 'the prompt game to finish');
    expect(session.getState().cells.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '0', type: 'Int' },
    });
    session.dispose();
});

// --- Phase 4: transactional reload with Continue / Cancel --------------------------------------

/** The plan's reload fixture, with an observable document entry and a one-shot prompt print. */
const reloadBefore = `fn bigger(n: Int) { n + 2 }
type Mouse = {name: String}

fn main() {
    Console.print("RELOAD-ENTRY")
}
`;
const reloadAfter = `fn bigger(n: Int) { {value: n + 2, amount: 2} }
type Mouse = {name: String, age: Int}

fn main() {
    Console.print("RELOAD-ENTRY")
}
`;
const reloadCells = [
    'fn bigtwo(n: Int) { bigger(n + 5) }',
    'fn mouseName(m: Mouse) { m.name }',
    'fn veryBig(n: Int) { bigger(bigger(n)) }',
    'fn june() { Mouse.{name: "June"} }',
    'fn marker() { () }\ntry { Console.print("PROMPT-ONCE") } catch { IoError(_) -> () }',
];

/** Load the fixture document and submit each cell as its own accepted submission. */
async function loadReloadFixture(session: ReplSession) {
    expect(await session.runDocument(reloadBefore)).toEqual({ kind: 'activated', entry: true });
    await until(() => session.getState().status === 'idle', 'the initial document run');
    for (const text of reloadCells) expect(await session.submit(text)).toBe('accepted');
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['1', '2', '3', '4', '5']);
}

/** How many times output containing `text` was posted across every worker this session made. */
const outputCount = (workers: ReturnType<typeof simulatedWorker>[], text: string) =>
    workers
        .flatMap((worker) => worker.messages)
        .filter((message) => message.kind === 'output' && message.text.includes(text)).length;

it('prepares a proposal without running the candidate, then Continue applies it once', async () => {
    const { session, workers } = await sessionFor();
    await loadReloadFixture(session);
    expect(outputCount(workers, 'RELOAD-ENTRY')).toBe(1);
    expect(outputCount(workers, 'PROMPT-ONCE')).toBe(1);
    const beforeWorkers = workers.length;

    expect(await session.runDocument(reloadAfter)).toEqual({ kind: 'proposed' });
    const proposal = session.getState().proposal!;
    expect(proposal.drops.map((drop) => [drop.cell, drop.names])).toEqual([
        ['3', ['veryBig']],
        ['4', ['june']],
    ]);
    expect(proposal.survivors.map((fragment) => fragment.id)).toEqual(['1', '2', '5']);
    expect(new Set(proposal.declared.map((entry) => entry.name))).toEqual(
        new Set(['bigtwo', 'mouseName', 'marker']),
    );
    // Preparation ran no candidate code: the entry and no prompt expression re-ran.
    expect(outputCount(workers, 'RELOAD-ENTRY')).toBe(1);
    expect(outputCount(workers, 'PROMPT-ONCE')).toBe(1);
    expect(session.getState().activeSource).toBe(reloadBefore);
    expect(session.ledger).toHaveLength(5);
    // The preparation worker only ever reported a proposal.
    expect(
        workers
            .slice(beforeWorkers)
            .flatMap((worker) => worker.messages)
            .every((message) => message.kind === 'prepared'),
    ).toBe(true);

    expect(session.continueProposal()).toEqual({ kind: 'activated', entry: true });
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().activeSource).toBe(reloadAfter);
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['1', '2', '5']);
    expect(session.getState().scope.prompt.map((item) => item.name)).toEqual([
        'bigtwo',
        'mouseName',
        'marker',
    ]);
    // The declaration ledger changes, not the history of what the user already ran.
    expect(session.getState().cells.map((cell) => cell.text)).toEqual(reloadCells);

    await until(() => session.getState().status === 'idle', 'the reloaded document run');
    // The candidate entry ran exactly once, and no old prompt expression re-ran.
    expect(outputCount(workers, 'RELOAD-ENTRY')).toBe(2);
    expect(outputCount(workers, 'PROMPT-ONCE')).toBe(1);

    // Survivors were refreshed from the new check: bigtwo returns a record, mouseName fits.
    expect(await session.submit('bigtwo(1)')).toBe('accepted');
    expect(session.getState().cells.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', type: '{amount: Int, value: Int}' },
    });
    expect(await session.submit('mouseName(Mouse.{name: "Ada", age: 36})')).toBe('accepted');
    expect(session.getState().cells.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '"Ada"', type: 'String' },
    });
    session.dispose();
});

it('Cancel leaves the scope, transcript and draft untouched and never runs the candidate', async () => {
    const { session, workers } = await sessionFor();
    await loadReloadFixture(session);
    session.setDraft('// not submitted yet');
    const entries = session.getState().cells;
    const ledger = [...session.ledger];

    expect(await session.runDocument(reloadAfter)).toEqual({ kind: 'proposed' });
    expect(session.getState().proposal).toBeDefined();
    session.cancelProposal();
    await tick();

    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().draft).toBe('// not submitted yet');
    expect(session.getState().cells).toBe(entries);
    expect(session.ledger).toEqual(ledger);
    expect(session.getState().activeSource).toBe(reloadBefore);
    expect(outputCount(workers, 'RELOAD-ENTRY')).toBe(1);

    // The old document and its cells still work.
    expect(await session.submit('bigtwo(1)')).toBe('accepted');
    expect(session.getState().cells.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '8', type: 'Int' },
    });
    session.dispose();
});

it('rejects a proposal whose editor revision changed before confirmation', async () => {
    const { session, workers } = await sessionFor();
    await loadReloadFixture(session);

    expect(await session.runDocument(reloadAfter)).toEqual({ kind: 'proposed' });
    session.noteEditorChange();
    const rejected = session.continueProposal();
    expect(rejected.kind).toBe('rejected');
    if (rejected.kind === 'rejected') expect(rejected.message).toContain('editor changed');
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().activeSource).toBe(reloadBefore);
    expect(session.ledger).toHaveLength(5);
    expect(outputCount(workers, 'RELOAD-ENTRY')).toBe(1);
    session.dispose();
});

it('discards a preparation that a newer edit invalidated before its reply', async () => {
    const { session, workers } = await sessionFor();
    await loadReloadFixture(session);

    // The simulated worker queues its reply, so this edit lands while preparation is in flight.
    const pending = session.runDocument(reloadAfter);
    session.noteEditorChange();
    const result = await pending;
    expect(result.kind).toBe('rejected');
    if (result.kind === 'rejected') expect(result.message).toContain('editor changed');
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().activeSource).toBe(reloadBefore);
    expect(session.ledger).toHaveLength(5);
    expect(outputCount(workers, 'RELOAD-ENTRY')).toBe(1);
    session.dispose();
});

it('rejects confirmation after the ledger changed, so stale survivors never apply', async () => {
    const { session, workers } = await sessionFor();
    await loadReloadFixture(session);

    expect(await session.runDocument(reloadAfter)).toEqual({ kind: 'proposed' });
    // A new accepted cell changes the ledger underneath the proposal.
    expect(await session.submit('fn extra(n: Int) { bigger(n) }')).toBe('accepted');
    const rejected = session.continueProposal();
    expect(rejected.kind).toBe('rejected');
    if (rejected.kind === 'rejected') expect(rejected.message).toContain('session changed');
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().activeSource).toBe(reloadBefore);
    // The new cell is retained, and nothing was removed.
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(outputCount(workers, 'RELOAD-ENTRY')).toBe(1);
    session.dispose();
});

it('Stop and Reset invalidate a pending proposal and preparation', async () => {
    const { session, workers } = await sessionFor();
    await loadReloadFixture(session);

    // Stop while a proposal waits for confirmation dismisses it.
    expect(await session.runDocument(reloadAfter)).toEqual({ kind: 'proposed' });
    session.stop();
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().activeSource).toBe(reloadBefore);
    expect(session.ledger).toHaveLength(5);

    // Stop while preparation is in flight rejects it, leaving the old scope intact.
    const stopped = session.runDocument(reloadAfter);
    session.stop();
    expect((await stopped).kind).toBe('rejected');
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().activeSource).toBe(reloadBefore);
    expect(outputCount(workers, 'RELOAD-ENTRY')).toBe(1);

    // Reset while a proposal is pending clears the ledger, not the active document.
    expect(await session.runDocument(reloadAfter)).toEqual({ kind: 'proposed' });
    session.reset();
    expect(session.getState().proposal).toBeUndefined();
    expect(session.ledger).toEqual([]);
    expect(session.getState().activeSource).toBe(reloadBefore);
    expect(session.continueProposal().kind).toBe('rejected');
    session.dispose();
});

it('aborts the whole proposal when preparation passes its compute limit', async () => {
    // A checker that accepts the request but never answers: only its time limit can end it.
    let spawned = 0;
    const hung = new CheckerClient(
        () => {
            spawned++;
            return {
                onmessage: null,
                onerror: null,
                onmessageerror: null,
                postMessage() {},
                terminate() {},
            };
        },
        { timeoutMs: 10 },
    );
    const session = new ReplSession({
        createPreparer: checkerPreparer(hung),
        createWorker: () => {
            throw new Error('nothing should run');
        },
    });
    const result = await session.runDocument('fn helper(n: Int) { n + 1 }\n');
    expect(result.kind).toBe('rejected');
    if (result.kind === 'rejected') expect(result.message).toContain('restarted');
    expect(spawned).toBe(1);
    // Nothing was activated or proposed, so the previous scope is untouched.
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().activeSource).toBeUndefined();
    expect(session.ledger).toEqual([]);
    session.dispose();
});

it('a same-type edit applies directly and the next prompt call sees the new behavior', async () => {
    const { session, workers } = await sessionFor();
    const before = 'fn bigger(n: Int) { n + 2 }\ntype Mouse = {name: String}\n';
    expect(await session.runDocument(before)).toEqual({ kind: 'activated', entry: false });
    for (const text of reloadCells.slice(0, 4)) expect(await session.submit(text)).toBe('accepted');

    const sameType = 'fn bigger(n: Int) { n + 3 }\ntype Mouse = {name: String}\n';
    expect(await session.runDocument(sameType)).toEqual({ kind: 'activated', entry: false });
    // No warning: everything checked, so there was no proposal and no rejection.
    expect(session.getState().proposal).toBeUndefined();
    expect(session.getState().document.result).toBeNull();
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['1', '2', '3', '4']);
    expect(session.getState().activeSource).toBe(sameType);

    expect(await session.submit('bigger(1)')).toBe('accepted');
    expect(session.getState().cells.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '4', type: 'Int' },
    });
    expect(outputCount(workers, 'RELOAD-ENTRY')).toBe(0);
    session.dispose();
});

// --- Phase 5: debounced auto-reload ------------------------------------------------------------

/** Deliver queued worker messages and the replies they cause, without advancing fake timers. */
async function flushMicrotasks(rounds = 64) {
    for (let i = 0; i < rounds; i++) await Promise.resolve();
}

/** Wait for a condition while only microtasks run; fake timers never advance. */
async function flushUntil(condition: () => boolean, message = 'condition') {
    for (let i = 0; i < 256; i++) {
        if (condition()) return;
        await Promise.resolve();
    }
    throw new Error(`timed out waiting for ${message}`);
}

/** A demo-io entry that prints a label, then waits for a key. */
const keyDocument = (label: string) =>
    demoDocument(
        '    Console.print("' +
            label +
            '")\n    let key = Console.waitKey(60000)\n    Console.print(key)',
    );

/** The sources the page asked the checker to check, from request `from` on. */
const preparedSources = (checker: ReturnType<typeof inProcessChecker>, from = 0) =>
    checker.requests
        .slice(from)
        .flatMap((request) => (request.kind === 'check' ? [request.source] : []));

it('debounces rapid edits and prepares only the newest snapshot', async () => {
    const { session, checker } = await sessionFor(60_000, 400);
    jest.useFakeTimers();
    try {
        const first = 'fn first(n: Int) { n + 1 }\n';
        const second = 'fn second(n: Int) { n + 2 }\n';
        const third = 'fn third(n: Int) { n + 3 }\n';
        session.setEditorSource(first);
        jest.advanceTimersByTime(200);
        session.setEditorSource(second);
        jest.advanceTimersByTime(200);
        session.setEditorSource(third);
        // Nothing is prepared while the edits keep resetting the timer.
        expect(checker.requests).toHaveLength(0);
        jest.advanceTimersByTime(399);
        expect(checker.requests).toHaveLength(0);
        jest.advanceTimersByTime(1);
        await flushMicrotasks();
        // Exactly one snapshot reached the checker: the newest.
        expect(preparedSources(checker)).toEqual([third]);
        await flushMicrotasks();
        expect(session.getState().activeSource).toBe(third);
        expect(session.getState().scope.document.map((item) => item.name)).toEqual(['third']);
        expect(preparedSources(checker)).toEqual([third]);
    } finally {
        session.dispose();
        jest.useRealTimers();
    }
});

it('an invalid edit leaves the last good document active and runs nothing', async () => {
    const { session, workers, checker } = await sessionFor(60_000, 400);
    jest.useFakeTimers();
    try {
        const good = 'fn helper(n: Int) { n + 1 }\n';
        expect(await session.runDocument(good)).toEqual({ kind: 'activated', entry: false });
        await flushMicrotasks();
        const entries = session.getState().cells.length;
        const before = workers.length;
        const checksBefore = checker.requests.length;

        session.setEditorSource('fn helper(n: Int) { n +\n');
        jest.advanceTimersByTime(400);
        await flushMicrotasks();

        // The last good document, scope and transcript are untouched; no run was attempted.
        expect(session.getState().activeSource).toBe(good);
        expect(session.getState().scope.document.map((item) => item.name)).toEqual(['helper']);
        expect(session.getState().cells).toHaveLength(entries);
        expect(session.getState().document).toMatchObject({
            status: 'failed',
            result: { kind: 'error' },
        });
        expect(session.getState().status).toBe('idle');
        // Only a check-only preparation ran against the invalid candidate.
        expect(workers).toHaveLength(before);
        expect(
            checker.requests.slice(checksBefore).every((request) => request.kind === 'check'),
        ).toBe(true);
        // The panel's out-of-sync hint compares these two.
        expect(session.getState().activeSource).not.toBe('fn helper(n: Int) { n +\n');
        // The old scope is still usable.
        expect(await session.submit('helper(1)')).toBe('accepted');
    } finally {
        session.dispose();
        jest.useRealTimers();
    }
});

it('holds an edit made during waitKey until Stop, then prepares the newest revision', async () => {
    const { session, workers, checker } = await sessionFor(60_000, 400);
    jest.useFakeTimers();
    try {
        const waiting = keyDocument('WAITING');
        expect(await session.runDocument(waiting)).toEqual({ kind: 'activated', entry: true });
        await flushUntil(() => session.getState().status === 'key', 'the explicit key wait');
        const before = workers.length;
        const checksBefore = checker.requests.length;

        // Several edits arrive during the wait; only the newest may be kept.
        session.setEditorSource(keyDocument('FIRST-EDIT'));
        jest.advanceTimersByTime(400);
        const edited = keyDocument('EDITED');
        session.setEditorSource(edited);
        jest.advanceTimersByTime(400);
        await flushMicrotasks();

        // The debounced edits neither interrupted the key wait nor started a preparation.
        expect(session.getState().status).toBe('key');
        expect(session.getState().activeSource).toBe(waiting);
        expect(workers).toHaveLength(before);

        // Stop ends the run; only then is the newest held revision prepared and run.
        session.stop();
        await flushUntil(() => session.getState().activeSource === edited, 'the held revision');
        await flushUntil(() => session.getState().status === 'key', 'the automatic key wait');
        expect(session.getState().output).toContain('EDITED');
        expect(session.getState().runAutomatic).toBe(true);
        expect(preparedSources(checker, checksBefore)).toEqual([edited]);

        session.stop();
        expect(session.getState().status).toBe('idle');
    } finally {
        session.dispose();
        jest.useRealTimers();
    }
});

it('does not reopen a cancelled revision until another edit or an explicit Run', async () => {
    const { session, workers } = await sessionFor(60_000, 400);
    jest.useFakeTimers();
    try {
        const before = 'type Mouse = {name: String}\n';
        expect(await session.runDocument(before)).toEqual({ kind: 'activated', entry: false });
        await flushMicrotasks();
        expect(await session.submit('fn june() { Mouse.{name: "June"} }')).toBe('accepted');

        const after = 'type Mouse = {name: String, age: Int}\n';
        session.setEditorSource(after);
        jest.advanceTimersByTime(400);
        await flushUntil(() => session.getState().proposal !== undefined, 'the automatic proposal');
        expect(session.getState().proposal!.automatic).toBe(true);

        session.cancelProposal();
        expect(session.getState().proposal).toBeUndefined();
        expect(session.getState().activeSource).toBe(before);
        const cancelled = workers.length;
        // Re-reporting the same text is not a new edit, and nothing else reopens the popover.
        session.setEditorSource(after);
        jest.advanceTimersByTime(1_000);
        await flushMicrotasks();
        expect(session.getState().proposal).toBeUndefined();
        expect(workers).toHaveLength(cancelled);

        // An explicit Run clears the cancelled record and proposes the same revision again.
        expect(await session.runDocument(after)).toEqual({ kind: 'proposed' });
        expect(session.getState().proposal!.automatic).toBe(false);
        session.cancelProposal();

        // A genuinely new edit (a new revision) is offered automatically once more.
        session.setEditorSource('type Mouse = {name: String, age: Int, color: String}\n');
        jest.advanceTimersByTime(400);
        await flushUntil(() => session.getState().proposal !== undefined, 'the new proposal');
        expect(session.getState().proposal!.automatic).toBe(true);
        session.cancelProposal();
    } finally {
        session.dispose();
        jest.useRealTimers();
    }
});

it('an explicit Run bypasses the debounce and reruns the active document', async () => {
    const { session, workers } = await sessionFor(60_000, 400);
    jest.useFakeTimers();
    try {
        const document = 'fn main() {\n    Console.print("RUN")\n}\n';
        session.setEditorSource(document);
        expect(workers).toHaveLength(0);

        expect(await session.runDocument(document)).toEqual({ kind: 'activated', entry: true });
        await flushUntil(() => session.getState().status === 'idle', 'the entry run');
        expect(outputCount(workers, 'RUN')).toBe(1);

        // The pending debounce was cancelled, so no second preparation or run appears later.
        const afterRun = workers.length;
        jest.advanceTimersByTime(2_000);
        await flushMicrotasks();
        expect(workers).toHaveLength(afterRun);
        expect(outputCount(workers, 'RUN')).toBe(1);

        // The editor is unchanged, yet Run reruns the active document entry.
        expect(await session.runDocument(document)).toEqual({ kind: 'activated', entry: true });
        await flushUntil(() => session.getState().status === 'idle', 'the second entry run');
        expect(outputCount(workers, 'RUN')).toBe(2);
    } finally {
        session.dispose();
        jest.useRealTimers();
    }
});

it('marks automatic runs so the panel can avoid stealing focus', async () => {
    const { session } = await sessionFor(60_000, 400);
    jest.useFakeTimers();
    try {
        const explicit = keyDocument('EXPLICIT');
        expect(await session.runDocument(explicit)).toEqual({ kind: 'activated', entry: true });
        await flushUntil(() => session.getState().status === 'key', 'the explicit key wait');
        expect(session.getState().runAutomatic).toBe(false);
        expect(session.getState().document.status).toBe('running');
        session.stop();
        expect(session.getState().status).toBe('idle');
        expect(session.getState().runAutomatic).toBe(false);

        // An edit starts the new document entry in the background, with automatic metadata.
        const automatic = keyDocument('AUTOMATIC');
        session.setEditorSource(automatic);
        jest.advanceTimersByTime(400);
        await flushUntil(() => session.getState().status === 'key', 'the automatic key wait');
        expect(session.getState().runAutomatic).toBe(true);
        expect(session.getState().output).toContain('AUTOMATIC');
        expect(session.getState().document.status).toBe('running');

        // Stop uses the same ownership path and releases the automatic run.
        session.stop();
        expect(session.getState().status).toBe('idle');
        expect(session.getState().runAutomatic).toBe(false);
    } finally {
        session.dispose();
        jest.useRealTimers();
    }
});

it('runs TS documents in the worker and reports the completed bitmap', async () => {
    const { driver, workers } = await driverFor();
    const source = readFileSync(
        new URL('../examples/programs/mandelbrot.lm', import.meta.url),
        'utf8',
    )
        .replace('fn width() { 2050 }', 'fn width() { 20 }')
        .replace('fn height() { 2020 }', 'fn height() { 12 }');
    driver.startDocument(
        source,
        undefined,
        'ts',
        undefined,
        playgroundSourcePath('examples/programs/mandelbrot.lm'),
    );
    await until(() => driver.getState().status === 'idle');
    expect(workers[0].requests[0]).toMatchObject({ kind: 'document', engine: 'ts' });
    expect(driver.getState().output).toBe('wrote mandelbrot.bmp, 20 x 12\n');
    expect(
        demoIoFiles(driver.getPlatformState(demoIoPlatformId)).get('mandelbrot.bmp')?.length,
    ).toBe(54 + 60 * 12);
});

it('suspends TS demo-io for terminal input and keys', async () => {
    const { driver } = await driverFor();
    driver.startDocument(
        `app { pf: platform "./platforms/demo-io" }
import pf.Console
fn main() {
    let line = Console.getInput("name? ")
    let key = Console.waitKey(1000)
    Console.print("${'$'}{line} ${'$'}{key}")
}`,
        undefined,
        'ts',
    );
    await until(() => driver.getState().status !== 'running');
    const line = driver.getState().suspension!;
    expect(line).toMatchObject({ kind: 'input', payload: { prompt: 'name? ' } });
    driver.send({ ...line, request: line.request - 1 }, 'stale');
    expect(driver.getState().status).toBe('input');
    driver.send(line, 'Ada');
    await until(() => driver.getState().status !== 'running');
    expect(driver.getState().status).toBe('key');
    driver.sendKey('x');
    await until(() => driver.getState().status === 'idle');
    expect(driver.getState().output).toBe('name? Ada\nAda x\n');
});

// --- Direct Wasm documents through the session -------------------------------------------------

const helloDocument = starterExamples.hello.source;
const exitDocument = `fn main() {
    Console.print("before")
    throw IoError({message: "x", operation: "y", resource: "z"})
}
`;
const trapDocument = `fn main() {
    Console.print("before")
    let z = 0
    Console.print("\${1 / z}")
}
`;

/** Count Wasm instantiations made while a block runs, to prove the engine really executed. */
async function countingInstances<T>(body: () => Promise<T>): Promise<{ value: T; count: number }> {
    const Real = WebAssembly.Instance;
    let count = 0;
    WebAssembly.Instance = class extends Real {
        constructor(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
            super(module, imports);
            count++;
        }
    } as typeof WebAssembly.Instance;
    try {
        return { value: await body(), count };
    } finally {
        WebAssembly.Instance = Real;
    }
}

const documentRequests = (workers: ReturnType<typeof simulatedWorker>[]) =>
    workers.flatMap((worker) =>
        worker.requests.flatMap((request) => (request.kind === 'document' ? [request] : [])),
    );

it('runs Hello on direct Wasm, streaming stdout and reporting a successful exit', async () => {
    const { driver, workers } = await driverFor();
    const { count } = await countingInstances(async () => {
        driver.startDocument(helloDocument, undefined, 'wasm');
        expect(driver.getState().status).toBe('running');
        await until(() => driver.getState().status === 'idle', 'the Wasm run to finish');
    });
    expect(count).toBe(1);
    expect(workers[0]!.requests[0]).toMatchObject({ kind: 'document', engine: 'wasm' });
    expect(driver.getState().output).toBe('Hello, world!\n');
    expect(documentCompletion(workers[0]!)?.result).toEqual({ kind: 'platform' });
    expect(driver.getState().platformState).toMatchObject({ exitStatus: 0 });
    // The synchronous engine never suspends or touches the generator loop.
    expect(workers[0]!.messages.map((message) => message.kind)).toEqual([
        'platform-selected',
        'output',
        'platform',
        'document-complete',
    ]);
    driver.dispose();
});

it('reports a nonzero exit status and keeps the output written before it', async () => {
    const { driver, workers } = await driverFor();
    driver.startDocument(exitDocument, undefined, 'wasm');
    await until(() => driver.getState().status === 'idle', 'the Wasm run to finish');
    expect(driver.getState().output).toBe('before\n');
    expect(driver.getState().platformState).toMatchObject({ exitStatus: 74 });
    expect(documentCompletion(workers[0]!)?.result).toEqual({ kind: 'platform' });
    driver.dispose();
});

it('flushes output written before a trap and ends in one terminal failure', async () => {
    const { driver, workers } = await driverFor();
    driver.startDocument(trapDocument, undefined, 'wasm');
    await until(() => driver.getState().status === 'idle', 'the Wasm run to finish');
    expect(driver.getState().output).toBe('before\n');
    expect(documentCompletion(workers[0]!)?.result).toEqual({
        kind: 'error',
        message: expect.stringContaining('Laminar trap'),
    });
    expect(
        workers[0]!.messages.filter((message) => message.kind === 'document-complete'),
    ).toHaveLength(1);

    // The slot is usable for the very next run.
    driver.startDocument(helloDocument, undefined, 'wasm');
    await until(() => driver.getState().status === 'idle', 'the next run to finish');
    expect(driver.getState().output).toBe('Hello, world!\n');
    expect(documentCompletion(workers[1]!)?.result).toEqual({ kind: 'platform' });
    driver.dispose();
});

it('refuses a hosted platform before lowering, and never runs another engine', async () => {
    const { driver, workers } = await driverFor();
    driver.startDocument(demoDocument('    Console.print("hosted")'), undefined, 'wasm');
    await until(() => driver.getState().status === 'idle', 'the refusal');
    expect(driver.getState().output).toBe('');
    expect(documentCompletion(workers[0]!)?.result).toEqual({
        kind: 'error',
        message: expect.stringContaining(
            'Direct Wasm cannot be shown for the `local:demo-io` platform',
        ),
    });
    expect(workers[0]!.messages.map((message) => message.kind)).toEqual([
        'platform-selected',
        'document-complete',
    ]);
    driver.dispose();
});

it('reports a missing WebAssembly engine, a validation failure and exhausted memory', async () => {
    const { driver, workers } = await driverFor();
    const run = async () => {
        driver.startDocument(helloDocument, undefined, 'wasm');
        await until(() => driver.getState().status === 'idle', 'the failed run');
        return documentCompletion(workers.at(-1)!)?.result;
    };

    const real = globalThis.WebAssembly;
    try {
        (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
        const missing = await run();
        expect(missing).toEqual({
            kind: 'error',
            message: expect.stringContaining('needs WebAssembly'),
        });
        expect(driver.getState().output).toBe('');
    } finally {
        globalThis.WebAssembly = real;
    }

    const RealModule = WebAssembly.Module;
    try {
        WebAssembly.Module = class {
            constructor() {
                throw new WebAssembly.CompileError('bad section');
            }
        } as unknown as typeof WebAssembly.Module;
        expect(await run()).toEqual({
            kind: 'error',
            message: expect.stringContaining('bad section'),
        });
    } finally {
        WebAssembly.Module = RealModule;
    }

    const RealInstance = WebAssembly.Instance;
    try {
        WebAssembly.Instance = class {
            constructor() {
                throw new RangeError('WebAssembly.Memory(): could not allocate memory');
            }
        } as unknown as typeof WebAssembly.Instance;
        expect(await run()).toEqual({
            kind: 'error',
            message: expect.stringContaining('could not allocate memory'),
        });
    } finally {
        WebAssembly.Instance = RealInstance;
    }

    // Every failure above left the session ready for the next run.
    expect(await run()).toEqual({ kind: 'platform' });
    expect(driver.getState().output).toBe('Hello, world!\n');
    driver.dispose();
});

it('stops a Wasm document run before completion and runs the next without retaining state', async () => {
    const { driver } = await driverFor(5_000);
    driver.startDocument(helloDocument, undefined, 'wasm');
    driver.stop();
    expect(driver.getState().status).toBe('idle');
    driver.startDocument(helloDocument, undefined, 'wasm');
    await until(() => driver.getState().status === 'idle', 'the next run');
    expect(driver.getState().output).toBe('Hello, world!\n');
    driver.dispose();
});

it('runs a session Run on Wasm and keeps subsequent prompt cells on reference', async () => {
    const { session, workers } = await sessionFor();
    expect(await session.runDocument(helloDocument, { engine: 'wasm' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await until(() => session.getState().status === 'idle', 'the Wasm document run');
    expect(session.getState().output).toBe('Hello, world!\n');
    expect(session.getState().engine).toBe('wasm');
    expect(session.getState().cells).toEqual([]);
    expect(session.getState().document).toEqual({
        result: { kind: 'platform' },
        typeErrors: '',
        status: 'finished',
    });
    expect(documentRequests(workers).map((request) => request.engine)).toEqual(['wasm']);

    // The document's scope serves the prompt, which still evaluates on the reference engine.
    expect(await session.submit('greet("REPL")')).toBe('accepted');
    expect(session.getState().engine).toBe('reference');
    expect(session.getState().cells.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '"Hello, REPL!"' },
    });
    // An explicit default stays reference.
    expect(await session.runDocument(helloDocument)).toEqual({ kind: 'activated', entry: true });
    await until(() => session.getState().status === 'idle', 'the reference run');
    expect(documentRequests(workers).map((request) => request.engine)).toEqual([
        'wasm',
        'reference',
    ]);
    session.dispose();
});

it('activates a declarations-only document on Wasm without starting an entry', async () => {
    const { session, workers } = await sessionFor();
    const result = await session.runDocument('fn helper(n: Int) { n + 1 }\n', { engine: 'wasm' });
    expect(result).toEqual({ kind: 'activated', entry: false });
    expect(documentRequests(workers)).toHaveLength(0);
    expect(session.getState().cells).toEqual([]);
    expect(session.getState().document).toEqual({
        result: null,
        typeErrors: '',
        status: 'idle',
    });
    // A scope-only activation does not claim the terminal for Wasm.
    expect(session.getState().engine).toBe('reference');
    expect(await session.submit('helper(41)')).toBe('accepted');
    session.dispose();
});

it('carries the Wasm engine through a reload proposal to Continue, and Cancel runs nothing', async () => {
    const { session, workers } = await sessionFor();
    await loadReloadFixture(session);
    const before = documentRequests(workers).length;

    expect(await session.runDocument(reloadAfter, { engine: 'wasm' })).toEqual({
        kind: 'proposed',
    });
    expect(session.getState().proposal?.engine).toBe('wasm');
    session.cancelProposal();
    expect(session.getState().proposal).toBeUndefined();
    expect(documentRequests(workers)).toHaveLength(before);
    expect(session.getState().activeSource).toBe(reloadBefore);

    expect(await session.runDocument(reloadAfter, { engine: 'wasm' })).toEqual({
        kind: 'proposed',
    });
    // The selector can move on while the proposal waits; Continue keeps its captured engine.
    expect(session.continueProposal()).toEqual({ kind: 'activated', entry: true });
    await until(() => session.getState().status === 'idle', 'the Wasm reload run');
    expect(
        documentRequests(workers)
            .slice(before)
            .map((request) => request.engine),
    ).toEqual(['wasm']);
    expect(session.getState().output).toBe('RELOAD-ENTRY\n');
    expect(session.getState().engine).toBe('wasm');
    session.dispose();
});

it('captures the engine with each editor revision for automatic reloads', async () => {
    const { session, workers } = await sessionFor(60_000, 400);
    jest.useFakeTimers();
    try {
        const first = helloDocument;
        session.setEditorSource(first, 'wasm');
        // Moving the selector without editing is not a new revision: nothing is queued or run.
        session.setEditorSource(first, 'reference');
        jest.advanceTimersByTime(400);
        await flushUntil(() => session.getState().activeSource === first, 'the first reload');
        await flushUntil(() => session.getState().status === 'idle', 'the first run');
        expect(documentRequests(workers).map((request) => request.engine)).toEqual(['wasm']);
        expect(session.getState().output).toBe('Hello, world!\n');
        expect(session.getState().cells).toEqual([]);
        expect(session.getState().document.status).toBe('finished');

        // A held revision keeps the engine it was edited under, even after the slot frees up.
        expect(await session.runDocument(keyDocument('WAITING'))).toEqual({
            kind: 'activated',
            entry: true,
        });
        await flushUntil(() => session.getState().status === 'key', 'the key wait');
        const edited = helloDocument.replace('world', 'again');
        session.setEditorSource(edited, 'wasm');
        jest.advanceTimersByTime(400);
        await flushMicrotasks();
        expect(session.getState().status).toBe('key');
        session.stop();
        await flushUntil(() => session.getState().activeSource === edited, 'the held revision');
        await flushUntil(() => session.getState().status === 'idle', 'the held run');
        expect(documentRequests(workers).map((request) => request.engine)).toEqual([
            'wasm',
            'reference',
            'wasm',
        ]);
        expect(session.getState().output).toBe('Hello, again!\n');
    } finally {
        session.dispose();
        jest.useRealTimers();
    }
});

// A standalone document is not reachable through the playground's checker today (every headerless
// document links the default platform), so its value formatter is exercised directly.
it('formats a standalone Wasm document value with exact integer tokens', () => {
    expect(
        formatWasmDocumentValue([
            9223372036854775807n,
            -0,
            Infinity,
            1.5,
            'a"b',
            null,
            true,
            { kind: 'function' },
            { kind: 'variant', name: 'Some', items: [[18446744073709551615n]] },
        ]),
    ).toBe(
        '[9223372036854775807,{"number":"-0"},{"number":"Infinity"},1.5,"a\\"b",null,true,"<function>",' +
            '{"kind":"variant","name":"Some","items":[[18446744073709551615]]}]',
    );
});

const cellRequests = (workers: ReturnType<typeof simulatedWorker>[]) =>
    workers.flatMap((worker) =>
        worker.requests.flatMap((request) => (request.kind === 'cell' ? [request] : [])),
    );

const lastOutcome = (session: ReplSession) => {
    const result = session.getState().cells.at(-1)?.result;
    return result?.kind === 'outcome' ? result.outcome : undefined;
};

/** The messages one worker posted, in order, by kind. */
const kinds = (worker: ReturnType<typeof simulatedWorker>) =>
    worker.messages.map((message) => message.kind);

// --- TypeScript prompt cells and document reloads ----------------------------------------------

it('runs a TS prompt cell against the document and ledger without repeating its entry', async () => {
    const { session, workers } = await sessionFor();
    expect(await session.runDocument(helloDocument, { engine: 'ts' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await until(() => session.getState().status === 'idle', 'the TS document run');
    expect(session.getState().output).toBe('Hello, world!\n');
    expect(session.getState().document.result).toEqual({ kind: 'platform' });
    expect(await session.submit('fn subject() { "REPL" }')).toBe('accepted');
    expect(await session.submit("{greeting: greet(subject()), letter: 'x'}", 'ts')).toBe(
        'accepted',
    );
    expect(lastOutcome(session)).toMatchObject({
        kind: 'value',
        value: '{greeting: "Hello, REPL!", letter: \'x\'}',
        type: '{greeting: String, letter: Char}',
    });
    expect(cellRequests(workers).map((request) => request.engine)).toEqual(['reference', 'ts']);
    expect(outputCount(workers, 'Hello, world!')).toBe(1);
    session.dispose();
});

it('answers getInput from a TS cell and stops a second suspended cell without committing it', async () => {
    const { session, workers } = await sessionFor();
    await session.runDocument(demoDocument('    ()'), { engine: 'ts' });
    await until(() => session.getState().status === 'idle', 'the TS document run');
    const read = 'try { Console.getInput("name? ") } catch { IoError(_) -> "" }';
    const input = session.submit(read, 'ts');
    await until(() => session.getState().status === 'input', 'the TS cell input request');
    expect(session.getState().output).toBe('name? ');
    expect(kinds(workers.at(-1)!)).toEqual(['platform-selected', 'output', 'suspended']);
    const suspension = session.getState().suspension!;
    session.send(suspension, { invalid: true });
    expect(session.getState().status).toBe('input');
    session.send(suspension, 'Ada');
    expect(session.getState().output).toBe('name? Ada\n');
    expect(await input).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '"Ada"' });

    const stopped = session.submit(`fn notRetained() { 1 }\n${read}`, 'ts');
    await until(() => session.getState().status === 'input', 'the second TS cell input request');
    session.stop();
    expect(await stopped).toBe('rejected');
    expect(workers.at(-1)!.terminated()).toBe(true);
    expect(session.getState().cells.at(-1)?.result).toEqual({
        kind: 'stopped',
        reason: 'stop',
    });
    expect(session.getState().output).toBe('name? ');
    expect(session.ledger).toEqual([]);
    expect(await session.submit('1 + 2', 'ts')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '3' });
    session.dispose();
});

it('streams output before a TS prompt fault and does not retain its declarations', async () => {
    const { session, workers } = await sessionFor();
    await session.runDocument(demoDocument('    ()'), { engine: 'ts' });
    await until(() => session.getState().status === 'idle', 'the TS document run');
    const cell = `fn divide(z: Int): Int { 1 / z }
{
    try { Console.print("before") } catch { IoError(_) -> () }
    divide(0)
}`;
    expect(await session.submit(cell, 'ts')).toBe('rejected');
    expect(kinds(workers.at(-1)!)).toEqual(['platform-selected', 'output', 'cell-complete']);
    expect(session.getState().output).toBe('before\n');
    expect(lastOutcome(session)).toMatchObject({
        kind: 'error',
        phase: 'runtime',
        diagnostics: [{ message: expect.stringContaining('DivisionByZero') }],
    });
    expect(session.ledger).toEqual([]);
    session.dispose();
});

it('streams TS document output before a reached deferred type error', async () => {
    const { driver, workers } = await driverFor();
    driver.startDocument(
        `fn bad(n: Int): Int { "not an Int" }
fn main() {
    Console.print("before")
    let n = bad(1)
    Console.print("after")
}`,
        undefined,
        'ts',
    );
    await until(() => driver.getState().status === 'idle', 'the TS document trap');
    expect(kinds(workers[0]!)).toEqual(['platform-selected', 'output', 'document-complete']);
    expect(driver.getState().output).toBe('before\n');
    expect(documentCompletion(workers[0]!)).toMatchObject({
        typeErrors: expect.stringContaining('type error [type-mismatch]'),
        result: {
            kind: 'error',
            message: expect.stringContaining('Trap [type-mismatch]'),
        },
    });
    driver.dispose();
});

it('keeps the longer TS compute budget in the shared driver', () => {
    const worker = new FakeWorker(false);
    const driver = new ReplDriver({
        createPreparer: inProcessChecker().createPreparer,
        createWorker: () => worker,
    });
    jest.useFakeTimers();
    try {
        const settle = jest.fn();
        driver.startDocument('fn main() { () }', settle, 'ts');
        jest.advanceTimersByTime(20_000);
        expect(driver.getState().status).toBe('running');
        jest.advanceTimersByTime(100_000);
        expect(driver.getState().status).toBe('idle');
        expect(settle).toHaveBeenCalledWith(
            expect.objectContaining({
                kind: 'stopped',
                reason: 'timeout',
                message: expect.stringContaining('120 seconds'),
            }),
        );
        expect(worker.terminated).toBe(true);
    } finally {
        driver.dispose();
        jest.useRealTimers();
    }
});

it('automatically reloads and runs a TS editor revision exactly once on TS', async () => {
    const { session, workers } = await sessionFor(60_000, 400);
    jest.useFakeTimers();
    try {
        expect(await session.runDocument(helloDocument, { engine: 'ts' })).toEqual({
            kind: 'activated',
            entry: true,
        });
        await flushUntil(() => session.getState().status === 'idle', 'the TS document run');
        expect(await session.submit('fn sayHello() { greet("editor") }', 'ts')).toBe('accepted');

        const edited = helloDocument.replace('Hello', 'Hi');
        session.setEditorSource(edited, 'ts');
        jest.advanceTimersByTime(400);
        await flushUntil(() => session.getState().activeSource === edited, 'the TS reload');
        await flushUntil(() => session.getState().status === 'idle', 'the automatic TS run');
        expect(documentRequests(workers).map((request) => request.engine)).toEqual(['ts', 'ts']);
        expect(session.getState().cells.map((cell) => cell.text)).toEqual([
            'fn sayHello() { greet("editor") }',
        ]);
        expect(session.getState().output).toBe('Hi, world!\n');
        expect(outputCount(workers, 'Hi, world!')).toBe(1);
        expect(await session.submit('sayHello()', 'ts')).toBe('accepted');
        expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '"Hi, editor!"' });
    } finally {
        session.dispose();
        jest.useRealTimers();
    }
});

// --- Phase 4: prompt cells on direct Wasm -------------------------------------------------------

it('runs the Hello walkthrough: document on Wasm, then greet("REPL") without repeating stdout', async () => {
    const { session, workers } = await sessionFor();
    expect(await session.runDocument(helloDocument, { engine: 'wasm' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await until(() => session.getState().status === 'idle', 'the Wasm document run');
    expect(session.getState().output).toBe('Hello, world!\n');

    const { count } = await countingInstances(async () => {
        expect(await session.submit('greet("REPL")', 'wasm')).toBe('accepted');
    });
    // One worker, one real instantiation, and no suspension or evaluator generator loop.
    expect(count).toBe(1);
    expect(kinds(workers.at(-1)!)).toEqual(['platform-selected', 'cell-complete']);
    expect(cellRequests(workers).map((request) => request.engine)).toEqual(['wasm']);
    expect(lastOutcome(session)).toMatchObject({
        kind: 'value',
        value: '"Hello, REPL!"',
        type: 'String',
    });
    // The terminal shows the document's single run; the prompt did not run it again.
    expect(session.getState().output).toBe('');
    expect(outputCount(workers, 'Hello, world!')).toBe(1);
    expect(session.getState().engine).toBe('wasm');
    expect(session.getState().cells.at(-1)?.text).toBe('greet("REPL")');
    session.dispose();
});

it('prints a prompt cell only once, on the engine that ran it', async () => {
    const { session, workers } = await sessionFor();
    await session.runDocument(helloDocument, { engine: 'wasm' });
    await until(() => session.getState().status === 'idle', 'the Wasm document run');
    expect(
        await session.submit(
            'try { Console.print("PROMPT\\u{1e}") } catch { IoError(_) -> () }',
            'wasm',
        ),
    ).toBe('accepted');
    expect(session.getState().output).toBe('PROMPT\u001e\n');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '()', type: '()' });
    expect(outputCount(workers, 'Hello, world!')).toBe(1);
    expect(outputCount(workers, 'PROMPT')).toBe(1);
    session.dispose();
});

it('shares declarations between engines and matches the reference outcomes', async () => {
    const reference = await sessionFor();
    const wasm = await sessionFor();
    const outcomes = async (engine: 'reference' | 'wasm', cells: string[]) => {
        const { session } = engine === 'wasm' ? wasm : reference;
        const found: unknown[] = [];
        for (const text of cells) {
            expect(await session.submit(text, engine)).toBe('accepted');
            found.push(lastOutcome(session));
        }
        return found;
    };
    const cells = [
        'fn inc(n: Int): Int { n + 1 }\nfn base() { 40 }',
        'inc(base())',
        '(inc(1), "two", 3.5, \'c\')',
        '{name: "June", age: inc(2)}',
        '[Some(inc(1)), None]',
        'type Mouse = {name: String, age: Int}\nMouse.{name: "Ada", age: 36}',
        '[:1, 2, 3:]',
        '9007199254740993',
        'String.charList("a long enough string to pass the item display limit of a hundred, a long enough string to pass the item display limit of a hundred")',
    ];
    expect(await outcomes('wasm', cells)).toEqual(await outcomes('reference', cells));
    const last = lastOutcome(wasm.session);
    expect(last).toMatchObject({ kind: 'value', truncated: true });

    // Declarations made on one engine are used by the other, in either direction.
    expect(await wasm.session.submit('fn twice(n: Int): Int { inc(inc(n)) }', 'reference')).toBe(
        'accepted',
    );
    expect(await wasm.session.submit('twice(base())', 'wasm')).toBe('accepted');
    expect(lastOutcome(wasm.session)).toMatchObject({ kind: 'value', value: '42' });
    expect(await wasm.session.submit('fn thrice(n: Int): Int { twice(inc(n)) }', 'wasm')).toBe(
        'accepted',
    );
    expect(await wasm.session.submit('thrice(0)', 'reference')).toBe('accepted');
    expect(lastOutcome(wasm.session)).toMatchObject({ kind: 'value', value: '3' });
    reference.session.dispose();
    wasm.session.dispose();
});

it('runs past the reference step budget, proving the evaluator is not involved', async () => {
    const { session } = await sessionFor();
    const text = 'fn count(n: Int): Int { if !n == 0 { 0 } else { count(n - 1) } }\ncount(100000)';
    expect(await session.submit(text, 'reference')).toBe('rejected');
    expect(lastOutcome(session)).toMatchObject({
        kind: 'error',
        phase: 'runtime',
        diagnostics: [{ code: 'reference-step-limit' }],
    });
    expect(session.ledger).toEqual([]);
    expect(await session.submit(text, 'wasm')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '0', type: 'Int' });
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['2']);
    session.dispose();
});

it('leaves the ledger alone when a Wasm cell traps, is refused, or cannot run', async () => {
    const { session, workers } = await sessionFor();
    await session.runDocument(helloDocument, { engine: 'wasm' });
    await until(() => session.getState().status === 'idle', 'the Wasm document run');
    expect(await session.submit('fn keep() { 1 }', 'wasm')).toBe('accepted');

    // A mixed cell: its declaration is retained only if its expression succeeds.
    expect(await session.submit('fn dz(z: Int): Int { 10 / z }\ndz(0)', 'wasm')).toBe('rejected');
    expect(lastOutcome(session)).toMatchObject({
        kind: 'error',
        phase: 'runtime',
        diagnostics: [{ code: 'wasm-runtime' }],
    });
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['1']);
    expect(await session.submit('dz(1)', 'wasm')).toBe('rejected');

    // A callable result has no Wasm representation: the backend's own code is preserved.
    expect(await session.submit('fn id(n: Int): Int { n }\nid', 'wasm')).toBe('rejected');
    expect(lastOutcome(session)).toMatchObject({
        kind: 'error',
        phase: 'unsupported',
        diagnostics: [{ code: 'unsupported-representation' }],
    });
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['1']);

    // Check errors are the same on both engines and never reach WebAssembly.
    const { count } = await countingInstances(async () => {
        expect(await session.submit('keep() + true', 'wasm')).toBe('rejected');
    });
    expect(count).toBe(0);
    expect(lastOutcome(session)).toMatchObject({ kind: 'error', phase: 'check' });

    // The session is still usable: each failure was one terminal outcome.
    expect(await session.submit('keep() + 1', 'wasm')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '2' });
    expect(
        workers.flatMap((worker) =>
            worker.messages.filter((message) => message.kind === 'cell-complete'),
        ),
    ).toHaveLength(cellRequests(workers).length);
    session.dispose();
});

it('keeps declarations independent of WebAssembly and reports a missing engine for expressions', async () => {
    const { session } = await sessionFor();
    const real = globalThis.WebAssembly;
    try {
        (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
        // Checking and declarations never need it.
        expect(await session.submit('fn inc(n: Int): Int { n + 1 }', 'wasm')).toBe('accepted');
        expect(await session.submit('inc(1)', 'wasm')).toBe('rejected');
        const result = session.getState().cells.at(-1)?.result;
        expect(result).toMatchObject({ kind: 'failed' });
        expect(result?.kind === 'failed' && result.message).toContain('needs WebAssembly');
    } finally {
        globalThis.WebAssembly = real;
    }
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['1']);
    expect(await session.submit('inc(1)', 'wasm')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '2' });
    session.dispose();
});

it('reports validation and memory failures as one terminal outcome', async () => {
    const { session } = await sessionFor();
    const RealModule = WebAssembly.Module;
    try {
        WebAssembly.Module = class {
            constructor() {
                throw new WebAssembly.CompileError('bad section');
            }
        } as unknown as typeof WebAssembly.Module;
        expect(await session.submit('1 + 2', 'wasm')).toBe('rejected');
    } finally {
        WebAssembly.Module = RealModule;
    }
    expect(lastOutcome(session)).toMatchObject({
        kind: 'error',
        phase: 'runtime',
        diagnostics: [{ code: 'wasm-validate' }],
    });
    const RealInstance = WebAssembly.Instance;
    try {
        WebAssembly.Instance = class {
            constructor() {
                throw new RangeError('WebAssembly.Memory(): could not allocate memory');
            }
        } as unknown as typeof WebAssembly.Instance;
        expect(await session.submit('1 + 2', 'wasm')).toBe('rejected');
    } finally {
        WebAssembly.Instance = RealInstance;
    }
    expect(lastOutcome(session)).toMatchObject({ kind: 'error', phase: 'runtime' });
    expect(await session.submit('1 + 2', 'wasm')).toBe('accepted');
    session.dispose();
});

it('refuses input without answering EOF, and refuses hosted operations with their platform', async () => {
    const { session } = await sessionFor();
    // A platform document: its own operations are hosted, and a cell reaching them is refused.
    const demo = demoDocument('    Console.print("EDITOR")');
    expect(await session.runDocument(demo)).toEqual({ kind: 'activated', entry: true });
    await until(() => session.getState().status === 'idle', 'the demo run');
    // A plain cell on the same document still runs on Wasm: only the prompt root is lowered.
    expect(await session.submit('1 + 2', 'wasm')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '3' });
    expect(await session.submit('Console.print("x")', 'wasm')).toBe('rejected');
    const refused = lastOutcome(session);
    expect(refused).toMatchObject({ kind: 'error', phase: 'unsupported' });
    const help = refused?.kind === 'error' ? refused.diagnostics[0]!.help.join(' ') : '';
    expect(help).toContain('demo-io');
    expect(help).toContain('choose Reference');
    expect(session.getState().output).toBe('');
    // The same cell still works on the reference engine afterwards.
    expect(
        await session.submit('try { Console.print("x") } catch { IoError(_) -> () }', 'reference'),
    ).toBe('accepted');
    session.dispose();
});

it('stops a Wasm cell before it answers and runs the next without stale output', async () => {
    const { driver, workers } = await driverFor();
    const ends: string[] = [];
    driver.startCell({ accepted: [], cell: { id: '1', text: '"stale"' }, engine: 'wasm' }, (end) =>
        ends.push(end.kind),
    );
    driver.stop();
    expect(driver.getState().status).toBe('idle');
    expect(ends).toEqual(['stopped']);
    expect(workers[0]!.terminated()).toBe(true);
    // The stopped worker's late reply is dropped; the next cell starts on a fresh worker.
    driver.startCell({ accepted: [], cell: { id: '2', text: '1 + 1' }, engine: 'wasm' }, (end) =>
        ends.push(
            end.kind === 'cell' && end.outcome.kind === 'value' ? end.outcome.value : end.kind,
        ),
    );
    await until(() => driver.getState().status === 'idle', 'the next Wasm cell');
    expect(ends).toEqual(['stopped', '2']);
    expect(workers).toHaveLength(2);
    expect(workers[1]!.requests[0]).toMatchObject({ kind: 'cell', engine: 'wasm' });
    driver.dispose();
});

it('replays Wasm-run cells across a reload that drops one, without rerunning them', async () => {
    const { session, workers } = await sessionFor();
    expect(await session.runDocument(reloadBefore, { engine: 'wasm' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await until(() => session.getState().status === 'idle', 'the initial Wasm run');
    for (const text of reloadCells.slice(0, 4))
        expect(await session.submit(text, 'wasm')).toBe('accepted');
    expect(await session.submit('bigtwo(1)', 'wasm')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '8' });
    const before = cellRequests(workers).length;

    expect(await session.runDocument(reloadAfter, { engine: 'wasm' })).toEqual({
        kind: 'proposed',
    });
    expect(session.getState().proposal?.drops.map((drop) => [drop.cell, drop.names])).toEqual([
        ['3', ['veryBig']],
        ['4', ['june']],
    ]);
    // Preparation only checks: no cell request, no execution.
    expect(cellRequests(workers)).toHaveLength(before);
    expect(session.continueProposal()).toEqual({ kind: 'activated', entry: true });
    await until(() => session.getState().status === 'idle', 'the reloaded Wasm run');
    expect(session.ledger.map((fragment) => fragment.id)).toEqual(['1', '2']);

    // Survivors were refreshed from the new document and run on Wasm.
    expect(await session.submit('bigtwo(1)', 'wasm')).toBe('accepted');
    expect(lastOutcome(session)).toMatchObject({
        kind: 'value',
        type: '{amount: Int, value: Int}',
    });
    expect(await session.submit('mouseName(Mouse.{name: "Ada", age: 36})', 'wasm')).toBe(
        'accepted',
    );
    expect(lastOutcome(session)).toMatchObject({ kind: 'value', value: '"Ada"' });
    session.dispose();
});

// --- View-supplied run input and schema descriptors (browser-platform phase 4) ------------------

const inputPlatformId = 'local:worker-input-fixture';
const inputPlatformName = 'worker-input-fixture';

/** The view's bytes become a Laminar call the checked entry executes. */
function inputEntryCall(args: unknown): string {
    const bytes = args instanceof Uint8Array ? args : new Uint8Array();
    let n = bytes.length;
    for (const byte of bytes) n = (n + byte) % 1000;
    return `configured(${n})`;
}

const inputPackage = {
    'platform.json': JSON.stringify({
        schemaVersion: 2,
        id: inputPlatformId,
        modules: [],
        entries: ['boot'],
        adapters: {
            'ts-node': {},
        },
    }),
    'platform.lm': `platform "${inputPlatformId}"\nrequires {\n    type Config derives schema\n    main :: (Config) => ()\n}\nexposes []\n`,
    'entry.lm': 'fn boot(): Int { 0 }\nfn configured(n: Int): Int { n }\n',
};

// The test process checks the same package the worker bundle registers below.
registerBundledPlatform(inputPlatformName, inputPackage);
registerBrowserPlatform({
    id: inputPlatformId,
    createHost: () => ({}),
    entryCall: inputEntryCall,
});

const inputApp = (
    config: string,
    marker = '',
) => `app { pf: platform "./platforms/${inputPlatformName}" }
type Config = {${config}}
impl Config {
    derive schema
}
fn main(config: Config) {
    ()
}
${marker}`;

const inputFixtureSource = `
import { registerBundledPlatform } from './bundled-platforms.ts';
import { registerBrowserPlatform } from './browser-platforms.ts';

registerBundledPlatform(${JSON.stringify(inputPlatformName)}, ${JSON.stringify(inputPackage)});
registerBrowserPlatform({
    id: ${JSON.stringify(inputPlatformId)},
    createHost({ emit }) {
        return {
            finishDocument(value) {
                emit({ kind: 'exit', status: Number(value) });
            },
        };
    },
    entryCall: ${inputEntryCall.toString()},
});
`;

/** The worker bundle with the input fixture appended, built once. */
const inputBundle = Bun.build({
    entrypoints: [fileURLToPath(new URL('../web/repl.worker.ts', import.meta.url))],
    target: 'browser',
    format: 'iife',
    plugins: [
        {
            name: 'input-fixture',
            setup(build) {
                build.onLoad({ filter: /repl\.worker\.ts$/ }, async ({ path }) => ({
                    loader: 'ts',
                    contents: (await Bun.file(path).text()) + inputFixtureSource,
                }));
            },
        },
    ],
}).then((build) => {
    if (!build.success) throw new Error('the fixture REPL worker bundle failed to build');
    return build.outputs[0]!.text();
});

async function inputSession(debounceMs = 0) {
    const bundle = await inputBundle;
    const workers: ReturnType<typeof simulatedWorker>[] = [];
    const session = new ReplSession({
        createPreparer: inProcessChecker().createPreparer,
        createWorker: () => {
            const made = simulatedWorker(bundle);
            workers.push(made);
            return made.worker;
        },
        timeoutMs: 5_000,
        debounceMs,
    });
    return { session, workers };
}

const inputDocumentRequests = (workers: ReturnType<typeof simulatedWorker>[]) =>
    workers.flatMap((worker) =>
        worker.requests.flatMap((request) => (request.kind === 'document' ? [request] : [])),
    );

const platformEvents = (workers: ReturnType<typeof simulatedWorker>[]) =>
    workers
        .flatMap((worker) => worker.messages)
        .flatMap((message) => (message.kind === 'platform' ? [message.event] : []));

/** The prepared root of a source, as the main thread's checker builds it. */
const preparedRoot = (source: string, args?: unknown) => {
    const { sources } = checkPlaygroundSource(source, { args });
    if (typeof sources === 'string') throw new Error('expected a platform project');
    return sources.get(playgroundMainPath).text;
};

it("carries a run's arguments into the platform entry call", async () => {
    const { session, workers } = await inputSession();
    const args = Uint8Array.of(10, 20, 30);
    const app = inputApp('size: Int');
    // The supplied call carries the bytes; an editor check gets the harmless empty call.
    expect(preparedRoot(app, args)).toContain('configured(63)');
    expect(preparedRoot(app)).toContain('configured(0)');

    expect(await session.runDocument(app, { args })).toEqual({ kind: 'activated', entry: true });
    await until(() => session.getState().status === 'idle', 'the input fixture run');
    expect(inputDocumentRequests(workers)).toHaveLength(1);
    expect(inputDocumentRequests(workers)[0]!.args).toEqual(args);
    // The entry ran with the view's bytes, and its returned status reached the host.
    expect(platformEvents(workers)).toContainEqual({ kind: 'exit', status: 63 });
    expect(session.getState().document).toMatchObject({ status: 'finished' });

    // The document summary carries the schema's descriptor and its encoder.
    const schemas = session.getState().platformSchemas;
    expect(schemas).toHaveLength(1);
    expect(schemas[0]!.name).toBe('Config');
    expect(schemas[0]!.descriptor).toEqual({
        kind: 'record',
        fields: [{ key: 'size', shape: { kind: 'scalar', name: 'Int' } }],
    });
    // The view evaluates `runtime` once and uses its `encodeInput` on a form value.
    const encodeInput = new Function(`${schemas[0]!.runtime}; return encodeInput`)() as (
        value: unknown,
    ) => { ok: boolean; bytes?: Uint8Array };
    // An `Int` crosses as canonical base-10 text, so a 64-bit value survives the form.
    expect(encodeInput({ size: '7' })).toMatchObject({ ok: true, bytes: expect.any(Uint8Array) });
    expect(encodeInput({ size: 'seven' })).toMatchObject({ ok: false });
    session.dispose();
});

it("replays the last explicit run's arguments until the schema changes", async () => {
    const { session, workers } = await inputSession();
    const args = Uint8Array.of(1, 2, 3);
    const before = inputApp('size: Int');

    expect(await session.runDocument(before, { args })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await until(() => session.getState().status === 'idle', 'the explicit input run');
    expect(inputDocumentRequests(workers).at(-1)!.args).toEqual(args);
    expect(platformEvents(workers)).toContainEqual({ kind: 'exit', status: 9 });

    // An automatic edit with the same schema replays the remembered bytes.
    const sameSchema = inputApp('size: Int', '// same schema\n');
    session.setEditorSource(sameSchema);
    await until(
        () =>
            session.getState().activeSource === sameSchema && session.getState().status === 'idle',
        'the same-schema automatic run',
    );
    expect(inputDocumentRequests(workers).at(-1)!.args).toEqual(args);

    // A new descriptor makes the remembered bytes meaningless: the reload drops them.
    const changed = inputApp('size: Int, label: String');
    session.setEditorSource(changed);
    await until(
        () => session.getState().activeSource === changed && session.getState().status === 'idle',
        'the changed-schema automatic run',
    );
    expect(inputDocumentRequests(workers).at(-1)!.args).toBeUndefined();
    // The empty entry call is the platform's harmless default, not stale bytes.
    expect(platformEvents(workers)).toContainEqual({ kind: 'exit', status: 0 });
    expect(session.getState().platformSchemas[0]!.descriptor).toMatchObject({
        kind: 'record',
        fields: [{ key: 'size' }, { key: 'label' }],
    });
    session.dispose();
});

it('appends the entry call after the authored document without moving its offsets', () => {
    const args = Uint8Array.of(10, 20, 30);
    const source = inputApp('size: Int');
    const argless = prepareBundledPlatform(
        { id: playgroundMainPath, path: playgroundMainPath, text: source },
        inputPlatformName,
    );
    const supplied = prepareBundledPlatform(
        { id: playgroundMainPath, path: playgroundMainPath, text: source },
        inputPlatformName,
        { entryCall: 'configured(63)' },
    );
    // `linkStart` is the authored document's end: the appended call never moves it.
    expect(argless.promptLayout.bodyStart).toBe(source.length);
    expect(supplied.promptLayout.bodyStart).toBe(argless.promptLayout.bodyStart);
    expect(supplied.root.text.slice(0, source.length)).toBe(source);
    expect(argless.root.text.trimEnd().endsWith('boot()')).toBe(true);
    expect(supplied.root.text.trimEnd().endsWith('configured(63)')).toBe(true);

    // A diagnostic in the authored document reports the same authored span either way.
    const bad = inputApp('size: Int', 'fn oops(): Int { "not an Int" }\n');
    const arglessCheck = checkPlaygroundSource(bad, { typeErrors: 'defer' });
    const withArgs = checkPlaygroundSource(bad, { typeErrors: 'defer', args });
    expect(arglessCheck.diagnostics.length).toBeGreaterThan(0);
    expect(withArgs.diagnostics).toEqual(arglessCheck.diagnostics);
    // Authored item locations are document offsets, unaffected by the appended call.
    expect(withArgs.items.map((item) => item.loc)).toEqual(
        arglessCheck.items.map((item) => item.loc),
    );
});

it('runs the entry with edited peer, qualified platform module and link sources', async () => {
    const prefix = 'examples/platforms/game-2d';
    const path = playgroundSourcePath(prefix + '/apps/asteroids.lm');
    const ship = playgroundSourcePath(prefix + '/apps/asteroids/Ship.lm');
    const draw = playgroundSourcePath(prefix + '/platform/Draw.lm');
    const link = playgroundSourcePath(prefix + '/platform/entry.lm');
    const overlay = {
        [ship]: bundledPlaygroundFiles[ship]!.replaceAll('Draw.white()', 'Draw.red()').replace(
            'safe: 2.0',
            'safe: 0.0',
        ),
        [draw]: bundledPlaygroundFiles[draw]!.replace(
            'fn red(): Color { rgb(255, 0, 0) }',
            'fn red(): Color { rgb(7, 19, 31) }',
        ),
        [link]: bundledPlaygroundFiles[link]!.replace(
            'title: title',
            'title: "Project file edits"',
        ),
    };
    const bundle = await workerBundle;
    const firstFrame = async (entry: string, edits?: typeof overlay) => {
        const { send, messages } = rawWorker(bundle);
        send({
            kind: 'document',
            operation: 1,
            engine: 'ts',
            path: entry,
            source: bundledPlaygroundFiles[entry]!,
            overlay: edits,
        });
        await waitForMessage(
            messages,
            (message) => message.kind === 'suspended' || message.kind === 'document-complete',
            'first frame',
        );
        expect(messages.at(-1)).toMatchObject({ kind: 'suspended' });
        return messages.flatMap((message) => (message.kind === 'platform' ? [message.event] : []));
    };

    const edited = await firstFrame(path, overlay);
    expect(edited).toContainEqual(
        expect.objectContaining({
            kind: 'configure',
            config: expect.objectContaining({ title: 'Project file edits' }),
        }),
    );
    const frame = edited.find(
        (event): event is { kind: 'frame'; commands: GameCommand[] } =>
            typeof event === 'object' &&
            event !== null &&
            (event as { kind: string }).kind === 'frame',
    );
    expect(
        frame?.commands.some(
            (command) =>
                command[0] === 'line' &&
                command[5] === 2 &&
                isColor(commandColor(command), 7, 19, 31),
        ),
    ).toBe(true);

    const pong = await firstFrame(playgroundSourcePath(prefix + '/apps/pong.lm'));
    expect(pong).toContainEqual(
        expect.objectContaining({
            kind: 'configure',
            config: expect.objectContaining({ title: 'Pong' }),
        }),
    );
    const reverted = await firstFrame(path);
    expect(reverted).toContainEqual(
        expect.objectContaining({
            kind: 'configure',
            config: expect.objectContaining({ title: 'Asteroids' }),
        }),
    );
}, 120_000);
