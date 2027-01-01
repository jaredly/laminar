import type { ReplWorkerRequest } from './repl-protocol.ts';
import { installReplWorker } from './repl-worker-runtime.ts';

installReplWorker({
    send: (message) => self.postMessage(message),
    receive: (receive) =>
        (self.onmessage = (event: MessageEvent<ReplWorkerRequest>) => receive(event.data)),
});
