import './bundled-platform-files.ts';
import { inspectSource, type InspectRequest, type InspectResponse } from './inspect.ts';

self.onmessage = (event: MessageEvent<InspectRequest>) => {
    const { id, source, backend } = event.data;
    self.postMessage({ id, ...inspectSource(source, backend) } satisfies InspectResponse);
};
