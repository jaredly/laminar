import { expect, it } from 'bun:test';
import type { HotEvent, HotRequest } from '../src/hot/protocol.ts';
import type { ReplFragment, ReplOutcome } from '../src/repl.ts';
import { demoIoPlatformId } from '../examples/platforms/demo-io/host/browser/host.ts';
import { HotDriver, type HotDriverEnd, type HotDriverWorker } from '../web/hot-driver.ts';
// Registers the bundled platforms the worker's checker resolves.
import '../web/bundled-platform-files.ts';

/** The worker bundle, built once: importing `bundled-platform-files.ts` registers demo-io. */
const workerBundle = Bun.build({
    entrypoints: [new URL('../web/hot.worker.ts', import.meta.url).pathname],
    target: 'browser',
    format: 'iife',
}).then((build) => {
    if (!build.success) throw new Error('the hot worker bundle failed to build');
    return build.outputs[0]!.text();
});

/** A worker executed in-process: its replies are delivered as microtasks, like a real one's. */
function simulatedWorker(bundle: string) {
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
            // Messages already posted are delivered even if the worker is then terminated.
            queueMicrotask(() => worker.onmessage?.({ data: cloned }));
        },
    };
    new Function('self', bundle)(self);
    return { worker, messages, requests, terminated: () => stopped };
}

/** A raw worker for driving the protocol directly, without a client. */
function rawWorker(bundle: string) {
    const messages: HotEvent[] = [];
    const self = {
        onmessage: null as ((event: { data: HotRequest }) => void) | null,
        postMessage: (message: HotEvent) => messages.push(message),
    };
    new Function('self', bundle)(self);
    const send = (request: HotRequest) => self.onmessage?.({ data: request });
    return { send, messages };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Wait for a driver condition, allowing worker messages, pumps and key timers to run. */
async function until(condition: () => boolean, message = 'condition') {
    for (let attempts = 0; attempts < 1_000; attempts++) {
        if (condition()) return;
        await tick();
    }
    throw new Error(`timed out waiting for ${message}`);
}

const driverFor = async () => {
    const bundle = await workerBundle;
    const workers: ReturnType<typeof simulatedWorker>[] = [];
    const driver = new HotDriver({
        createWorker: () => {
            const made = simulatedWorker(bundle);
            workers.push(made);
            return made.worker;
        },
    });
    return { driver, workers };
};

/** A demo-io program that prints a label and pauses for a key; a long wait keeps it still. */
const tickSource = (label: string, wait = 60_000) => `app { pf: platform "./platforms/demo-io" }
import pf.Console

fn tick(n) {
    Console.print("${label} \${!n}")
    Console.waitKey(${wait})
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

const tickPath = '/playground/tick.lm';

/** Run one cell on the live program and resolve with its settle end. */
const evalCell = (driver: HotDriver, accepted: readonly ReplFragment[], id: string, text: string) =>
    new Promise<HotDriverEnd>((resolve) => driver.evalCell(accepted, { id, text }, resolve));

const outcomeOf = (end: HotDriverEnd): ReplOutcome | undefined =>
    end.kind === 'cell' ? end.outcome : undefined;

it('keeps one worker, appends cell output and hot-swaps a running body', async () => {
    const { driver, workers } = await driverFor();
    driver.start(tickSource('tick'), undefined, { path: tickPath });
    expect(driver.getState().status).toBe('running');
    await until(() => driver.getState().status === 'key', 'the first key wait');
    expect(driver.getState().output).toContain('tick 0');
    expect(driver.getState().platform).toBe(demoIoPlatformId);
    expect(workers).toHaveLength(1);
    const operation = driver.getState().operation!;

    // A declaration, then an expression that uses it, both on the running worker.
    const declared = outcomeOf(await evalCell(driver, [], 'twice', 'fn twice(n) { n * 2 }'));
    expect(declared).toMatchObject({ kind: 'declared' });
    const ledger = declared?.kind === 'declared' ? [declared.fragment] : [];

    const call = outcomeOf(await evalCell(driver, ledger, 'call', 'twice(21)'));
    expect(call).toMatchObject({ kind: 'value', value: '42', type: 'Int' });
    // The cell appended to the console instead of clearing the program's output.
    expect(driver.getState().output).toContain('tick 0');
    expect(workers).toHaveLength(1);

    // A body-only edit agrees; applying it keeps the suspended frame and its local.
    const checked = await driver.checkSwap(tickSource('step'), tickPath, ledger);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.disagreements).toEqual([]);
    const applied = await driver.applySwap(checked.token);
    expect(applied).toMatchObject({ ok: true });

    driver.sendKey('a', operation);
    await until(() => driver.getState().output.includes('step 1'), 'the swapped body');
    expect(workers).toHaveLength(1);

    // A parameter type change is a disagreement naming the live definition.
    const floats = await driver.checkSwap(floatTickSource('step'), tickPath, ledger);
    expect(floats.ok).toBe(true);
    if (!floats.ok) return;
    expect(floats.disagreements).toContainEqual(
        expect.objectContaining({ kind: 'definition', name: 'tick' }),
    );
    driver.stop();
    expect(driver.getState().status).toBe('idle');
    driver.dispose();
});

it('rechecks an unchanged document when a load switches to Pure', async () => {
    const { send, messages } = rawWorker(await workerBundle);
    const source = 'fn twice(x) { x + x }';
    send({ kind: 'load', request: 1, source });
    expect(messages.some((m) => m.kind === 'ready')).toBe(true);
    send({ kind: 'load', request: 2, source, pure: true });
    expect(messages.at(-1)).toMatchObject({
        kind: 'failed',
        request: 2,
        message: expect.stringContaining('use-after-move'),
    });
});

it('hot-reloads the compiled TypeScript engine: cells, body swaps and agreement', async () => {
    const { send, messages } = rawWorker(await workerBundle);
    const output = () =>
        messages.flatMap((message) => (message.kind === 'output' ? [message.text] : [])).join('');
    send({
        kind: 'load',
        request: 1,
        source: tickSource('tick'),
        path: tickPath,
        engine: 'ts',
    });
    await tick();

    expect(messages.find((message) => message.kind === 'ready')).toMatchObject({
        kind: 'ready',
        request: 1,
        platform: demoIoPlatformId,
        entry: true,
        status: { kind: 'running', platform: demoIoPlatformId, entry: true },
    });
    expect(output()).toContain('tick 0');
    const first = messages.find((message) => message.kind === 'suspended');
    expect(first).toMatchObject({
        kind: 'suspended',
        suspension: { kind: 'key', payload: { milliseconds: 60_000 } },
    });
    if (first?.kind !== 'suspended') return;

    // The running document keeps going while cells and swaps run on the same table.
    send({
        kind: 'eval',
        request: 9,
        accepted: [],
        cell: { id: 'twice', text: 'fn twice(n) { n * 2 }' },
    });
    const declared = messages.at(-1);
    expect(declared).toMatchObject({
        kind: 'cell-complete',
        request: 9,
        outcome: { kind: 'declared' },
    });
    const ledger =
        declared?.kind === 'cell-complete' && declared.outcome.kind === 'declared'
            ? [declared.outcome.fragment]
            : [];
    send({ kind: 'eval', request: 10, accepted: ledger, cell: { id: 'call', text: 'twice(21)' } });
    expect(messages.at(-1)).toMatchObject({
        kind: 'cell-complete',
        request: 10,
        outcome: { kind: 'value', value: '42', type: 'Int' },
    });
    expect(output()).toContain('tick 0');

    // A body-only edit agrees. Applying it keeps the suspended frame; its next iteration
    // resolves the swapped entry and prints the new body.
    send({
        kind: 'swap-check',
        request: 11,
        source: tickSource('step'),
        path: tickPath,
        accepted: ledger,
    });
    const checked = messages.at(-1);
    expect(checked).toMatchObject({
        kind: 'swap-checked',
        request: 11,
        disagreements: [],
    });
    if (checked?.kind !== 'swap-checked') return;
    send({ kind: 'swap-apply', request: 12, token: checked.token });
    expect(messages.at(-1)).toMatchObject({ kind: 'swapped', request: 12 });

    send({ kind: 'reply', request: first.request, value: 'b' });
    await tick();
    expect(output()).toContain('step 1');
    expect(output()).toContain('tick 0');

    // A parameter-type change disagrees conservatively and names the definition.
    send({
        kind: 'swap-check',
        request: 13,
        source: floatTickSource('step'),
        path: tickPath,
        accepted: ledger,
    });
    expect(messages.at(-1)).toMatchObject({
        kind: 'swap-checked',
        request: 13,
        disagreements: [expect.objectContaining({ kind: 'definition', name: 'tick' })],
    });

    // A cell fault leaves the document suspended and usable.
    send({
        kind: 'eval',
        request: 14,
        accepted: ledger,
        cell: { id: 'boom', text: 'panic("boom")' },
    });
    expect(messages.at(-1)).toMatchObject({
        kind: 'cell-complete',
        request: 14,
        outcome: { kind: 'error' },
    });
    send({ kind: 'status', request: 15 });
    expect(messages.at(-1)).toMatchObject({
        kind: 'status',
        status: { kind: 'suspended', platform: demoIoPlatformId, entry: true },
    });
    send({ kind: 'stop', request: 16 });
    expect(messages.at(-1)).toEqual({ kind: 'exit' });
});

it('reports a cell fault and keeps the program and its definitions usable', async () => {
    const { driver } = await driverFor();
    driver.start(tickSource('tick'), undefined, { path: tickPath });
    await until(() => driver.getState().status === 'key', 'the key wait');

    const boom = outcomeOf(await evalCell(driver, [], 'boom', 'panic("boom")'));
    expect(boom?.kind).toBe('error');

    const declared = outcomeOf(await evalCell(driver, [], 'twice', 'fn twice(n) { n * 2 }'));
    const ledger = declared?.kind === 'declared' ? [declared.fragment] : [];
    const call = outcomeOf(await evalCell(driver, ledger, 'after', 'twice(20)'));
    expect(call).toMatchObject({ kind: 'value', value: '40', type: 'Int' });
    // The fault did not stop the running program.
    expect(driver.getState().status).toBe('key');
    driver.stop();
    driver.dispose();
});

it('reports a completing document and keeps its output', async () => {
    const { driver } = await driverFor();
    const ends: HotDriverEnd[] = [];
    driver.start(
        `app { pf: platform "./platforms/demo-io" }
import pf.Console

fn main() {
    Console.print("done")
}
`,
        (end) => ends.push(end),
        { path: '/playground/done.lm' },
    );
    await until(() => driver.getState().status === 'idle', 'the document to finish');
    expect(driver.getState().output).toBe('done\n');
    expect(ends).toHaveLength(1);
    expect(ends[0]).toEqual({
        kind: 'document',
        result: { kind: 'platform' },
        typeErrors: '',
    });
    expect(driver.getState().platformState).toMatchObject({ exitStatus: 0 });
    driver.dispose();
});

it('speaks the raw protocol: load, suspension, reply and eval shapes', async () => {
    const { send, messages } = rawWorker(await workerBundle);
    send({ kind: 'load', request: 1, source: tickSource('tick'), path: tickPath });
    await tick();
    await tick();
    const ready = messages.find((message) => message.kind === 'ready');
    expect(ready).toMatchObject({
        kind: 'ready',
        request: 1,
        platform: demoIoPlatformId,
        entry: true,
        status: { kind: 'running', platform: demoIoPlatformId, entry: true },
    });
    expect(messages[0]).toEqual({ kind: 'platform-selected', platform: demoIoPlatformId });
    const output = messages.flatMap((message) => (message.kind === 'output' ? [message.text] : []));
    expect(output.join('')).toContain('tick 0');

    const suspended = messages.find((message) => message.kind === 'suspended');
    expect(suspended).toMatchObject({
        kind: 'suspended',
        suspension: { kind: 'key', payload: { milliseconds: 60_000 } },
    });
    if (suspended?.kind !== 'suspended') return;
    expect(suspended.request).toBeGreaterThan(0);

    const before = messages.length;
    send({ kind: 'reply', request: suspended.request, value: 'a' });
    await tick();
    await tick();
    const resumed = messages.slice(before);
    expect(
        resumed.flatMap((message) => (message.kind === 'output' ? [message.text] : [])).join(''),
    ).toContain('tick 1');
    expect(resumed.find((message) => message.kind === 'suspended')).toMatchObject({
        kind: 'suspended',
    });

    send({ kind: 'eval', request: 9, accepted: [], cell: { id: 'c1', text: '1 + 2' } });
    expect(messages.at(-1)).toEqual({
        kind: 'cell-complete',
        request: 9,
        cell: 'c1',
        outcome: {
            kind: 'value',
            value: '3',
            truncated: false,
            type: 'Int',
            declared: [],
        },
    });

    // Only the reference engine is hot in this landing.
    const failedAt = messages.length;
    send({ kind: 'load', request: 10, source: 'fn main() { () }', engine: 'wasm' });
    expect(messages.slice(failedAt)).toEqual([
        {
            kind: 'failed',
            request: 10,
            message: 'hot reload is not supported on wasm in this landing',
        },
    ]);
});

// --- A hot load carries the view's run input into the entry call (browser-platform phase 4) -----

const inputHotPlatformId = 'local:hot-input-fixture';

/** The view's bytes become a Laminar call the checked entry executes. */
const hotInputFixture = `
import { registerBundledPlatform } from './bundled-platforms.ts';
import { registerBrowserPlatform } from './browser-platforms.ts';

registerBundledPlatform('hot-input-fixture', {
    'platform.json': JSON.stringify({
        schemaVersion: 1,
        id: '${inputHotPlatformId}',
        root: '.',
        modules: [],
        entries: ['boot'],
        link: { imports: [], source: 'entry.lm' },
        adapters: [{
            id: '${inputHotPlatformId}/ts-node',
            profile: 'ts-node',
            abiVersion: 1,
            operations: {},
            exports: { boot: 'boot' },
        }],
    }),
    'platform.lm': 'platform "${inputHotPlatformId}"\\nrequires {\\n    type Config derives schema\\n    main :: (Config) => ()\\n}\\nexposes []\\n',
    'entry.lm': 'fn boot(): Int { 0 }\\nfn configured(n: Int): Int { n }\\n',
});
registerBrowserPlatform({
    id: '${inputHotPlatformId}',
    createHost({ emit }) {
        return { finishDocument(value) { emit({ kind: 'exit', status: Number(value) }); } };
    },
    entryCall(args) {
        const bytes = args instanceof Uint8Array ? args : new Uint8Array();
        let n = bytes.length;
        for (const byte of bytes) n = (n + byte) % 1000;
        return \`configured(\${n})\`;
    },
});
`;

const inputHotBundle = Bun.build({
    entrypoints: [new URL('../web/hot.worker.ts', import.meta.url).pathname],
    target: 'browser',
    format: 'iife',
    plugins: [
        {
            name: 'hot-input-fixture',
            setup(build) {
                build.onLoad({ filter: /hot\.worker\.ts$/ }, async ({ path }) => ({
                    loader: 'ts',
                    contents: (await Bun.file(path).text()) + hotInputFixture,
                }));
            },
        },
    ],
}).then((build) => {
    if (!build.success) throw new Error('the fixture hot worker bundle failed to build');
    return build.outputs[0]!.text();
});

const inputHotSource = `app { pf: platform "./platforms/hot-input-fixture" }
type Config := {size: Int}
impl Config {
    derive schema
}
fn main(config: Config) {
    ()
}
`;

/** The exit statuses the fixture host published through platform events. */
const publishedExits = (messages: HotEvent[]) =>
    messages.flatMap((message) =>
        message.kind === 'platform' &&
        message.event !== null &&
        typeof message.event === 'object' &&
        'kind' in message.event &&
        message.event.kind === 'exit' &&
        'status' in message.event
            ? [Number(message.event.status)]
            : [],
    );

it("checks a hot load with the view's arguments, even after an argless load", async () => {
    const { send, messages } = rawWorker(await inputHotBundle);
    const path = '/playground/hot-input.lm';
    send({ kind: 'load', request: 1, source: inputHotSource, path });
    await until(
        () => messages.some((message) => message.kind === 'document-complete'),
        'the argless load',
    );
    // No arguments means the platform's harmless empty call.
    expect(publishedExits(messages)).toEqual([0]);

    // The same source and path with a fresh copy of the bytes must not reuse the argless check.
    send({
        kind: 'load',
        request: 2,
        source: inputHotSource,
        path,
        args: Uint8Array.of(10, 20, 30),
    });
    await until(
        () => messages.filter((message) => message.kind === 'document-complete').length === 2,
        'the load with arguments',
    );
    expect(publishedExits(messages)).toEqual([0, 63]);
    expect(
        messages.find((message) => message.kind === 'ready' && message.request === 2),
    ).toMatchObject({ entry: true });
});

/**
 * A worker whose program waits for one frame at a time, as text-game does. Each reply resumes
 * the program, which suspends again, until `cycles` replies have come back. With zero cycles the
 * first frame is never answered.
 */
function frameWorker(cycles: number) {
    let suspensions = 0;
    let replies = 0;
    const emit = (event: HotEvent) => queueMicrotask(() => worker.onmessage?.({ data: event }));
    const suspend = () =>
        emit({
            kind: 'suspended',
            request: ++suspensions,
            suspension: { kind: 'frame', payload: { milliseconds: 125 } },
        });
    const worker: HotDriverWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(message) {
            if (message.kind === 'load') suspend();
            else if (message.kind === 'reply' && ++replies < cycles) suspend();
        },
        terminate() {},
    };
    return { worker, replies: () => replies };
}

it('publishes no suspended status across 50 immediate suspend/reply cycles', async () => {
    const cycles = 50;
    const { worker, replies } = frameWorker(cycles);
    const driver = new HotDriver({ createWorker: () => worker });
    const seen: string[] = [];
    // The view answers each frame as it arrives, here at once.
    let answered = 0;
    driver.subscribe(() => {
        seen.push(driver.getState().status);
        const pending = driver.getState().suspension;
        if (!pending || pending.request <= answered) return;
        answered = pending.request;
        queueMicrotask(() => driver.send(pending, []));
    });
    driver.start(tickSource('frame'), undefined, { path: tickPath });
    await until(() => replies() === cycles, 'the 50th frame reply');
    // Outlast the debounce: a suspension the driver answered must not publish after the fact.
    await Bun.sleep(400);
    expect(seen.filter((status) => status !== 'running')).toEqual([]);
    expect(driver.getState().status).toBe('running');
    expect(driver.getState().suspension).toBeUndefined();
});

it('shows suspended once an unanswered frame wait outlasts the debounce', async () => {
    const { worker } = frameWorker(0);
    const driver = new HotDriver({ createWorker: () => worker });
    driver.start(tickSource('frame'), undefined, { path: tickPath });
    await Bun.sleep(400);
    expect(driver.getState()).toMatchObject({
        status: 'suspended',
        suspension: { kind: 'frame' },
    });
});
