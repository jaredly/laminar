/**
 * Structural keys for compiler identities: a tag followed by atoms and child keys in order.
 * Every atom is length-prefixed and every key carries its own length, so a key can be embedded
 * in another without escaping its text again. Building a key costs work linear in the sizes of
 * its parts, and distinct structures spell distinct text.
 *
 * Consumers compare and hash keys, never parse them. Their text is not a compatibility contract.
 */
export type KeyAtom = string | number | boolean | null;
const childBrand = Symbol('key-child');
/** A key built by `key`, embedded as a self-delimiting part of a larger key. */
export type KeyChild = { readonly [childBrand]: string };
export type KeyPart = KeyAtom | KeyChild;

/** Embed a key built by `key` as a child of a larger key. */
export function child(key: string): KeyChild {
    return { [childBrand]: key };
}

function atom(value: KeyAtom): string {
    switch (typeof value) {
        case 'string':
            return `s${value.length}:${value}`;
        case 'number': {
            const text = String(value);
            return `n${text.length}:${text}`;
        }
        case 'boolean':
            return value ? 'b1' : 'b0';
        default:
            return 'z';
    }
}

function part(value: KeyPart): string {
    return typeof value === 'object' && value !== null ? value[childBrand] : atom(value);
}

/** A key with the given tag and parts, in order. */
export function key(tag: string, ...parts: KeyPart[]): string {
    let body = atom(tag);
    for (const one of parts) body += part(one);
    return `k${body.length}:${body}`;
}
