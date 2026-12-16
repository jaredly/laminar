// The React-free half of the `demo-io` browser view. Events, snapshots and suspension payloads
// cross the worker boundary via structured clone. This module imports only `src/`: no React.

import {
    consolePlatformReducer,
    type BrowserPlatformReducer,
    type BrowserPlatformSuspension,
    type ConsolePlatformEvent,
    type ConsolePlatformState,
} from '../../../../../src/browser-platform.ts';

export function getDemoIoPrompt(suspension?: BrowserPlatformSuspension): string | undefined {
    const payload = suspension?.kind === 'input' ? suspension.payload : undefined;
    return payload &&
        typeof payload === 'object' &&
        'prompt' in payload &&
        typeof payload.prompt === 'string'
        ? payload.prompt
        : undefined;
}

export interface DemoIoPlatformState extends ConsolePlatformState {
    files: ReadonlyMap<string, Uint8Array>;
}

export type DemoIoPlatformEvent =
    | ConsolePlatformEvent
    | { kind: 'file'; path: string; bytes?: Uint8Array }
    | { kind: 'clear-files' };

export const demoIoPlatformReducer: BrowserPlatformReducer<
    DemoIoPlatformState,
    DemoIoPlatformEvent
> = {
    initial: () => ({ files: new Map() }),
    terminal: consolePlatformReducer.terminal,
    begin: ({ files }) => ({ files }),
    snapshot: ({ files }) => files,
    retainAfterStop: (event) => event.kind === 'file',
    reduce(state, event) {
        if (event.kind === 'exit') return { ...state, exitStatus: event.status };
        if (event.kind === 'clear-files') return { ...state, files: new Map() };
        if (event.kind !== 'file') return state;
        const files = new Map(state.files);
        if (event.bytes === undefined) files.delete(event.path);
        else files.set(event.path, event.bytes);
        return { ...state, files };
    },
};

/** Files in the demo I/O platform state. */
export function demoIoFiles(state: unknown): ReadonlyMap<string, Uint8Array> {
    return (state as DemoIoPlatformState).files;
}
