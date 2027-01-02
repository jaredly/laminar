// What `ElaborationBuilder.finish` is compared with: an elaboration renumbered afterwards, by walking
// all of it, so that it says only what its own definition does. The compiler did this itself before
// `finish` gave every id its final number (docs/plans/shared-checked-types-plan.md, Phase 4).
//
// It puts the global bindings in the order of their names, and numbers the bindings (`b`), places
// (`p`), type variables (`t`) and rigid variables (`r`) in the order they are met here, which is not
// the order that `finish` meets them in. Nothing else is touched. So two elaborations of a
// definition that differ only in those numbers become the same, and an id that is written in two
// ways by mistake stays two ids.
import { freezeChecked, type Elaboration } from '../../src/frontend/elaborated.ts';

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

/** `elaboration` with its ids numbered in the order that they are met in it. Idempotent. */
export function canonicalElaboration(elaboration: Elaboration): Elaboration {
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
    return freezeChecked(rename(trimmed) as Elaboration);
}
