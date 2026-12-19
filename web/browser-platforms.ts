// Worker-safe host registry. Platform packages select hosts by their manifest IDs, not their
// installation paths; no host implementation or React view is loaded from user source. The hosts
// and reducers are generated from the platform packages by `bun run web:platforms`.
export { defaultPlatformId } from '../src/platform/manifest.ts';
import { defaultPlatformId } from '../src/platform/manifest.ts';
import {
    consolePlatformReducer,
    type BrowserPlatformContext,
    type BrowserPlatformHost,
    type BrowserPlatformReducer,
    type BrowserPlatformRun,
    type ConsolePlatformEvent,
} from '../src/browser-platform.ts';
import { generatedBrowserHosts } from './browser-platforms.generated.ts';
// Re-exported for the workers and drivers, which reach the contract through the registry.
export type { BrowserPlatformContext, BrowserPlatformHost, BrowserPlatformRun };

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
    ...generatedBrowserHosts.map((host) => [host.id, host.reducer] as const),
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
for (const { package: _package, ...host } of generatedBrowserHosts) registerBrowserPlatform(host);
