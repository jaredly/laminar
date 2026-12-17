import { CheckerClient, checkerPreparer, type CheckerWorkerLike } from '../web/checker-client.ts';
import { createChecker } from '../web/checker-core.ts';
import type { CheckerReply, CheckerRequest } from '../web/checker-protocol.ts';
import type { ReplDriverWorker } from '../web/repl-driver.ts';
// Registers the bundled platforms the checker resolves, as the worker entry does.
import '../web/bundled-platform-files.ts';

/**
 * The checker worker run in this process: requests and replies cross a `structuredClone` and are
 * delivered as microtasks, like a real worker's. Pass it as a session's `createPreparer`. Every
 * request the page posted is kept in `requests`.
 */
export function inProcessChecker(options: { timeoutMs?: number } = {}) {
    const requests: CheckerRequest[] = [];
    const checker = createChecker();
    let spawned = 0;
    const client = new CheckerClient(() => {
        spawned++;
        let stopped = false;
        const worker: CheckerWorkerLike = {
            onmessage: null,
            onerror: null,
            onmessageerror: null,
            postMessage(request) {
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
            postMessage(request) {
                if (!stopped) self.onmessage?.({ data: structuredClone(request) });
            },
            terminate() {
                stopped = true;
            },
        };
        const self = {
            onmessage: null as ((event: { data: CheckerRequest }) => void) | null,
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
