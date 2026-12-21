/**
 * A synchronous, timed key reader for terminal hosts (docs/done/text-game-platform.md, phase 3).
 *
 * POSIX only. `/dev/tty` (when stdin is a terminal) or `/dev/stdin` is opened non-blocking, polled
 * in short slices, and paced with `Atomics.wait`; Windows has no equivalent and is unsupported.
 *
 * This file is canonical, and `examples/platforms/text-game/host/ts/timed-input.ts` is a
 * byte-identical copy: assembly compiles only the adapter directory. Neither copy may import Node
 * modules or Node types, because the compiled adapter is built with `types: []`. The two builtins
 * used here are reached through `process.getBuiltinModule` and described locally instead.
 *
 * A terminal is placed in non-canonical, no-echo, no-signal mode. Ctrl-C is therefore read as a
 * byte (`0x03`) and handled synchronously: restore, then exit 130. `isig` cannot stay on: Node
 * runs JavaScript signal callbacks only when the stack yields, and this loop never does, so with
 * `isig` on Ctrl-C would be swallowed (a JS handler is queued but never runs). For signals that
 * cannot be observed synchronously (an external SIGTERM or `kill -INT`), a small restorer child
 * ignores terminal signals and applies the saved state once this process is gone. The saved state
 * is restored on normal exit too, idempotently.
 */

// The adapter build has no Node type declarations, so describe just what is used.
declare const process: {
    stdin: { isTTY?: boolean };
    getBuiltinModule(name: 'node:fs'): {
        constants: { O_RDONLY: number; O_NONBLOCK: number };
        openSync(path: string, flags: number): number;
        closeSync(fd: number): void;
        readSync(
            fd: number,
            buffer: Uint8Array,
            offset: number,
            length: number,
            position: null,
        ): number;
    };
    getBuiltinModule(name: 'node:child_process'): {
        spawnSync(
            command: string,
            args: string[],
            options: { encoding: 'utf8' },
        ): { status: number | null; stdout: string | null };
        spawn(command: string, args: string[], options: { stdio: 'ignore' }): { unref(): void };
    };
    on(event: string, listener: () => void): void;
    exit(code?: number): never;
    pid: number;
};

const fs = process.getBuiltinModule('node:fs');
const childProcess = process.getBuiltinModule('node:child_process');

/** How long an incomplete escape sequence stays open before a lone ESC becomes Escape. */
export const ESCAPE_GRACE_MS = 25;
/** Poll slice: short enough for responsive keys, long enough not to spin. */
const POLL_SLICE_MS = 5;
const READ_BUFFER = 256;

const sleeper = new Int32Array(new SharedArrayBuffer(4));
const sleep = (milliseconds: number): void => {
    Atomics.wait(sleeper, 0, 0, Math.max(1, Math.round(milliseconds)));
};

const CSI_LETTER_KEYS: Record<number, string | undefined> = {
    0x41: 'ArrowUp',
    0x42: 'ArrowDown',
    0x43: 'ArrowRight',
    0x44: 'ArrowLeft',
    0x48: 'Home',
    0x46: 'End',
};

const CSI_TILDE_KEYS: Record<string, string | undefined> = {
    '1': 'Home',
    '3': 'Delete',
    '4': 'End',
    '5': 'PageUp',
    '6': 'PageDown',
};

export type DecodedKeys = { readonly keys: string[]; readonly pending: number[] };

/**
 * Decode complete key events from the front of `bytes`, leaving an incomplete escape sequence in
 * `pending`. The table is the plan's: printable ASCII is itself, CR is Enter, tab is Tab, DEL and
 * BS are Backspace, a lone ESC is Escape, and the common CSI sequences are named. Any other escape
 * sequence is unknown and dropped; control bytes other than the table above are dropped too.
 */
export function decodeKeys(bytes: readonly number[]): DecodedKeys {
    const keys: string[] = [];
    let index = 0;
    while (index < bytes.length) {
        const byte = bytes[index]!;
        if (byte === 0x1b) {
            if (index + 1 >= bytes.length) break; // a lone ESC, or the start of a sequence
            if (bytes[index + 1] !== 0x5b) {
                // Not a CSI sequence: the ESC is Escape and the next byte stands on its own.
                keys.push('Escape');
                index += 1;
                continue;
            }
            // CSI: the first final byte in 0x40..0x7e ends it, after any parameter bytes.
            let final = index + 2;
            while (final < bytes.length) {
                const candidate = bytes[final]!;
                if (candidate >= 0x40 && candidate <= 0x7e) break;
                final += 1;
            }
            if (final >= bytes.length) break; // incomplete; keep it pending
            const terminator = bytes[final]!;
            const parameters = bytes.slice(index + 2, final);
            if (parameters.length === 0) {
                const named = CSI_LETTER_KEYS[terminator];
                if (named !== undefined) keys.push(named);
            } else if (terminator === 0x7e && parameters.length <= 4) {
                const named = CSI_TILDE_KEYS[String.fromCharCode(...parameters)];
                if (named !== undefined) keys.push(named);
            }
            // Any other sequence is unknown and dropped whole.
            index = final + 1;
            continue;
        }
        if (byte === 0x0d) keys.push('Enter');
        else if (byte === 0x09) keys.push('Tab');
        else if (byte === 0x7f || byte === 0x08) keys.push('Backspace');
        else if (byte >= 0x20 && byte <= 0x7e) keys.push(String.fromCharCode(byte));
        index += 1;
    }
    return { keys, pending: bytes.slice(index) };
}

export type TimedInput = {
    /**
     * The key events received before `deadlineMs` elapses, in arrival order. A `deadlineMs` of 0
     * or less waits until at least one key arrives. Returns `undefined` at end of input.
     */
    readEvents(deadlineMs: number): string[] | undefined;
    /** Restore the terminal and release the descriptor. Idempotent. */
    close(): void;
};

/**
 * Open the terminal (or stdin when it is a pipe) and prepare it for timed reads. Call `close` at
 * the end of the host's life; an `exit` handler also restores the terminal on normal exit.
 */
export function openTimedInput(): TimedInput {
    const isTTY = process.stdin.isTTY === true;
    const flags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK;
    let fd: number;
    try {
        fd = fs.openSync(isTTY ? '/dev/tty' : '/dev/stdin', flags);
    } catch {
        // `/dev/tty` needs a controlling terminal; stdin is the usual fallback.
        fd = fs.openSync('/dev/stdin', flags);
    }

    let savedState: string | undefined;
    let restored = false;
    let closed = false;
    let ended = false;
    const pending: number[] = [];
    let pendingSince = 0;
    const buffer = new Uint8Array(READ_BUFFER);

    const restore = (): void => {
        if (restored) return;
        restored = true;
        if (savedState !== undefined)
            childProcess.spawnSync('sh', ['-c', 'stty "$0" < /dev/tty', savedState], {
                encoding: 'utf8',
            });
    };

    if (isTTY) {
        const saved = childProcess.spawnSync('sh', ['-c', 'stty -g < /dev/tty'], {
            encoding: 'utf8',
        });
        if (saved.status === 0 && typeof saved.stdout === 'string' && saved.stdout.trim()) {
            const state = saved.stdout.trim();
            savedState = state;
            // `-isig` is off: Ctrl-C arrives as a byte and is handled in the read loop, because
            // a JavaScript signal handler cannot run while this synchronous loop owns the stack.
            childProcess.spawnSync('sh', ['-c', 'stty -icanon -echo -isig < /dev/tty'], {
                encoding: 'utf8',
            });
            process.on('exit', restore);
            try {
                // A restorer for signals that cannot be observed synchronously. It ignores the
                // terminal's signals, waits for this process to go away, then applies the saved
                // state (a no-op after a normal exit, which already restored it).
                childProcess
                    .spawn(
                        'sh',
                        [
                            '-c',
                            'trap "" INT TERM HUP; while kill -0 "$0" 2>/dev/null; do sleep 0.05; done; stty "$1" < /dev/tty',
                            String(process.pid),
                            state,
                        ],
                        { stdio: 'ignore' },
                    )
                    .unref();
            } catch {
                // Best effort: without the helper, an external SIGTERM leaves the terminal raw.
            }
        }
    }

    const close = (): void => {
        if (closed) return;
        closed = true;
        restore();
        try {
            fs.closeSync(fd);
        } catch {
            // The descriptor may already be gone during exit; nothing to do.
        }
    };

    /** Settle an incomplete escape sequence once its grace window has passed. */
    const settle = (keys: string[]): void => {
        if (pending.length === 0) {
            pendingSince = 0;
            return;
        }
        const now = Date.now();
        if (pendingSince === 0) pendingSince = now;
        if (now - pendingSince < ESCAPE_GRACE_MS) return;
        if (pending.length === 1 && pending[0] === 0x1b) keys.push('Escape');
        pending.length = 0;
        pendingSince = 0;
    };

    const readEvents = (deadlineMs: number): string[] | undefined => {
        if (closed) return undefined;
        const untilKey = deadlineMs <= 0;
        const deadline = untilKey ? Number.POSITIVE_INFINITY : Date.now() + deadlineMs;
        const keys: string[] = [];
        for (;;) {
            if (!ended) {
                // Drain every byte currently available; a non-blocking read reports EAGAIN idle.
                for (;;) {
                    let count: number;
                    try {
                        count = fs.readSync(fd, buffer, 0, buffer.length, null);
                    } catch (error) {
                        const code = (error as { code?: string }).code;
                        if (code === 'EAGAIN' || code === 'EWOULDBLOCK') break;
                        close();
                        throw error;
                    }
                    if (count === 0) {
                        ended = true;
                        break;
                    }
                    for (let index = 0; index < count; index += 1) {
                        const byte = buffer[index]!;
                        if (byte === 0x03) {
                            // Ctrl-C under `-isig`: restore before exiting, so the shell prompt
                            // after the interrupt is clean.
                            close();
                            process.exit(130);
                        }
                        pending.push(byte);
                    }
                }
            }

            if (pending.length > 0) {
                const decoded = decodeKeys(pending);
                pending.length = 0;
                for (const key of decoded.keys) keys.push(key);
                for (const byte of decoded.pending) pending.push(byte);
                if (pending.length === 0) pendingSince = 0;
            }
            settle(keys);

            if (ended) {
                if (keys.length === 0 && pending.length > 0) {
                    // Let a final lone ESC settle before reporting end of input.
                    sleep(POLL_SLICE_MS);
                    continue;
                }
                if (keys.length === 0) {
                    close();
                    return undefined;
                }
                if (untilKey) return keys;
                // With fps > 0, finish the frame window so frames stay paced when input ends.
            }

            if (untilKey) {
                if (keys.length > 0) return keys;
            } else if (Date.now() >= deadline) {
                return keys;
            }

            const now = Date.now();
            let slice = POLL_SLICE_MS;
            if (deadline !== Number.POSITIVE_INFINITY) slice = Math.min(slice, deadline - now);
            if (pending.length > 0 && pendingSince !== 0)
                slice = Math.min(slice, ESCAPE_GRACE_MS - (now - pendingSince));
            sleep(slice);
        }
    };

    return { readEvents, close };
}

/**
 * Parse an LAMINAR_SEED value according to the text-game shared seed rule.
 *
 * Rule: trim ASCII whitespace; accept only a nonempty run of ASCII decimal digits, accumulated
 * modulo 2^32; absent/invalid/zero -> 2463534242; otherwise the clock in milliseconds truncated
 * to uint32. This function is pure and independent of the node environment, making it usable by
 * all adapters.
 */
export function parseSeedText(text: string | undefined | null): number {
    // absent/undefined/null -> 2463534242 (not 0!)
    if (text === undefined || text === null) {
        return 2463534242;
    }

    // Trim ASCII whitespace
    let trimmed = text.trim();

    // Empty string after trim is invalid (invalid, but we treat it like 0 -> 2463534242)
    if (trimmed.length === 0) {
        return 2463534242;
    }

    // Accept only a nonempty run of ASCII decimal digits
    let seed = 0;
    let nonDigitCount = 0;
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch >= '0' && ch <= '9') {
            seed = (seed * 10 + (ch.codePointAt(0)! - '0'.codePointAt(0)!)) >>> 0;
            seed = seed | 0; // Ensure unsigned 32-bit
        } else {
            nonDigitCount++;
        }
    }

    // Invalid seed (non-digit characters present)
    // Note: "0x10" would be treated as string "0x10" which has a 'x', so it's invalid.
    // "abc" definitely has non-digits.
    // A nonempty string of only digits is valid, but we need to reject zero seeds
    // Check nonDigitCount before checking seed === 0
    if (nonDigitCount === 0 && trimmed.length > 0) {
        // Valid seed string - check if it's zero, otherwise use it
        if (seed === 0) {
            return 2463534242;
        }
        return seed;
    }

    // Invalid: empty after strip, non-digits, or just "0" becomes 2463534242
    return 2463534242;
}
