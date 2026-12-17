/** Persisted playground editor state: the base example in the URL, one scratchpad in localStorage. */

/** The picker key for a scratchpad that is not based on any example. */
export const NEW_KEY = 'new';
export const NEW_PATH = '/playground/main.lm';

const STORAGE_KEY = 'laminar-playground-scratchpad';
const QUERY_PARAM = 'example';

export interface Scratchpad {
    /** The example key this scratchpad started from, or `NEW_KEY`. */
    base: string;
    code: string;
}

export function readQueryBase(): string | undefined {
    try {
        return new URLSearchParams(window.location.search).get(QUERY_PARAM) ?? undefined;
    } catch {
        return undefined;
    }
}

export function writeQueryBase(base: string): void {
    try {
        const url = new URL(window.location.href);
        url.searchParams.set(QUERY_PARAM, base);
        window.history.replaceState(null, '', url);
    } catch {
        // The URL is a convenience; the editor works without it.
    }
}

export function readScratchpad(): Scratchpad | undefined {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw === null) return undefined;
        const value: unknown = JSON.parse(raw);
        if (
            typeof value === 'object' &&
            value !== null &&
            typeof (value as Scratchpad).base === 'string' &&
            typeof (value as Scratchpad).code === 'string'
        )
            return value as Scratchpad;
    } catch {
        // Corrupt or unavailable storage reads as no scratchpad.
    }
    return undefined;
}

/** Only one scratchpad is kept; saving replaces it. */
export function writeScratchpad(scratchpad: Scratchpad): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(scratchpad));
    } catch {
        // Quota or privacy mode: edits just are not persisted.
    }
}

export function clearScratchpad(): void {
    try {
        window.localStorage.removeItem(STORAGE_KEY);
    } catch {
        // Nothing to clear.
    }
}
