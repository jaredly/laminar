// The playground's host for the `demo-io` platform: console, files and random numbers. Files live
// in a small in-memory filesystem that outlives a run, so one program can read what another wrote
// and the console pane can show them.
import { hostedDefinitions } from './bundled-platforms.ts';
import {
    foreignError,
    type Argument,
    type Data,
    type ForeignOperation,
    type Raised,
} from '../src/eval-typed.ts';
import type { HostReply, HostRequest } from '../src/eval-tasks.ts';
import { construct } from '../src/runtime-values.ts';
import type { WordValue } from '../src/typed-ir/typed-ir.ts';
import { LaminarThrow, Vector } from '../src/backends/ts/runtime.ts';

/** A flat, in-memory filesystem; paths are exact keys, with no directories. */
export class MemoryFiles {
    private files = new Map<string, Uint8Array>();
    private listeners = new Set<() => void>();
    private snapshot: ReadonlyMap<string, Uint8Array> = new Map();

    /** Stable between changes, so it can back `useSyncExternalStore`. */
    getSnapshot = (): ReadonlyMap<string, Uint8Array> => this.snapshot;
    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => void this.listeners.delete(listener);
    };
    private changed() {
        this.snapshot = new Map(this.files);
        for (const listener of this.listeners) listener();
    }

    has(path: string) {
        return this.files.has(path);
    }
    read(path: string): Uint8Array | undefined {
        return this.files.get(path);
    }
    write(path: string, bytes: Uint8Array) {
        this.files.set(path, bytes);
        this.changed();
    }
    delete(path: string) {
        if (this.files.delete(path)) this.changed();
    }
    clear() {
        if (this.files.size) {
            this.files.clear();
            this.changed();
        }
    }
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
    files: MemoryFiles,
    seed?: number,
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
            try {
                host.stdout(String(args[0]));
            } catch (error) {
                return ioError(message(error), 'getInput', 'stdout');
            }
            const reply: HostReply = yield { op: 'input' };
            return typeof reply === 'string' ? reply : ioError(reply.message, 'getInput', 'stdin');
        },
        'Console.waitKey': function* (args) {
            const request: HostRequest = { op: 'key', milliseconds: Number(args[0] as bigint) };
            const reply: HostReply = yield request;
            return typeof reply === 'string' ? reply : ioError(reply.message, 'waitKey', 'stdin');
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
 * Host operations for compiled TypeScript, by the `ts-node` adapter's symbol names. Compiled code
 * calls these synchronously, so they cannot pause for the console UI: `getInput` uses the
 * browser's blocking prompt, and `waitKey` reports a timeout.
 */
export function demoIoHostOperations(
    stdout: (text: string) => void,
    files: MemoryFiles,
    options: { seed?: number; prompt?: (message: string) => string | null } = {},
): Record<string, (...args: any[]) => unknown> {
    const below = randomSource(options.seed);
    const ioThrow = (error: unknown, operation: string, resource: string): never => {
        throw new LaminarThrow({
            tag: 'IoError',
            items: [{ message: message(error), operation, resource }],
        });
    };
    const save = (operation: string, path: string, bytes: Uint8Array): null => {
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
        getInput(promptText: string) {
            stdout(promptText);
            const line = options.prompt?.(promptText) ?? '';
            stdout(`${line}\n`);
            return line;
        },
        waitKey() {
            return '';
        },
        readBytes(path: string) {
            const bytes = files.read(path);
            return bytes
                ? new Vector(Array.from(bytes))
                : ioThrow(`No such file: ${path}`, 'readBytes', path);
        },
        writeFile(path: string, list: Vector<number> | readonly number[]) {
            // No boundary adapter runs in the browser, so a `Vector(Int)` arrives as the runtime's.
            const values = list instanceof Vector ? list.items.map(Number) : list;
            const bytes = new Uint8Array(values.length);
            for (let index = 0; index < values.length; index++) {
                const value = values[index]!;
                if (!Number.isInteger(value) || value < 0 || value > 255)
                    throw new LaminarThrow({ tag: 'InvalidByte', items: [{ index, value }] });
                bytes[index] = value;
            }
            return save('writeFile', path, bytes);
        },
        writeBytes(path: string, bytes: Vector<number>) {
            return save('writeBytes', path, Uint8Array.from(bytes.items.map(Number)));
        },
        below(bound: number) {
            if (!Number.isInteger(bound) || bound < 1 || bound >= 2 ** 32)
                throw new LaminarThrow({ tag: 'InvalidRandomBound', items: [bound] });
            return below(bound);
        },
    };
}
