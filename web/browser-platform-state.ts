// The React-free half of a browser platform view. Events, snapshots, arguments and suspension
// payloads cross the worker boundary via structured clone; only the selected platform reads them.

import { defaultPlatformId } from '../src/platform.ts';

export {
    consolePlatformReducer,
    type BrowserPlatformReducer,
    type BrowserPlatformSuspension,
    type ConsolePlatformEvent,
    type ConsolePlatformState,
    type TerminalSuspension,
} from '../src/browser-platform.ts';

import {
    consolePlatformReducer,
    type BrowserPlatformReducer,
    type BrowserPlatformSuspension,
    type ConsolePlatformEvent,
    type ConsolePlatformState,
} from '../src/browser-platform.ts';

export const demoIoPlatformId = 'local:demo-io';
export const textGamePlatformId = 'local:text-game';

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

export interface TextGamePlatformState extends ConsolePlatformState {
    frame: string;
}

export type TextGamePlatformEvent = ConsolePlatformEvent | { kind: 'frame'; text: string };

/**
 * The text game owns its clock in the view, so the reducer has no `terminal`: the driver reports
 * `suspended` and the dedicated pane answers each `frame` request. A frame is transient — Begin
 * (a new run) clears it, and nothing about it is snapshotted into the next worker.
 */
export const textGamePlatformReducer: BrowserPlatformReducer<
    TextGamePlatformState,
    TextGamePlatformEvent
> = {
    initial: () => ({ frame: '' }),
    begin: () => ({ frame: '' }),
    snapshot: () => ({}),
    reduce(state, event) {
        if (event.kind === 'exit') return { ...state, exitStatus: event.status };
        if (event.kind !== 'frame') return state;
        return { ...state, frame: event.text };
    },
};

/** The last complete frame, for the dedicated view and its tests. */
export function textGameFrame(state: unknown): string {
    return (state as TextGamePlatformState).frame;
}

const reducers = new Map<string, BrowserPlatformReducer>([
    [defaultPlatformId, consolePlatformReducer],
    [demoIoPlatformId, demoIoPlatformReducer],
    [textGamePlatformId, textGamePlatformReducer],
]);

export const browserPlatformReducer = (id: string) => reducers.get(id);

/** Files in the demo I/O platform state. */
export function demoIoFiles(state: unknown): ReadonlyMap<string, Uint8Array> {
    return (state as DemoIoPlatformState).files;
}
