import React from 'react';

import type { MemoryFiles } from './demo-io-host.ts';
import { ReplDriver, type ReplDriverStatus, type ReplDriverWorker } from './repl-driver.ts';

export type Status = ReplDriverStatus;

/** A fresh module worker per start: Stop and timeouts terminate it, so each run may need one. */
const createWorker = () =>
    new Worker(new URL('./repl.worker.ts', import.meta.url), {
        type: 'module',
    }) as unknown as ReplDriverWorker;

/**
 * Runs the reference evaluator in a worker, showing its streamed output and collecting its input.
 * The panel layout and return shape are unchanged; `ReplDriver` owns the operation, worker, timers
 * and file synchronization, so the prompt can reuse it in the next phase.
 */
export function useProgram(files: MemoryFiles) {
    const [driver] = React.useState(() => new ReplDriver({ createWorker, files }));
    const state = React.useSyncExternalStore(driver.subscribe, driver.getState);
    React.useEffect(() => () => driver.dispose(), [driver]);

    return {
        output: state.output,
        result: state.result,
        typeErrors: state.typeErrors,
        status: state.status,
        start: driver.startDocument,
        stop: driver.stop,
        reset: driver.reset,
        sendLine: driver.sendLine,
        sendKey: driver.sendKey,
    };
}
