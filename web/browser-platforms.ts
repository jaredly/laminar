// Worker-safe host registry. Platform packages select hosts by their manifest IDs, not their
// installation paths; no host implementation or React view is loaded from user source.
import type { HostRequest } from '../src/eval-tasks.ts';
import type { ForeignOperation } from '../src/eval-typed.ts';
import { defaultPlatformId } from '../src/platform.ts';
import type { ReplCellEngine } from './repl-protocol.ts';
import {
    demoIoPlatformId,
    textGamePlatformId,
    type ConsolePlatformEvent,
    type DemoIoPlatformEvent,
    type TextGamePlatformEvent,
} from './browser-platform-state.ts';
import { demoIoForeign, demoIoHostOperations } from './demo-io-host.ts';
import { textGameForeign, textGameHostOperations } from './text-game-host.ts';

export { defaultPlatformId, demoIoPlatformId, textGamePlatformId };

export interface BrowserPlatformContext {
    stdout(text: string): void;
    emit(event: unknown): void;
    suspend(kind: string, payload?: unknown): Extract<HostRequest, { op: 'platform' }>;
    operations: readonly { id: string }[];
    /** State persisted by the platform view across operations, not shared with other hosts. */
    snapshot: unknown;
    /** Opaque arguments passed by the initiating view to start a document run. */
    args: unknown;
}

export interface BrowserPlatformRun {
    foreign?: ReadonlyMap<string, ForeignOperation>;
    hostOperations?: Record<string, (...args: any[]) => unknown>;
    /** Publish platform-owned completion state; the REPL formats standalone values itself. */
    finishDocument?(value: unknown, hasPlatform: boolean): void;
}

export interface BrowserPlatformHost {
    id: string;
    /** When omitted, the host can run on every in-browser engine. */
    engines?: readonly ReplCellEngine[];
    createHost(context: BrowserPlatformContext): BrowserPlatformRun;
}

const consoleHost = ({ emit }: BrowserPlatformContext): BrowserPlatformRun => ({
    finishDocument(value, hasPlatform) {
        emit({
            kind: 'exit',
            status: hasPlatform ? Number(value) : 0,
        } satisfies ConsolePlatformEvent);
    },
});

const hosts = new Map<string, BrowserPlatformHost>();

/** Register a built-in host (also usable by the isolated test worker). */
export function registerBrowserPlatform(host: BrowserPlatformHost) {
    if (hosts.has(host.id)) throw new Error(`Duplicate browser platform: ${host.id}`);
    hosts.set(host.id, host);
}

export const browserPlatform = (id: string): BrowserPlatformHost | undefined => hosts.get(id);

registerBrowserPlatform({ id: defaultPlatformId, createHost: consoleHost });
registerBrowserPlatform({
    id: demoIoPlatformId,
    engines: ['reference', 'ts'],
    createHost(context) {
        const { snapshot, emit, suspend, stdout, operations } = context;
        const paths = new Map<string, Uint8Array>(snapshot instanceof Map ? snapshot : undefined);
        const files = {
            read: (path: string) => paths.get(path),
            write(path: string, bytes: Uint8Array) {
                paths.set(path, bytes);
                emit({ kind: 'file', path, bytes } satisfies DemoIoPlatformEvent);
            },
        };
        return {
            ...consoleHost(context),
            foreign: demoIoForeign(operations, files, undefined, suspend),
            hostOperations: demoIoHostOperations(stdout, files, { suspend }),
        };
    },
});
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
