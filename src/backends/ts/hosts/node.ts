import { readSync, writeSync, readFileSync, writeFileSync } from 'node:fs';
import type { TsHost } from '../runtime.ts';

/** Synchronous direct-style host for Node and Bun. Key input blocks until a byte or EOF. */
export function nodeHost(): TsHost {
    const byte = new Uint8Array(1);
    const key = (): string => (readSync(0, byte, 0, 1, null) ? String.fromCharCode(byte[0]!) : '');
    return {
        stdout(text) {
            const bytes = new TextEncoder().encode(text);
            for (let offset = 0; offset < bytes.length;) {
                const n = writeSync(1, bytes, offset, bytes.length - offset);
                if (!n) throw new Error('stdout write made no progress');
                offset += n;
            }
        },
        stdin() {
            const bytes: number[] = [];
            for (let c = key(); c !== '' && c !== '\n'; c = key()) bytes.push(c.charCodeAt(0));
            return new TextDecoder().decode(Uint8Array.from(bytes));
        },
        key,
        readFileSync: (path) => readFileSync(path),
        writeFileSync,
        seed: process.env.LAMINAR_SEED === undefined ? undefined : Number(process.env.LAMINAR_SEED),
    };
}
