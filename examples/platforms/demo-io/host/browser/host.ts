// The playground host for the `demo-io` platform: console, files and random numbers. Files live
// in a small in-memory filesystem that outlives a run, so one program can read what another wrote
// and the console pane can show them. Worker-safe: this module imports only `src/` and local
// browser-host files, never React or the DOM.
import type {
    BrowserPlatformContext,
    BrowserPlatformHost,
    BrowserPlatformRun,
} from '../../../../../src/browser-platform.ts';
import type { HostRequest } from '../../../../../src/eval-tasks.ts';
import { LaminarThrow } from '../../../../../src/backends/ts/runtime.ts';
import type { DemoIoPlatformEvent } from './state.ts';

/** The manifest id from `platform.json`; the playground's registries select hosts by it. */
export const demoIoPlatformId = 'local:demo-io';

/** The simple in-memory store used by tests that call the adapters directly. */
export class MemoryFiles {
    #files = new Map<string, Uint8Array>();

    read(path: string): Uint8Array | undefined {
        return this.#files.get(path);
    }
    write(path: string, bytes: Uint8Array) {
        this.#files.set(path, bytes);
    }
}

type FileStore = Pick<MemoryFiles, 'read' | 'write'>;
type Suspend = (kind: string, payload?: unknown) => HostRequest;

/** A reply that is not a string is the view's error text, or a generic message. */
function replyError(reply: unknown): string {
    if (reply && typeof reply === 'object' && 'message' in reply) return String(reply.message);
    return 'Expected a string response';
}

const message = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

/** xorshift32 (13, 17, 5), shared by every draw in a run, as in each backend's runtime. */
function randomSource(seed?: number) {
    let state = 0;
    return (bound: number) => {
        if (state === 0) state = (seed ?? Date.now()) >>> 0 || 2463534242;
        state = (state ^ (state << 13)) >>> 0;
        state = (state ^ (state >>> 17)) >>> 0;
        state = (state ^ (state << 5)) >>> 0;
        return state % bound;
    };
}

/**
 * The demo-io operations, keyed by Laminar qualified name, in plain JS values: `Int` is a number,
 * `Vector(U8)` a `Uint8Array`, and a checked error is a thrown `LaminarThrow`. `getInput` and
 * `waitKey` are generators, so they pause the program with an `input` or `key` request that the
 * console UI answers. Without `suspend` the requests are the bare `{ op }` forms a terminal
 * answers.
 */
export function demoIoOperations(
    stdout: (text: string) => void,
    files: FileStore,
    options: { seed?: number; suspend?: Suspend } = {},
) {
    const below = randomSource(options.seed);
    const ioThrow = (error: unknown, operation: string, resource: string): never => {
        throw new LaminarThrow({
            tag: 'IoError',
            items: [{ message: message(error), operation, resource }],
        });
    };
    const output = (text: string, operation: string): null => {
        try {
            stdout(text);
        } catch (error) {
            ioThrow(error, operation, 'stdout');
        }
        return null;
    };
    return {
        'Console.print': (text: string): null => output(`${text}\n`, 'print'),
        'Console.write': (text: string): null => output(text, 'write'),
        *'Console.getInput'(prompt: string): Generator<HostRequest, string, unknown> {
            output(prompt, 'getInput');
            const reply = yield options.suspend?.('input', { prompt }) ?? { op: 'input' };
            return typeof reply === 'string'
                ? reply
                : ioThrow(replyError(reply), 'getInput', 'stdin');
        },
        *'Console.waitKey'(milliseconds: number): Generator<HostRequest, string, unknown> {
            const reply = yield (
                options.suspend?.('key', { milliseconds }) ?? {
                    op: 'key',
                    milliseconds,
                }
            );
            return typeof reply === 'string'
                ? reply
                : ioThrow(replyError(reply), 'waitKey', 'stdin');
        },
        'File.readBytes'(path: string): Uint8Array {
            const bytes = files.read(path);
            return bytes ?? ioThrow(`No such file: ${path}`, 'readBytes', path);
        },
        'File.writeFile'(path: string, values: number[]): null {
            const bytes = new Uint8Array(values.length);
            for (let index = 0; index < values.length; index++) {
                const value = values[index]!;
                if (value < 0 || value > 255)
                    throw new LaminarThrow({ tag: 'InvalidByte', items: [{ index, value }] });
                bytes[index] = value;
            }
            files.write(path, bytes);
            return null;
        },
        'File.writeBytes'(path: string, bytes: Uint8Array): null {
            files.write(path, Uint8Array.from(bytes));
            return null;
        },
        'Random.below'(bound: number): number {
            if (bound < 1 || bound >= 2 ** 32)
                throw new LaminarThrow({ tag: 'InvalidRandomBound', items: [bound] });
            return below(bound);
        },
    };
}

/** The host the playground registers for this package's manifest id. */
export const browserHost: Omit<BrowserPlatformHost, 'id'> = {
    engines: ['reference', 'ts'],
    createHost({ snapshot, emit, suspend, stdout }: BrowserPlatformContext): BrowserPlatformRun {
        const paths = new Map<string, Uint8Array>(snapshot instanceof Map ? snapshot : undefined);
        const files = {
            read: (path: string) => paths.get(path),
            write(path: string, bytes: Uint8Array) {
                paths.set(path, bytes);
                emit({ kind: 'file', path, bytes } satisfies DemoIoPlatformEvent);
            },
        };
        return {
            finishDocument(value, hasPlatform) {
                emit({
                    kind: 'exit',
                    status: hasPlatform ? Number(value) : 0,
                } satisfies DemoIoPlatformEvent);
            },
            operations: demoIoOperations(stdout, files, { suspend }),
        };
    },
};
