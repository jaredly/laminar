import {
    gameHostPlatform,
    type HostBuildReply,
    type HostBuildRequest,
    type HostDiagnostic,
    type HostRunnerReply,
} from './host-draft.ts';
import { isGameHostEvent } from './host-runner-events.ts';
import type { ReplDriverWorker } from './repl-driver.ts';
import type { ReplWorkerMessage } from './repl-protocol.ts';

// The bootstrap owns only the two private ports, and the iframe has a fresh opaque origin.
const frameDocument = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<script>
addEventListener('message', function start(event) {
    if (event.source !== parent || event.data.kind !== 'start') return;
    removeEventListener('message', start);
    const { source, client, build } = event.data;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
        // The runner is a self-contained classic script for the opaque origin.
        const worker = new Worker(url);
        // Keep the blob available until the browser has started the worker.
        const started = () => {
            URL.revokeObjectURL(url);
            worker.removeEventListener('error', failed);
            worker.postMessage({ client, build }, [client, build]);
        };
        const failed = (event) => {
            URL.revokeObjectURL(url);
            client.postMessage({ kind: 'load-error', message: event.message || 'The isolated worker failed to start.' });
            event.preventDefault();
        };
        worker.addEventListener('message', started, { once: true });
        worker.addEventListener('error', failed, { once: true });
    } catch (error) {
        URL.revokeObjectURL(url);
        client.postMessage({ kind: 'load-error', message: String(error) });
    }
});
</script>`;

type HostBuild = { worker: ReplDriverWorker } | { diagnostics: HostDiagnostic[] };

const timeout = 20_000;

/** Build on demand and preflight a fresh isolated worker. The page never receives its code. */
export async function buildGameHost(source: string, signal: AbortSignal): Promise<HostBuild> {
    const { default: runner } = await import('virtual:playground-host-runner');
    signal.throwIfAborted();

    const client = new MessageChannel();
    const build = new MessageChannel();
    const builder = new Worker(new URL('./host-build.worker.ts', import.meta.url), {
        type: 'module',
    });
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.title = 'Isolated game worker';
    frame.sandbox.add('allow-scripts');
    frame.srcdoc = frameDocument;
    let terminated = false;
    let loaded = false;
    const worker: ReplDriverWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage: (request) => client.port1.postMessage(request),
        terminate() {
            if (terminated) return;
            terminated = true;
            builder.terminate();
            client.port1.close();
            client.port2.close();
            build.port1.close();
            build.port2.close();
            frame.remove();
        },
    };

    return new Promise<HostBuild>((resolve, reject) => {
        const clean = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
            builder.terminate();
            frame.onload = null;
        };
        const fail = (diagnostics: HostDiagnostic[]) => {
            clean();
            worker.terminate();
            resolve({ diagnostics });
        };
        const abort = () => {
            clean();
            worker.terminate();
            reject(signal.reason);
        };
        const timer = setTimeout(
            () => fail([{ message: 'The host build or load timed out.' }]),
            timeout,
        );
        signal.addEventListener('abort', abort, { once: true });
        builder.onerror = (event) =>
            fail([{ message: event.message || 'The host build worker failed.' }]);
        builder.onmessage = (event: MessageEvent<HostBuildReply>) => {
            if (event.data.diagnostics.length) fail(event.data.diagnostics);
        };
        client.port1.onmessageerror = (event) => {
            if (loaded) worker.onmessageerror?.(event);
            else fail([{ message: 'The isolated runner sent an unreadable message.' }]);
        };
        client.port1.onmessage = ({ data }: MessageEvent<HostRunnerReply | ReplWorkerMessage>) => {
            if (terminated) return;
            if (data.kind === 'ready' && !loaded) {
                loaded = true;
                clean();
                resolve({ worker });
            } else if (data.kind === 'load-error' && !loaded) {
                fail([{ message: data.message }]);
            } else if (
                loaded &&
                data.kind !== 'ready' &&
                data.kind !== 'load-error' &&
                (data.kind !== 'platform' || isGameHostEvent(data.event)) &&
                (data.kind !== 'platform-selected' || data.platform === gameHostPlatform) &&
                (data.kind !== 'suspended' || data.suspension.kind === 'frame')
            ) {
                worker.onmessage?.({ data });
            }
        };
        frame.onload = () => {
            if (terminated) return;
            try {
                frame.contentWindow!.postMessage(
                    { kind: 'start', source: runner, client: client.port2, build: build.port2 },
                    '*',
                    [client.port2, build.port2],
                );
                builder.postMessage({ source, runner: build.port1 } satisfies HostBuildRequest, [
                    build.port1,
                ]);
            } catch (error) {
                fail([{ message: String(error) }]);
            }
        };
        document.body.append(frame);
    });
}
