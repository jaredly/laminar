// The React-free half of the `local:image-draw` browser view. Events and state cross the worker
// boundary via structured clone. This module imports only `src/`: no React and no DOM.
import { type BrowserPlatformReducer, type ConsolePlatformEvent } from '@/src/browser-platform.ts';

/** The last presented frame, the diagnostics the program reported, and the exit status. */
export interface ImageDrawPlatformState {
    pixels?: { width: number; height: number; rgba: Uint8Array };
    reports: readonly string[];
    exitStatus?: number;
}

/**
 * `pixels` carries one complete RGBA surface per `present`, never a per-pixel event; `report`
 * carries one diagnostic line from `Driver.report`.
 */
export type ImageDrawPlatformEvent =
    | ConsolePlatformEvent
    | { kind: 'pixels'; width: number; height: number; rgba: Uint8Array }
    | { kind: 'report'; text: string };

/**
 * A run owns its frame and diagnostics, so Begin clears them (including the previous exit
 * status) and keeps whatever persistent state the view holds. There is no worker snapshot: the
 * canvas is a result of this run, not an input to the next.
 */
export const imageDrawPlatformReducer: BrowserPlatformReducer<
    ImageDrawPlatformState,
    ImageDrawPlatformEvent
> = {
    initial: () => ({ reports: [] }),
    begin: (state) => ({
        ...state,
        pixels: undefined,
        reports: [],
        exitStatus: undefined,
    }),
    reduce(state, event) {
        if (event.kind === 'exit') return { ...state, exitStatus: event.status };
        if (event.kind === 'pixels')
            return {
                ...state,
                pixels: { width: event.width, height: event.height, rgba: event.rgba },
            };
        if (event.kind === 'report') return { ...state, reports: [...state.reports, event.text] };
        return state;
    },
};
