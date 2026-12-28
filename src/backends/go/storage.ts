import * as shared from '@/src/backend/storage.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';

export type Expression = Expr | (() => Expr);
export const expression = (value: Expression): Expr =>
    typeof value === 'function' ? value() : value;
// key distinguishes deferred values without evaluating them during storage joins.
export type Leaf = {
    layout: string;
    address?: Expr;
    /** The place `address` was taken of when `address` is `&place`, kept as an expression
     * so that writing through it still reads the locals it names. */
    place?: Expr;
    /** `address` points into a heap box that data owns, so it outlives the frame. */
    heap?: boolean;
    /** The union this leaf denotes is still a scattered lens (`lens`): match on its tag. */
    scattered?: { lens: Expr; layout: string };
    constructed?: { name: string; payload: Data };
} & ({ expression: Expr; key?: undefined } | { expression: Expression; key: string });
export type Data = shared.Data<Leaf>;
export type Cell = shared.Cell<Leaf>;
export type View = shared.View<Leaf>;
export class Storage extends shared.Storage<Leaf> {}
