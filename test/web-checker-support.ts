import { CheckerClient, checkerPreparer, type CheckerWorkerLike } from '../web/checker-client.ts';
import { createChecker } from '../web/checker-core.ts';
import type { checkPlaygroundSource } from '../web/platform.ts';
import type { CheckerMessage, CheckerReply, CheckerRequest } from '../web/checker-protocol.ts';
import type { ReplDriverWorker } from '../web/repl-driver.ts';
// Registers the bundled platforms the checker resolves, as the worker entry does.
import '../web/bundled-platform-files.ts';

/**
 * The checker worker run in this process: requests and replies cross a `structuredClone` and are
 * delivered as microtasks, like a real worker's. Pass it as a session's `createPreparer`. Every
 * request the page posted is kept in `requests`.
 */
export function inProcessChecker(
    options: { timeoutMs?: number; checkSource?: typeof checkPlaygroundSource } = {},
) {
    const requests: CheckerRequest[] = [];
    const checker = createChecker(options.checkSource);
    let spawned = 0;
    const client = new CheckerClient(() => {
        spawned++;
        let stopped = false;
        const worker: CheckerWorkerLike = {
            onmessage: null,
            onerror: null,
            onmessageerror: null,
            postMessage(request) {
                if (request.kind === 'lsp-connect') return;
                const cloned = structuredClone(request);
                requests.push(cloned);
                const { id, ...body } = cloned;
                queueMicrotask(() => {
                    if (stopped) return;
                    const reply = structuredClone({ id, ...checker.handle(body) } as CheckerReply);
                    worker.onmessage?.({ data: reply });
                });
            },
            terminate() {
                stopped = true;
            },
        };
        return worker;
    }, options);
    return {
        client,
        checker,
        requests,
        /** Workers spawned so far. */
        spawned: () => spawned,
        createPreparer: checkerPreparer(client) as () => ReplDriverWorker,
    };
}

/** A `checkPlaygroundSource` wrapper that counts the checks that really run. */
export function countingCheck(check: typeof checkPlaygroundSource) {
    const counted = { checks: 0 };
    const wrapped = ((...args: Parameters<typeof checkPlaygroundSource>) => {
        counted.checks++;
        return check(...args);
    }) as typeof checkPlaygroundSource;
    return { counted, wrapped };
}

/**
 * Build a worker entry as an in-process bundle whose `checkPlaygroundSource` counts its calls in
 * `globalThis.__laminarChecks`, so a test can tell whether a run worker checked the document
 * itself. The bundle and the test share one global, so reset it before each measurement.
 */
export async function countingWorkerBundle(entry: string): Promise<string> {
    const build = await Bun.build({
        entrypoints: [new URL(`../web/${entry}`, import.meta.url).pathname],
        target: 'browser',
        format: 'iife',
        plugins: [
            {
                name: 'count-playground-checks',
                setup(build) {
                    build.onLoad({ filter: /web[\\/]platform\.ts$/ }, async ({ path }) => {
                        const text = await Bun.file(path).text();
                        const marker = 'export function checkPlaygroundSource(';
                        if (!text.includes(marker)) throw new Error('checkPlaygroundSource moved');
                        return {
                            loader: 'ts',
                            contents:
                                text.replace(marker, 'function checkPlaygroundSourceUncounted(') +
                                `
export function checkPlaygroundSource(
    ...args: Parameters<typeof checkPlaygroundSourceUncounted>
): ReturnType<typeof checkPlaygroundSourceUncounted> {
    const counter = globalThis as { __laminarChecks?: number };
    counter.__laminarChecks = (counter.__laminarChecks ?? 0) + 1;
    return checkPlaygroundSourceUncounted(...args);
}
`,
                        };
                    });
                },
            },
        ],
    });
    if (!build.success) throw new Error(`the ${entry} bundle failed to build`);
    return build.outputs[0]!.text();
}

/** Checks the counting bundles have run since the last reset. */
export const workerChecks = () => (globalThis as { __laminarChecks?: number }).__laminarChecks ?? 0;
export const resetWorkerChecks = () => {
    (globalThis as { __laminarChecks?: number }).__laminarChecks = 0;
};

/**
 * The same, but running a built bundle of `checker.worker.ts` (so a test can append platform
 * registrations to it, as it does for the run worker).
 */
export function bundledChecker(bundle: string, options: { timeoutMs?: number } = {}) {
    const client = new CheckerClient(() => {
        let stopped = false;
        const worker: CheckerWorkerLike = {
            onmessage: null,
            onerror: null,
            onmessageerror: null,
            postMessage(message) {
                if (stopped) return;
                // A language server port is transferred, not copied.
                const data = message.kind === 'lsp-connect' ? message : structuredClone(message);
                self.onmessage?.({ data });
            },
            terminate() {
                stopped = true;
            },
        };
        const self = {
            onmessage: null as ((event: { data: CheckerMessage }) => void) | null,
            postMessage(reply: CheckerReply) {
                const cloned = structuredClone(reply);
                queueMicrotask(() => {
                    if (!stopped) worker.onmessage?.({ data: cloned });
                });
            },
        };
        new Function('self', bundle)(self);
        return worker;
    }, options);
    return { client, createPreparer: checkerPreparer(client) as () => ReplDriverWorker };
}
