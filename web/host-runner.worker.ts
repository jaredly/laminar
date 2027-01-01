import type { BrowserPlatformHost } from '../src/browser-platform.ts';
import { gameHostPlatform, type HostRunnerReply } from './host-draft.ts';
import type { ReplWorkerRequest } from './repl-protocol.ts';
import { installReplWorker } from './repl-worker-runtime.ts';

self.addEventListener(
    'message',
    async (event: MessageEvent<{ client: MessagePort; build: MessagePort }>) => {
        const { client, build } = event.data;
        const send = client.postMessage.bind(client);
        let receive: ((message: ReplWorkerRequest) => void) | undefined;
        client.onmessage = (event: MessageEvent<ReplWorkerRequest>) => receive?.(event.data);
        const javascript = await new Promise<string>((resolve) => {
            build.onmessage = (event: MessageEvent<string>) => resolve(event.data);
        });
        build.close();
        const url = URL.createObjectURL(new Blob([javascript], { type: 'text/javascript' }));
        const revoke = URL.revokeObjectURL.bind(URL);
        try {
            const module: { browserHost?: Pick<BrowserPlatformHost, 'createHost'> } = await import(
                /* @vite-ignore */ url
            );
            const createHost = module.browserHost?.createHost;
            if (typeof createHost !== 'function')
                throw new Error('Export browserHost with a callable createHost.');
            installReplWorker({
                send,
                receive: (handler) => (receive = handler),
                host: { id: gameHostPlatform, createHost },
            });
            send({ kind: 'ready' } satisfies HostRunnerReply);
        } catch (error) {
            send({ kind: 'load-error', message: String(error) } satisfies HostRunnerReply);
        } finally {
            revoke(url);
        }
    },
    { once: true },
);

// The sandbox can release the runner's blob URL after the browser starts it.
self.postMessage({ kind: 'runner-started' });
