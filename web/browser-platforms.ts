// Worker-safe host registry. Platform packages select hosts by their manifest IDs, not their
// installation paths; no host implementation or React view is loaded from user source.
import { defaultPlatformId } from '../src/platform.ts';
import {
    consolePlatformReducer,
    type BrowserPlatformContext,
    type BrowserPlatformHost,
    type BrowserPlatformReducer,
    type BrowserPlatformRun,
} from '../src/browser-platform.ts';
// Re-exported for the workers and drivers, which reach the contract through the registry.
export type { BrowserPlatformContext, BrowserPlatformHost, BrowserPlatformRun };

import {
    textGamePlatformId,
    textGamePlatformReducer,
    type ConsolePlatformEvent,
    type TextGamePlatformEvent,
} from './browser-platform-state.ts';
import { demoIoPlatformReducer } from '../examples/platforms/demo-io/host/browser/state.ts';
import { textGameForeign, textGameHostOperations } from './text-game-host.ts';
import { browserHost as demoIoBrowserHost } from '../examples/platforms/demo-io/host/browser/host.ts';

export { defaultPlatformId, textGamePlatformId };

/**
 * Why a platform application cannot run in the browser. The host registry decides which
 * platforms are runnable; everything else is compile-only.
 */
export const noBrowserHostMessage = (platform: string) =>
    `\`${platform}\` has no browser host; Generated source and the IR tabs still work`;

const consoleHost = ({ emit }: BrowserPlatformContext): BrowserPlatformRun => ({
    finishDocument(value, hasPlatform) {
        emit({
            kind: 'exit',
            status: hasPlatform ? Number(value) : 0,
        } satisfies ConsolePlatformEvent);
    },
});

const reducers = new Map<string, BrowserPlatformReducer>([
    [defaultPlatformId, consolePlatformReducer],
    ['local:demo-io', demoIoPlatformReducer],
    [textGamePlatformId, textGamePlatformReducer],
]);

/** The React-free reducer of a platform, by manifest id. */
export const browserPlatformReducer = (id: string): BrowserPlatformReducer | undefined =>
    reducers.get(id);

const hosts = new Map<string, BrowserPlatformHost>();

/** Register a built-in host (also usable by the isolated test worker). */
export function registerBrowserPlatform(host: BrowserPlatformHost) {
    if (hosts.has(host.id)) throw new Error(`Duplicate browser platform: ${host.id}`);
    hosts.set(host.id, host);
}

export const browserPlatform = (id: string): BrowserPlatformHost | undefined => hosts.get(id);

registerBrowserPlatform({ id: defaultPlatformId, createHost: consoleHost });
// The platform's manifest id; the host lives with its package (phase 3 generates this from it).
registerBrowserPlatform({ id: 'local:demo-io', ...demoIoBrowserHost });
registerBrowserPlatform({
    id: textGamePlatformId,
    engines: ['reference', 'ts'],
    createHost(context) {
        const { emit, suspend, operations } = context;
        const show = (text: string) =>
            emit({ kind: 'frame', text } satisfies TextGamePlatformEvent);
        return {
            // `finishDocument` publishes the entry's exit status through the console event.
            ...consoleHost(context),
            foreign: textGameForeign(operations, show),
            hostOperations: textGameHostOperations(show, suspend),
        };
    },
});
