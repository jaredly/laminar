/** Persisted playground editor state: the base example in the URL, one draft in localStorage. */
import type { ProjectOverlay } from '../src/project-files.ts';
import { normalizeLineEndings } from './editor/sync.ts';

export const NEW_KEY = 'new';
export const NEW_PATH = '/playground/main.lm';

const STORAGE_KEY = 'laminar-playground-scratchpad';
const QUERY_PARAM = 'example';

type LegacyScratchpad = { base: string; code: string };
export type Scratchpad = {
    version: 2;
    base: string;
    activePath: string;
    pure: boolean;
    edits: ProjectOverlay;
};

export type DraftBase = {
    entryPath: string;
    pure: boolean;
    hasFile(path: string): boolean;
    /** Returns base text only for editable project files. */
    editableSource(path: string): string | undefined;
};

/** The URL selects a project. Only its own scratchpad can restore edits, mode, and selection. */
export function restoreScratchpad(
    queried: string | undefined,
    saved: Scratchpad | LegacyScratchpad | undefined,
    getBase: (id: string) => DraftBase | undefined,
): Scratchpad {
    const base =
        queried !== undefined && getBase(queried)
            ? queried
            : saved && getBase(saved.base)
              ? saved.base
              : 'hello';
    const project = getBase(base)!;
    const draft: Scratchpad = {
        version: 2,
        base,
        activePath: project.entryPath,
        pure: project.pure,
        edits: {},
    };
    if (saved?.base !== base) return draft;
    const v2 = 'version' in saved ? saved : undefined;
    const edits = 'code' in saved ? { [project.entryPath]: saved.code } : saved.edits;
    return {
        ...draft,
        pure: v2?.pure ?? draft.pure,
        activePath: v2 && project.hasFile(v2.activePath) ? v2.activePath : draft.activePath,
        edits: Object.fromEntries(
            Object.entries(edits).flatMap(([path, source]) => {
                const base = project.editableSource(path);
                const normalized = normalizeLineEndings(source);
                return base !== undefined && normalized !== normalizeLineEndings(base)
                    ? [[path, normalized]]
                    : [];
            }),
        ),
    };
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

export function readScratchpad(): Scratchpad | LegacyScratchpad | undefined {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw === null) return undefined;
        const value = JSON.parse(raw);
        if (typeof value?.base !== 'string') return undefined;
        if (
            value.version === 2 &&
            typeof value.activePath === 'string' &&
            typeof value.pure === 'boolean' &&
            value.edits !== null &&
            typeof value.edits === 'object' &&
            !Array.isArray(value.edits)
        ) {
            return {
                version: 2,
                base: value.base,
                activePath: value.activePath,
                pure: value.pure,
                edits: Object.fromEntries(
                    Object.entries(value.edits).filter(
                        (entry): entry is [string, string] => typeof entry[1] === 'string',
                    ),
                ),
            };
        }
        if ((value.version === undefined || value.version === 1) && typeof value.code === 'string')
            return { base: value.base, code: value.code };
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
