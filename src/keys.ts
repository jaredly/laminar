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

/** The key of a path of steps (record fields, tuple positions and the like). */
export function pathKey(path: readonly (string | number)[]): string {
    return key('path', ...path);
}

/**
 * A structural key for JSON-shaped data, with record keys in sorted order and `undefined`
 * members omitted as `JSON.stringify` omits them. Values in arrays that JSON would write as
 * `null` (undefined, functions and symbols) are `null` here too. Unlike JSON, atoms are
 * length-prefixed and child keys embed without escaping, so nested values stay linear in size.
 */
export function structureKey(value: unknown, omit?: (name: string) => boolean): string {
    return key('value', structurePart(value, omit));
}

function structurePart(value: unknown, omit?: (name: string) => boolean): KeyPart {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? (value === 0 ? 0 : value) : null;
    if (Array.isArray(value))
        return child(
            key(
                'array',
                ...value.map((item) =>
                    item === undefined || typeof item === 'function' || typeof item === 'symbol'
                        ? null
                        : structurePart(item, omit),
                ),
            ),
        );
    if (typeof value === 'object') {
        const entries = Object.entries(value as Record<string, unknown>)
            .filter(
                ([name, entry]) =>
                    !omit?.(name) &&
                    entry !== undefined &&
                    typeof entry !== 'function' &&
                    typeof entry !== 'symbol',
            )
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return child(
            key(
                'record',
                ...entries.flatMap(([name, entry]) => [name, structurePart(entry, omit)]),
            ),
        );
    }
    throw new TypeError(`Cannot build a structural key from ${typeof value}`);
}
