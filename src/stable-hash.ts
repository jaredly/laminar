import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/** Stable compiler identities use the same UTF-8 SHA-256 on every host. */
export function stableHash(text: string): string {
    return bytesToHex(sha256(new TextEncoder().encode(text)));
}
