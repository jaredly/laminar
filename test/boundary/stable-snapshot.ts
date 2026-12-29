/**
 * Hashes and sizes of generated files change with almost any edit to an emitter or a runtime, so
 * two branches that make such edits conflict all through the boundary snapshots. The golden tests
 * replace them before comparing. Paths, roles, recipes, bindings, generated source text and the
 * names in it stay as they are, and so does `abiFingerprint`, which a host depends on.
 *
 * To show that a change emits the same bytes, use `scripts/emit-backend-snapshot.ts`.
 */
export function withoutContentHashes(value: unknown, key?: string): unknown {
    if (key === 'abiFingerprint') return value;
    if (key === 'sha256') return '<hash>';
    if (key === 'bytes' && typeof value === 'number') return '<bytes>';
    if (typeof value === 'string') return /^sha256:[0-9a-f]{64}$/.test(value) ? '<hash>' : value;
    if (Array.isArray(value)) return value.map((item) => withoutContentHashes(item));
    if (value !== null && typeof value === 'object')
        return Object.fromEntries(
            Object.entries(value).map(([name, item]) => [name, withoutContentHashes(item, name)]),
        );
    return value;
}
