// An elaboration that says only what its own definition does (docs/done/aggressive-caching.md,
// Phase 3).
//
// The checker puts every name of the environment in scope as a global binding before it reads a
// body, whether the body uses it or not, and numbers the bindings, places and type variables of
// the definition after them. So the elaboration of a function depends on how many definitions
// were checked before it, and on their types: add an unrelated function above it, or change one,
// and its elaboration changes in the records of the globals it never mentions, and in the
// number of every id after them. A cache that keeps an elaboration by what the item uses cannot
// serve it where the environment is another one.
//
// `canonicalElaboration` removes that dependence. It drops the global bindings nothing refers
// to, puts the ones that remain in the order of their names, and numbers the bindings (`b`),
// places (`p`), type variables (`t`) and rigid variables (`r`) in the order they are met, so two
// checks of the same definition against different environments give the same elaboration if
// they used the same names. Nothing else is touched, and the result is as valid as the original:
// every id that anything refers to is still there, and means what it did.
import { freezeTree, type Elaboration } from './elaborated.ts';

/** The series of ids the checker numbers in the order the environment gave them. */
const SERIES = 'bptr';

/** Whether `text` from `at` on is a series letter and a number. */
function numberedAt(text: string, at: number): boolean {
    if (at + 1 >= text.length || !SERIES.includes(text[at]!)) return false;
    for (let i = at + 1; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 48 || code > 57) return false;
    }
    return true;
}

/** Elaborations that were made canonical, or restored from ones that were. */
const known = new WeakSet<object>();

/** Whether `canonicalElaboration` made this, so that it need not be done again. */
export const isCanonical = (elaboration: Elaboration): boolean => known.has(elaboration);

/** Record that an elaboration is canonical, as one decoded from a cache is. */
export function markCanonical<T extends Elaboration>(elaboration: T): T {
    known.add(elaboration);
    return elaboration;
}

/** The fields whose contents are syntax: they carry node ids, which no environment numbers. */
const SYNTAX = new Set(['source', 'declaration']);

/**
 * `elaboration` without what the environment it was checked in added to it. Idempotent; an
 * elaboration it made is returned as it is.
 */
export function canonicalElaboration(elaboration: Elaboration): Elaboration {
    if (known.has(elaboration)) return elaboration;
    const prefix = `${elaboration.id}/`;
    /** Whether the string is a numbered id of this definition. */
    const numbered = (text: string): boolean =>
        text.length > prefix.length && text.startsWith(prefix) && numberedAt(text, prefix.length);

    // What refers to each id: a global binding that nothing refers to is dead.
    const uses = new Map<string, number>();
    const count = (value: unknown): void => {
        if (typeof value === 'string') {
            if (numbered(value)) uses.set(value, (uses.get(value) ?? 0) + 1);
        } else if (value && typeof value === 'object') {
            if (Array.isArray(value)) for (const child of value) count(child);
            else
                for (const key of Object.keys(value))
                    if (!SYNTAX.has(key)) count((value as Record<string, unknown>)[key]);
        }
    };
    count({ ...elaboration, source: undefined, declaration: undefined });
    // A binding is counted once for its own `id`, and a global's place once for its own `place`.
    // A definition's own global carries its source-shaped display name for target emitters even
    // when its body never refers to itself; keep it as other emitters expect it.
    const dead = (b: Elaboration['bindings'][number]): boolean =>
        b.kind === 'global' &&
        b.definition !== elaboration.id &&
        uses.get(b.id) === 1 &&
        uses.get(b.place) === 1;
    const globals = elaboration.bindings
        .filter((b) => b.kind === 'global' && !dead(b))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const rest = elaboration.bindings.filter((b) => b.kind !== 'global');
    const trimmed = { ...elaboration, bindings: [...globals, ...rest] };

    // Number the ids in the order they are met, a series at a time.
    const next = new Map<string, number>();
    const names = new Map<string, string>();
    const meet = (value: unknown): void => {
        if (typeof value === 'string') {
            if (numbered(value) && !names.has(value)) {
                const series = value[prefix.length]!;
                const index = next.get(series) ?? 0;
                next.set(series, index + 1);
                names.set(value, `${prefix}${series}${index}`);
            }
        } else if (value && typeof value === 'object') {
            if (Array.isArray(value)) for (const child of value) meet(child);
            else
                for (const [key, child] of Object.entries(value)) if (!SYNTAX.has(key)) meet(child);
        }
    };
    meet(trimmed);
    const rename = (value: unknown): unknown => {
        if (typeof value === 'string') return names.get(value) ?? value;
        if (!value || typeof value !== 'object') return value;
        if (Array.isArray(value)) return value.map(rename);
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value)) {
            const child = (value as Record<string, unknown>)[key];
            out[key] = SYNTAX.has(key) ? child : rename(child);
        }
        return out;
    };
    const made = freezeTree(rename(trimmed) as Elaboration);
    known.add(made);
    return made;
}
