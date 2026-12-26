/**
 * Deep structural equality for the JSON-shaped data compiler passes compare, without serializing it.
 *
 * - Arrays compare element by element, in order, and an array is never equal to a record.
 * - Records compare by their own enumerable keys, ignoring key order. A property whose value is
 *   `undefined`, a function or a symbol is absent, as `JSON.stringify` omits it (Go's deferred
 *   storage leaves hold a function beside the `key` that identifies it).
 * - Numbers compare as SameValueZero: `NaN` equals `NaN`, and `0` equals `-0`. Other primitives
 *   compare by value; functions and symbols in value position by identity.
 * - An object with a `toJSON` method compares as the result of calling it, so a backend `Code`
 *   expression compares by its spelling.
 *
 * Values are JSON-shaped and acyclic. Other objects without `toJSON` (a `Map`, `Set` or typed
 * array, say) compare by identity only.
 */
export function structuralEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b);
    if (!isObject(a) || !isObject(b)) return false;
    const left = jsonValue(a),
        right = jsonValue(b);
    if (left !== a || right !== b) return structuralEqual(left, right);
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        for (let index = 0; index < a.length; index++)
            if (!structuralEqual(a[index], b[index])) return false;
        return true;
    }
    if (!isRecord(a) || !isRecord(b)) return false;
    const keys = presentKeys(a),
        otherKeys = presentKeys(b);
    if (keys.length !== otherKeys.length) return false;
    const present = new Set(otherKeys);
    for (const key of keys) if (!present.has(key) || !structuralEqual(a[key], b[key])) return false;
    return true;
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

const isRecord = (value: object): value is Record<string, unknown> => {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
};

/** The value `JSON.stringify` would serialize in place of `value`, if a `toJSON` method replaces it. */
function jsonValue(value: object): unknown {
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON !== 'function') return value;
    const result: unknown = (toJSON as () => unknown).call(value);
    return result === value ? value : result;
}

/** Own enumerable string keys whose values JSON-shaped comparison keeps. */
function presentKeys(value: Record<string, unknown>): string[] {
    return Object.keys(value).filter((key) => {
        const entry = value[key];
        return entry !== undefined && typeof entry !== 'function' && typeof entry !== 'symbol';
    });
}
