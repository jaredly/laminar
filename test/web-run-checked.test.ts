// Phase 6 of docs/done/playground-perf.md: a Run checks its document once, in the checker, and
// the run worker adopts that check instead of making its own.
import { expect, it } from 'bun:test';
import type { HotEvent, HotRequest } from '../src/hot/protocol.ts';
import { SourceRegistry } from '../src/sources.ts';
import { checkedRunOf, restoreChecked } from '../web/checked-run.ts';
import type { HotDriverWorker } from '../web/hot-driver.ts';
import { checkPlaygroundSource } from '../web/platform.ts';
import type { ReplDriverWorker } from '../web/repl-driver.ts';
import type { ReplDocumentRequest, ReplWorkerMessage } from '../web/repl-protocol.ts';
import type { ReplWorkerRequest } from '../web/repl-protocol.ts';
import { ReplSession } from '../web/repl-session.ts';
import { starterExamples } from '../web/starter-examples.ts';
import { createChecker } from '../web/checker-core.ts';
import { playgroundDocumentSummary } from '../web/platform.ts';
// Registers the bundled platforms the checker and both workers resolve.
import '../web/bundled-platform-files.ts';
import {
    countingCheck,
    countingWorkerBundle,
    inProcessChecker,
    resetWorkerChecks,
    workerChecks,
} from './web-checker-support.ts';

const replBundle = countingWorkerBundle('repl.worker.ts');
const hotBundle = countingWorkerBundle('hot.worker.ts');

/** A worker executed in-process; requests are cloned like `postMessage` does. */
function simulatedWorker<Request, Message>(bundle: string) {
    let stopped = false;
    const messages: Message[] = [];
    const requests: Request[] = [];
    const worker = {
        onmessage: null as ((event: { data: Message }) => void) | null,
        onerror: null,
        onmessageerror: null,
        postMessage(request: Request) {
            requests.push(request);
            if (!stopped) self.onmessage?.({ data: structuredClone(request) });
        },
        terminate() {
            stopped = true;
        },
    };
    const self = {
        onmessage: null as ((event: { data: Request }) => void) | null,
        postMessage(message: Message) {
            const cloned = structuredClone(message);
            messages.push(cloned);
            queueMicrotask(() => worker.onmessage?.({ data: cloned }));
        },
    };
    new Function('self', bundle)(self);
    return { worker, messages, requests };
}

async function waitFor(condition: () => boolean, message: string, timeoutMs = 8_000) {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${message}`);
        await Bun.sleep(1);
    }
}

/** A session whose checker counts real checks and whose run workers count their own. */
const sessionFor = async ({ hot: withHot = true } = {}) => {
    const repl = await replBundle;
    const hot = await hotBundle;
    const counting = countingCheck(checkPlaygroundSource);
    const checker = inProcessChecker({ checkSource: counting.wrapped });
    const replWorkers: ReturnType<typeof simulatedWorker<ReplWorkerRequest, ReplWorkerMessage>>[] =
        [];
    const hotWorkers: ReturnType<typeof simulatedWorker<HotRequest, HotEvent>>[] = [];
    const session = new ReplSession({
        createPreparer: checker.createPreparer,
        createWorker: () => {
            const made = simulatedWorker<ReplWorkerRequest, ReplWorkerMessage>(repl);
            replWorkers.push(made);
            return made.worker as unknown as ReplDriverWorker;
        },
        // Without a hot worker the reference and TS engines run one-shot too.
        ...(withHot
            ? {
                  createHotWorker: () => {
                      const made = simulatedWorker<HotRequest, HotEvent>(hot);
                      hotWorkers.push(made);
                      return made.worker as unknown as HotDriverWorker;
                  },
              }
            : {}),
        debounceMs: 0,
        timeoutMs: 5_000,
    });
    resetWorkerChecks();
    return { session, checker, replWorkers, hotWorkers, checks: () => counting.counted.checks };
};

const documentRequests = (workers: { requests: ReplWorkerRequest[] }[]) =>
    workers.flatMap((worker) =>
        worker.requests.flatMap((request) => (request.kind === 'document' ? [request] : [])),
    );

const tickPath = '/playground/tick.lm';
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

it('a checked run survives structuredClone and rebuilds its source registry', () => {
    // A platform document: sources are a registry, which loses its methods when cloned.
    const source = tickSource('tick');
    const checked = checkPlaygroundSource(source, { path: tickPath, typeErrors: 'strict' });
    expect(checked.sources).toBeInstanceOf(SourceRegistry);
    const run = checkedRunOf(checked, playgroundDocumentSummary(source, checked));
    const cloned = structuredClone(run);
    expect(cloned).toEqual(run);
    const restored = restoreChecked(cloned);
    expect(restored.sources).toBeInstanceOf(SourceRegistry);
    expect((restored.sources as SourceRegistry).list()).toEqual(
        (checked.sources as SourceRegistry).list(),
    );
    expect(restored.program).toEqual(checked.program);
    expect(restored.hosted).toEqual(checked.hosted);
    expect(restored.platform).toBe(true);

    // A document with no platform has a registry too, and it comes back the same way.
    const plain = checkPlaygroundSource('1 + 1', {}, false);
    const plainRun = structuredClone(
        checkedRunOf(plain, playgroundDocumentSummary('1 + 1', plain)),
    );
    expect((restoreChecked(plainRun).sources as SourceRegistry).list()).toEqual(
        (plain.sources as SourceRegistry).list(),
    );
});

it('the checker sends the checked program only for a document that will run', () => {
    const checker = createChecker();
    const run = checker.handle({ kind: 'check', source: tickSource('tick'), accepted: [] });
    expect(run.kind).toBe('prepared');
    if (run.kind === 'prepared') {
        expect(run.checked).toMatchObject({ platform: true, summary: { entry: true } });
        expect(run.checked?.summary).toEqual(run.document);
    }
    // No entry: only the scope is loaded, so there is nothing to run.
    const scope = checker.handle({ kind: 'check', source: 'fn double(n) { n * 2 }', accepted: [] });
    expect(scope).toMatchObject({ kind: 'prepared', document: { entry: false } });
    if (scope.kind === 'prepared') expect(scope.checked).toBeUndefined();
    // A platform with no browser host is compile-only.
    const server = checker.handle({
        kind: 'check',
        source: 'fn main() { 1 }',
        path: '/playground/examples/servers/server.lm',
        accepted: [],
    });
    if (server.kind === 'prepared') expect(server.checked).toBeUndefined();
    // A strict failure is a rejection, never a program.
    expect(
        checker.handle({ kind: 'check', source: 'fn main() { 1 + "a" }', accepted: [] }).kind,
    ).toBe('prepare-rejected');
});

it('select then Run checks the document once and the reference runner does not check', async () => {
    const { session, checker, hotWorkers, checks } = await sessionFor();
    session.setDocumentPath(tickPath);
    const source = tickSource('tick');
    // Selecting a document inspects it in the checker.
    const inspection = await checker.client.inspect({
        source,
        backend: 'reference',
        path: tickPath,
    });
    expect(inspection?.error).toBeUndefined();
    expect(checks()).toBe(1);

    expect(await session.runDocument(source, { engine: 'reference' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(
        () => session.getState().hot && session.getState().output.includes('tick 0'),
        'the live program',
    );
    // Still the inspection's one check, and the hot worker's `load` (which also starts its session
    // through the loader) adopted it.
    expect(checks()).toBe(1);
    expect(workerChecks()).toBe(0);
    const load = hotWorkers[0]!.requests.find((request) => request.kind === 'load');
    expect(load).toMatchObject({ checked: { platform: true } });

    // An explicit Run restarts the program on a fresh worker: the checker's cache answers it and
    // that worker adopts the program too.
    expect(await session.runDocument(source, { engine: 'reference' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(() => hotWorkers.length === 2, 'the restarted worker');
    await waitFor(
        () => hotWorkers[1]!.messages.some((message) => message.kind === 'ready'),
        'the restarted program',
    );
    expect(checks()).toBe(1);
    expect(workerChecks()).toBe(0);
    session.dispose();
});

it('the compiled TypeScript hot engine adopts the checked program too', async () => {
    const { session, checks, hotWorkers } = await sessionFor();
    session.setDocumentPath(tickPath);
    expect(await session.runDocument(tickSource('tick'), { engine: 'ts' })).toEqual({
        kind: 'activated',
        entry: true,
    });
    await waitFor(
        () => session.getState().hot && session.getState().output.includes('tick 0'),
        'the live TS program',
    );
    expect(checks()).toBe(1);
    expect(workerChecks()).toBe(0);
    expect(hotWorkers).toHaveLength(1);
    session.dispose();
});

it('a one-shot run adopts the checked program on every engine', async () => {
    const hello = starterExamples.hello.source;
    for (const engine of ['reference', 'ts', 'wasm'] as const) {
        const { session, checks, replWorkers } = await sessionFor({ hot: false });
        expect(await session.runDocument(hello, { engine })).toEqual({
            kind: 'activated',
            entry: true,
        });
        await waitFor(
            () =>
                session.getState().status === 'idle' &&
                session.getState().output.includes('Hello, world!'),
            `${engine} to print`,
        );
        expect(session.getState().document).toMatchObject({ status: 'finished', typeErrors: '' });
        const [request] = documentRequests(replWorkers);
        expect(request).toMatchObject({ engine, checked: { summary: { entry: true } } });
        expect(checks()).toBe(1);
        expect(workerChecks()).toBe(0);
        session.dispose();
    }
});

it('hands the run its arguments, and checks with the same ones', async () => {
    const { session, checker, replWorkers } = await sessionFor({ hot: false });
    const args = { options: ['one', 'two'] };
    await session.runDocument(starterExamples.hello.source, { engine: 'ts', args });
    await waitFor(() => session.getState().status === 'idle', 'the run');
    const check = checker.requests.find((request) => request.kind === 'check');
    expect(check).toMatchObject({ args });
    const [request] = documentRequests(replWorkers) as ReplDocumentRequest[];
    expect(request).toMatchObject({ args, checked: { platform: true } });
    session.dispose();
});

it('a run worker with no checked program still checks, once', async () => {
    const repl = await replBundle;
    const hot = await hotBundle;

    resetWorkerChecks();
    const one = simulatedWorker<ReplWorkerRequest, ReplWorkerMessage>(repl);
    one.worker.postMessage({
        kind: 'document',
        engine: 'ts',
        operation: 1,
        source: starterExamples.hello.source,
    });
    await waitFor(
        () => one.messages.some((message) => message.kind === 'document-complete'),
        'the document',
    );
    expect(workerChecks()).toBe(1);

    // The hot worker's load must not check a second time through the session's loader.
    resetWorkerChecks();
    const live = simulatedWorker<HotRequest, HotEvent>(hot);
    live.worker.postMessage({
        kind: 'load',
        request: 1,
        source: tickSource('tick'),
        path: tickPath,
    });
    await waitFor(() => live.messages.some((message) => message.kind === 'ready'), 'the load');
    expect(workerChecks()).toBe(1);

    // A full reload (the ledger replay path) asks the loader again and still hits the same check.
    resetWorkerChecks();
    const full = simulatedWorker<HotRequest, HotEvent>(hot);
    full.worker.postMessage({
        kind: 'load',
        request: 1,
        source: tickSource('tick'),
        path: tickPath,
        full: true,
        accepted: [],
    });
    await waitFor(() => full.messages.some((message) => message.kind === 'reloaded'), 'reload');
    expect(workerChecks()).toBe(1);
});

it('a hot edit is still checked by the running worker, not the checker', async () => {
    const { session, hotWorkers, checks } = await sessionFor();
    session.setDocumentPath(tickPath);
    await session.runDocument(tickSource('tick'));
    await waitFor(
        () => session.getState().hot && session.getState().output.includes('tick 0'),
        'the live program',
    );
    const before = checks();
    const edited = tickSource('step');
    session.setEditorSource(edited);
    await waitFor(() => session.getState().activeSource === edited, 'the hot swap');
    expect(checks()).toBe(before);
    expect(workerChecks()).toBe(1);
    expect(hotWorkers).toHaveLength(1);
    session.dispose();
});

it('a rejected document starts no runner', async () => {
    const { session, replWorkers, hotWorkers } = await sessionFor();
    const result = await session.runDocument('fn main() { 1 + "a" }', { engine: 'reference' });
    expect(result.kind).toBe('rejected');
    expect(replWorkers).toHaveLength(0);
    expect(hotWorkers).toHaveLength(0);
    expect(workerChecks()).toBe(0);
    session.dispose();
});
