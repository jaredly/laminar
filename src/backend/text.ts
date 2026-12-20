/** Text helpers shared by the backends; no target may import from another target. */
import { BackendDiagnostic } from '../core/errors.ts';

/** UTF-8 bytes of source text. Lone surrogates have no UTF-8 form and are rejected. */
export function utf8(text: string): Uint8Array {
    if (!text.isWellFormed())
        throw new BackendDiagnostic(
            'unsupported-string',
            'String text contains an unpaired surrogate and has no UTF-8 form',
        );
    return new TextEncoder().encode(text);
}

/** A byte that is printable ASCII (space through tilde). */
export function printableAscii(byte: number): boolean {
    return byte >= 0x20 && byte < 0x7f;
}

/**
 * The body of a string literal for the given bytes, without its quotes. A byte for which
 * `plain` holds stands for itself; every other byte is spelled by `escape`. Each target
 * chooses its quote style and its escape syntax.
 */
export function spellBytes(
    bytes: Uint8Array,
    plain: (byte: number) => boolean,
    escape: (byte: number) => string,
): string {
    let body = '';
    for (const b of bytes) body += plain(b) ? String.fromCharCode(b) : escape(b);
    return body;
}
