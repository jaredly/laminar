// The playground host for the `demo-io` platform: console, files and random numbers. Files live
// in a small in-memory filesystem that outlives a run, so one program can read what another wrote
// and the console pane can show them. Worker-safe: this module imports only `src/` and local
// browser-host files, never React or the DOM.
import {
    foreignError,
    type Argument,
    type Data,
    type ForeignOperation,
    type Raised,
} from '../../../../../src/eval-typed.ts';
import {
    hostedDefinitions,
    type BrowserPlatformContext,
    type BrowserPlatformHost,
    type BrowserPlatformRun,
} from '../../../../../src/browser-platform.ts';
import type { HostRequest } from '../../../../../src/eval-tasks.ts';
import { construct } from '../../../../../src/runtime-values.ts';
import type { WordValue } from '../../../../../src/typed-ir/typed-ir.ts';
import { LaminarThrow, Vector } from '../../../../../src/backends/ts/runtime.ts';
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

/** Both legacy adapters and the playground host validate replies at the I/O boundary. */
function replyError(reply: unknown): string {
    if (reply && typeof reply === 'object' && 'message' in reply) return String(reply.message);
    return 'Expected a string response';
}

const message = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const ioError = (text: string, operation: string, resource: string) =>
    foreignError('IoError', { message: text, operation, resource });

/** A lens argument is its focus; every other argument is already the value. */
const data = (argument: Argument): Data =>
    argument && typeof argument === 'object' && (argument as { kind?: string }).kind === 'lens'
        ? (argument as { peek(): Data }).peek()
        : (argument as Data);

const items = (value: Data): Data[] => {
    if (!value || typeof value !== 'object' || (value as { kind?: string }).kind !== 'vector')
        throw Error('expected a vector');
    return (value as { items: Data[] }).items;
};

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
 * Reference-evaluator hooks. They are generators, so `getInput` and `waitKey` pause the program
 * with an `input` or `key` request that the console UI answers.
 */
export function demoIoForeign(
    operations: readonly { id: string }[],
    files: FileStore,
    seed?: number,
    suspend?: Suspend,
): ReadonlyMap<string, ForeignOperation> {
    const below = randomSource(seed);
    const hooks: Record<string, ForeignOperation> = {
        'Console.print': function* (args, host) {
            try {
                host.stdout(`${String(args[0])}\n`);
                return null;
            } catch (error) {
                return ioError(message(error), 'print', 'stdout');
            }
        },
        'Console.write': function* (args, host) {
            try {
                host.stdout(String(args[0]));
                return null;
            } catch (error) {
                return ioError(message(error), 'write', 'stdout');
            }
        },
        'Console.getInput': function* (args, host) {
            const prompt = String(args[0]);
            try {
                host.stdout(prompt);
            } catch (error) {
                return ioError(message(error), 'getInput', 'stdout');
            }
            const reply = yield suspend?.('input', { prompt }) ?? { op: 'input' };
            return typeof reply === 'string'
                ? reply
                : ioError(replyError(reply), 'getInput', 'stdin');
        },
        'Console.waitKey': function* (args) {
            const milliseconds = Number(args[0] as bigint);
            const reply = yield suspend?.('key', { milliseconds }) ?? { op: 'key', milliseconds };
            return typeof reply === 'string'
                ? reply
                : ioError(replyError(reply), 'waitKey', 'stdin');
        },
        'File.readBytes': function* (args) {
            const path = String(args[0]);
            const bytes = files.read(path);
            if (!bytes) return ioError(`No such file: ${path}`, 'readBytes', path);
            return {
                kind: 'vector',
                items: Array.from(bytes, (byte): WordValue => ({
                    kind: 'word',
                    type: 'U8',
                    value: BigInt(byte),
                })),
            };
        },
        'File.writeFile': function* (args) {
            const values = items(data(args[1]!));
            const bad = values.findIndex(
                (value) => typeof value !== 'bigint' || value < 0n || value >= 256n,
            );
            if (bad >= 0)
                return foreignError('InvalidByte', { index: BigInt(bad), value: values[bad]! });
            files.write(String(args[0]), Uint8Array.from(values.map((value) => Number(value))));
            return null;
        },
        'File.writeBytes': function* (args) {
            files.write(
                String(args[0]),
                Uint8Array.from(
                    items(data(args[1]!)).map((value) => Number((value as WordValue).value)),
                ),
            );
            return null;
        },
        'Random.below': function* (args) {
            const bound = args[0] as bigint;
            if (typeof bound !== 'bigint' || bound < 1n || bound >= 2n ** 32n)
                return {
                    kind: 'raised',
                    error: construct('InvalidRandomBound', [bound]),
                } satisfies Raised;
            return BigInt(below(Number(bound)));
        },
    };
    const definitions = hostedDefinitions(operations);
    return new Map(Object.entries(hooks).map(([name, hook]) => [definitions.get(name)!, hook]));
}

/**
 * The compiled scheduler drives generator hosts through the same terminal as the interpreter.
 */
export function demoIoHostOperations(
    stdout: (text: string) => void,
    files: FileStore,
    options: { seed?: number; suspend?: Suspend } = {},
): Record<string, (...args: any[]) => unknown> {
    const below = randomSource(options.seed);
    const ioThrow = (error: unknown, operation: string, resource: string): never => {
        throw new LaminarThrow({
            tag: 'IoError',
            items: [{ message: message(error), operation, resource }],
        });
    };
    const save = (path: string, bytes: Uint8Array): null => {
        files.write(path, bytes);
        return null;
    };
    return {
        print(text: string) {
            stdout(`${text}\n`);
            return null;
        },
        write(text: string) {
            stdout(text);
            return null;
        },
        *getInput(prompt: string): Generator<HostRequest, string, unknown> {
            stdout(prompt);
            const line = yield options.suspend?.('input', { prompt }) ?? { op: 'input' };
            return typeof line === 'string' ? line : ioThrow(replyError(line), 'getInput', 'stdin');
        },
        *waitKey(timeout: number): Generator<HostRequest, string, unknown> {
            const milliseconds = Number(timeout);
            const key = yield (
                options.suspend?.('key', { milliseconds }) ?? { op: 'key', milliseconds }
            );
            return typeof key === 'string' ? key : ioThrow(replyError(key), 'waitKey', 'stdin');
        },
        readBytes(path: string) {
            const bytes = files.read(path);
            return bytes
                ? new Vector(Array.from(bytes))
                : ioThrow(`No such file: ${path}`, 'readBytes', path);
        },
        writeFile(path: string, list: Vector<number> | readonly number[]) {
            // No boundary adapter runs in the browser, so a `Vector(Int)` arrives as the runtime's.
            const values = list instanceof Vector ? list.items : list;
            const bytes = new Uint8Array(values.length);
            for (let index = 0; index < values.length; index++) {
                const value = Number(values[index]!);
                if (!Number.isInteger(value) || value < 0 || value > 255)
                    throw new LaminarThrow({ tag: 'InvalidByte', items: [{ index, value }] });
                bytes[index] = value;
            }
            return save(path, bytes);
        },
        writeBytes(path: string, bytes: Vector<number>) {
            return save(path, Uint8Array.from(bytes.items, Number));
        },
        below(bound: number) {
            if (!Number.isInteger(bound) || bound < 1 || bound >= 2 ** 32)
                throw new LaminarThrow({ tag: 'InvalidRandomBound', items: [bound] });
            return below(bound);
        },
    };
}

/** The host the playground registers for this package's manifest id. */
export const browserHost: Omit<BrowserPlatformHost, 'id'> = {
    engines: ['reference', 'ts'],
    createHost({
        snapshot,
        emit,
        suspend,
        stdout,
        operations,
    }: BrowserPlatformContext): BrowserPlatformRun {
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
            foreign: demoIoForeign(operations, files, undefined, suspend),
            hostOperations: demoIoHostOperations(stdout, files, { suspend }),
        };
    },
};
