// The browser and CLI host for the `local:text-game` platform. Worker-safe: this module imports
// only `src/` and local browser-host files, never React or the DOM.
//
// The application never sees the clock. It calls `Input.wait(fps)` and the host turns the frame
// rate into a `frame` suspension; whoever owns the timer answers with the keys that arrived in
// that window. `Screen.show` publishes one complete frame, which each front end replaces.
import {
    foreignError,
    type Argument,
    type ForeignOperation,
} from '../../../../../src/eval-typed.ts';
import {
    hostedDefinitions,
    type BrowserPlatformContext,
    type BrowserPlatformHost,
    type BrowserPlatformRun,
    type ConsolePlatformEvent,
} from '../../../../../src/browser-platform.ts';
import type { HostRequest } from '../../../../../src/eval-tasks.ts';
import { list } from '../../../../../src/runtime-values.ts';
import type { WordValue } from '../../../../../src/typed-ir/typed-ir.ts';
import { LaminarThrow, type RuntimeList } from '../../../../../src/backends/ts/runtime.ts';
import type { TextGamePlatformEvent } from './state.ts';

type Suspend = (kind: string, payload?: unknown) => HostRequest;

/** The manifest id from `platform.json`; the playground's registries select hosts by it. */
export const textGamePlatformId = 'local:text-game';

const message = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const ioError = (text: string, operation: string, resource: string) =>
    foreignError('IoError', { message: text, operation, resource });

/**
 * Design decision 4: the host takes the frame rate, not a duration. `fps == 0` is event-driven
 * (the frame ends at the first key); otherwise one frame lasts `max(1, round(1000 / fps))` ms, so
 * a very high rate still advances. The formula lives here because Laminar has no integer division
 * in this contract's unannotated driver.
 */
export function frameMilliseconds(fps: number): number {
    return fps === 0 ? 0 : Math.max(1, Math.round(1000 / fps));
}

/** Both legacy hosts validate the reply before the program can see it. */
const replyError = (reply: unknown): string =>
    reply && typeof reply === 'object' && 'message' in reply
        ? String(reply.message)
        : 'Expected a list of key names';

const replyKeys = (reply: unknown): string[] | undefined =>
    Array.isArray(reply) && reply.every((key) => typeof key === 'string')
        ? (reply as string[])
        : undefined;

/**
 * The in-process compiled engine has no boundary adapter (as demo-io's `Vector` result documents),
 * so a `List(String)` must be the runtime's tagged list, not the public `string[]` that a ts-node
 * adapter marshals. The lowered program matches on `.tag`/`.items`.
 */
function runtimeKeyList(keys: readonly string[]): RuntimeList<string> {
    let value: RuntimeList<string> = { tag: 'nil', items: [] };
    for (let index = keys.length - 1; index >= 0; index--)
        value = { tag: 'cons', items: [keys[index]!, value] };
    return value;
}

/** A reference host receives a `U32` as a `WordValue`; the compiled host receives a number. */
const fpsArgument = (argument: Argument): number => Number((argument as WordValue).value);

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
 * Reference-evaluator hooks. `Input.wait` yields a `frame` request and is resumed with the keys;
 * the reference engine's list representation is the one `src/runtime-values.ts` marks.
 */
export function textGameForeign(
    operations: readonly { id: string }[],
    show: (text: string) => void,
): ReadonlyMap<string, ForeignOperation> {
    const hooks: Record<string, ForeignOperation> = {
        'Screen.show': function* (args) {
            try {
                show(String(args[0]));
                return null;
            } catch (error) {
                return ioError(message(error), 'show', 'output');
            }
        },
        'Input.wait': function* (args) {
            const milliseconds = frameMilliseconds(fpsArgument(args[0]!));
            const reply = yield {
                op: 'platform',
                kind: 'frame',
                payload: { milliseconds },
            } satisfies HostRequest;
            const keys = replyKeys(reply);
            return keys ? list(keys) : ioError(replyError(reply), 'wait', 'input');
        },
    };
    const definitions = hostedDefinitions(operations);
    return new Map(Object.entries(hooks).map(([name, hook]) => [definitions.get(name)!, hook]));
}

/**
 * The compiled scheduler drives generator hosts through the same `frame` suspension. Because the
 * browser runs it without a boundary adapter, `wait` returns the runtime's tagged list.
 */
export function textGameHostOperations(
    show: (text: string) => void,
    suspend: Suspend,
): Record<string, (...args: any[]) => unknown> {
    const ioThrow = (error: unknown, operation: string, resource: string): never => {
        throw new LaminarThrow({
            tag: 'IoError',
            items: [{ message: message(error), operation, resource }],
        });
    };
    return {
        show(text: string): null {
            show(String(text));
            return null;
        },
        *wait(fps: number): Generator<HostRequest, RuntimeList<string>, unknown> {
            const milliseconds = frameMilliseconds(Number(fps));
            const reply = yield suspend('frame', { milliseconds });
            const keys = replyKeys(reply);
            return keys ? runtimeKeyList(keys) : ioThrow(replyError(reply), 'wait', 'input');
        },
    };
}

/** The host the playground registers for this package's manifest id. */
export const browserHost: Omit<BrowserPlatformHost, 'id'> = {
    engines: ['reference', 'ts'],
    createHost({ emit, suspend, operations }: BrowserPlatformContext): BrowserPlatformRun {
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
            foreign: textGameForeign(operations, show),
            hostOperations: textGameHostOperations(show, suspend),
        };
    },
};
