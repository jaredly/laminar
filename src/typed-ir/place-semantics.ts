import { UNWRAP, type SemanticType, type Step } from '../frontend/elaborated.ts';
import {
    nestedBlocks,
    wrapperStep,
    type IRBlock,
    type IRFunction,
    type IRScheme,
    type SlotRef,
    type ValueId,
} from './typed-ir.ts';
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

/** Whether a value of `type` is all there is to it, so that a copy holds nothing that is dropped. */
export const copiesFreely = (type: SemanticType): boolean =>
    type.tag === 'tuple'
        ? type.items.every(copiesFreely)
        : scalarCopyType(type) && (type as SemanticType & { tag: 'con' }).name !== 'String';

/**
 * Which arguments a call of the function type `type` borrows, by position, in a program where
 * `TypedProgram.borrowsShared` is set. The types decide: each argument in mode `shared`, unless
 * copying it is free. The caller keeps such an argument until the call returns or throws, and
 * the function adds a reference to what it keeps. A function that gives a lens owns all of its
 * arguments, since what ends the lens may still use them after the call.
 *
 * `handed` has the exceptions, which one function and the calls that name it agree on: see
 * `IRFunction.handed`.
 */
export const borrowedArguments = (
    type: SemanticType & { tag: 'fn' },
    handed: readonly number[] = [],
): number[] =>
    type.result.tag === 'flow'
        ? []
        : type.args.flatMap((a, n) =>
              a.tag === 'plain' &&
              a.mode === 'shared' &&
              !copiesFreely(a.value) &&
              !handed.includes(n)
                  ? [n]
                  : [],
          );
/** Which of its parameters the code of `f` borrows, whoever calls it. */
export const borrowedParameters = (f: Pick<IRFunction, 'type' | 'handed'>): number[] =>
    borrowedArguments(f.type, f.handed);

/**
 * The arguments that each `call` under `root` lends, by the call's result. A detached call lends
 * none: the task outlives it. A `native` is not here, as it owns whatever it takes.
 */
export function lentArguments(root: IRBlock): ReadonlyMap<ValueId, number[]> {
    const callees = new Map<ValueId, SemanticType>();
    const lent = new Map<ValueId, number[]>();
    const walk = (b: IRBlock): void => {
        for (const i of b.instructions) {
            if (i.op === 'call') {
                const type = callees.get(i.callee);
                if (type?.tag !== 'fn') throw new Error(`The callee of ${i.out.id} is not known`);
                lent.set(i.out.id, i.detached ? [] : borrowedArguments(type, i.handed));
            }
            if ('out' in i && i.out.type.tag === 'plain' && i.out.type.value.tag === 'fn')
                callees.set(i.out.id, i.out.type.value);
            nestedBlocks(i).forEach(walk);
        }
    };
    walk(root);
    return lent;
}

/** Borrowed calls complete like nested scopes, last argument first. Aggregate lens
 * children keep source order; this query only orders the call's borrowed arguments. */
export function borrowedCompletionOrder<T>(argumentsInSourceOrder: readonly T[]): T[] {
    return [...argumentsInSourceOrder].reverse();
}
