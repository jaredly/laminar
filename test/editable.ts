/**
 * A copy of plain data that a test may edit in place. In a checked program equal types are one
 * object (`src/core/intern.ts`), and `structuredClone` keeps them so: an edit of one type would
 * edit all of them. Here no two parts are the same object.
 */
export function editable<T>(value: T): T {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(editable) as T;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, editable(v)])) as T;
}
