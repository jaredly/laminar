// Hosted operation implementations for the ts-node adapter. All of them block (synchronous reads
// and writes). A checked error is thrown as the generated runtime's LaminarThrow, with the case
// name as the tag and the payload as `items`; `List(String)` crosses as a `string[]`.
//
// `Input.wait` uses the timed reader in `timed-input.ts` (a copy of `src/hot/timed-input.ts`): a
// non-blocking `/dev/tty` or `/dev/stdin`, paced with `Atomics.wait`, with the terminal restored on
// exit and signals. That reader is POSIX-only; Windows is out of scope.
import { LaminarThrow } from '../../laminar_generated/program.js';
import { openTimedInput, type TimedInput } from './timed-input.js';

// The adapter build has no Node type declarations, so describe just what is used.
declare const process: {
    env: Record<string, string | undefined>;
    getBuiltinModule(name: 'node:fs'): {
        writeSync(fd: number, buffer: Uint8Array, offset: number, length: number): number;
    };
};
const fs = process.getBuiltinModule('node:fs');
const encoder = new TextEncoder();

/** Clears the screen, then writes the complete frame. */
function writeOut(text: string): void {
    const bytes = encoder.encode(text);
    try {
        for (let offset = 0; offset < bytes.length;) {
            const written = fs.writeSync(1, bytes, offset, bytes.length - offset);
            if (written === 0) throw Error('stdout write made no progress');
            offset += written;
        }
    } catch (error) {
        throw new LaminarThrow({
            tag: 'IoError',
            items: [
                {
                    message: error instanceof Error ? error.message : String(error),
                    operation: 'write',
                    resource: 'stdout',
                },
            ],
        });
    }
}

/** `Screen.show :: (String) ={!Output}> ()` */
export function show(frame: string): null {
    writeOut(`\x1b[H\x1b[2J${frame}`);
    return null;
}

/** The terminal reader is opened lazily, so a program that never waits does not touch the tty. */
let input: TimedInput | undefined;
const reader = (): TimedInput => (input ??= openTimedInput());

/**
 * `Input.wait :: (U32) ={Error, !Read}> List(String)`. `fps == 0` waits until at least one key;
 * otherwise it waits one frame of `max(1, round(1000 / fps))` ms and returns every key received in
 * that window, in arrival order. End of input raises `Closed`.
 */
export function wait(fps: number): string[] {
    const period = fps === 0 ? 0 : Math.max(1, Math.round(1000 / fps));
    let events: string[] | undefined;
    try {
        events = reader().readEvents(period);
    } catch (error) {
        throw new LaminarThrow({
            tag: 'IoError',
            items: [
                {
                    message: error instanceof Error ? error.message : String(error),
                    operation: 'read',
                    resource: 'stdin',
                },
            ],
        });
    }
    if (events === undefined) throw new LaminarThrow({ tag: 'Closed', items: [] });
    return events;
}

let randomState = 0;

/** `Random.below :: (Int) ={Error, !Draw}> Int`: xorshift32 (13, 17, 5). */
export function below(bound: number): number {
    if (!Number.isInteger(bound) || bound < 1 || bound >= 2 ** 32)
        throw new LaminarThrow({ tag: 'InvalidRandomBound', items: [bound] });
    if (randomState === 0) {
        const seed = process.env.LAMINAR_SEED;
        randomState = (seed === undefined ? Date.now() : Number(seed)) >>> 0 || 2463534242;
    }
    let x = randomState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    randomState = x >>> 0;
    return randomState % bound;
}
