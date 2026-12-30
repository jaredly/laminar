import { namedCases, type SemanticType } from '../core/semantic.ts';
import { displayEffect } from '../effects.ts';

/**
 * What calling a function is certain to do. Both lists are sorted, and both empty means the
 * function adds nothing of its own: what its arguments do is not counted until it is known.
 */
export type Purity = Readonly<{
    effectNames: readonly string[];
    errorNames: readonly string[];
}>;

const sorted = (names: Iterable<string>): string[] => [...new Set(names)].sort();

/**
 * The purity of a value of `type`, or undefined where it is not known to be a function. The
 * effects of ending a lens that the function returns count as its own, since calling it is
 * what causes them. Effect and row variables add nothing, and the reserved case of a throws
 * row is not an error anyone can catch.
 */
export function purityOf(type: SemanticType | undefined): Purity | undefined {
    if (type?.tag !== 'fn') return undefined;
    const ending = type.result.tag === 'flow' ? type.result.effects : undefined;
    return {
        effectNames: sorted(
            [...(type.effects?.names ?? []), ...(ending?.names ?? [])].map((id) =>
                displayEffect(id),
            ),
        ),
        errorNames:
            type.throws?.tag === 'record'
                ? sorted(namedCases(type.throws.fields).map(({ name }) => name))
                : [],
    };
}
