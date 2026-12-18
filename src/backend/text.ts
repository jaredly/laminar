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
