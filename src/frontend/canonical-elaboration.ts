// An elaboration that says only what its own definition does (docs/done/aggressive-caching.md,
// Phase 3).
//
// The checker numbers the bindings, places and type variables of a definition in the order it
// meets them, after the globals of the environment it was checked in. So the elaboration of a
// function depends on how many definitions were checked before it, and on their types: add an
// unrelated function above it, or change one, and the number of every id after them changes. A
// cache that keeps an elaboration by what the item uses cannot serve it where the environment is
// another one.
//
// `canonicalElaboration` removes that dependence. It puts the global bindings in the order of
// their names, and numbers the bindings (`b`), places (`p`), type variables (`t`) and rigid
// variables (`r`) in the order they are met, so two checks of the same definition against
// different environments give the same elaboration if they used the same names. The globals a
// definition does not use are already left out when it is finished (`ElaborationBuilder.finish`).
// Nothing else is touched, and the result is as valid as the original: every id that anything
// refers to is still there, and means what it did.
import { freezeTree, isNumberedId, type Elaboration } from './elaborated.ts';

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
    const numbered = (text: string): boolean => isNumberedId(text, prefix);

    const globals = elaboration.bindings
        .filter((b) => b.kind === 'global')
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
