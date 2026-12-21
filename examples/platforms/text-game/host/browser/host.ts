// The browser and CLI host for the `local:text-game` platform. Worker-safe: this module imports
// only `src/` and local browser-host files, never React or the DOM.
//
// The application never sees the clock. It calls `Input.wait(fps)` and the host turns the frame
// rate into a `frame` suspension; whoever owns the timer answers with the keys that arrived in
// that window. `Screen.show` publishes one complete frame, which each front end replaces.
import { LaminarThrow } from '@/src/backends/ts/runtime.ts';
import type {
    BrowserPlatformContext,
    BrowserPlatformHost,
    BrowserPlatformRun,
    ConsolePlatformEvent,
} from '@/src/browser-platform.ts';
import type { HostRequest } from '@/src/eval-tasks.ts';
import type { TextGamePlatformEvent } from './state.ts';
import { parseSeedText } from '@/src/hot/timed-input.ts';

type Suspend = BrowserPlatformContext['suspend'];

/** The manifest id from `platform.json`; the playground's registries select hosts by it. */
export const textGamePlatformId = 'local:text-game';

/**
 * Design decision 4: the host takes the frame rate, not a duration. `fps == 0` is event-driven
 * (the frame ends at the first key); otherwise one frame lasts `max(1, round(1000 / fps))` ms, so
 * a very high rate still advances. The formula lives here because Laminar has no integer division
 * in this contract's unannotated driver.
 */
export function frameMilliseconds(fps: number): number {
    return fps === 0 ? 0 : Math.max(1, Math.round(1000 / fps));
}

const isKeyList = (reply: unknown): reply is string[] =>
    Array.isArray(reply) && reply.every((key) => typeof key === 'string');

/** xorshift32 (13, 17, 5), shared by every draw in a run, as in each backend's runtime. */
function randomSource(seed?: number) {
    const parsedSeed = parseSeedText(process.env.LAMINAR_SEED);
    return (bound: number) => {
        let state = 0;
        if (state === 0) state = (parsedSeed === 0 ? Date.now() : parsedSeed) >>> 0 || 2463534242;
        state = (state ^ (state << 13)) >>> 0;
        state = (state ^ (state >>> 17)) >>> 0;
        state = (state ^ (state << 5)) >>> 0;
        return state % bound;
    };
}

/** The canonical browser key names, as `KeyboardEvent.key` spells them. */
const namedKeys = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Enter',
    'Escape',
    'Tab',
    'Backspace',
    'Delete',
    'Home',
    'End',
    'PageUp',
    'PageDown',
]);

/** What the mapping needs from a `KeyboardEvent`; tests pass plain objects. */
export type TextGameKeyEvent = {
    key: string;
    ctrlKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
    /** A held key is delivered on every keydown, as the contract asks; this is not filtered. */
    repeat?: boolean;
};

/**
 * Browser conventions (design decision 7): named keys keep their `KeyboardEvent.key` spelling and
 * every other single character (including `" "`) is itself. Modifier-only events and Ctrl/Alt/Meta
 * chords are ignored; Shift is not, so shifted characters arrive as typed.
 */
export function textGameKey(event: TextGameKeyEvent): string | undefined {
    if (event.ctrlKey || event.altKey || event.metaKey) return undefined;
    if (namedKeys.has(event.key)) return event.key;
    return event.key.length === 1 ? event.key : undefined;
}

/**
 * The text-game operations, keyed by Laminar qualified name. `Input.wait` suspends for one frame
 * and answers with the keys received in it. The view answers `null` when input has ended, which
 * is the declared `Closed`. Any other reply is a failure of the view, not of the program.
 * `Random.below` draws through one xorshift32 stream per operations record; `options.seed` pins
 * it (the CLI reads `LAMINAR_SEED`), and it defaults to the clock.
 */
export function textGameOperations(
    show: (text: string) => void,
    suspend: Suspend,
    options: { seed?: number } = {},
) {
    const below = randomSource(options.seed);
    return {
        'Screen.show'(text: string): null {
            show(text);
            return null;
        },
        *'Input.wait'(fps: number): Generator<HostRequest, string[], unknown> {
            const reply = yield suspend('frame', { milliseconds: frameMilliseconds(fps) });
            if (reply === null) throw new LaminarThrow({ tag: 'Closed', items: [] });
            if (!isKeyList(reply))
                throw new Error('Input.wait: the frame reply is not a list of key names');
            return reply;
        },
        'Random.below'(bound: number): number {
            if (!Number.isInteger(bound) || bound < 1 || bound >= 2 ** 32)
                throw new LaminarThrow({ tag: 'InvalidRandomBound', items: [bound] });
            return below(bound);
        },
    };
}

/** The host the playground registers for this package's manifest id. */
export const browserHost: Omit<BrowserPlatformHost, 'id'> = {
    engines: ['reference', 'ts'],
    createHost({ emit, suspend }: BrowserPlatformContext): BrowserPlatformRun {
        const show = (text: string) =>
            emit({ kind: 'frame', text } satisfies TextGamePlatformEvent);
        return {
            // `finishDocument` publishes the entry's exit status through the console event.
            finishDocument(value, hasPlatform) {
                emit({
                    kind: 'exit',
                    status: hasPlatform ? Number(value) : 0,
                } satisfies ConsolePlatformEvent);
            },
            operations: textGameOperations(show, suspend),
        };
    },
};
