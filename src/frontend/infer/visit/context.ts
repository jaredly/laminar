import type { Lens, Linear, Pat } from '../../ast.ts';
import type { ElaborationBuilder } from '../../elaborated.ts';
import type { Spot } from '../../mismatch.ts';
import type { FlowTy, Ty } from '../../types.ts';
import type { Hint } from '../../hints.ts';
import type { Binding, Env, InferContext, View } from '../context.ts';
import type { EffectAndThrowChecker } from '../effects.ts';
import type { NominalResolver } from '../nominal.ts';
import type { PlaceEnvironment } from '../places.ts';

/**
 * What an expression visitor under `visit/` may use of the inferencer: the concerns it
 * collaborates with, the recursion entry points, and the few members of the body being checked
 * that the visitors read or set. `Inferencer` implements it; a visitor never names the class.
 * Groups of visitors add what they need.
 */
export interface InferVisitContext extends InferContext {
    readonly builder: ElaborationBuilder;
    readonly nominal: NominalResolver;
    readonly effects: EffectAndThrowChecker;
    readonly ownership: PlaceEnvironment;
    /** The path being checked has met a recovery trap, so nothing on it need be left in order. */
    readonly trapped: boolean;

    /** Check `n` as a value; `expected` is what is already known of the type wanted, if any. */
    linear(n: Linear, env: Env, expected?: Hint): Ty;
    /** Check `n` as a lens. */
    lens(n: Lens, env: Env): View;
    /** Check `p` against `type`, binding its names into `env`. */
    pattern(p: Pat, type: Ty, env: Env, source?: Binding, seen?: Map<string, Spot>): void;

    /** The binding `name` names in `env`. */
    lookup(env: Env, name: string, loc: number, near?: readonly string[]): Binding;
    /** The place a field lens or field access names. */
    fieldPlace(n: (Linear | Lens) & { type: 'field' }, env: Env): Binding;
    /** Note that `node` uses `b`, as a value or as a lens. */
    use(node: object, b: Binding, mode: 'value' | 'lens'): void;
    /** Require that `value` is owned, saying `message` if it is a plain (shared) one. */
    requireOwned(value: object, loc: number, message: string): void;
    /** Record the type and mode of `node` in the elaboration. */
    record(node: object, t: FlowTy): void;
}
