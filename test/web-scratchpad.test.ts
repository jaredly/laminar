import { describe, expect, test } from 'bun:test';
import {
    readScratchpad,
    restoreScratchpad,
    writeScratchpad,
    type DraftBase,
    type Scratchpad,
} from '../web/scratchpad.ts';

const entry = '/playground/entry.lm';
const peer = '/playground/peer.lm';
const manifest = '/playground/platform.json';
const stale = '/playground/old-peer.lm';
const draftBase: DraftBase = {
    entryPath: entry,
    pure: false,
    hasFile: (path) => [entry, peer, manifest].includes(path),
    editableSource: (path) => (path === entry ? 'entry\n' : path === peer ? 'peer\n' : undefined),
};
const getBase = (id: string) => (id === 'hello' || id === 'demo' ? draftBase : undefined);
const draft = {
    version: 2,
    base: 'demo',
    pure: true,
    activePath: peer,
    edits: { [peer]: 'modified\r\n', [manifest]: '{}', [stale]: 'stale' },
} satisfies Scratchpad;

describe('playground scratchpad', () => {
    test('migrates a v1 entry edit and normalizes line endings', () => {
        expect(restoreScratchpad(undefined, { base: 'demo', code: 'first\r\n' }, getBase)).toEqual({
            version: 2,
            base: 'demo',
            pure: false,
            activePath: entry,
            edits: { [entry]: 'first\n' },
        });
    });

    test('keeps a matching peer draft and clears stale paths and read-only edits', () => {
        expect(restoreScratchpad('demo', draft, getBase)).toEqual({
            ...draft,
            edits: { [peer]: 'modified\n' },
        });
        expect(restoreScratchpad('demo', { ...draft, activePath: stale }, getBase).activePath).toBe(
            entry,
        );
        expect(
            restoreScratchpad('demo', { ...draft, activePath: manifest, edits: {} }, getBase),
        ).toEqual({ ...draft, activePath: manifest, edits: {} });
    });

    test('a valid URL wins over the saved project', () => {
        expect(restoreScratchpad('hello', draft, getBase)).toEqual({
            version: 2,
            base: 'hello',
            pure: false,
            activePath: entry,
            edits: {},
        });
        expect(restoreScratchpad('unlisted', draft, getBase).base).toBe('demo');
    });

    test('reads and writes v2 and tolerates inaccessible storage', () => {
        const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
        let value: string | null = JSON.stringify({ version: 1, base: 'demo', code: 'old draft' });
        let blocked = false;
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                get localStorage() {
                    if (blocked) throw new Error('Storage disabled');
                    return {
                        getItem: () => value,
                        setItem: (_key: string, newValue: string) => (value = newValue),
                    };
                },
            },
        });
        try {
            expect(readScratchpad()).toEqual({ base: 'demo', code: 'old draft' });
            writeScratchpad(draft);
            expect(readScratchpad()).toEqual(draft);
            blocked = true;
            expect(readScratchpad()).toBeUndefined();
            expect(() => writeScratchpad(draft)).not.toThrow();
        } finally {
            if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
            else Reflect.deleteProperty(globalThis, 'window');
        }
    });
});
