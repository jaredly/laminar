// The one long-lived checker: inspection views and the check half of Run. It lives for the page
// and answers one request at a time, so its caches (checked dependency units and whole results)
// persist between edits. The client restarts it only when a request runs past the time limit.
import './bundled-platform-files.ts';
import { createChecker } from './checker-core.ts';
import type { CheckerReply, CheckerRequest, CheckerRequestBody } from './checker-protocol.ts';

const checker = createChecker();

self.onmessage = (event: MessageEvent<CheckerRequest>) => {
    const { id, ...request } = event.data;
    self.postMessage({
        id,
        ...checker.handle(request as CheckerRequestBody),
    } satisfies CheckerReply);
};
