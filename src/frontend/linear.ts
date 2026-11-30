/**
 * Linear types (dual mode): values that cannot be copied. A type is linear when it is declared
 * `type linear`, or when it contains a linear type as a type argument, tuple item, record field or constructor argument.
 * A closure is linear when it captured a linear value or an owned lens (docs/owned-lenses.md).
 */
import { OPENED } from './elaborated.ts';

type Shape = {
    tag: string;
    name?: string;
    args?: Shape[];
    items?: Shape[];
    fields?: { type: Shape }[];
    rest?: Shape;
    row?: Shape;
    capture?: string;
};

/** `isDeclaredLinear` says whether a named union was declared `type linear`. */
export function isLinear(type: Shape, isDeclaredLinear: (name: string) => boolean): boolean {
    const any = (types: Shape[] | undefined) =>
        (types ?? []).some((t) => isLinear(t, isDeclaredLinear));
    switch (type.tag) {
        case 'con':
            // A channel is a handle, shared between tasks, whatever it carries.
            if (type.name === 'Chan') return false;
            // Partly moved out of: nothing to consume once all it held is gone, and until
            // then as linear as it was declared, or as what is left.
            if (type.name === OPENED) {
                const [whole, held] = type.args as [Shape, Shape];
                if (held.tag === 'tuple' && !held.items!.length) return false;
                return isDeclaredLinear(whole.name!) || isLinear(held, isDeclaredLinear);
            }
            return isDeclaredLinear(type.name!) || any(type.args);
        case 'tuple':
            return any(type.items);
        case 'record':
            return (
                any(type.fields?.map((f) => f.type)) ||
                (!!type.rest && isLinear(type.rest, isDeclaredLinear))
            );
        case 'union':
            return isLinear(type.row!, isDeclaredLinear);
        case 'fn':
            return type.capture === 'linear';
        default:
            return false;
    }
}
