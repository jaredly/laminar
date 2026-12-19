import type { Lens, Linear, Pat } from '../../ast.ts';
import type { Sink } from '../../../throws.ts';
import type { ElaborationBuilder } from '../../elaborated.ts';
import type { Reason, Spot } from '../../mismatch.ts';
import type { FlowTy, Mismatch, Ty } from '../../types.ts';
import type { Hint } from '../../hints.ts';
import type { BranchArm, Binding, Env, InferContext, Root, View } from '../context.ts';
import type { AnnotationResolver } from '../annotations.ts';
import type { DiagnosticExplainer } from '../explain.ts';
import type { IntegerLiterals } from '../literals.ts';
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
    readonly explain: DiagnosticExplainer;
    readonly nominal: NominalResolver;
    readonly effects: EffectAndThrowChecker;
    readonly ownership: PlaceEnvironment;
    readonly annotations: AnnotationResolver;
    readonly literals: IntegerLiterals;
    /** The type and mode recorded so far for each node. */
    readonly types: ReadonlyMap<object, FlowTy>;
    /** Set while matching the pattern of a focus arm, whose names are bound to its view. */
    matchingFocus: boolean;
    /** The path being checked has met a recovery trap, so nothing on it need be left in order. */
    readonly trapped: boolean;
    /** The path being checked has thrown, so what follows on it never runs. */
    diverged: boolean;
    /** Where what is thrown by the code being checked goes. */
    sink: Sink;
    /** The name of the definition being checked, if it has one. */
    readonly selfName?: string;
    /** The definitions of the group that the code being checked has used. */
    readonly recursiveUses: readonly { readonly selfName?: string }[];
    readonly group: { readonly caught: Map<string, { caller: string; callee: string }> };

    /** Check `n` as a value; `expected` is what is already known of the type wanted, if any. */
    linear(n: Linear, env: Env, expected?: Hint): Ty;
    /** Check `n` as a lens. */
    lens(n: Lens, env: Env): View;
    /** Check `p` against `type`, binding its names into `env`. */
    pattern(p: Pat, type: Ty, env: Env, source?: Binding, seen?: Map<string, Spot>): void;

    /** Do `work`, whose mistakes are in `node` rather than in what is around it. */
    within<T>(node: object, work: () => T): T;
    /** Make two types the same, for the reason `why` gives if they cannot be. */
    expect(a: Ty, b: Ty, loc: number, why: (mismatch: Mismatch) => Reason): void;
    /** Check the pattern of arm `at` of `arms` against `scrutinee`, binding its names. */
    armPattern(arms: { pat: Pat }[], at: number, scrutinee: Ty, env: Env): void;
    /** End the scope of what `arm`'s pattern bound in `sub`. */
    bindingScope(arm: { pat: Pat; body: Linear }, sub: Env): void;
    /** Run the `arms` of `n` as paths that join again, each from the state they all start in. */
    joinArms(n: Linear, env: Env, roots: Root[], arms: BranchArm[]): void;

    /** The binding `name` names in `env`. */
    lookup(env: Env, name: string, loc: number, near?: readonly string[]): Binding;
    /** The place a field lens or field access names. */
    fieldPlace(n: (Linear | Lens) & { type: 'field' }, env: Env): Binding;
    /** Note that `node` uses `b`, as a value or as a lens. */
    use(node: object, b: Binding, mode: 'value' | 'lens'): void;
    /** Require that `value` is owned, saying `message` if it is a plain (shared) one. */
    requireOwned(value: object, loc: number, message: string): void;
    /** A value of this type is discarded here. */
    dropped(type: Ty, loc: number, message: string): void;
    /** Refine `type`, a record or an unknown, until it shows a field `name`. */
    requireField(type: Ty, name: string, loc: number): void;
    /** Require that the whole value be replaceable, to do `what` with it. */
    requireFlag(flag: Ty | undefined, loc: number, what: string): void;
    /** Record the type and mode of `node` in the elaboration. */
    record(node: object, t: FlowTy): void;
}
