// Checks and runs one REPL cell per request, off the main thread. The worker keeps no session: the
// client sends the accepted declarations each time and terminates this worker to stop a cell.
import { runReplCell } from '../src/repl.ts';
import type { ReplRequest, ReplResponse } from './repl-protocol.ts';

self.onmessage = (event: MessageEvent<ReplRequest>) => {
    const { generation, id, accepted, cell } = event.data;
    const outcome = runReplCell(accepted, cell);
    self.postMessage({ generation, id, outcome } satisfies ReplResponse);
};
