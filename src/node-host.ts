import createPrompt from 'prompt-sync';
import { readFileSync, writeSync, writeFileSync } from 'node:fs';
import type { ReferenceOptions } from './eval-typed.ts';
import { readKey } from './hot/node-terminal.ts';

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
