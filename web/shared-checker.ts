import { CheckerClient, type CheckerWorkerLike } from './checker-client.ts';

let shared: CheckerClient | undefined;

/**
 * The page's checker. Inspection and Run's check share it, so its result cache lets a document
 * that was just inspected be checked for Run without checking it again. The worker is spawned on
 * first use.
 */
export function sharedChecker(): CheckerClient {
    return (shared ??= new CheckerClient(
        () =>
            new Worker(new URL('./checker.worker.ts', import.meta.url), {
                type: 'module',
            }) as unknown as CheckerWorkerLike,
    ));
}
