// What the cache equivalence tests (`item-cache.test.ts`, `unit-cache.test.ts`) compare checks,
// lowered programs and optimized programs with.
import { canonicalElaboration } from '../src/frontend/canonical-elaboration.ts';
import { isElaboration, type AnalysisDefinition } from '../src/frontend/elaborated.ts';
import type { analyzeProgram } from '../src/modules.ts';

type Checked = ReturnType<typeof analyzeProgram>;

/**
 * A check as a cached one gives it. A unit checked against a cache has elaborations that say
 * only what their definitions do, which the checker would not otherwise guarantee, so what an
 * uncached check made is brought to that form before it is compared.
 */
export function settled(checked: Checked): Checked {
    const settle = (definition: AnalysisDefinition): AnalysisDefinition =>
        isElaboration(definition) ? canonicalElaboration(definition) : definition;
    return {
        ...checked,
        elaborations: checked.elaborations.map(settle),
        analyses: new Map(
            [...checked.analyses].map(([unit, analysis]) => [
                unit,
                {
                    ...analysis,
                    executable: analysis.executable.map(settle),
                    tests: analysis.tests.map((test) =>
                        'rejects' in test
                            ? test
                            : { ...test, elaborations: test.elaborations.map(settle) },
                    ),
                },
            ]),
        ),
    };
}

/**
 * `value` with the numbers a checker's global counters made, which name the variables of a scheme
 * and the effect sets of its types, renamed in the order they are met in each scheme. Two checks
 * of one program give schemes that are the same only up to these names.
 */
export function canonical(value: unknown): unknown {
    const rename = (names: Map<number, number>, id: number) => {
        if (!names.has(id)) names.set(id, names.size);
        return names.get(id)!;
    };
    const visit = (node: unknown, names: Map<number, number>): unknown => {
        if (!node || typeof node !== 'object') return node;
        if (Array.isArray(node)) return node.map((child) => visit(child, names));
        if (node instanceof Map)
            return new Map([...node].map(([key, entry]) => [key, visit(entry, names)]));
        if (node instanceof Set) return new Set([...node].map((entry) => visit(entry, names)));
        const object = node as Record<string, unknown>;
        // A scheme names its own variables, which no other scheme shares.
        const own = Array.isArray(object.quantified) && 'body' in object ? new Map() : names;
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(object)) {
            if (typeof entry === 'number' && key === 'effects') out[key] = rename(own, entry);
            else if (
                typeof entry === 'number' &&
                (key === 'parameter' ||
                    (key === 'id' &&
                        (object.tag === 'meta' || object.tag === 'rigid' || 'includes' in object)))
            )
                out[key] = rename(own, entry);
            else if (
                Array.isArray(entry) &&
                entry.every((e) => typeof e === 'number') &&
                (key === 'quantified' ||
                    key === 'heldAcrossThrow' ||
                    key === 'includes' ||
                    key === 'vars')
            )
                out[key] = entry.map((id: number) => rename(own, id));
            else out[key] = visit(entry, own);
        }
        return out;
    };
    return visit(value, new Map());
}

/** Strict, so that `{a: undefined}` is not `{}`. */
export const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b, true);

/** Where two values first differ, for a failure to say. */
export function difference(a: unknown, b: unknown, path = '$'): string | undefined {
    if (same(a, b)) return undefined;
    if (a instanceof Map && b instanceof Map) {
        for (const key of new Set([...a.keys(), ...b.keys()])) {
            const found = difference(a.get(key), b.get(key), `${path}.get(${String(key)})`);
            if (found) return found;
        }
        return `${path}: maps differ in order`;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
        for (let i = 0; i < Math.max(a.length, b.length); i++) {
            const found = difference(a[i], b[i], `${path}[${i}]`);
            if (found) return found;
        }
        return `${path}: arrays differ`;
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
            const found = difference(
                (a as Record<string, unknown>)[key],
                (b as Record<string, unknown>)[key],
                `${path}.${key}`,
            );
            if (found) return found;
        }
    }
    return `${path}: ${JSON.stringify(a)?.slice(0, 80)} != ${JSON.stringify(b)?.slice(0, 80)}`;
}
