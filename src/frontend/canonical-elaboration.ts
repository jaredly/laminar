// An elaboration that says only what its own definition does (docs/done/aggressive-caching.md,
// Phase 3).
//
// The checker numbers the bindings, places and type variables of a definition in the order it
// meets them, and lists a global when something first uses it. The numbers count more than the
// elaboration holds: places of globals that are only looked up, and variables of the solver, which
// the whole recursion group shares. A cache that keeps an elaboration by what the item uses needs
// one that depends on nothing else.
//
// `canonicalElaboration` removes that dependence. It puts the global bindings in the order of
// their names, and numbers the bindings (`b`), places (`p`), type variables (`t`) and rigid
// variables (`r`) in the order they are met, so two checks of the same definition against
// different environments give the same elaboration if they used the same names. A global that is
// not used was never listed (`PlaceEnvironment.use`). Nothing else is touched, and the result is
// as valid as the original: every id that anything refers to is still there, and means what it did.
import { detachInterned, isInterned } from '../core/intern.ts';
import { freezeTree, type Elaboration } from './elaborated.ts';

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
 * Whether `text` is a numbered id of the definition `prefix` names: a series letter (`b`, `p`, `t`
 * or `r`) and digits. The checker numbers each series in the order it meets them.
 */
function isNumberedId(text: string, prefix: string): boolean {
    if (text.length <= prefix.length + 1 || !text.startsWith(prefix)) return false;
    if (!'bptr'.includes(text[prefix.length]!)) return false;
    for (let i = prefix.length + 1; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 48 || code > 57) return false;
    }
    return true;
}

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
    // A type is one object wherever it occurs, so it is gone through once.
    const met = new Set<object>();
    const meet = (value: unknown): void => {
        if (typeof value === 'string') {
            if (numbered(value) && !names.has(value)) {
                const series = value[prefix.length]!;
                const index = next.get(series) ?? 0;
                next.set(series, index + 1);
                names.set(value, `${prefix}${series}${index}`);
            }
        } else if (value && typeof value === 'object') {
            if (isInterned(value)) {
                if (met.has(value)) return;
                met.add(value);
            }
            if (Array.isArray(value)) for (const child of value) meet(child);
            else
                for (const [key, child] of Object.entries(value)) if (!SYNTAX.has(key)) meet(child);
        }
    };
    meet(trimmed);
    const renamed = new Map<object, unknown>();
    const rename = (value: unknown): unknown => {
        if (typeof value === 'string') return names.get(value) ?? value;
        if (!value || typeof value !== 'object') return value;
        if (!isInterned(value)) return copy(value);
        let made = renamed.get(value);
        if (!made) renamed.set(value, (made = detachInterned(copy(value))));
        return made;
    };
    const copy = (value: object): unknown => {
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
