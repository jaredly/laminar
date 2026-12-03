import { UNWRAP, type SemanticType, type Step } from '../frontend/elaborated.ts';
import { wrapperStep, type IRScheme, type SlotRef } from './typed-ir.ts';
import { isScalarType } from '../scalars.ts';

/** Semantic shapes extracted from linear lowering; record remainders have no path step. */
export type PlaceShape =
    | { kind: 'tuple' }
    | { kind: 'record'; names: string[]; open: boolean }
    | { kind: 'wrapper'; whole: SemanticType & { tag: 'con' } };
export const stepAt = (shape: PlaceShape, n: number): Step | undefined =>
    shape.kind === 'tuple' ? n : shape.kind === 'record' ? shape.names[n] : UNWRAP;
export const partAt = (shape: PlaceShape, step: Step): number =>
    shape.kind === 'tuple'
        ? typeof step === 'number'
            ? step
            : -1
        : shape.kind === 'record'
          ? shape.names.indexOf(step as string)
          : step === UNWRAP || step === 0
            ? 0
            : -1;
export function placeShape(
    imports: readonly IRScheme[],
    type: SemanticType,
): { shape: PlaceShape; types: SemanticType[] } | undefined {
    if (type.tag === 'tuple') return { shape: { kind: 'tuple' }, types: type.items };
    if (type.tag === 'record')
        return {
            shape: { kind: 'record', names: type.fields.map((f) => f.name), open: !!type.rest },
            types: [...type.fields.map((f) => f.type), ...(type.rest ? [type.rest] : [])],
        };
    const wrapper = wrapperStep(imports, type, UNWRAP);
    return wrapper && { shape: { kind: 'wrapper', whole: wrapper.whole }, types: [wrapper.held] };
}
export function placeComponent(
    imports: readonly IRScheme[],
    type: SemanticType,
    step: Step,
): { type: SemanticType; at: number } | undefined {
    const parts = placeShape(imports, type);
    if (!parts) return undefined;
    const at = partAt(parts.shape, step);
    const held = parts.types[at];
    return held && { type: held, at };
}
/** A reference/reborrow never takes ownership of its source's restoration. */
export const directLens = (slot: SlotRef): { kind: 'direct'; slot: SlotRef } => ({
    kind: 'direct',
    slot,
});
export const scalarCopyType = (type: SemanticType): boolean =>
    type.tag === 'con' && !type.args.length && isScalarType(type.name);

/** Borrowed calls complete like nested scopes, last argument first. Aggregate lens
 * children keep source order; this query only orders the call's borrowed arguments. */
export function borrowedCompletionOrder<T>(argumentsInSourceOrder: readonly T[]): T[] {
    return [...argumentsInSourceOrder].reverse();
}
