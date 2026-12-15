import React from 'react';

import type { MemoryFiles } from './demo-io-host.ts';
import type { ReplDocumentEngine } from './repl-protocol.ts';
import { ReplDriver, type ReplDriverStatus, type ReplDriverWorker } from './repl-driver.ts';

export type Status = ReplDriverStatus;

/** A fresh module worker per start: Stop and timeouts terminate it, so each run may need one. */
const createWorker = () =>
    new Worker(new URL('./repl.worker.ts', import.meta.url), {
        type: 'module',
    }) as unknown as ReplDriverWorker;

/** Run a standalone document through the same worker protocol as the session. */
export function useProgram(files: MemoryFiles, engine: ReplDocumentEngine = 'reference') {
    const [driver] = React.useState(
        () =>
            new ReplDriver({
                createWorker,
                files,
                // Large compiled renders can take longer than the interactive interpreter budget.
                ...(engine === 'compiled' && { timeoutMs: 120_000 }),
            }),
    );
    const state = React.useSyncExternalStore(driver.subscribe, driver.getState);
    React.useEffect(() => () => driver.dispose(), [driver]);

    return {
        output: state.output,
        result: state.result,
        typeErrors: state.typeErrors,
        status: state.status,
        start: (source: string) => driver.startDocument(source, undefined, engine),
        stop: driver.stop,
        reset: driver.reset,
        sendLine: driver.sendLine,
        sendKey: driver.sendKey,
    };
}
