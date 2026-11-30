import createPrompt from 'prompt-sync';
import { readFileSync, readSync, writeSync, writeFileSync } from 'node:fs';
import type { ReferenceOptions } from './eval-typed.ts';

/** One byte of stdin as a string, "" at end of input. Blocks: the timeout is ignored. */
const readKey = (): string => {
    const byte = Buffer.alloc(1);
    return readSync(0, byte, 0, 1, null) === 1 ? String.fromCharCode(byte[0]!) : '';
};

/**
 * The reference evaluator's host services on a Node or Bun process: its stdout, an interactive
 * prompt, the filesystem, and a `random` seed from LAMINAR_SEED when set.
 */
export function nodeHost(): ReferenceOptions {
    const seed = process.env.LAMINAR_SEED;
    return {
        stdout: (text) => {
            const bytes = Buffer.from(text);
            for (let offset = 0; offset < bytes.length;) {
                const written = writeSync(1, bytes, offset, bytes.length - offset);
                if (written === 0) throw Error('stdout write made no progress');
                offset += written;
            }
        },
        stdin: () => createPrompt()('') ?? '',
        key: readKey,
        writeFileSync,
        readFileSync: (name) => readFileSync(name),
        seed: seed === undefined ? undefined : Number(seed),
    };
}
