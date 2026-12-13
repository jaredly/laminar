import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runReplCell } from '../src/repl.ts';
import type {
    ReplCellCompleteMessage,
    ReplCellRequest,
    ReplDocumentRequest,
    ReplWorkerMessage,
    ReplWorkerRequest,
} from '../web/repl-protocol.ts';
import { ReplSession, type ReplWorkerLike } from '../web/repl-session.ts';
import { ReplDriver, type ReplDriverWorker } from '../web/repl-driver.ts';
import { MemoryFiles } from '../web/demo-io-host.ts';
// Registers the bundled platforms the main-thread strict document check resolves.
import '../web/bundled-platform-files.ts';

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
    entrypoints: [new URL('../web/repl.worker.ts', import.meta.url).pathname],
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
    const worker: ReplDriverWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(request) {
            if (!stopped) self.onmessage?.({ data: request });
        },
        terminate() {
            stopped = true;
        },
    };
    const self = {
        onmessage: null as ((event: { data: ReplWorkerRequest }) => void) | null,
        postMessage(message: ReplWorkerMessage) {
            messages.push(message);
            // Messages already posted are delivered even if the worker is then terminated.
            queueMicrotask(() => worker.onmessage?.({ data: message }));
        },
    };
    new Function('self', bundle)(self);
    return { worker, messages, terminated: () => stopped };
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

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Wait for a driver condition, allowing worker messages and timers to run. */
async function until(condition: () => boolean, message = 'condition') {
    for (let attempts = 0; attempts < 200; attempts++) {
        if (condition()) return;
        await tick();
    }
    throw new Error(`timed out waiting for ${message}`);
}

const driverFor = async (files = new MemoryFiles(), timeoutMs = 5_000) => {
    const bundle = await workerBundle;
    const workers: ReturnType<typeof simulatedWorker>[] = [];
    const driver = new ReplDriver({
        createWorker: () => {
            const made = simulatedWorker(bundle);
            workers.push(made);
            return made.worker;
        },
        files,
        timeoutMs,
    });
    return { driver, files, workers };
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
            operation: 7,
            accepted: [],
            cell: { id: '1', text: '1 + 2' },
        },
    });
    expect(responses).toHaveLength(1);
    const response = responses[0]!;
    expect(response.kind).toBe('cell-complete');
    if (response.kind !== 'cell-complete') return;
    expect(response.operation).toBe(7);
    expect(response.outcome).toMatchObject({ kind: 'value', value: '3' });
});

it('commits declarations from a matching success and reuses them in later cells', async () => {
    const { session } = sessionWith(true);
    expect(await session.submit('fn inc(n) { n + 1 }')).toBe('accepted');
    expect(await session.submit('inc(41)')).toBe('accepted');
    const last = session.getState().entries.at(-1)!.result;
    expect(last).toMatchObject({ kind: 'outcome', outcome: { kind: 'value', value: '42' } });
    expect(session.ledger).toHaveLength(1);
    // An error commits nothing.
    expect(await session.submit('fn bad(')).toBe('rejected');
    expect(session.ledger).toHaveLength(1);
});

it('terminates the worker on Stop, and the next cell sees the old declarations only', async () => {
    const { session, workers } = sessionWith(true);
    await session.submit('const base = 40');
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
    expect(held.getState().entries[0].result).toEqual({ kind: 'stopped', reason: 'stop' });
    // A late reply from the terminated worker is ignored.
    heldWorkers[0].reply(heldWorkers[0].requests[0]!);
    expect(held.ledger).toHaveLength(0);
    // A fresh worker serves the next submission with the same ledger.
    expect(workers).toHaveLength(1);
    expect(await session.submit('base + 2')).toBe('accepted');
    expect(workers).toHaveLength(2);
    expect(workers[1]!.requests[0]!.accepted).toHaveLength(1);
});

it('drops stale replies after Reset and mismatched operation IDs', async () => {
    const { session, workers } = sessionWith(false);
    const first = session.submit('const a = 1');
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
    expect(session.getState().entries).toHaveLength(0);
    expect(session.generation).toBe(1);
    // The new session accepts a cell under the new generation.
    const second = session.submit('const a = 1');
    workers[1]!.reply(workers[1]!.requests[0]!);
    expect(await second).toBe('accepted');
    expect(session.ledger).toHaveLength(1);
});

it('does not commit when the worker crashes or the wall-clock limit passes', async () => {
    const crash = sessionWith(false);
    const crashed = crash.session.submit('const a = 1');
    crash.workers[0]!.onerror?.({ message: 'boom' });
    expect(await crashed).toBe('rejected');
    expect(crash.workers[0]!.terminated).toBe(true);
    expect(crash.session.ledger).toHaveLength(0);
    expect(crash.session.getState().entries[0]!.result).toMatchObject({ kind: 'failed' });

    const slow = sessionWith(false, 10);
    expect(await slow.session.submit('const a = 1')).toBe('rejected');
    expect(slow.workers[0]!.terminated).toBe(true);
    expect(slow.session.getState().entries[0]!.result).toEqual({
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
        createWorker: () => new FakeWorker(true),
        maxEntries: 2,
    });
    for (const text of ['1', '2', '3']) await small.submit(text);
    expect(small.getState().entries.map((e) => e.text)).toEqual(['2', '3']);
    expect(small.getState().omitted).toBe(1);
});

// --- Phase 2: the document driver on the shared worker ----------------------------------------

const demoDocument = (body: string) => `// laminar: dual
app { pf: platform "./platforms/demo-io" }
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
    expect(driver.getState().result).toBe('');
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

it('keeps completed writes and seeds the next run with them', async () => {
    const { driver, files } = await driverFor();
    driver.startDocument(
        demoDocument('    File.writeBytes("note.txt", [:104, 105:])\n    Console.print("written")'),
    );
    await until(() => driver.getState().status === 'idle', 'the write to finish');
    expect(driver.getState().output).toBe('written\n');
    expect(new TextDecoder().decode(files.read('note.txt'))).toBe('hi');

    driver.startDocument(
        demoDocument(
            '    let mut bytes = dup(File.readBytes("note.txt"))\n    Console.print("${Vector.size(~bytes)}")',
        ),
    );
    await until(() => driver.getState().status === 'idle', 'the read to finish');
    expect(driver.getState().output).toBe('2\n');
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
    // A key pressed while still computing is buffered, as a terminal would.
    driver.sendKey('x');
    await until(() => driver.getState().status === 'idle', 'the run to finish');
    expect(driver.getState().output).toBe('key:[x]\n');
    driver.dispose();
});

it('stops a run suspended at input, releasing the console', async () => {
    const { driver, workers } = await driverFor();
    driver.startDocument(
        demoDocument('    let name = Console.getInput("name? ")\n    Console.print(name)'),
    );
    await until(() => driver.getState().status === 'input', 'the input request');
    driver.stop();
    expect(driver.getState().status).toBe('idle');
    expect(driver.getState().result).toBe('Stopped');
    expect(workers[0]!.terminated()).toBe(true);
    // The console owns input again; sending a line does nothing.
    driver.sendLine('ignored');
    await tick();
    expect(driver.getState().result).toBe('Stopped');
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
                            suspension: 'key',
                            milliseconds: 30,
                        },
                    }),
                );
            }
        },
        terminate() {},
    };
    const driver = new ReplDriver({ createWorker: () => worker, files: new MemoryFiles() });
    driver.startDocument('fn main() { () }');
    await until(() => driver.getState().status === 'key', 'the key request');
    driver.stop();
    await new Promise((resolve) => setTimeout(resolve, 60));
    // The 30ms terminal timer was cleared: no reply resumed the stopped operation.
    expect(replies.filter((request) => request.kind === 'reply')).toEqual([]);
    expect(driver.getState().result).toBe('Stopped');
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
    const driver = new ReplDriver({ createWorker: () => worker, files: new MemoryFiles() });
    driver.startDocument('fn main() { () }');
    const operation = 1;
    const suspension = {
        kind: 'suspended' as const,
        operation,
        request: 1,
        suspension: 'input' as const,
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
        data: { kind: 'document-complete', operation: 2, result: 'x', typeErrors: '' },
    });
    expect(driver.getState().status).toBe('running');
    worker.onmessage?.({
        data: { kind: 'document-complete', operation, result: 'done', typeErrors: '' },
    });
    expect(driver.getState().status).toBe('idle');
    expect(driver.getState().result).toBe('done');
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
        createWorker: () => worker,
        files: new MemoryFiles(),
        timeoutMs: 10,
    });
    driver.startDocument('fn main() { () }');
    worker.onmessage?.({
        data: { kind: 'suspended', operation: 1, request: 1, suspension: 'input' },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(driver.getState().status).toBe('input');
    driver.sendLine('ada');
    // Resumed, the watchdog runs again and ends a worker that never replies.
    await until(() => driver.getState().status === 'idle', 'the compute timeout');
    expect(driver.getState().result).toContain('ran past');
    expect(stopped).toBe(true);
    driver.dispose();
});

it('runs a prompt cell against a document in the worker', async () => {
    const { send, messages } = rawWorker(await workerBundle);
    const document = `// laminar: dual
app { pf: platform "./platforms/demo-io" }
import pf.Console

fn helper(n: Int) { n + 1 }

fn main() {
    Console.print("EDITOR")
}
`;
    send({
        kind: 'cell',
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
        operation: 22,
        accepted: [],
        // The platform driver catches errors in the document; a prompt cell handles its own.
        cell: { id: '2', text: 'try { Console.print("PROMPT") } catch { IoError(_) -> () }' },
        document,
    });
    expect(
        messages.filter((message) => message.operation === 22).map((message) => message.kind),
    ).toEqual(['output', 'cell-complete']);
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
        operation: 11,
        source: demoDocument(
            '    let name = Console.getInput("name? ")\n    Console.print("hi ${name}")',
        ),
        files: {},
    };
    send(request);
    expect(messages.map((message) => message.kind)).toEqual(['output', 'suspended']);
    const suspended = messages[1]!;
    if (suspended.kind !== 'suspended') return;
    expect(suspended.operation).toBe(11);
    expect(suspended.suspension).toBe('input');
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
        'document-complete',
    ]);
    const output = messages
        .slice(before)
        .flatMap((message) => (message.kind === 'output' ? [message.text] : []))
        .join('');
    expect(output).toBe('hi ada\n');
});

// The manual browser check: snake repaints while waiting for keys, and Stop releases the console.
it('runs snake through key waits and stops it while suspended', async () => {
    const snake = readFileSync(new URL('../examples/snake.lm', import.meta.url), 'utf8');
    const { driver, workers } = await driverFor();
    driver.startDocument(snake);
    await until(() => driver.getState().status === 'key', 'snake to wait for a key');
    // The board and score are visible while the key request is pending.
    expect(driver.getState().output).toContain('score: 0');
    expect(driver.getState().output).toContain('(w/a/s/d to steer, q to quit)');
    driver.sendKey('q');
    await until(() => driver.getState().status === 'idle', 'snake to quit');
    expect(driver.getState().output).toContain('game over, score 0');

    // A later run stops while suspended at a key; the console is released.
    driver.startDocument(snake);
    await until(() => driver.getState().status === 'key', 'snake to wait for a key');
    driver.stop();
    expect(driver.getState().status).toBe('idle');
    expect(driver.getState().result).toBe('Stopped');
    expect(workers.at(-1)!.terminated()).toBe(true);
    driver.dispose();
});

// --- Phase 3: the unified session --------------------------------------------------------------

const sessionFor = async (files = new MemoryFiles(), timeoutMs = 5_000) => {
    const bundle = await workerBundle;
    const workers: ReturnType<typeof simulatedWorker>[] = [];
    const session = new ReplSession({
        createWorker: () => {
            const made = simulatedWorker(bundle);
            workers.push(made);
            return made.worker;
        },
        files,
        timeoutMs,
    });
    return { session, files, workers };
};

/** A default-platform document with an explicit entry, so a Run really executes it once. */
const defaultDocument = `fn main() {
    Console.print("editor ran")
}
`;

it('Run activates a document and runs its entry once', async () => {
    const { session, workers } = await sessionFor();
    const result = session.runDocument(defaultDocument);
    expect(result).toEqual({ kind: 'activated', entry: true });
    expect(session.getState().activeSource).toBe(defaultDocument);
    // Scope is derived from the checked document, not from the transcript.
    expect(session.getState().scope.document.map((item) => item.name)).toContain('main');
    await until(() => session.getState().status === 'idle', 'the document run to finish');
    expect(session.getState().output).toBe('editor ran\n');
    expect(workers).toHaveLength(1);
    expect(
        workers[0]!.messages.filter(
            (message) => message.kind === 'output' && message.text.includes('editor ran'),
        ),
    ).toHaveLength(1);
    session.dispose();
});

it('a declarations-only document changes scope without running anything', async () => {
    const { session, workers } = await sessionFor();
    const result = session.runDocument('fn helper(n: Int) { n + 1 }\n');
    expect(result).toEqual({ kind: 'activated', entry: false });
    // Nothing ran, so no worker was even created.
    expect(workers).toHaveLength(0);
    expect(session.getState().status).toBe('idle');
    expect(session.getState().scope.document).toMatchObject([{ name: 'helper', kind: 'function' }]);
    expect(session.getState().entries.at(-1)?.kind).toBe('document');
    expect(session.getState().entries.at(-1)?.result).toEqual({ kind: 'scope' });

    // The new scope is usable from the prompt.
    expect(await session.submit('helper(41)')).toBe('accepted');
    expect(session.getState().entries.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '42' },
    });
    session.dispose();
});

it('a failed strict check keeps the old document, ledger and scope usable', async () => {
    const { session } = await sessionFor();
    const good = 'fn helper(n: Int) { n + 1 }\n';
    expect(session.runDocument(good)).toEqual({ kind: 'activated', entry: false });
    expect(await session.submit('fn twice(n: Int) { helper(n) * 2 }')).toBe('accepted');
    expect(session.ledger).toHaveLength(1);

    const bad = 'fn helper(n: Int) { n +\n';
    const rejected = session.runDocument(bad);
    expect(rejected.kind).toBe('rejected');
    expect(session.getState().runError).toBeTruthy();
    // The snapshot was not activated, and the previous scope and ledger still work.
    expect(session.getState().activeSource).toBe(good);
    expect(session.ledger).toHaveLength(1);
    expect(session.getState().scope.document.map((item) => item.name)).toEqual(['helper']);
    expect(session.getState().entries.at(-1)?.result).toMatchObject({ kind: 'rejected' });
    expect(await session.submit('twice(3)')).toBe('accepted');
    expect(session.getState().entries.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '8' },
    });
    session.dispose();
});

it('rejects a Run all-or-nothing when a retained fragment no longer checks', async () => {
    const { session } = await sessionFor();
    const before = 'type Mouse := {name: String}\n';
    expect(session.runDocument(before)).toEqual({ kind: 'activated', entry: false });
    expect(
        await session.submit(
            'const june = Mouse.{name: "June"}\nfn mouseName(m: Mouse) { m.name }',
        ),
    ).toBe('accepted');
    expect(session.ledger).toHaveLength(1);

    const after = 'type Mouse := {name: String, age: Int}\n';
    const rejected = session.runDocument(after);
    expect(rejected.kind).toBe('rejected');
    if (rejected.kind === 'rejected') expect(rejected.message).toContain('cell 1');
    // Phase 3 is all-or-nothing: the whole update is rejected and the old scope stays.
    expect(session.getState().activeSource).toBe(before);
    expect(session.ledger).toHaveLength(1);
    expect(session.getState().scope.document).toMatchObject([{ name: 'Mouse', kind: 'type' }]);
    expect(await session.submit('mouseName(june)')).toBe('accepted');
    expect(session.getState().entries.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '"June"' },
    });
    session.dispose();
});

it('Reset clears the prompt ledger and history but keeps the document scope', async () => {
    const { session } = await sessionFor();
    const document = 'fn helper(n: Int) { n + 1 }\n';
    expect(session.runDocument(document)).toEqual({ kind: 'activated', entry: false });
    expect(await session.submit('fn answer() { helper(41) }')).toBe('accepted');
    expect(session.ledger).toHaveLength(1);

    session.reset();
    expect(session.ledger).toEqual([]);
    expect(session.getState().entries).toEqual([]);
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
    expect(session.runDocument(waiting)).toEqual({ kind: 'activated', entry: true });
    await until(() => session.getState().status === 'key', 'the document to wait for a key');

    // A document run and a cell are both rejected while the slot is busy.
    expect(session.runDocument(waiting)).toEqual({ kind: 'busy' });
    expect(await session.submit('1 + 2')).toBe('rejected');
    expect(session.getState().status).toBe('key');
    // Nothing was appended for the rejected submissions.
    expect(session.getState().entries.filter((entry) => entry.kind === 'cell')).toHaveLength(0);

    session.stop();
    await until(() => session.getState().status === 'idle', 'the run to stop');
    expect(session.getState().entries.at(-1)?.result).toMatchObject({ kind: 'stopped' });
    expect(await session.submit('1 + 2')).toBe('accepted');
    session.dispose();
});

it('suspends a prompt cell at waitKey and resumes it with a key', async () => {
    const { session } = await sessionFor();
    const document = `// laminar: dual
app { pf: platform "./platforms/demo-io" }
import pf.Console

fn main() {
    ()
}
`;
    // Load the platform scope without running the entry.
    expect(session.runDocument(document, { execute: false })).toEqual({
        kind: 'activated',
        entry: true,
    });
    expect(session.getState().entries.at(-1)?.result).toEqual({ kind: 'loaded' });

    const pending = session.submit('try { Console.waitKey(5000) } catch { IoError(_) -> "" }');
    await until(() => session.getState().status === 'key', 'the cell to wait for a key');
    // The key answers the suspension; keys never reach the prompt draft.
    session.sendKey('q');
    expect(await pending).toBe('accepted');
    await until(() => session.getState().status === 'idle', 'the cell to finish');
    expect(session.getState().entries.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '"q"' },
    });
    session.dispose();
});

it('runs snake from the prompt after a document Run', async () => {
    const snake = readFileSync(new URL('../examples/snake.lm', import.meta.url), 'utf8');
    const { session } = await sessionFor();
    expect(session.runDocument(snake)).toEqual({ kind: 'activated', entry: true });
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
    expect(session.getState().entries.at(-1)?.result).toMatchObject({
        kind: 'outcome',
        outcome: { kind: 'value', value: '0', type: 'Int' },
    });
    session.dispose();
});
