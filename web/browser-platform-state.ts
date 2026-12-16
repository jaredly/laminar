// The React-free half of a browser platform view. Events, snapshots, arguments and suspension
// payloads cross the worker boundary via structured clone; only the selected platform reads them.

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

export const textGamePlatformId = 'local:text-game';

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
