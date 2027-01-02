import type { ArmPat, Decl, Lens, Linear, Pat, Type } from '../../ast.ts';
import type { Later, PassedValue, Sink } from '../../../throws.ts';
import type { Capture } from '../../constraints.ts';
import type { ElaborationBuilder, Step } from '../../elaborated.ts';
import type { Reason, Spot } from '../../mismatch.ts';
import type { FlowTy, Mismatch, Scheme, Ty } from '../../types.ts';
import type { FunctionValue } from '../../../effect-sightings.ts';
import type { Hint } from '../../hints.ts';
import type { BranchArm, Binding, Env, InferContext, Root, View } from '../context.ts';
import type { AnnotationResolver } from '../annotations.ts';
import type { DiagnosticExplainer } from '../explain.ts';
import type { IntegerLiterals } from '../literals.ts';
import type { EffectAndThrowChecker } from '../effects.ts';
import type { NominalResolver } from '../nominal.ts';
import type { PlaceEnvironment } from '../places.ts';
import type { Walk } from '../walkers.ts';
import type { WalkMode } from '../../where-clauses.ts';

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
    /** Set while matching a pattern of an arm after its first, whose names are the first one's. */
    matchingLater: boolean;
    /** The path being checked has met a recovery trap, so nothing on it need be left in order. */
    trapped: boolean;
    /** The path being checked has thrown, so what follows on it never runs. */
    diverged: boolean;
    /** Where what is thrown by the code being checked goes. */
    sink: Sink;
    /** The name of the definition being checked, if it has one. */
    readonly selfName?: string;
    /** The definitions of the group that the code being checked has used. */
    readonly recursiveUses: readonly { readonly selfName?: string }[];
    readonly group: {
        readonly caught: Map<string, { caller: string; callee: string }>;
        /** The named members of the group, which are checked together. */
        readonly byName: ReadonlyMap<string, GroupMember>;
        /** Restricted closures given to a member, which has to be shown to call them once. */
        readonly restricted: {
            target: GroupMember;
            index: number;
            node: Linear;
            capture: Capture;
        }[];
        /** Whether the definition is checked together with others that use each other. */
        readonly mutual: boolean;
    };
    /** The function whose body is being checked as a whole, as against the closures in it. */
    readonly rootFunction?: object;
    /** The declaration of the definition being checked, if it has one. */
    readonly rootDeclaration?: Decl;
    /** The type the signature of the definition being checked states, if it has one. */
    readonly signature?: Ty & { tag: 'fn' };
    /** A closed list the definition declares for its body, and the open row of its type. */
    readonly limit?: { body: Ty; type: Ty };
    /** The row of dependencies the code being checked may use. */
    ambient: Ty;
    /** The functions each `inject` around the code being checked supplies, by name. */
    injected: ReadonlyMap<string, readonly PassedValue[]>;
    /** What the item itself throws: what a call of itself does. */
    readonly selfThrows: Ty;
    /** Types that something outside the code being checked has a say in. */
    readonly external: Ty[];
    /** The types of the definition's own parameters, which a caller has a say in. */
    parameterTypes: Ty[];
    /** What the definition's own body throws, as against what only its row lists. */
    ownErrors: ReadonlyMap<string, number>;
    /** What the definition's parameters are shown to accept, once the rest of its group agrees. */
    rootAccepting?: () => number[];
    /** For each use of a name passed to a parameter of a member, which one it is. */
    readonly forwards: Map<string, { target: GroupMember; index: number }>;
    /** The body being checked, once it is prepared. */
    readonly ast: Linear;
    /** Checks that need every type known, which run once the group is. */
    readonly deferred: (() => void)[];
    /** The expression being called, which is not used as a value of its own. */
    callee?: object;
    /** The stable identity of a member a dot call selected, keyed by the node it built. */
    readonly calleeDefinitions: WeakMap<object, string>;
    /** Set while a plain parameter's pattern is checked, whose value is not the function's to drop. */
    sharedPattern: boolean;

    /** Check `n` as a value; `expected` is what is already known of the type wanted, if any. */
    linear(n: Linear, env: Env, expected?: Hint): Ty;
    /** Check `n` as a lens. */
    lens(n: Lens, env: Env): View;
    /** Check `p` against `type`, binding its names into `env`. */
    pattern(p: Pat, type: Ty, env: Env, source?: Binding, seen?: Map<string, Spot>): void;

    /** Give `type` what something states for it before the body is checked. */
    seed(type: Ty, stated: Hint, written?: Type): void;
    /** What other members of the group have said their calls pass to parameter `index`. */
    sharedParameter(index: number): Ty | undefined;
    /** Do `work`, and if two types turn out to differ, say why they had to match. */
    matching<T>(why: (mismatch: Mismatch) => Reason | undefined, work: () => T): T;
    /** Hold the expressions `body` returns to `wanted`, in a retry. */
    expectTails(body: Linear, wanted: Ty): void;
    /** Where what is thrown by a body, not yet settled, will go. */
    later(): Later | undefined;
    /** The types that something outside the code being checked has a say in. */
    externalVariables(): Set<number>;
    /** Say where `error` is, if it does not yet say. */
    locate(error: unknown, node: object): void;
    /** Do `work`, whose mistakes are in `node` rather than in what is around it. */
    within<T>(node: object, work: () => T): T;
    /** Make two types the same, for the reason `why` gives if they cannot be. */
    expect(a: Ty, b: Ty, loc: number, why: (mismatch: Mismatch) => Reason): void;
    /** Check the pattern of arm `at` of `arms` against `scrutinee`, binding its names. */
    armPattern(arms: { pat: ArmPat }[], at: number, scrutinee: Ty, env: Env): void;
    /** End the scope of what `arm`'s pattern bound in `sub`. */
    bindingScope(arm: { pat: ArmPat; body: Linear }, sub: Env): void;
    /** Run the `arms` of `n` as paths that join again, each from the state they all start in. */
    joinArms(n: Linear, env: Env, roots: Root[], arms: BranchArm[]): void;

    /** Find the member for each method requirement whose receiver is now known. */
    solveMethods(): void;
    /**
     * Ask for the member that walks `receiver` as a loop of this `mode` does, written `at`. `whole`
     * is whether a lens on it may replace all of it.
     */
    requireWalker(mode: WalkMode, keyed: boolean, receiver: Ty, whole: Ty, at: Spot): Walk;
    /** Make what a walker needs, throws and performs what the body it is given does. */
    oneArrow(walk: Walk): void;
    /**
     * What a dot call of `member` on `receiver` calls, if the definition's `where` clause has
     * it, and whether that takes a lens on the receiver. Refuses one on a type variable of the
     * signature that the clause does not mention.
     */
    constrainedCallee(
        receiver: Ty,
        member: string,
        loc: number,
        env: Env,
        /** The place the receiver names, if it is one. */
        place?: Lens,
    ): { callee: Linear; lens: boolean } | undefined;

    /** The binding `name` names in `env`. */
    lookup(env: Env, name: string, loc: number, near?: readonly string[]): Binding;
    /** Refuse a dot call of `owner.member`, which is not in scope. */
    unknownMember(owner: string, member: string, loc: number): never;
    /** The place a field lens or field access names. */
    fieldPlace(n: (Linear | Lens) & { type: 'field' }, env: Env): Binding;
    /** Note that `node` uses `b`, as a value or as a lens. */
    use(node: object, b: Binding, mode: 'value' | 'lens'): void;
    /** Require that `value` is owned, saying `message` if it is a plain (shared) one. */
    requireOwned(value: object, loc: number, message: string, type: Ty): void;
    /** A value of this type is discarded here. */
    dropped(type: Ty, loc: number, message: string): void;
    /** Refine `type`, a record or an unknown, until it shows a field `name`. */
    requireField(type: Ty, name: string, loc: number): void;
    /** Require that the whole value be replaceable, to do `what` with it. */
    requireFlag(flag: Ty | undefined, loc: number, what: string): void;
    /** Record the type and mode of `node` in the elaboration. */
    record(node: object, t: FlowTy): void;

    /** The part of the type at `path` that a field `name` of `type` names. */
    fieldSteps(type: Ty, name: string, loc: number): Step[];
    /** No two targets may overlap; with `others`, no target may overlap one of those. */
    disjoint(targets: Binding[], loc: number, others?: Binding[]): void;
    /** Fit an argument or a call to the callee named `name`, saying why if errors differ. */
    fitting<T>(name: string | undefined, scheme: Scheme | undefined, fit: () => T): T;
    /** Give the dependencies `value` needs a place in the row of the code being checked. */
    bindNeeds(value: Ty, loc: number): Ty;
    /** What the call of `callee` needs, given the member it names, if it names one. */
    calleeNeeds(callee: Ty, member: GroupMember | undefined, loc: number): Ty | undefined;
    /** The cases named by the function types anywhere in `type`, or by the row `type`. */
    listedCases(type: Ty | undefined): string[];
    /** The cases named by the function types anywhere in `type`. */
    thrownWithin(type: Ty): string[];
    /** The names of the dependencies a function of `type` needs. */
    neededNames(type: Ty): Set<string>;
    /** The functions that the expression `n`, of type `type`, hands over. */
    passedValues(n: Linear, type: Ty | undefined): readonly PassedValue[];
    /** The effect variables of every arrow and lens within `type`. */
    effectsWithin(type: Ty): number[];
    /** As `passedValues`, for effects, which are not known until everything is solved. */
    effectValues(n: Linear, type: Ty | undefined): readonly FunctionValue[];
}

/** A body of the group of the one being checked: what a call of it, or a use of it, reads. */
export interface GroupMember extends InferVisitContext {
    /** For each parameter, whether the body is shown to call it exactly once. */
    readonly proven: ReadonlySet<number>;
}
