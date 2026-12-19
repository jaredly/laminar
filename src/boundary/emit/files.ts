// Target-neutral `EmittedFile` constructors shared by the neutral driver and backend targets.
import { stableHash, stableHashBytes } from '@/src/stable-hash.ts';
import type { EmittedFile, EmittedFileRole } from './types.ts';

export const textFile = (path: string, role: EmittedFileRole, text: string): EmittedFile => {
    const bytes = new TextEncoder().encode(text);
    return { path, role, text, bytes, sha256: stableHash(text) };
};

/** An emitted file whose identity is its exact bytes, not a UTF-8 re-encoding (e.g. `.wasm`). */
export const binaryFile = (
    path: string,
    role: EmittedFileRole,
    bytes: Uint8Array,
): EmittedFile => ({
    path,
    role,
    bytes,
    text: new TextDecoder().decode(bytes),
    sha256: stableHashBytes(bytes),
});
