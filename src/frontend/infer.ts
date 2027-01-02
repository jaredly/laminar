import { lensName, openLens, parameterLensMode, readOnlyPart } from './infer/lens-mode.ts';
import { vectorLinearRefusals } from './vector-library.ts';
import { isHostService } from '../host-services.ts';
import { eachParameter } from '../core/semantic.ts';
import {
    pickedByUses,
    validateWhereClause,
    walkerName,
    walkerNames,
    keyedWalkerNames,
    walkerMode,
    type WalkMode,
} from './where-clauses.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { movedBuiltinNames } from './builtin-table.ts';
import type {
    Binding,
    BranchArm,
    Env,
    InferOptions,
    PathState,
    ReadOnly,
    Root,
    TypeDefinitions,
    View,
} from './infer/context.ts';
import { SchemeImports, type Published } from './infer/imports.ts';
import { wholeFlag, dependencyRoot, holdsOf, listed, nodeId, resultOf } from './infer/context.ts';
import { AnnotationResolver } from './infer/annotations.ts';
import { IntegerLiterals } from './infer/literals.ts';
import { EffectAndThrowChecker } from './infer/effects.ts';
import { NominalResolver } from './infer/nominal.ts';
import {
    builtInSource,
    header,
    noKey,
    noLens,
    walkerType,
    writeClause,
    type Walk,
} from './infer/walkers.ts';
import { PlaceEnvironment } from './infer/places.ts';
import type { Copy } from './infer/copies.ts';
import { DiagnosticExplainer, constantUnder } from './infer/explain.ts';
import type { InferVisitContext } from './infer/visit/context.ts';
import { alternativePatterns } from './infer/visit/alternatives.ts';
import { caseBody, lensCase } from './infer/visit/case.ts';
import { forBody } from './infer/visit/for.ts';
import { lambda } from './infer/visit/lambda.ts';
import { alias, letBody } from './infer/visit/let.ts';
import { throwValue, tryBody } from './infer/visit/try.ts';
import {
    argumentType,
    call,
    fitKind,
    nominalOwner,
    recheckArgument,
    unaccepted,
} from './infer/visit/call.ts';
import { update } from './infer/visit/update.ts';
export type {
    DeclaredNames,
    ExpressionRecovery,
    StructuralCompare,
    InferOptions,
    TypeDefinition,
    TypeDefinitions,
} from './infer/context.ts';
export type { TypeEnvironment } from './infer/imports.ts';

/**
 * Former effectful globals whose implementation now lives in a platform. These are diagnostic
 * hints only: the operation is declared by whichever platform the program selects, and the
 * example names a shipped package rather than imposing a dependency.
 */
export const movedHostServiceNames = new Map<string, { operation: string; platform: string }>([
    ['getInput', { operation: 'Console.getInput', platform: 'demo-io' }],
    ['waitKey', { operation: 'Console.waitKey', platform: 'demo-io' }],
    ['readBytes', { operation: 'File.readBytes', platform: 'demo-io' }],
    ['writeFile', { operation: 'File.writeFile', platform: 'demo-io' }],
    ['writeBytes', { operation: 'File.writeBytes', platform: 'demo-io' }],
    ['random', { operation: 'Random.below', platform: 'demo-io' }],
    ['print', { operation: 'Console.print', platform: 'demo-io' }],
    ['write', { operation: 'Console.write', platform: 'demo-io' }],
    ['sleep', { operation: 'Clock.sleep', platform: 'demo-net' }],
    ['chanNew', { operation: 'Channel.new', platform: 'demo-net' }],
    ['chanSend', { operation: 'Channel.send', platform: 'demo-net' }],
    ['chanRecv', { operation: 'Channel.recv', platform: 'demo-net' }],
    ['listen', { operation: 'Network.listen', platform: 'demo-net' }],
    ['accept', { operation: 'Network.accept', platform: 'demo-net' }],
    ['recv', { operation: 'Network.recv', platform: 'demo-net' }],
    ['send', { operation: 'Network.send', platform: 'demo-net' }],
    ['closeHandle', { operation: 'Network.closeHandle', platform: 'demo-net' }],
]);
import { constructorKey, tagOf, typeOf, decodeDeclarationIdentity } from './identity.ts';
export { constructorKey, tagOf, typeOf } from './identity.ts';
import { Capabilities } from './capabilities.ts';
import type { Capture } from './constraints.ts';
import {
    ElaborationBuilder,
    type Elaboration,
    type ElaborationContext,
    type MethodEvidence,
    type BindingRecord,
    type RawState,
    type Step,
    UNWRAP,
} from './elaborated.ts';
import type { LiteralValue } from './literal-data.ts';
import { methodTargetFromScheme } from './methods.ts';
import { orderShapeComponents, type OrderShape } from './order-shapes.ts';
import { explainMismatch, type Reason, type Spot } from './mismatch.ts';
import {
    alternatives,
    free,
    names,
    type ArmPat,
    type Linear,
    type Lens,
    type Pat,
    type Type,
    type Decl,
} from './ast.ts';
import {
    CANCELLED,
    Solver,
    TypeDiagnostic,
    endingAt,
    type Mismatch,
    NOWHERE,
    con,
    tuple,
    union,
    record,
    fn,
    plain,
    flow,
    mono,
    mapEffects,
    mapFlow,
    printType,
    FIXED,
    OWNED,
    OWN_LENS,
    READ_LENS,
    REPLACEABLE,
    SHARED,
    mapType,
    needs,
    NO_NEEDS,
    withMethods,
    type MethodRequirement,
    type Need,
    type Ty,
    type FlowTy,
    type Scheme,
    NO_THROWS,
    rebuildFn,
} from './types.ts';
import {
    type Later,
    type PassedValue,
    type Sink,
    type ThrowOrigin,
    type ThrowSighting,
    type Variable,
} from '../throws.ts';
import { type EffectSightings, type FunctionValue } from '../effect-sightings.ts';
import { freshEffect } from '../effects.ts';
import { similarName, similarNames } from './similar-name.ts';
import { isBuiltinTypeName, isPreludeTypeName } from './type-names.ts';
export { isBuiltinTypeName };
import {
    argumentHint,
    either,
    fieldHint,
    itemHint,
    payloadMatcher,
    valueOf,
    type Hint,
} from './hints.ts';
import { ELEMENT } from './normalize-vectors.ts';
import type { Pending } from '../unwind.ts';

/** Whether a pattern takes every value of its type. */
const irrefutable = (p: Pat): boolean =>
    p.type === 'id' ||
    p.type === 'drop' ||
    (p.type === 'tuple' && p.items.every(irrefutable)) ||
    (p.type === 'record' && p.fields.every((f) => irrefutable(f.pat))) ||
    // A wrapper has one shape.
    (p.type === 'constructor' && !!p.wrapper && p.args.every(irrefutable));
/**
 * The expressions in `tree` whose value is thrown away: a statement, and what a discarded block,
 * branch or `try` gives.
 */
const discardedValues = (tree: unknown): WeakSet<object> => {
    const found = new WeakSet<object>();
    const pending: [node: unknown, discarded: boolean][] = [[tree, false]];
    while (pending.length) {
        const [node, discarded] = pending.pop()!;
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) {
            for (const each of node) pending.push([each, discarded]);
            continue;
        }
        const n = node as any;
        if (discarded) found.add(n);
        for (const [key, child] of Object.entries(n)) {
            if (n.type === 'let' && key === 'value') pending.push([child, n.pat.type === 'drop']);
            // Nothing takes what the cleanup of a computed lens gives, or a pass of a loop.
            else if ((n.type === 'aslens' || n.type === 'for') && key === 'body')
                pending.push([child, true]);
            else if (
                key === 'body' &&
                (n.type === 'let' || n.type === 'inject' || n.type === 'try')
            )
                pending.push([child, discarded]);
            // The arms of a `match`, `if` or `catch`, which pass on what each arm gives.
            else if (key === 'cases') pending.push([child, discarded]);
            else if (key === 'body' && !n.type) pending.push([child, discarded]);
            // Parentheses around one thing only group it.
            else if (key === 'items' && n.type === 'tuple' && n.items.length === 1)
                pending.push([child, discarded]);
            else pending.push([child, false]);
        }
    }
    return found;
};
/** Whether `n` is a field of an element, whose view `normalizeVectors` named. */
const ofElement = (n: Lens): boolean =>
    n.type === 'field' ? ofElement(n.target) : n.type === 'id' && n.text.startsWith(ELEMENT);
/** Whether a written type lists needs anywhere. */
/** The type a constant's signature states: the result of the arrow that stands for it. */
const constantValueOf = (declaration: Decl): Type | undefined =>
    declaration.ann.type === 'fn' ? declaration.ann.body : undefined;

/** Every `!` term written in `type`. */
const effectTerms = (type: unknown, found = new Set<object>()): Set<object> => {
    if (!type || typeof type !== 'object') return found;
    const { effects } = type as { effects?: object[] };
    effects?.forEach((term) => found.add(term));
    // A lens type has a suffix and also parts that may hold more.
    for (const [key, part] of Object.entries(type)) if (key !== 'effects') effectTerms(part, found);
    return found;
};
const signatureTermsOf = (declaration: Decl): Set<object> =>
    effectTerms([declaration.ann, declaration.constraints?.map((c) => c.ann)]);
/** A use of a name that could not be defined, which is no new mistake. */
export class PoisonedUse extends TypeDiagnostic {
    constructor(
        name: string,
        loc: number,
        readonly origin: Diagnostic,
    ) {
        super('poisoned-name', loc, `${name} could not be defined`);
    }
}
/** A method that a use of a constrained definition still has to be given. */
type PendingMethod = {
    requirement: MethodRequirement;
    loc: number;
    /** The members whose own clauses led here. */
    chain: string[];
    /** Filled in once the member is known. */
    evidence: MethodEvidence<Ty, number>;
    /** The loop that needs it, if one does. */
    walk?: Walk;
    /** The structural types it is a component of, as `item 1 of \`T\``, the nearest first. */
    within?: readonly string[];
};
const neededWithin = (within: readonly string[]): string =>
    within.length ? `. It is ${within.join(', which is ')}` : '';
/** The full name of a member, such as `Point.add`. */
const memberName = (name: string) => {
    const declaration = decodeDeclarationIdentity(name);
    return declaration ? declaration.path.length > 1 : /^[A-Z][\w']*(\.[\w']+)+$/.test(name);
};
// `NominalDefinition` and `AbstractNominalDefinition` live in `nominal.ts`; re-exported here
// so existing import sites keep working.
import type { NominalDefinition } from './nominal.ts';
export type { AbstractNominalDefinition, NominalDefinition } from './nominal.ts';

/** A constructor is identified by its type and its tag: `Color/Red`. */
export type Inference = {
    type: Ty;
    scheme: Scheme;
    types: ReadonlyMap<object, FlowTy>;
    bindings: ReadonlyMap<object, BindingRecord>;
    elaboration: Elaboration;
    /** Parameters that are only ever called, once on every path, so they take linear closures. */
    acceptsLinear: ReadonlySet<number>;
    /** Every place this body saw each case of its thrown row: see `src/throw-provenance.ts`. */
    throwSightings?: ReadonlyMap<string, readonly ThrowSighting[]>;
    /** Worked out only for who asks, which compiling does not. */
    effectSightings?: () => EffectSightings;
};

/** The expressions that yield a function themselves, rather than passing one along. */

const makesFunctionValue = (n: Linear, member: boolean): boolean =>
    n.type === 'op' || n.type === 'id'
        ? !member
        : n.type === 'fn' || n.type === 'field' || n.type === 'need' || n.type === 'apply';

/**
 * What the bodies of one recursion group share while they are checked. A definition that
 * refers to nothing in a cycle with it, and every expression, is a group of one.
 */
export class Group {
    readonly solver = new Solver();
    /** What the bodies use of `published`, in the variables of `solver`. */
    readonly imports: SchemeImports;
    readonly members: Inferencer[] = [];
    /** The named members, whose uses of each other have one type each. */
    readonly byName = new Map<string, Inferencer>();
    /** What a `catch` around a use of a member names, and which use that was first. */
    readonly caught = new Map<string, { caller: string; callee: string }>();
    /** Why rows that something outside could have filled were required to be empty. */
    readonly silenced = new Set<string>();
    /** Everything in the row `from` is also thrown into `into`: see `Later`. */
    readonly throwEdges: {
        into: Sink;
        from: Variable;
        loc: number;
        origin: ThrowOrigin;
        inherited?: Sink;
    }[] = [];
    /** The rows of the bodies that `throwEdges` has yet to fill. */
    readonly openRows: Ty[] = [];
    /** Rows in `throwEdges` that something outside the group has a say in. */
    readonly outsideRows: Ty[] = [];
    /** Restricted closures given to a member, which has to be shown to call them once. */
    readonly restricted: {
        target: Inferencer;
        index: number;
        node: Linear;
        capture: Capture;
    }[] = [];
    constructor(readonly published: Published = {}) {
        this.imports = new SchemeImports(this.solver, published);
        const { constructors, types } = published;
        this.solver.declaredConstructors = () => [
            ...new Set([...(constructors?.keys() ?? [])].map(tagOf)),
        ];
        this.solver.nominalType = (name) => {
            const definition = types?.get(name);
            return definition?.kind === 'nominal' ? definition : undefined;
        };
    }
    private known?: Capabilities;
    /** What is known of every type in `published`, which a checker has worked out already. */
    get capabilities(): Capabilities {
        return (this.known ??= this.published.capabilities ?? Capabilities.of(this.published));
    }
    /** Whether there is more than one member, so that something waits for all of them. */
    get mutual(): boolean {
        return this.members.length > 1;
    }
}
/** One body of a group, as it is given to be checked. */
export type GroupBody = {
    inferencer: Inferencer;
    ast: Linear;
    declaration?: Decl;
};
export type GroupInference = {
    members: Inference[];
    /**
     * Given the type variables that each member's elaboration discards, the parameters of
     * each member's scheme that must therefore be `Droppable`: a value one member drops may
     * be one that another was given.
     */
    droppable: (lost: readonly ReadonlySet<string>[]) => number[][];
};

/** One body's checker. The bodies of a group share a solver; environments hold finished schemes. */
export class Inferencer implements InferVisitContext {
    readonly solver: Solver;
    /** Words for why a check failed; reads the node types below through `NodeTypes`. */
    readonly explain: DiagnosticExplainer;
    readonly annotations: AnnotationResolver;
    readonly nominal: NominalResolver;
    readonly literals: IntegerLiterals;
    /** What the body performs and throws, and where a throw leaves its lenses and places. */
    readonly effects: EffectAndThrowChecker;
    /** The places in scope, how each is held, and the paths through them. */
    readonly ownership: PlaceEnvironment;
    readonly types = new Map<object, FlowTy>();
    readonly builder: ElaborationBuilder;
    private current?: object;
    rootFunction?: object;
    rootDeclaration?: Decl;
    private valueTypes = new WeakMap<object, Ty>();
    /**
     * Checks that need every type known. A function can turn out to be one-use after a call
     * that passed it has been checked, when a channel carries it further on.
     */
    deferred: (() => void)[] = [];
    constructor(
        readonly group: Group = new Group(),
        context: ElaborationContext = { id: 'unit/expression' },
        readonly options: InferOptions = {},
    ) {
        this.solver = group.solver;
        this.explain = new DiagnosticExplainer(this.solver, {
            valueType: (node) => this.valueTypes.get(node),
        });
        this.literals = new IntegerLiterals(this);
        this.builder = new ElaborationBuilder(context);
        this.ownership = new PlaceEnvironment(this, this.builder, this.explain, {
            current: () => this.current,
            sharedPattern: () => this.sharedPattern,
            statedSignature: (n) => (n === this.rootFunction ? this.signature : undefined),
            nominalRecord: (name) => this.nominal.nominalRecord(name),
            requireFlag: (flag, loc, what) => this.requireFlag(flag, loc, what),
        });
        this.effects = new EffectAndThrowChecker(
            this,
            this.explain,
            this.ownership,
            {
                declaredLinear: (name) => this.nominal.declaredLinear(name),
                ast: () => this.ast,
                type: () => this.type,
                memberTypes: () => this.group.members.map((m) => m.type!),
                externalVariables: () => this.externalVariables(),
                later: () => this.later(),
                coveredCases: (type, patterns) => this.nominal.coveredCases(type, patterns),
                throwsCoercion: (node, expected, actual) => {
                    this.builder.throwsCoercions.push({
                        node: this.builder.node(node),
                        expected,
                        actual,
                    });
                },
            },
            group.silenced,
        );
        this.silenced = group.silenced;
        this.declarations = new Map(options.declarations);
        this.nominal = new NominalResolver(
            this,
            {
                valueType: (node) => this.valueTypes.get(node),
                nodeType: (node) => this.types.get(node),
                defer: (check) => {
                    this.deferred.push(check);
                },
                instantiate: (name, scheme, node, constructor) =>
                    this.instantiate(name, scheme, node, constructor),
                fitKind: (value, expected) => fitKind(this, value, expected),
                matching: (why, work) => this.matching(why, work),
                recordDefaults: (node) =>
                    this.builder.recordDefaults.find((d) => d.node === nodeId(node))?.fields ?? [],
                defaultChecker: ({ types, constructors }, capabilities) => {
                    const checker = new Inferencer(
                        new Group({
                            values: group.published.values,
                            constructors,
                            types: types as TypeDefinitions,
                            capabilities,
                        }),
                        { id: 'unit/field-default' },
                        this.options,
                    );
                    return {
                        infer: (ast) => {
                            checker.infer(ast);
                        },
                        literal: () => {
                            if (checker.ast.type !== 'fn')
                                throw new Error('A default is not a function');
                            return checker.nominal.canonicalLiteral(checker.ast.body);
                        },
                    };
                },
            },
            () => this.annotations,
            group.published.types ?? new Map(),
            group.imports.constructors,
            () => group.capabilities,
            this.declarations,
        );
        this.annotations = new AnnotationResolver(this, this.nominal);
    }
    error(
        code: string,
        loc: number,
        message: string,
        /** Other places that explain it, where they are known. */
        ...related: ({ at: Spot; label: string } | undefined)[]
    ): never {
        const error = new TypeDiagnostic(code, loc, message);
        for (const found of related)
            if (found && found.at.loc >= 0)
                error.related.push({
                    loc: found.at.loc,
                    end: found.at.end,
                    label: found.label,
                });
        throw error;
    }
    /** A label on `at`, if there is such a place. */
    labelled(at: Spot | undefined, label: string) {
        return at && { at, label };
    }
    /** "Did you mean ...?", when `name` looks like one of `known` written wrong. */
    meant(name: string, known: Iterable<string>): string {
        const found = similarName(name, known);
        return found ? `. Did you mean ${found}?` : '';
    }
    /** Where each type was declared, by `type X`. */
    readonly declarations: Map<string, Spot>;
    /** Do `work`, and if two types turn out to differ, say why they had to match. */
    matching<T>(why: (mismatch: Mismatch) => Reason | undefined, work: () => T): T {
        try {
            return work();
        } catch (e) {
            throw explainMismatch(this.solver, e, why);
        }
    }
    /** Make two types the same, for the reason `why` gives if they cannot be. */
    expect(a: Ty, b: Ty, loc: number, why: (mismatch: Mismatch) => Reason): void {
        this.matching(why, () => this.solver.unify(a, b, loc));
    }
    /**
     * What a field of a wrapper must be filled with, which the place no longer says once the
     * field is moved out.
     */
    private declaredPart(targets: Binding[], lens: Lens): Ty | undefined {
        const [target] = targets;
        if (lens.type !== 'field' || !target?.path.includes(UNWRAP)) return undefined;
        const from = target.path.lastIndexOf(UNWRAP);
        const wrapper = this.ownership.partAt(target.root.type, target.path.slice(0, from));
        const found = wrapper && this.solver.prune(wrapper);
        if (!found || !this.ownership.isWrappedRecord(found)) return undefined;
        const whole = this.ownership.unwrap(found, NOWHERE).whole as Ty & { tag: 'con' };
        return this.ownership.partAt(this.ownership.backingOf(whole), target.path.slice(from + 1));
    }
    use(node: object, b: Binding, mode: 'value' | 'lens'): void {
        this.ownership.use(node, b, mode);
    }
    private instantiate(name: string, scheme: Scheme, node: object, constructor = false): Ty {
        const result = this.solver.instantiateWithArguments(
            scheme,
            false,
            (node as { loc: number }).loc,
            undefined,
            vectorLinearRefusals.get(name),
        );
        const target = constructor ? undefined : this.group.byName.get(name);
        // A use within the group has the variables of the member itself.
        const { componentOf } = node as { componentOf?: string };
        const evidence = this.requireMethods(
            target ? target.bodyConstraints : result.constraints,
            (node as { loc: number }).loc,
            [],
            componentOf === undefined ? undefined : () => [componentOf],
        );
        const constraint = constructor ? undefined : this.constraintCallees.get(name);
        if (target) this.recursiveUses.push(target);
        for (const [label, from] of Object.entries(scheme.loopedErrors ?? {}))
            this.loopedErrors.set(label, from);
        const { imports } = this.group;
        // A use within the group is completed once every member's scheme is known.
        const parameters = constructor
            ? imports.constructors.get(name)!.parameters
            : target || constraint !== undefined
              ? []
              : imports.values.get(name)!.parameters;
        const made: (typeof this.builder.instantiations)[number] = {
            node: this.builder.node(node),
            definition:
                constraint !== undefined
                    ? '$constraint'
                    : target
                      ? target.builder.context.id
                      : (constructor ? imports.constructors : imports.values).definition(name),
            ...(target ? { recursive: true } : {}),
            type: result.type,
            ...(constraint !== undefined ? { constraint } : {}),
            ...(evidence.length ? { evidence } : {}),
            arguments:
                constraint !== undefined
                    ? this.pickedArguments(
                          constraint,
                          scheme.quantified.map((id) => result.arguments.get(id)!),
                      )
                    : parameters.map((p) => ({
                          parameter: p.parameter,
                          type: result.arguments.get(p.local)!,
                      })),
        };
        this.builder.instantiations.push(made);
        if (target)
            this.targetUses.push({ target, given: made, loc: (node as { loc: number }).loc });
        return result.type;
    }
    selfName?: string;
    /** How many uses of the definition itself have been checked. */
    /** The type the signature of the definition being checked states, if it has one. */
    signature?: Ty & { tag: 'fn' };
    /**
     * Give a parameter the type something states for it before the body is checked, so that
     * what the body does with it is checked knowing that type. A disagreement is left for the
     * later comparison of the whole, which says more about it.
     */
    seed(type: Ty, stated: Hint, written?: Type): void {
        if (!stated) return;
        // Where a later error should say the type came from.
        const around = this.solver.at,
            at = written && (written as { loc?: number; end?: number });
        if (at && at.loc !== undefined) this.solver.at = { loc: at.loc, end: at.end };
        try {
            this.solver.unify(type, stated, this.solver.at?.loc ?? NOWHERE);
        } finally {
            this.solver.at = around;
        }
    }
    /** The uses of members of the group that have been checked, in order. */
    recursiveUses: Inferencer[] = [];
    /** The member of the group that `node`, a name already looked up, refers to. */
    private memberAt(node: object): Inferencer | undefined {
        const name = (node as { text?: string }).text;
        return name !== undefined && this.ownership.bindings.get(node)?.scheme
            ? this.group.byName.get(name)
            : undefined;
    }
    /** For each use of a name passed to a parameter of a member, which one it is. */
    forwards = new Map<string, { target: Inferencer; index: number }>();
    /** The parameters shown so far to be called exactly once, in a group of several. */
    proven = new Set<number>();
    rootAccepting?: () => number[];
    /** The types of the definition's own parameters, which a caller has a say in. */
    parameterTypes: Ty[] = [];
    /** What the definition's own body throws, as against what only its row lists. */
    ownErrors: ReadonlyMap<string, number> = new Map();
    /** The stable identity of a member a dot call selected, keyed by the node it built. */
    calleeDefinitions = new WeakMap<object, string>();
    /** The functions each `inject` around the code being checked supplies, by name. */
    injected: ReadonlyMap<string, readonly PassedValue[]> = new Map();
    /** The group's, so that a member's scheme says why, whichever body required it. */
    private readonly silenced: Set<string>;
    /** The `silenced` of what the item uses. */
    private inherited = new Set<string>();
    /** The `loopedErrors` of what the item uses. */
    private loopedErrors = new Map<string, string>();
    /** Where what is thrown by the code being checked goes. */
    sink!: Sink;
    /** What the item itself throws: what a call of itself does. */
    selfThrows!: Ty;
    /**
     * Types that something outside the code being checked has a say in: parameters, and what
     * the definition itself throws. See `Throws.settle`.
     */
    external: Ty[] = [];
    /** The path being checked has thrown, so what follows on it never runs. */
    diverged = false;
    /** The path being checked has met a recovery trap, so nothing on it need be left in order. */
    trapped = false;
    private visited = new Set<object>();
    private tails = new Map<object, Ty>();
    /** The branches that always throw, which say nothing about what follows. */
    private divergent = new WeakSet<object>();
    sharedPattern = false;
    /** Set while matching the pattern of a focus arm, whose names are bound to its view. */
    matchingFocus = false;
    matchingLater = false;
    /** The expression being called, which is not used as a value of its own. */
    callee?: object;
    /** The row of dependencies the code being checked may use. */
    ambient: Ty = NO_NEEDS;
    /** A closed list the definition declares for its body, and the open row of its type. */
    limit?: { body: Ty; type: Ty };
    /** The lens positions that `openOwnership` opened, with what follows once they are known. */
    private lensConversions: (() => void)[] = [];
    private conversions: {
        mode: Ty;
        from: 'owned' | 'shared';
        parameter: boolean;
        value: Ty;
        loc: number;
    }[] = [];
    /** A body that disagrees with its signature is wrong where the body is. */
    private againstSignature(
        error: unknown,
        ast: Linear,
        declaration: Decl,
        inferred: Ty,
        stated: Ty,
    ): unknown {
        if (!(error instanceof TypeDiagnostic)) return error;
        const name = `\`${declaration.name.text}\``;
        const related = [{ at: declaration as Spot, label: 'the signature is here' }];
        return explainMismatch(this.solver, error, ({ path }) => {
            const [a, b] = [this.solver.prune(inferred), this.solver.prune(stated)];
            const step = path[0];
            const value = (t: FlowTy) => (t.tag === 'plain' ? t.value : t.read);
            // What a constant's signature states is the type of its value.
            if (ast.type === 'fn' && ast.constant && a.tag === 'fn' && b.tag === 'fn')
                return {
                    subject: `the constant ${name}`,
                    expected: 1,
                    at: resultOf(ast.body),
                    within: {
                        whole: [value(a.result), value(b.result)],
                        steps: step?.kind === 'result' ? 1 : 0,
                    },
                    related,
                };
            if (a.tag !== 'fn' || b.tag !== 'fn' || ast.type !== 'fn' || !step)
                return { subject: name, expected: 1, related };
            if (step.kind === 'result')
                return {
                    subject: `the result of ${name}`,
                    expected: 1,
                    at: resultOf(ast.body),
                    within: { whole: [value(a.result), value(b.result)], steps: 1 },
                    related,
                };
            if (step.kind === 'parameter')
                return {
                    subject: `parameter ${step.index + 1} of ${name}`,
                    expected: 1,
                    at: ast.args[step.index]?.pat,
                    within: {
                        whole: [value(a.args[step.index]!), value(b.args[step.index]!)],
                        steps: 1,
                    },
                    related,
                };
            return { subject: name, expected: 1, related };
        });
    }
    lookup(env: Env, name: string, loc: number, near: readonly string[] = []): Binding {
        return env.get(name) ?? this.unbound(env, name, loc, near);
    }
    private unbound(env: Env, name: string, loc: number, near: readonly string[]): never {
        if (this.options.selected && isHostService(name))
            this.error(
                ['chanNew', 'chanSend', 'chanRecv', 'sleep'].includes(name)
                    ? 'platform/unauthorized-task'
                    : 'platform/unauthorized-operation',
                loc,
                `Selected platform does not grant ${name}`,
            );
        const cause = this.options.recovery?.poisoned.get(name);
        if (cause) throw new PoisonedUse(name, loc, cause);
        const members = new Set(
            [...(this.options.declaredNames?.members ?? []), ...env.names()].filter((v) =>
                memberName(v),
            ),
        );
        const dot = name.lastIndexOf('.');
        if (memberName(name)) {
            const type = name.slice(0, dot),
                member = name.slice(dot + 1);
            // A name that resolved to nothing is still as written; its type may be declared
            // by an identity, and its members listed by identities too.
            const identityOf = (written: string) =>
                this.options.declaredNames?.spelled.get(written) ?? written;
            const spelledName = (v: string) => decodeDeclarationIdentity(v)?.path.join('.') ?? v;
            const owner = identityOf(type);
            const declared =
                isBuiltinTypeName(type) ||
                this.nominal.typeDefinitions.has(owner) ||
                !!this.options.declaredNames?.types.has(owner);
            // `C.Red.x` reads the same as a member of a type `C.Red`, but `Red` is a case.
            const last = type.lastIndexOf('.');
            if (
                !declared &&
                last >= 0 &&
                this.nominal.constructors.has(
                    constructorKey(identityOf(type.slice(0, last)), type.slice(last + 1)),
                )
            )
                this.fieldTarget(loc);
            this.error(
                'unknown-member',
                loc,
                declared
                    ? `\`${type}\` has no member \`${member}\`${this.meant(
                          name,
                          [...members].map(spelledName).filter((v) => v.startsWith(`${type}.`)),
                      )}`
                    : `There is no type \`${type}\`, so \`${name}\` names no member`,
            );
        }
        const moved = movedBuiltinNames.get(name);
        if (moved) {
            const error = new TypeDiagnostic(
                'unbound-name',
                loc,
                `Unbound name ${name}. The builtin is now \`${moved}\`; write \`${moved}\``,
            );
            error.end = loc + name.length;
            error.fixes = [
                {
                    title: `Write \`${moved}\``,
                    code: 'unbound-name',
                    edits: [{ span: { start: loc, end: loc + name.length }, text: moved }],
                },
            ];
            throw error;
        }
        const hosted = movedHostServiceNames.get(name);
        if (hosted)
            this.error(
                'unbound-name',
                loc,
                `Unbound name ${name}. It is now a platform operation; import a platform that declares it (for example \`${hosted.operation}\` from \`${hosted.platform}\`).`,
            );
        const found = [...members].filter((v) => v.slice(v.lastIndexOf('.') + 1) === name);
        const owners = found.map((v) => `\`${v.slice(0, v.lastIndexOf('.'))}\``);
        if (found.length)
            this.error(
                'unbound-name',
                loc,
                `Unbound name ${name}. \`${name}\` is a member of ${listed(
                    owners,
                    'and',
                )}; write ${listed(
                    found.map((v) => `\`${v}\``),
                    'or',
                )}`,
            );
        // Suggest only candidates that are unambiguously one edit away. The message keeps the
        // compiler's first-candidate spelling; the executable fix requires a unique match.
        const suggestions = similarNames(
            name,
            [...near, ...env.names()].map(
                (written) => decodeDeclarationIdentity(written)?.path.join('.') ?? written,
            ),
        );
        const error = new TypeDiagnostic(
            'unbound-name',
            loc,
            `Unbound name ${name}${suggestions[0] ? `. Did you mean ${suggestions[0]}?` : ''}`,
        );
        if (suggestions.length === 1) {
            const replacement = suggestions[0]!;
            error.end = loc + name.length;
            error.fixes = [
                {
                    title: `Change to \`${replacement}\``,
                    code: 'unbound-name',
                    edits: [{ span: { start: loc, end: loc + name.length }, text: replacement }],
                },
            ];
        }
        throw error;
    }
    /** Keep each operand while the ones after it are evaluated. */
    private operands(
        items: Linear[],
        env: Env,
        hint?: (index: number, earlier: readonly Ty[]) => Hint,
    ): Ty[] {
        const mark = this.ownership.temporaries.length;
        const types: Ty[] = [];
        items.forEach((v, i) =>
            types.push(this.ownership.hold(v, this.linear(v, env, hint?.(i, types)))),
        );
        this.ownership.temporaries.length = mark;
        return types;
    }
    /**
     * The parts of a composite lens, each set up while those before it are pending: a throw
     * on the way ends them. Returns what ends each.
     */
    private lensParts(parts: readonly Lens[], env: Env): (View & { end: (t: Ty) => void })[] {
        const pending: Pending<Root>[] = [];
        const views = parts.map((part) => {
            const view = this.lens(part, env),
                effects = freshEffect();
            const end: Pending<Root> = { what: 'a lens', effects };
            pending.push(end);
            this.effects.pending.push(end);
            return Object.assign(view, {
                end: (t: Ty) => this.effects.endLens(effects, () => view.put(t), part.loc),
            });
        });
        pending.forEach((end) => this.effects.endPending(end));
        return views;
    }
    record(node: object, t: FlowTy): void {
        this.types.set(node, t);
        this.builder.record(node, t);
    }

    infer(ast: Linear, declaration?: Decl): Inference {
        return Inferencer.inferGroup(this.group, [{ inferencer: this, ast, declaration }])
            .members[0]!;
    }
    /**
     * Check the bodies of one group against one type for each, and generalize them only once
     * all of them, and everything that follows from them together, holds.
     */
    static inferGroup(group: Group, bodies: readonly GroupBody[]): GroupInference {
        for (const { inferencer } of bodies) {
            if (inferencer.group !== group) throw new Error('A body of another group');
            group.members.push(inferencer);
        }
        try {
            // Every member has its type, and its declared contract, before any body is read.
            for (const { inferencer, ast, declaration } of bodies)
                inferencer.prepare(ast, declaration);
            for (const m of group.members) m.bindMembers();
            if (group.mutual) for (const m of group.members) m.seedShape();
            for (const m of group.members) m.checkBody();
            return Inferencer.finishGroup(group);
        } catch (e) {
            if (e instanceof TypeDiagnostic) {
                Inferencer.hintRecursion(group, e);
                Inferencer.hintSwap(group, e);
                e.regions = Inferencer.regionsFor(group, e);
            }
            throw e;
        }
    }
    /**
     * `:=` on a number gives back the old one, which a statement meant to give `()` is surprised
     * by.
     */
    private static hintSwap(group: Group, e: TypeDiagnostic): void {
        if (e.code !== 'type-mismatch' || !e.mismatch) return;
        const { solver } = group;
        const [a, b] = e.mismatch.leaf.map((t) => solver.prune(t));
        const unit = (t: Ty) => t.tag === 'tuple' && !t.items.length;
        const number = (t: Ty) => !!solver.copies(t);
        if (!((unit(a!) && number(b!)) || (unit(b!) && number(a!)))) return;
        if (group.members.some((m) => m.swapsNumber))
            e.help.push('`:=` returns the old value; write `=` to drop it and give `()`');
    }
    /** Whether a `:=` here gives back a number. */
    private swapsNumber = false;
    /**
     * A use of a member has the one type the member does, so a `catch` around it can leave
     * what it names among the errors the group throws.
     */
    private static hintRecursion(group: Group, e: TypeDiagnostic): void {
        const fix = (name: string) =>
            `a signature that lists what \`${name}\` throws fixes that (\`={[]}>\` for nothing)`;
        const [around] = group.caught.values();
        if (
            e.code === 'throws-lacks' &&
            around &&
            !group.members.some((m) => m.declaration && m.statedThrows(m.declaration))
        )
            e.message +=
                around.caller === around.callee
                    ? `. \`${
                          around.caller
                      }\` calls itself inside a \`try\`, which can mix what it catches into what it throws; ${fix(
                          around.caller,
                      )}`
                    : `. \`${around.caller}\` calls \`${
                          around.callee
                      }\`, which calls back, inside a \`try\`, which can mix what it catches into what they throw; ${fix(
                          around.callee,
                      )}`;
        if (!['uncaught-error', 'undeclared-throw', 'throws-mismatch'].includes(e.code)) return;
        for (const m of group.members)
            for (const [label, name] of m.loopedErrors)
                if (new RegExp(`\\b${label}\\b`).test(e.message)) {
                    const around = group.mutual ? 'a recursive call' : 'a call of itself';
                    e.message += `. ${label} may be listed only because \`${name}\` catches it around ${around}; ${fix(
                        name,
                    )}`;
                    return;
                }
    }
    /** Fit an argument or a call to the callee named `name`, saying why if errors differ. */
    fitting<T>(name: string | undefined, scheme: Scheme | undefined, fit: () => T): T {
        const reasons = scheme?.silenced;
        if (!reasons) return fit();
        // This item may hand the callee one of its own parameters.
        reasons.forEach((r) =>
            this.inherited.add(r.startsWith('in ') ? r : `in \`${name}\`, ${r}`),
        );
        try {
            return fit();
        } catch (e) {
            if (e instanceof TypeDiagnostic && e.code === 'throws-mismatch' && !e.explained) {
                e.explained = true;
                e.message += `. \`${name}\` requires a function it is given to throw nothing: ${reasons.join(
                    '; ',
                )}`;
            }
            throw e;
        }
    }
    /** Why a function this definition is given must throw nothing, if it must. */
    private silencedBy(scheme: Scheme): string[] | undefined {
        const type = this.solver.prune(scheme.body);
        if (type.tag !== 'fn') return undefined;
        const takesSilent = (t: Ty): boolean => {
            const r = this.solver.prune(t);
            if (r.tag === 'fn') return !r.throws || this.effects.neverThrows(r.throws);
            if (r.tag === 'tuple') return r.items.some(takesSilent);
            return r.tag === 'record' && r.fields.some((f) => takesSilent(f.type));
        };
        const given = type.args.some((a) => a.tag === 'plain' && takesSilent(a.value));
        const reasons = new Set([...this.silenced, ...(given ? this.inherited : [])]);
        return reasons.size ? [...reasons] : undefined;
    }
    /** What `scheme` says it throws that may be there only because of recursion. */
    private loopedBy(scheme: Scheme): Record<string, string> | undefined {
        const type = this.solver.prune(scheme.body);
        const thrown = type.tag === 'fn' && type.throws && this.solver.prune(type.throws);
        if (!thrown || thrown.tag !== 'record') return undefined;
        const looped = thrown.fields.flatMap(({ name }) => {
            const own = !this.ownErrors.has(name) && this.group.caught.get(name)?.caller;
            const from = own || this.loopedErrors.get(name);
            return from ? [[name, from] as const] : [];
        });
        return looped.length ? Object.fromEntries(looped) : undefined;
    }
    /**
     * The contract a signature states by itself, for a definition whose body failed: what a
     * checked body would publish, without anything only the body could have added.
     */
    recoverySignature(ast: Linear & { type: 'fn' }, declaration: Decl): Scheme {
        validateWhereClause(ast, declaration);
        this.annotations.signatureTerms = signatureTermsOf(declaration);
        this.annotations.constantValue = ast.constant ? constantValueOf(declaration) : undefined;
        if (ast.constant) this.constantType(ast.name!, declaration);
        const vars = new Map<string, Ty>();
        const type = this.annotations.annotation(declaration.ann, vars);
        const constraints = this.constraintsOf(declaration, vars);
        this.requirePredicates(declaration, vars);
        if (type.tag !== 'plain' || type.value.tag !== 'fn')
            this.error(
                'annotation-mismatch',
                declaration.loc,
                'Definition signature must be a function type',
            );
        let signature = type.value;
        this.closeOwnVariable(signature, [], constraints);
        this.solver.closePresences(withMethods(signature, constraints));
        // A body would have inferred what an arrow does not say, and this one needs nothing.
        this.closeOwnNeeds(
            signature,
            new Set(constraints.flatMap((c) => [...this.solver.free(c.type)])),
        );
        // As for a checked definition, listed needs leave the function's type open, so that
        // a caller may hold more.
        const stated = signature.needs && this.solver.prune(signature.needs);
        if (
            declaration.ann.type === 'fn' &&
            declaration.ann.needs?.every((item) => this.annotations.isClosedNeed(item)) &&
            stated?.tag === 'needs' &&
            stated.entries.length
        )
            signature = {
                ...signature,
                needs: needs(stated.entries, this.solver.fresh()),
            };
        const scheme = this.solver.generalize(signature, constraints);
        // What writing the signature requires of its variables, such as a shared result.
        this.solver.finishBounds(
            scheme,
            new Map(),
            this.group.capabilities,
            this.nominal.declaredLinear,
        );
        this.solver.clearBounds();
        return scheme;
    }

    /** The methods the definition's own `where` clause gives its body, at its one type. */
    private bodyConstraints: MethodRequirement[] = [];
    /** The names that calls of those are checked under, such as `a.show`. */
    private constraintCallees = new Map<string, number>();
    /** Methods that uses of constrained definitions still have to be given. */
    private pendingMethods: PendingMethod[] = [];
    /** The uses of members of the group, each of which a clause inferred for one is given to. */
    private targetUses: {
        target: Inferencer;
        given: { evidence?: MethodEvidence<Ty, number>[] };
        loc: number;
        chain?: string[];
    }[] = [];
    private constraintsOf(declaration: Decl, vars: Map<string, Ty>): MethodRequirement[] {
        const picked = pickedByUses(declaration);
        return (declaration.constraints ?? []).map((c, index) => {
            const receiver = this.annotations.valueAnnotation(c.receiver, vars);
            // Only this clause binds them, and all readings of it bind the same.
            const each = [...picked[index]!].map((name) => {
                const key = `${index}.${name}`;
                const variable = this.pickedVariables.get(key) ?? this.solver.rigid();
                this.pickedVariables.set(key, variable);
                vars.set(name, variable);
                return (variable as Ty & { tag: 'rigid' }).id;
            });
            const type = this.annotations.methodAnnotation(c.ann, vars);
            for (const name of picked[index]!) vars.delete(name);
            return {
                receiver,
                member: c.member.text,
                type,
                ...(each.length ? { each } : {}),
            };
        });
    }
    private requirePredicates(declaration: Decl, vars: ReadonlyMap<string, Ty>): void {
        for (const { predicate, variable, loc } of declaration.predicateConstraints ?? [])
            this.solver.require(predicate, vars.get(variable.text)!, loc);
    }
    /** The variables that uses of the methods of this definition's own clause pick. */
    private pickedVariables = new Map<string, Ty>();
    /** The type of a required method, with `make` standing for each variable a use picks. */
    private methodType(c: MethodRequirement, make: () => Ty): { type: Ty; picked: Ty[] } {
        const picked = (c.each ?? []).map(make);
        if (!picked.length) return { type: c.type, picked };
        const type = mapType(this.solver.resolve(c.type), (t) =>
            t.tag === 'rigid' ? picked[c.each!.indexOf(t.id)] : undefined,
        );
        return { type, picked };
    }
    /** Ask for `requirements`, returning what will say which members they are. */
    private requireMethods(
        requirements: readonly MethodRequirement[],
        loc: number,
        chain: string[] = [],
        /** What requirement `index` is a component of, the nearest first. */
        within: (index: number) => readonly string[] = () => [],
    ): MethodEvidence<Ty, number>[] {
        return requirements.map((requirement, index) => {
            const evidence = { definition: '', arguments: [], type: requirement.type };
            this.pendingMethods.push({
                requirement,
                loc,
                chain,
                evidence,
                within: within(index),
            });
            return evidence;
        });
    }
    /** Ask for the member that walks `receiver` as the header of a loop does. */
    requireWalker(mode: WalkMode, keyed: boolean, receiver: Ty, whole: Ty, at: Spot): Walk {
        const arrow = () => ({
            needs: this.solver.fresh(),
            throws: this.effects.throws.freshRow(at.loc),
            effects: freshEffect(),
        });
        const parts = {
            mode,
            receiver,
            whole,
            ...(keyed ? { key: this.solver.fresh() } : {}),
            element: this.solver.fresh(),
            replaceable: this.solver.fresh(),
            env: this.solver.fresh(),
            envReplaceable: this.solver.fresh(),
            view: this.solver.fresh(),
            visit: arrow(),
            walker: arrow(),
        };
        const type = walkerType(parts);
        const walk: Walk = {
            ...parts,
            at,
            evidence: { definition: '', arguments: [], type },
            throwsItself: [],
            performsItself: [],
        };
        const member = walkerName(mode, keyed);
        // Two loops over one type that is not known yet go over the same elements.
        for (const { walk: earlier } of this.pendingMethods)
            if (
                earlier?.mode === mode &&
                !!earlier.key === keyed &&
                this.sameReceiver(earlier.receiver, receiver)
            ) {
                if (walk.key) this.solver.unify(earlier.key!, walk.key, at.loc);
                this.solver.unify(earlier.element, walk.element, at.loc);
                break;
            }
        this.pendingMethods.push({
            requirement: { receiver, member, type },
            loc: at.loc,
            chain: [],
            evidence: walk.evidence,
            walk,
        });
        this.solveMethods();
        return walk;
    }
    /** A loop over a built-in type, which has no member for it: what it gives and throws. */
    private walkBuiltIn(walk: Walk, name: string): void {
        const { mode, walker, at } = walk;
        const source = builtInSource(name)!;
        if (walk.key && !source.key) this.error('unsatisfied-method', at.loc, noKey(name));
        if (!source.modes.includes(mode)) this.error('unsatisfied-method', at.loc, noLens(name));
        const type = this.solver.shape(walk.receiver);
        const args = type.tag === 'con' ? type.args : [];
        if (source.hashed) this.solver.require('Hashable', args[0]!, at.loc);
        if (walk.key) this.solver.unify(walk.key, source.key!(args), at.loc);
        this.solver.unify(walk.element, source.element(args), at.loc);
        this.oneArrow(walk);
        walk.found = 'built-in';
        walk.evidence.definition = name;
        // A throw leaves the elements that the loop has not come to.
        if (mode === 'owned')
            this.effects.hazards.push({
                kind: 'lost',
                row: walker.throws,
                loc: at.loc,
                what: 'the body of this loop',
                name: 'what is left of its source',
                type: walk.element,
            });
    }
    /** The walker needs, throws and performs what the body does. */
    oneArrow({ visit, walker, at }: Walk): void {
        this.solver.unify(walker.needs, visit.needs, at.loc);
        this.solver.unify(walker.throws, visit.throws, at.loc);
        this.solver.effects.merge(visit.effects, walker.effects, at.loc);
    }
    /** Solve before a result is inspected, and once more before publishing a group. */
    solveMethods(final = false): void {
        for (let changed = true; changed;) {
            changed = false;
            for (let i = 0; i < this.pendingMethods.length;) {
                const pending = this.pendingMethods[i]!;
                const { requirement: c, loc, chain, walk, within = [] } = pending;
                const receiver = this.solver.prune(c.receiver);
                // Each use of the method picks some of its types, so what is given takes any.
                const { type: wanted, picked } = this.methodType(c, () => this.solver.anyType());
                const each = picked.map((t) => (t as Ty & { tag: 'rigid' }).id);
                const bound = each.length ? { each } : {};
                const own = this.bodyConstraints.find(
                    (b) => b.member === c.member && this.sameReceiver(b.receiver, receiver),
                );
                if (own) {
                    const { type, picked: given } = this.methodType(own, () => this.solver.fresh());
                    this.fitMethod(type, wanted, loc, `forwarded ${c.member}`, each, [
                        c.type,
                        own.type,
                    ]);
                    const constraint = this.bodyConstraints.indexOf(own);
                    Object.assign(pending.evidence, {
                        definition: '$constraint',
                        constraint,
                        type,
                        arguments: this.pickedArguments(constraint, given),
                        ...bound,
                    });
                    if (walk) walk.found = 'clause';
                } else if (walk && receiver.tag === 'con' && builtInSource(receiver.name)) {
                    this.walkBuiltIn(walk, receiver.name);
                } else {
                    const owner = nominalOwner(this, receiver);
                    const structural =
                        owner === undefined && c.member === 'compare'
                            ? this.orderShape(receiver)
                            : undefined;
                    // A row that may still close says nothing of the shape yet.
                    if (structural === 'open' && !final) {
                        i++;
                        continue;
                    }
                    if (structural && this.options.structuralCompare) {
                        const label = `${printType(this.solver.resolve(receiver))}.${c.member}`;
                        if (structural === 'open')
                            this.error(
                                'unsatisfied-method',
                                loc,
                                `Cannot satisfy ${label}: an open record or union has no order, since not all of its fields or cases are known${neededWithin(within)}`,
                            );
                        this.refuseEndless(chain, label, loc);
                        this.useStructural(pending, structural, wanted, label, each);
                    } else if (owner === undefined) {
                        if (!final && receiver.tag === 'meta') {
                            i++;
                            continue;
                        }
                        const unresolved = receiver.tag === 'meta' || receiver.tag === 'rigid';
                        this.error(
                            unresolved ? 'ambiguous-constraint' : 'unsatisfied-method',
                            loc,
                            `Cannot satisfy ${printType(this.solver.resolve(receiver))}.${c.member}: ${unresolved ? 'the receiver is not determined; add an annotation or a where clause' : c.member === 'compare' ? 'this type has no order' : 'only nominal types with visible members satisfy method constraints'}${this.neededBy(walk)}${neededWithin(within)}`,
                        );
                    } else {
                        const label = `${printType(this.solver.resolve(receiver))}.${c.member}`;
                        this.refuseEndless(chain, label, loc);
                        const name = `${owner}.${c.member}`;
                        // In the group's own variables, as every other use of a name is.
                        const member = this.scope.get(name)?.scheme;
                        // A member of the group has no type until its body has been checked, as
                        // where it is reached through what it calls on its own type.
                        if (
                            !final &&
                            member &&
                            this.group.byName.has(name) &&
                            this.solver.prune(member.body).tag === 'meta'
                        ) {
                            i++;
                            continue;
                        }
                        try {
                            // Some built-in types have no walker for a header that lends elements, or binds a key.
                            const builtIn =
                                !member && walkerNames.has(c.member)
                                    ? builtInSource(owner)
                                    : undefined;
                            if (builtIn && keyedWalkerNames.has(c.member) && !builtIn.key)
                                this.error('unknown-member', loc, noKey(owner));
                            const mode = walkerMode(c.member);
                            if (builtIn && mode && !builtIn.modes.includes(mode))
                                this.error('unknown-member', loc, noLens(owner));
                            if (!member) this.unknownMember(owner, c.member, loc);
                            const required = this.solver.prune(wanted);
                            methodTargetFromScheme(
                                { ...member, body: this.solver.prune(member.body) },
                                name,
                                name,
                                loc,
                                required.tag === 'fn' && required.args[0]?.tag === 'flow',
                            );
                        } catch (error) {
                            if (!(error instanceof TypeDiagnostic)) throw error;
                            const refused = new TypeDiagnostic(
                                'unsatisfied-method',
                                loc,
                                `Cannot satisfy ${label}: ${error.message}${this.neededBy(walk)}${neededWithin(within)}`,
                            );
                            if (
                                c.member === 'compare' &&
                                !member &&
                                !isBuiltinTypeName(owner) &&
                                !isPreludeTypeName(owner)
                            )
                                refused.help.push(
                                    `add \`derive ord\` in the \`impl\` of \`${decodeDeclarationIdentity(owner)?.path.join('.') ?? owner}\`, in the file that declares it`,
                                );
                            throw refused;
                        }
                        // Group members use the same variables as their bodies, never a polymorphic instance.
                        const target = this.group.byName.get(name);
                        if (target) this.recursiveUses.push(target);
                        const selected = target
                            ? {
                                  type: member!.body,
                                  constraints: [],
                                  arguments: new Map<number, Ty>(),
                              }
                            : this.solver.instantiateWithArguments(member!, false, loc);
                        const itself = this.solver.prune(selected.type);
                        if (walk && !target && itself.tag === 'fn') {
                            walk.throwsItself = this.listedCases(itself.throws);
                            walk.performsItself = this.effects.trace.names(this.solver.effects, [
                                itself.effects,
                            ]);
                        }
                        this.fitMethod(
                            selected.type,
                            wanted,
                            loc,
                            label,
                            each,
                            [c.type, ...(target ? [selected.type] : [])],
                            !!target,
                        );
                        const definition = target
                            ? target.builder.context.id
                            : this.group.imports.values.definition(name);
                        const parameters = target
                            ? []
                            : this.group.imports.values.get(name)!.parameters;
                        const evidence = this.requireMethods(
                            target ? target.bodyConstraints : selected.constraints,
                            loc,
                            [...chain, label],
                            () =>
                                within.length || c.member === 'compare'
                                    ? [`needed by \`${label}\``, ...within]
                                    : within,
                        );
                        Object.assign(pending.evidence, {
                            definition,
                            type: selected.type,
                            arguments: parameters.map((p) => ({
                                parameter: p.parameter,
                                type: selected.arguments.get(p.local)!,
                            })),
                            ...(target ? { recursive: true } : {}),
                            ...(evidence.length ? { evidence } : {}),
                            ...bound,
                        });
                        if (target)
                            this.targetUses.push({
                                target,
                                given: pending.evidence,
                                loc,
                                chain: [...chain, label],
                            });
                        if (walk) {
                            walk.found = 'member';
                            walk.callee = { name, definition, scheme: member! };
                        }
                    }
                }
                this.pendingMethods.splice(i, 1);
                changed = true;
            }
        }
    }
    /** A requirement met again on the way to meeting it would be followed for ever. */
    private refuseEndless(chain: readonly string[], label: string, loc: number): void {
        if (chain.length >= 64 || chain.includes(label))
            this.error(
                'changing-specialization-recursion',
                loc,
                `Method requirements do not terminate: ${[...chain, label].join(' -> ')}`,
            );
    }
    /**
     * The shape of `receiver`, if it is a structural type that can be ordered: `open` while a
     * record or a union has a row that is not closed.
     */
    private orderShape(receiver: Ty): OrderShape | 'open' | undefined {
        const type = this.solver.shape(receiver);
        if (type.tag === 'tuple') return { kind: 'tuple', arity: type.items.length };
        if (type.tag === 'record')
            return type.rest ? 'open' : { kind: 'record', fields: type.fields.map((f) => f.name) };
        if (type.tag !== 'union') return undefined;
        const row = this.solver.prune(type.row);
        if (row.tag !== 'record' || row.rest) return 'open';
        const cases: { name: string; arity: number }[] = [];
        for (const { name, type: payload } of row.fields) {
            const items = this.solver.prune(payload);
            if (items.tag !== 'tuple') return 'open';
            cases.push({ name, arity: items.items.length });
        }
        // A union of no cases has no values, and no source could match one.
        return cases.length ? { kind: 'union', cases } : undefined;
    }
    /** Meet a `compare` requirement with the generated definition of a structural shape. */
    private useStructural(
        { requirement, loc, chain, evidence, within = [] }: PendingMethod,
        shape: OrderShape,
        wanted: Ty,
        label: string,
        each: number[],
    ): void {
        const binding = this.options.structuralCompare!(shape);
        const imported = this.group.imports.values.unnamed(binding.definition, binding.scheme);
        const selected = this.solver.instantiateWithArguments(imported.scheme, false, loc);
        this.fitMethod(selected.type, wanted, loc, label, each, [requirement.type]);
        const components = orderShapeComponents(shape);
        const whole = printType(this.solver.resolve(requirement.receiver));
        const given = this.requireMethods(selected.constraints, loc, [...chain, label], (index) => [
            `${components[index]} of \`${whole}\``,
            ...within,
        ]);
        Object.assign(evidence, {
            definition: binding.definition,
            type: selected.type,
            arguments: imported.parameters.map((p) => ({
                parameter: p.parameter,
                type: selected.arguments.get(p.local)!,
            })),
            ...(given.length ? { evidence: given } : {}),
            ...(each.length ? { each } : {}),
        });
    }
    private neededBy(walk: Walk | undefined): string {
        return walk
            ? `. A \`${header(walk.mode, !!walk.key)}\` loop goes over its source with that member`
            : '';
    }
    /**
     * The clause of a definition with no signature is what its loops, and the clauses of what it
     * calls, still need of the types that its callers pick. Only walkers are inferred: the header
     * of a loop says how the source and the elements are passed, as no other call does.
     */
    private static inferClauses(group: Group): void {
        for (let changed = true; changed;) {
            changed = false;
            for (const member of group.members) {
                const found = member.missingClause();
                if (!found) continue;
                if (member.declaration) member.refuseMissingClause(found);
                member.addClause(found);
                changed = true;
            }
            if (changed) for (const member of group.members) member.solveMethods();
        }
    }
    /** A walker that is needed of a type variable which the type of the definition reaches. */
    private missingClause(): MethodRequirement | undefined {
        const { ast } = this;
        if (ast.type !== 'fn' || !ast.name || ast.constant) return undefined;
        const reached = this.solver.free(withMethods(this.type!, this.bodyConstraints));
        const pending = this.pendingMethods.find(({ requirement: { receiver, member } }) => {
            const t = this.solver.prune(receiver);
            return walkerNames.has(member) && t.tag === 'meta' && reached.has(t.id);
        });
        if (!pending) return undefined;
        const { requirement: c, walk } = pending;
        const { type, picked } = walk
            ? this.walkerClause(walk)
            : this.methodType(c, () => this.solver.rigid());
        const each = picked.map((t) => (t as Ty & { tag: 'rigid' }).id);
        return {
            receiver: c.receiver,
            member: c.member,
            type,
            ...(each.length ? { each } : {}),
        };
    }
    /** What a loop needs, with `env` and `view` left to each use. */
    private walkerClause(walk: Walk): { type: Ty; picked: Ty[] } {
        const env = this.solver.rigid(),
            view = this.solver.rigid();
        const type = walkerType({
            ...walk,
            env,
            view,
            whole: REPLACEABLE,
            envReplaceable: REPLACEABLE,
            replaceable: REPLACEABLE,
        });
        return { type, picked: [env, view] };
    }
    private addClause(clause: MethodRequirement): void {
        this.bodyConstraints.push(clause);
        // The clause is the last of the definition's, as its evidence is of each use's.
        for (const user of this.group.members)
            for (const { target, given, loc, chain } of [...user.targetUses])
                if (target === this)
                    given.evidence = [
                        ...(given.evidence ?? []),
                        ...user.requireMethods([clause], loc, chain),
                    ];
    }
    private refuseMissingClause(clause: MethodRequirement): never {
        const pending = this.pendingMethods.find(
            (p) =>
                p.requirement.member === clause.member &&
                this.sameReceiver(p.requirement.receiver, clause.receiver),
        )!;
        const { name, loc } = this.declaration!;
        const error = new TypeDiagnostic(
            'missing-constraint',
            pending.loc,
            `Add where [${this.writtenClause(clause)}] to the signature of ${name.text}, ${
                pending.walk ? 'so that this loop can go over' : 'since what is used here goes over'
            } its type variable`,
        );
        error.related.push({ loc, label: 'the signature is here' });
        throw error;
    }
    /** `clause` as a signature would write it, in the names the signature has. */
    private writtenClause(clause: MethodRequirement): string {
        // What the signature says the body has not been told yet. This is an error whether or not
        // the two agree, so where they do not is left out.
        try {
            this.solver.unify(this.type!, this.signature!, NOWHERE);
        } catch (e) {
            if (!(e instanceof TypeDiagnostic)) throw e;
        }
        this.literals.defaultLiterals();
        // Gives each mode that nothing decided its default.
        this.solver.generalize(clause.receiver, [clause]);
        return writeClause(this.solver, this.effects.throws, clause, this.signatureVariables);
    }
    private sameReceiver(a: Ty, b: Ty): boolean {
        const x = this.solver.prune(a),
            y = this.solver.prune(b);
        return (
            (x.tag === 'meta' || x.tag === 'rigid') &&
            x.tag === y.tag &&
            x.id === (y as typeof x).id
        );
    }
    /** What a use of method `constraint` of the enclosing clause gives the variables it picks. */
    private pickedArguments(constraint: number, picked: readonly Ty[]) {
        return picked.map((type, k) => ({
            parameter: eachParameter(this.builder.context.id, constraint, k),
            type,
        }));
    }
    private fitMethod(
        actual: Ty,
        required: Ty,
        loc: number,
        name: string,
        /** Variables of `required` that stand for any type. */
        any: readonly number[] = [],
        /** What else speaks of the variables of either type, so cannot come to hold one of `any`. */
        outside: readonly Ty[] = [],
        /** Whether `actual` is the one type that a member of the recursion group has. */
        together = false,
    ): void {
        const open = any.length
            ? outside
                  .flatMap((t) => [...this.solver.free(t)])
                  .map((id) => ({ tag: 'meta', id }) as Ty)
            : [];
        const names = new Map<number, string>();
        const shown = printType(this.solver.resolve(actual), undefined, names);
        const wanted = printType(this.solver.resolve(required), undefined, names);
        const variables = any.map(
            (id) => `\`${printType({ tag: 'rigid', id }, undefined, names)}\``,
        );
        const generic = variables.length
            ? `. Each use of the method picks ${listed(variables, 'and')}, so the member must accept any type there${
                  together
                      ? '. This one is checked together with the function that uses it, since each calls the other, so it has only one type here'
                      : ''
              }`
            : together
              ? '. This member is checked together with the function that uses it, since each calls the other, so it has only one type here'
              : '';
        try {
            this.solver.unify(
                fitKind(
                    this,
                    this.solver.relaxEffects(this.convert(this.widen(actual), loc), loc),
                    required,
                ),
                required,
                loc,
            );
        } catch (error) {
            if (!(error instanceof TypeDiagnostic) || error.code === 'undeclared-effect')
                throw error;
            const itself = this.solver.prune(actual);
            const own = itself.tag === 'fn' ? this.listedCases(itself.throws) : [];
            // A row that has to be another and more: only what a function it is given throws fits.
            const reason =
                error.code === 'infinite-type' && own.length
                    ? `The member throws ${listed(own, 'and')} besides what the function it is given does, and nothing else is allowed for; catch that in the member`
                    : error.message;
            this.error(
                'unsatisfied-method',
                loc,
                `Member ${name} has type ${shown}; required ${wanted}. ${reason}${generic}`,
            );
        }
        // A type that is decided once cannot be one that every use picks, nor can a row of fields
        // that the member adds to.
        const holds = (t: Ty) => {
            let found = false;
            mapType(this.solver.resolve(t), (v) => {
                if (v.tag === 'rigid' && any.includes(v.id)) found = true;
                return undefined;
            });
            return found;
        };
        if (open.some(holds) || any.some((id) => this.solver.rowKind(id)))
            this.error(
                'unsatisfied-method',
                loc,
                `Member ${name} has type ${shown}; required ${wanted}${generic}`,
            );
    }
    /** `owner.member` is not in scope. The checker says why, since it knows what was declared. */
    unknownMember(owner: string, member: string, loc: number): never {
        this.options.methodMember?.(owner, member, loc);
        this.error('unknown-member', loc, `\`${owner}\` has no member \`${member}\``);
    }
    /** How a lens on the receiver `place` is spelled, if it is what the function was given. */
    private lensOfParameter(place: Lens | undefined): string {
        while (place?.type === 'field') place = place.target;
        if (place?.type !== 'id' || this.ast.type !== 'fn') return '';
        const { text } = place;
        const given = this.ast.args.find(({ pat }) => names(pat).includes(text));
        if (given?.pat.type !== 'lens') return '';
        return given.lensMode === 'read' ? '~' : 'mut ~';
    }
    /** Synthetic occurrence checked through the ordinary ownership/effects call path. */
    constrainedCallee(
        receiver: Ty,
        member: string,
        loc: number,
        env: Env,
        place?: Lens,
    ): { callee: Linear; lens: boolean } | undefined {
        const index = this.bodyConstraints.findIndex(
            (c) => c.member === member && this.sameReceiver(c.receiver, receiver),
        );
        if (index < 0) {
            const variable = this.solver.prune(receiver);
            if (
                (variable.tag === 'meta' || variable.tag === 'rigid') &&
                this.signature &&
                this.solver.free(this.signature).has(variable.id)
            )
                this.error(
                    'missing-constraint',
                    loc,
                    `Add where [a.${member} : (${this.lensOfParameter(place)}a) => result] to the signature to call .${member} on its type variable`,
                );
            return undefined;
        }
        const required = this.bodyConstraints[index]!;
        const { receiver: variable } = required;
        const written = this.declaration?.constraints?.[index]?.receiver;
        const text = `${written?.type === 'id' ? written.text : printType(variable)}.${member}`;
        if (!env.has(text)) {
            // Uses share all but the variables that each of them picks.
            const { type, picked } = this.methodType(required, () => this.solver.fresh());
            const quantified = picked.map((t) => (t as Ty & { tag: 'meta' }).id);
            env.set(
                text,
                this.ownership.globalBinding(
                    text,
                    { quantified, body: type },
                    `constraint/${this.builder.context.id}/${index}`,
                ),
            );
            this.constraintCallees.set(text, index);
        }
        const type = this.solver.prune(required.type);
        return {
            callee: { type: 'id', text, loc },
            lens: type.tag === 'fn' && type.args[0]?.tag === 'flow',
        };
    }

    ast!: Linear;
    private declaration?: Decl;
    private scope!: Env;
    /** The one type every use of this definition within the group has. */
    private monotype?: Ty;
    /** The type the body turned out to have. */
    private type?: Ty;
    private rootNeeds!: Ty;
    private itemSink!: Sink;
    /** A stated list of errors, which is the definition's own word. */
    private statedLimit?: Ty;
    /** What stands for each variable of the inferred type in a stated contract. */
    private bodyVariables = new Map<number, Ty>();
    private scheme!: Scheme;

    /** Set up what one body is checked with. */
    private prepare(ast: Linear, declaration?: Decl): void {
        if (declaration) validateWhereClause(ast, declaration);
        const prepared = this.builder.prepare(ast, declaration);
        this.ast = ast = prepared.ast;
        this.declaration = declaration = prepared.declaration;
        if (declaration) {
            this.annotations.signatureTerms = signatureTermsOf(declaration);
            this.annotations.constantValue =
                ast.type === 'fn' && ast.constant ? constantValueOf(declaration) : undefined;
        }
        this.scope = this.ownership.env(this.group.imports.values);
        // Evaluating a top-level item can use no dependency but those it injects itself.
        this.rootNeeds = this.ambient = this.solver.fresh();
        this.limit = undefined;
        if (
            declaration?.ann.type === 'fn' &&
            declaration.ann.needs?.every((item) => this.annotations.isClosedNeed(item)) &&
            ast.type === 'fn'
        ) {
            const stated = this.annotations.annotation(declaration.ann, new Map());
            const body =
                stated.tag === 'plain' && stated.value.tag === 'fn'
                    ? (stated.value.needs ?? NO_NEEDS)
                    : NO_NEEDS;
            // The list limits the body. The function's type is open, so a caller may hold more.
            const rest = this.solver.fresh() as Ty & { tag: 'meta' };
            this.solver.frozen.add(rest.id);
            const row = this.solver.prune(body);
            const entries = row.tag === 'needs' ? row.entries : [];
            if (!entries.length) this.solver.frozen.delete(rest.id);
            this.limit = {
                body,
                type: entries.length ? needs(entries, rest) : NO_NEEDS,
            };
        }
        this.statedLimit =
            declaration && ast.type === 'fn' ? this.statedThrows(declaration) : undefined;
        this.selfThrows = this.statedLimit ?? this.effects.throws.freshRow(ast.loc);
        if (ast.type === 'fn' && ast.name) {
            this.reserved(ast.name, ast.loc);
            // Recursion is reusable at runtime, but monomorphic during inference.
            this.selfName = ast.name;
            this.monotype = this.solver.fresh();
            this.group.byName.set(ast.name, this);
        }
        this.rootFunction = ast;
        this.rootDeclaration = declaration;
        this.signature =
            declaration && ast.type === 'fn' && declaration.name.text === ast.name
                ? ast.constant
                    ? this.constantType(ast.name!, declaration)
                    : this.statedType(declaration)
                : undefined;
    }
    /**
     * The stated type of a constant's function. An alias can make the value's type a lens,
     * which only the rules of a function's result would otherwise speak of.
     */
    private constantType(name: string, declaration: Decl): (Ty & { tag: 'fn' }) | undefined {
        const written = declaration.ann.type === 'fn' ? declaration.ann.body : undefined;
        const aliased = written?.type === 'mut' ? written.value : written;
        const alias =
            aliased?.type === 'id'
                ? this.nominal.typeDefinitions.get(aliased.text)
                : aliased?.type === 'constr'
                  ? this.nominal.typeDefinitions.get(aliased.name.text)
                  : undefined;
        if (alias?.kind === 'alias' && alias.body.type === 'lens')
            this.error(
                'annotation-mismatch',
                declaration.loc,
                `The signature of the constant \`${name}\` is the type of its value, which cannot be a lens`,
            );
        return this.statedType(declaration);
    }
    /** Put every member of the group in scope, at its one type. */
    private bindMembers(): void {
        for (const member of this.group.members) {
            const name = member.selfName,
                type = member.monotype;
            if (name === undefined || !type) continue;
            const { id } = member.builder.context;
            const binding = this.ownership.globalBinding(name, mono(type), id);
            // Its own is listed whether it is used or not, since emitters name it by that.
            if (member === this) this.ownership.declare(binding, name, this.ast, 'global', id);
            this.scope.set(name, binding);
        }
        if (this.ast.type === 'fn' && this.monotype && !this.group.mutual)
            this.ownership.seedOwnership(
                this.ast,
                this.monotype,
                this.limit?.type,
                this.selfThrows,
            );
    }
    /**
     * Give a member's type everything the definition and its signature say before any body
     * is read, so that no body decides it for another: an unknown callee borrows.
     */
    private seedShape(): void {
        const n = this.ast;
        if (n.type !== 'fn' || !this.monotype) return;
        const lens = (owned: Ty) =>
            flow(this.solver.fresh(), this.solver.fresh(), this.solver.fresh(), owned);
        const args = n.args.map((a): FlowTy =>
            a.pat.type === 'lens'
                ? lens(parameterLensMode(a))
                : plain(
                      this.solver.fresh(),
                      a.shared === undefined ? this.solver.freshMode() : a.shared ? SHARED : OWNED,
                  ),
        );
        const result =
            n.body.type === 'lens'
                ? lens(this.ownership.resultOwnership(n))
                : plain(this.solver.fresh(), this.solver.freshMode());
        this.expect(
            this.monotype,
            fn(
                args,
                result,
                undefined,
                this.limit?.type ?? this.solver.fresh(),
                this.selfThrows,
                undefined,
                this.signature?.released,
            ),
            n.loc,
            () => ({ subject: `\`${n.name}\``, expected: 0 }),
        );
        const vars = new Map<string, Ty>();
        const value = (t: FlowTy) => (t.tag === 'plain' ? t.value : t.read);
        n.args.forEach((a, i) => {
            const written =
                this.rootDeclaration?.ann.type === 'fn'
                    ? this.rootDeclaration.ann.args[i]
                    : undefined;
            if (this.signature)
                this.seed(value(args[i]!), valueOf(this.signature.args[i]), written);
            if (a.typ)
                this.seed(
                    value(args[i]!),
                    valueOf(this.annotations.annotation(a.typ, vars)),
                    a.typ,
                );
        });
        if (this.signature) this.seed(value(result), valueOf(this.signature.result));
        if (n.ann)
            this.seed(
                value(result),
                valueOf(this.annotations.resultAnnotation(n.ann, vars)),
                n.ann,
            );
    }
    /** What the member's one type says of parameter `index`, as far as it says anything. */
    sharedParameter(index: number): Ty | undefined {
        const type = this.monotype && this.solver.prune(this.monotype);
        return type?.tag === 'fn' ? valueOf(type.args[index]) : undefined;
    }
    private checkBody(): void {
        const ast = this.ast;
        // The entry is never cancelled, so what it evaluates may wait.
        const item: Sink = { ...this.effects.throws.sink(), aside: {} };
        this.sink = this.itemSink = item;
        // Nothing catches what the item itself throws, so nothing needs to be left in order.
        this.effects.newHandler(new Set());
        const type = (this.type = this.linear(ast, this.scope));
        this.effects.handlers.pop();
        if (this.sink !== item) throw new Error('Unbalanced throw sinks');
        if (this.monotype)
            this.expect(this.monotype, type, ast.loc, () => ({
                subject: this.group.mutual
                    ? `\`${this.selfName}\`, as its group calls it,`
                    : `\`${this.selfName}\`, as it calls itself,`,
                expected: 0,
            }));
    }

    /** Everything the members decide together, and then each one's scheme. */
    private static finishGroup(group: Group): GroupInference {
        const members = group.members,
            solver = group.solver,
            first = members[0]!;
        const types = () => members.map((m) => m.type!);
        const given = () =>
            new Set(
                [
                    ...members.flatMap((m) => [
                        ...m.parameterTypes,
                        ...m.bodyConstraints.map((c) => c.type),
                    ]),
                    ...group.outsideRows,
                ].flatMap((t) => [...solver.free(t)]),
            );
        for (const m of members) m.solveMethods();
        Inferencer.inferClauses(group);
        if (group.mutual) Inferencer.settleGroupThrows(group, given);
        for (const m of members) {
            m.deferred.forEach((check) => check());
            m.requireNoNeeds(m.rootNeeds, m.ast.loc);
            m.effects.requireNoThrows(m.itemSink);
            m.effects.requireConstantContract();
        }
        if (group.mutual) Inferencer.settleGroupCallbacks(group);
        first.effects.throws.settleCancelled();
        for (const m of members) {
            const protect = given();
            m.closeOwnNeeds(m.type!, protect);
            m.effects.closeOwnThrows(m.type!, m.declaration?.ann, protect);
        }
        // A throw found by any body is judged against what every row has turned out to be.
        first.effects.hazards = members.flatMap((m) => {
            const found = m.effects.hazards;
            m.effects.hazards = [];
            return found;
        });
        first.effects.resolveHazards(types());
        // A signature limits the body itself, with its own effect variables fixed, so that
        // what is refused is reported where the body does it.
        for (const m of members) {
            if (!m.declaration) continue;
            const written = m.annotations.annotation(m.declaration.ann, new Map());
            if (written.tag === 'plain') solver.linkEffects(m.type!, written.value);
        }
        solver.checkEffects();
        for (const m of members) m.effects.throws.requireListed();
        const stated = members.map((m) => {
            const omitted: number[] = (m.annotations.omitted = []);
            const vars = new Map<string, Ty>();
            const declared = m.declaration && m.annotations.annotation(m.declaration.ann, vars);
            const constraints = m.declaration ? m.constraintsOf(m.declaration, vars) : [];
            m.annotations.omitted = undefined;
            if (declared?.tag === 'plain') m.closeOwnVariable(declared.value, omitted, constraints);
            if (declared?.tag === 'plain') m.statedModes(declared.value, m.type!);
            return { declared, omitted, constraints };
        });
        for (const m of members) m.solveMethods(true);
        for (const m of members) m.settleConversions();
        Inferencer.settleCopies(members);
        for (const m of members) m.findAbandoned();
        solver.settleOpenKinds();
        const signed = members.filter((_, i) => stated[i]!.declared);
        /** What a signature may yet decide a literal's type to be. */
        const waiting = new Set(signed.flatMap((m) => [...solver.free(m.type!)]));
        for (const m of members) m.literals.defaultLiterals(signed.length ? waiting : undefined);
        if (!signed.length) for (const m of members) m.literals.checkLiterals();
        for (const m of members) m.scheme = solver.generalize(m.type!, m.bodyConstraints);
        const contracts = members.map((m, i) => {
            const { declared, omitted, constraints } = stated[i]!;
            return declared && m.checkContract(declared, omitted, constraints);
        });
        solver.frozen.clear();
        solver.checkEffects();
        if (signed.length) {
            const instance = (id: number) =>
                contracts.find((c) => c?.instance.has(id))?.instance.get(id);
            for (const m of members) m.literals.checkLiterals(instance);
        }
        members.forEach((m, i) => {
            if (contracts[i]) m.scheme = contracts[i]!.finish();
        });
        if (group.mutual) Inferencer.retainArguments(group);
        solver.defaultNumbers(members.map((m) => [m.scheme, m.bodyVariables]));
        for (const m of members)
            solver.finishBounds(
                m.scheme,
                m.bodyVariables,
                group.capabilities,
                m.nominal.declaredLinear,
            );
        solver.clearBounds();
        const results = members.map((m) => m.publish());
        return {
            members: results,
            droppable: (lost) => Inferencer.droppable(group, lost),
        };
    }
    /**
     * Decide each read that was made before anything said what it read: a copy where either
     * the value or what was left behind turned out to be a scalar, and a move otherwise.
     */
    private static settleCopies(members: readonly Inferencer[]): void {
        for (let progress = true; progress;)
            progress = members.map((m) => m.ownership.decideCopies()).includes(true);
        for (const m of members) m.ownership.decideMoves();
        for (const m of members) m.ownership.finishReads();
        for (const m of members) m.effects.judgeCopies();
        for (const m of members) m.requireDecidedOldValues();
    }
    /** The `:=`s whose result is used, of places that something had read. */
    private oldValues: { copies: Copy[]; node: object & { loc: number } }[] = [];
    /**
     * A generic value moves, so what `:=` gives back after a read of one is `()`, where with the
     * type written out it may be the old value. Using it is refused, so that writing a type never
     * changes what a definition does.
     */
    private requireDecidedOldValues(): void {
        for (const { copies, node } of this.oldValues)
            for (const { type, copied } of copies) {
                const tag = this.solver.prune(type).tag;
                if (!copied && (tag === 'meta' || tag === 'rigid'))
                    this.within(node, () =>
                        this.error(
                            'generic-old-value',
                            node.loc,
                            'This `:=` returns the old value of a place that was read, and the type is generic, so it cannot say whether the value is still there; write out the type, or write `=` if you do not need the old value',
                        ),
                    );
            }
        this.oldValues = [];
    }
    /** The expressions whose value is thrown away where it is made. */
    private discarded?: WeakSet<object>;
    /**
     * Include each row that was left until now, until nothing new arrives. Rows stay
     * distinct: a body throws what its calls can, not what the whole group does.
     */
    private static settleGroupThrows(group: Group, given: () => Set<number>): void {
        const solver = group.solver,
            first = group.members[0]!,
            throws = first.effects.throws;
        for (const m of group.members)
            m.effects.throws.decideNatives(group.throwEdges.map((e) => e.from));
        const listed = (row: Ty) => {
            const t = solver.prune(row);
            return t.tag === 'record' ? t.fields : [];
        };
        for (let changed = true; changed;) {
            changed = false;
            for (const { into, from, loc, origin, inherited } of group.throwEdges) {
                const cases = listed(from);
                if (!cases.length) continue;
                const have = new Set(listed(into.row).map((f) => f.name));
                if (throws.holdsCancelled(into)) have.add(CANCELLED);
                if (cases.some((f) => !have.has(f.name))) changed = true;
                throws.include(into, record([...cases]), loc, origin, inherited);
            }
            if (changed) continue;
            // Then what is still unknown, where something outside could fill it. One at a
            // time, since it can bring cases that have to arrive before the next.
            const outside = given();
            for (const { into, from, loc, origin, inherited } of group.throwEdges) {
                const tail = throws.tail(from);
                if (!tail || (throws.bindable(tail) && !outside.has(tail.id))) continue;
                if (throws.tail(into.row)?.id === tail.id) continue;
                if (into.caught) first.nameCaught(into, tail, loc);
                const rest = throws.tail(from)!;
                throws.include(into, rest, loc, origin, inherited);
                throws.settle(into, new Set([...outside, rest.id]));
                changed = true;
                break;
            }
        }
        // Nothing else can add to what is left.
        const outside = given();
        for (const row of [
            ...group.members.map((m) => m.selfThrows),
            ...group.openRows,
            ...group.throwEdges.map((e) => e.from),
        ]) {
            const tail = throws.tail(row);
            if (tail && !outside.has(tail.id)) solver.closeRow(tail, NOWHERE);
        }
    }
    /**
     * A case that only an arm of a `catch` names is one that `from`, which something
     * outside fills, may hold. Where its `try` is settled as it ends, `from` is joined
     * before the arms name anything, so they say so by naming it.
     */
    private nameCaught(into: Sink, from: Variable, loc: number): void {
        const row = this.solver.prune(into.row);
        if (row.tag !== 'record') return;
        for (const { name, type } of row.fields) {
            const tail = this.effects.throws.tail(from);
            if (!tail || !this.effects.throws.bindable(tail)) return;
            if (into.origins.has(name) || this.solver.rowLacks(tail.id)?.has(name)) continue;
            const t = this.solver.prune(from);
            if (t.tag === 'record' && t.fields.some((f) => f.name === name)) continue;
            this.solver.markRow(tail, 'union', loc);
            const rest = this.effects.throws.freshRow(loc);
            this.solver.unify(tail, this.solver.row([{ name, type }], rest, loc, 'union'), loc);
        }
    }
    /**
     * Which parameters of the members are called exactly once on every path. A parameter
     * handed to another member counts once that one is shown to, so a cycle that only
     * passes a closure around is never taken to call it.
     */
    private static settleGroupCallbacks(group: Group): void {
        for (let changed = true; changed;) {
            changed = false;
            for (const m of group.members)
                for (const index of m.rootAccepting?.() ?? [])
                    if (!m.proven.has(index)) {
                        m.proven.add(index);
                        changed = true;
                    }
        }
        for (const m of group.members)
            if (m.rootAccepting)
                m.ownership.callsOnce.set(
                    m.ast,
                    [...m.proven].sort((a, b) => a - b),
                );
        for (const { target, index, node, capture } of group.restricted)
            if (!target.proven.has(index)) unaccepted(target, node, capture);
    }
    /**
     * Compare what a signature states with what was inferred, rigidly. Returns what each
     * inferred variable became, and how to make the published scheme once every signature of
     * the group has been compared.
     */
    private checkContract(
        declared: FlowTy,
        omitted: readonly number[],
        constraints: MethodRequirement[],
    ): { instance: ReadonlyMap<number, Ty>; finish: () => Scheme } {
        const ast = this.ast,
            declaration = this.declaration!,
            type = this.type!;
        if (ast.type !== 'fn' || ast.name !== declaration.name.text)
            this.error(
                'declaration-name',
                declaration.loc,
                'Declaration must name its implementation',
            );
        const signature =
            declared.tag === 'plain'
                ? declared.value
                : this.error(
                      'annotation-mismatch',
                      declaration.loc,
                      'Definition signature must be a value type',
                  );
        const stated =
            this.limit && signature.tag === 'fn'
                ? { ...signature, needs: this.limit.type }
                : signature;
        const inferredInstance = this.solver.instantiateWithArguments(this.scheme);
        const written = this.solver.generalize(stated, constraints);
        // Needs the signature does not state are inferred, so they stay open.
        const contractInstance = this.solver.instantiateWithArguments(
            written,
            true,
            declaration.loc,
            new Set(omitted),
        );
        inferredInstance.constraints.forEach((c, i) => {
            const stated = contractInstance.constraints[i]!.type,
                written = declaration.constraints![i]!;
            // The body decided a type of the clause that the signature leaves to its callers.
            this.expect(c.type, stated, written.loc, () => ({
                subject: `the method \`.${c.member}\` of the \`where\` clause`,
                sentence: (expected, found) =>
                    `the \`where\` clause gives \`.${c.member}\` the type \`${expected}\`, but the body uses it as \`${found}\``,
                expected: 1,
            }));
        });
        try {
            this.solver.unify(
                this.asDeclared(inferredInstance.type, stated, type, declaration.loc),
                contractInstance.type,
                declaration.loc,
            );
        } catch (e) {
            throw this.againstSignature(
                e,
                ast,
                declaration,
                inferredInstance.type,
                contractInstance.type,
            );
        }
        const rigid = [...contractInstance.arguments].flatMap(([id, t]) =>
            t.tag === 'rigid' ? [[t.id, id] as const] : [],
        );
        const contractVariables = new Map(
            rigid.map(([from, id]) => [from, { tag: 'meta' as const, id }]),
        );
        const named = (t: Ty) =>
            mapType(this.solver.resolve(t), (v) =>
                v.tag === 'rigid' ? contractVariables.get(v.id) : undefined,
            );
        // What the body needs a row to lack is part of the contract, as its bounds are.
        for (const [from, id] of rigid) {
            const kind = this.solver.rowKind(from);
            if (!kind) continue;
            const row = { tag: 'meta' as const, id };
            this.solver.markRow(row, kind, declaration.loc);
            for (const label of this.solver.rowLacks(from)!)
                this.solver.requireLacks(row, label, declaration.loc, kind);
        }
        return {
            instance: inferredInstance.arguments,
            finish: () => {
                const type = named(contractInstance.type),
                    methods = contractInstance.constraints.map((c) => ({
                        ...c,
                        receiver: named(c.receiver),
                        type: named(c.type),
                    }));
                this.solver.closePresences(withMethods(type, methods));
                const contract = this.solver.generalize(type, methods);
                for (const [id, instance] of inferredInstance.arguments)
                    this.bodyVariables.set(
                        id,
                        mapType(this.solver.resolve(instance), (t) =>
                            t.tag === 'rigid' ? contractVariables.get(t.id) : undefined,
                        ),
                    );
                return contract;
            },
        };
    }
    /** `t` in the variables this member's elaboration is written in. */
    private ownTerms(t: Ty): Ty {
        return mapType(this.solver.resolve(t), (v) =>
            v.tag === 'meta' ? this.bodyVariables.get(v.id) : undefined,
        );
    }
    /**
     * The variable of the shared types that parameter `variable` of this member's scheme
     * stands for: the one its contract renames, or else itself.
     */
    private sharedVariable(variable: number): number {
        let nested = false;
        for (const [inferred, contract] of this.bodyVariables) {
            if (contract.tag === 'meta' && contract.id === variable) return inferred;
            if (this.solver.free(contract).has(variable)) nested = true;
        }
        if (nested) throw new Error('A type parameter of a contract stands for no variable');
        return variable;
    }
    /** What a use of `target` in this body gives each of its type parameters. */
    private argumentsOf(target: Inferencer): Ty[] {
        return target.scheme.quantified.map((q) =>
            this.ownTerms({ tag: 'meta', id: target.sharedVariable(q) }),
        );
    }
    /**
     * A member that calls another has to say what the other's type parameters are, even
     * ones that are no part of its own type. Those become parameters of its own, and so on
     * through everything that calls it, so that no use leaves one out.
     */
    private static retainArguments(group: Group): void {
        for (let changed = true; changed;) {
            changed = false;
            for (const member of group.members)
                for (const target of new Set(member.recursiveUses))
                    // An ownership mode nothing decided takes its default here too, and
                    // is then no parameter.
                    for (const argument of member.argumentsOf(target))
                        for (const id of group.solver.generalize(argument).quantified)
                            if (!member.scheme.quantified.includes(id)) {
                                member.scheme.quantified.push(id);
                                changed = true;
                            }
        }
        for (const member of group.members) {
            const rows = group.solver.rowConstraints(member.scheme.quantified);
            if (rows.length) member.scheme.rows = rows;
        }
    }
    private static droppable(group: Group, lost: readonly ReadonlySet<string>[]): number[][] {
        const solver = group.solver;
        /** The shared variables that parameter `q` of `member` is made of. */
        const shared = (member: Inferencer, q: number): number[] => {
            const found = [...member.bodyVariables].flatMap(([inferred, contract]) =>
                solver.free(contract).has(q) ? [inferred] : [],
            );
            return found.length ? found : [q];
        };
        const parameter = (member: Inferencer, id: string): number | undefined => {
            const prefix = `${member.builder.context.id}/q`;
            const index = id.startsWith(prefix) ? Number(id.slice(prefix.length)) : -1;
            return index < 0 ? undefined : index;
        };
        const dropped = new Set<number>();
        group.members.forEach((member, i) => {
            for (const id of lost[i]!) {
                const index = parameter(member, id);
                if (index !== undefined)
                    for (const v of shared(member, member.scheme.quantified[index]!))
                        dropped.add(v);
                else {
                    const local = member.localVariables.get(id);
                    if (local !== undefined) dropped.add(local);
                }
            }
        });
        return group.members.map((member, i) =>
            member.scheme.quantified.flatMap((q, index) =>
                lost[i]!.has(`${member.builder.context.id}/q${index}`) ||
                (group.mutual && shared(member, q).some((v) => dropped.has(v)))
                    ? [index]
                    : [],
            ),
        );
    }
    /** Where the definition's own body and returned lens perform each effect. */
    private effectSightings(): (() => EffectSightings) | undefined {
        const own = this.effects.ownPerforms,
            type = this.solver.prune(this.type!);
        if (!own || type.tag !== 'fn') return undefined;
        const graph = this.solver.effects,
            trace = this.effects.trace,
            arrow = type.effects;
        return () => {
            const body = new Map(trace.resolve(graph, own.body));
            // An effect the type has with nothing in the body behind it came with another type.
            for (const name of trace.names(graph, [arrow])) {
                const loc = body.has(name) ? undefined : graph.mergedAt(name, arrow);
                if (loc !== undefined) body.set(name, [{ kind: 'merge', loc }]);
            }
            const cleanup =
                own.cleanup === undefined ? new Map() : trace.resolve(graph, own.cleanup);
            return { body, cleanup };
        };
    }
    /** The solver's variable behind each of the elaboration's that is no parameter. */
    private localVariables: ReadonlyMap<string, number> = new Map();
    /** The finished scheme and the elaboration that goes with it. */
    private publish(): Inference {
        const ast = this.ast,
            scheme = this.scheme,
            type = this.type!;
        const callsOnce = this.ownership.callsOnce.get(ast);
        if (callsOnce?.length) scheme.callsOnce = callsOnce;
        // A stated list is the definition's own word.
        const looped = this.statedLimit ? undefined : this.loopedBy(scheme);
        if (looped) scheme.loopedErrors = looped;
        const silenced = this.silencedBy(scheme);
        if (silenced) scheme.silenced = silenced;
        const uses = new Map(
            [...new Set(this.recursiveUses)].map((target) => {
                const id = target.builder.context.id;
                return [
                    id,
                    this.argumentsOf(target).map((type, index) => ({
                        parameter: `${id}/q${index}`,
                        type,
                    })),
                ];
            }),
        );
        const { elaboration, bindings, variables } = this.builder.finish(
            ast,
            this.declaration,
            this.solver,
            scheme,
            type,
            this.bodyVariables,
            uses,
        );
        this.localVariables = variables;
        return {
            elaboration,
            acceptsLinear: new Set(callsOnce),
            type: this.solver.resolve(type),
            scheme,
            throwSightings: this.effects.ownSightings,
            effectSightings: this.effectSightings(),
            types: new Map(
                [...this.types].map(([n, t]) => [n, mapFlow(t, (v) => this.solver.resolve(v))]),
            ),
            bindings: new Map(
                [...this.ownership.bindings].map(([node, binding]) => [
                    node,
                    bindings.get(binding.id!)!,
                ]),
            ),
        };
    }
    /**
     * What a signature says its definition throws, which the body is held to. A row variable
     * in it is the signature's, so the body cannot decide what it holds.
     */
    private statedThrows(declaration: Decl): Ty | undefined {
        if (declaration.ann.type !== 'fn' || declaration.ann.needs === undefined) return undefined;
        const vars = new Map<string, Ty>();
        const stated = this.annotations.annotation(declaration.ann, vars);
        if (stated.tag !== 'plain' || stated.value.tag !== 'fn') return undefined;
        this.closeOwnVariable(stated.value, [], this.constraintsOf(declaration, vars));
        const row = this.solver.prune(stated.value.throws ?? NO_THROWS);
        const tail = this.effects.throws.tail(row);
        if (tail?.tag === 'meta') this.solver.frozen.add(tail.id);
        return row;
    }
    /** The function type a definition's signature writes, with fresh variables of its own. */
    private statedType(declaration: Decl): (Ty & { tag: 'fn' }) | undefined {
        const vars = new Map<string, Ty>();
        const stated = this.annotations.annotation(declaration.ann, vars);
        this.bodyConstraints = this.constraintsOf(declaration, vars);
        this.requirePredicates(declaration, vars);
        this.signatureVariables = vars;
        return stated.tag === 'plain' && stated.value.tag === 'fn' ? stated.value : undefined;
    }
    /** What the names of variables in the definition's own signature stand for in its body. */
    private signatureVariables: ReadonlyMap<string, Ty> = new Map();
    /** The variables that something outside the code being checked has a say in. */
    externalVariables(): Set<number> {
        // What any member throws stays open while another body can still add to it.
        return new Set(
            [
                ...this.external,
                ...this.bodyConstraints.map((c) => c.type),
                // A walker that is not known yet may become a clause, which callers satisfy.
                ...this.pendingMethods.flatMap(({ requirement: c }) =>
                    walkerNames.has(c.member) ? [c.type] : [],
                ),
                ...this.group.members.map((m) => m.selfThrows),
                ...this.group.openRows,
            ].flatMap((t) => [...this.solver.free(t)]),
        );
    }
    /**
     * A throws row that only the signature's own arrow mentions brings nothing: no argument,
     * and no method its `where` clause requires, can say what is in it.
     */
    private closeOwnVariable(
        signature: Ty,
        omitted: readonly number[],
        constraints: readonly MethodRequirement[],
    ): void {
        const t = this.solver.prune(signature);
        const row = t.tag === 'fn' && t.throws && this.solver.prune(t.throws);
        const tail = row ? (row.tag === 'record' ? row.rest : row) : undefined;
        if (!tail || tail.tag !== 'meta' || omitted.includes(tail.id)) return;
        let uses = 0;
        mapType(this.solver.resolve(withMethods(t, constraints)), (v) => {
            if (v.tag === 'meta' && v.id === tail.id) uses++;
            return undefined;
        });
        if (uses === 1) this.solver.closeRow(tail, NOWHERE);
    }
    private reserved(identity: string, loc: number): void {
        // A module graph names a declaration by its identity; the word is what was written.
        const name = decodeDeclarationIdentity(identity)?.path.join('.') ?? identity;
        if (name === 'try' || name === 'catch' || name === 'throw')
            this.error('reserved-word', loc, `\`${name}\` is a keyword, so it cannot be a name`);
    }
    pattern(p: Pat, type: Ty, env: Env, source?: Binding, seen = new Map<string, Spot>()): void {
        try {
            this.patternInner(p, type, env, source, seen);
        } catch (e) {
            throw endingAt(e, p);
        }
    }
    private patternInner(
        p: Pat,
        type: Ty,
        env: Env,
        source: Binding | undefined,
        seen: Map<string, Spot>,
    ): void {
        if (p.type !== 'id' && p.type !== 'drop' && p.type !== 'lens')
            this.nominal.requireRepresentation(type, p.loc);
        if (p.type === 'constructor') this.nominal.constructorFor(p, p.name, type);
        if (p.type === 'id') this.reserved(p.text, p.loc);
        this.record(p, plain(type));
        switch (p.type) {
            case 'id': {
                if (this.matchingFocus || this.matchingLater) return;
                if (seen.has(p.text))
                    this.error(
                        'duplicate-pattern',
                        p.loc,
                        `Duplicate pattern name ${p.text}`,
                        this.labelled(seen.get(p.text), 'it is first here'),
                    );
                seen.set(p.text, p);
                const b = source ? { ...source } : this.ownership.freshBinding(type);
                this.ownership.declare(b, p.text, p, source ? 'alias' : 'local');
                env.set(p.text, b);
                this.ownership.bindings.set(p, b);
                return;
            }
            case 'drop':
                return;
            case 'bool':
                this.expect(type, con('Bool'), p.loc, () => this.explain.patternReason());
                return;
            case 'char':
                this.expect(type, con('Char'), p.loc, () => this.explain.patternReason());
                return;
            case 'number':
                this.expect(type, this.literals.numberLiteral(p), p.loc, () =>
                    this.explain.patternReason(),
                );
                return;
            case 'string':
                this.expect(type, con('String'), p.loc, () => this.explain.patternReason());
                return;
            case 'tuple': {
                this.matching(
                    () => this.explain.patternReason(),
                    () => this.annotations.components(type, p.items.length, p.loc),
                ).forEach((v, i) =>
                    this.pattern(
                        p.items[i],
                        v,
                        env,
                        source ? { ...source, path: [...source.path, i] } : undefined,
                        seen,
                    ),
                );
                return;
            }
            case 'record': {
                if (this.matchingFocus && p.rest)
                    this.error(
                        'inexact-borrowed-record',
                        p.loc,
                        'A borrowed match with constructors rebuilds its records, so a record pattern in it must list every field',
                    );
                const wrapper = this.nominal.recordType(p, type);
                let shape = type;
                if (wrapper) {
                    if (source)
                        this.error(
                            'unsupported-lens-pattern',
                            p.loc,
                            'Constructor aliases require restoration checking',
                        );
                    this.nominal.resolved.set(p, constructorKey(wrapper, wrapper));
                    shape = this.solver.fresh();
                    this.nominal.constructorType(wrapper, [shape], type, p.loc, p);
                }
                if (source && p.rest)
                    this.error(
                        'unsupported-lens-rest',
                        p.rest.loc,
                        'A lens pattern cannot bind `...rest`; name the fields it focuses',
                    );
                if (p.rest && p.rest.type !== 'id' && p.rest.type !== 'drop')
                    this.error('invalid-rest', p.rest.loc, '`...` takes a name or `_`');
                const fields = this.annotations.uniqueFields(p.fields, p.loc).map((f) => ({
                    ...f,
                    type: this.solver.fresh(),
                }));
                const types = fields.map((f) => ({ name: f.name, type: f.type }));
                // The fields the pattern does not name.
                const tail = p.exact ? undefined : this.solver.fresh();
                const matched = this.solver.row(types, tail, p.loc);
                try {
                    this.expect(shape, matched, p.loc, () => this.explain.patternReason());
                } catch (e) {
                    if (p.exact && e instanceof TypeDiagnostic && e.code === 'type-mismatch')
                        this.error(
                            'type-mismatch',
                            p.loc,
                            `${e.message}. A borrowed match with constructors rebuilds its records, so a record pattern in it must list every field`,
                        );
                    throw e;
                }
                fields.forEach((f) =>
                    this.pattern(
                        f.pat,
                        f.type,
                        env,
                        source ? { ...source, path: [...source.path, f.name] } : undefined,
                        seen,
                    ),
                );
                if (p.rest) this.pattern(p.rest, tail!, env, undefined, seen);
                else if (tail && !source && !this.sharedPattern)
                    this.dropped(
                        tail,
                        p.loc,
                        'This pattern drops the fields it does not name, so they cannot be linear',
                    );
                return;
            }
            case 'constructor': {
                if (source)
                    this.error(
                        'unsupported-lens-pattern',
                        p.loc,
                        'Constructor aliases require restoration checking',
                    );
                const args = p.args.map(() => this.solver.fresh());
                this.nominal.constructorFor(p, p.name, type);
                this.nominal.constructorType(p.name, args, type, p.loc, p);
                p.args.forEach((v, i) => this.pattern(v, args[i], env, undefined, seen));
                return;
            }
            case 'others':
                if (this.matchingFocus)
                    this.error(
                        'unsupported-lens-rest',
                        p.loc,
                        'A borrowed match cannot bind `...rest`; use a plain name for the whole value',
                    );
                this.error('invalid-rest', p.loc, '`...rest` is only a whole match arm');
            case 'lens':
                this.error(
                    'invalid-lens-pattern',
                    p.loc,
                    'Lens pattern is only valid as the final function parameter',
                );
        }
    }
    /** A value of this type is discarded here. */
    dropped(type: Ty, loc: number, message: string): void {
        this.solver.require('Droppable', type, loc, ['linear-unconsumed', message]);
    }
    /** The pattern of arm `at` of a match on a value of type `scrutinee`. */
    armPattern(arms: { pat: ArmPat }[], at: number, scrutinee: Ty, env: Env): void {
        const pat = arms[at]!.pat;
        if (pat.type === 'or') return alternativePatterns(this, pat, scrutinee, env);
        if (pat.type !== 'others') return this.pattern(pat, scrutinee, env);
        if (at !== arms.length - 1)
            this.error('invalid-rest', pat.loc, 'A `...rest` arm must be the last one');
        if (pat.inner.type !== 'id' && pat.inner.type !== 'drop')
            this.error('invalid-rest', pat.loc, '`...` takes a name or `_`');
        this.nominal.requireRepresentation(scrutinee, pat.loc);
        this.record(pat, plain(scrutinee));
        // A case is handled if an arm takes it whatever it holds.
        const handled = this.nominal.coveredCases(
            scrutinee,
            arms.slice(0, at).flatMap((arm) => alternatives(arm.pat)),
        );
        this.pattern(pat.inner, this.otherCases(scrutinee, handled, pat.loc), env);
    }
    /** The cases of a nominal type over a union other than `handled`, as a structural union. */
    private unwrappedCases(
        type: Ty & { tag: 'con' },
        definition: NominalDefinition,
        handled: Set<string>,
        loc: number,
    ): Ty {
        const cases = definition.cases
            .filter((tag) => !handled.has(tag))
            .map((tag) => {
                const made = this.solver.prune(
                    this.solver.instantiate(
                        this.nominal.constructors.get(constructorKey(type.name, tag))!.scheme,
                    ),
                );
                if (made.tag !== 'fn') throw new Error(`Constructor ${tag} is no function`);
                this.solver.unify(valueOf(made.result)!, type, loc);
                return { name: tag, args: made.args.map((a) => valueOf(a)!) };
            });
        return this.solver.cases(cases, undefined, loc);
    }
    /**
     * What a `...rest` arm binds: the structural union `type` without the cases in
     * `handled`, which it is known to list. A nominal type over a union is unwrapped first.
     */
    private otherCases(type: Ty, handled: Set<string>, loc: number): Ty {
        this.nominal.requireRepresentation(type, loc);
        let t = this.solver.shape(type);
        const definition = t.tag === 'con' ? this.nominal.nominalUnion(t.name) : undefined;
        if (t.tag === 'con' && definition) return this.unwrappedCases(t, definition, handled, loc);
        if (t.tag === 'meta') {
            this.solver.unify(t, this.solver.cases([], this.solver.fresh(), loc), loc);
            t = this.solver.prune(type);
        }
        if (t.tag !== 'union')
            return this.error(
                'invalid-rest',
                loc,
                `Only a structural union has other cases to bind with \`...\`, and this is ${printType(
                    this.solver.resolve(t),
                )}`,
            );
        const row = this.solver.prune(t.row);
        if (row.tag !== 'record') return t;
        return union(
            this.solver.row(
                row.fields.filter((f) => !handled.has(f.name)),
                row.rest,
                loc,
                'union',
            ),
        );
    }
    /**
     * `value` goes into owned storage: an undecided mode (a call whose callee is not known yet)
     * must turn out owned, and a shared one is an error.
     */
    requireOwned(value: object, loc: number, message: string, type: Ty): void {
        const mode = this.ownership.modeOf(value);
        if (this.solver.modeOf(mode) === 'unknown') this.solver.unifyMode(mode, OWNED, loc);
        // A scalar is all there is to it, so a shared one is as good as an owned one.
        if (this.solver.modeOf(mode) === 'shared')
            this.ownership.requireScalar(type, loc, () =>
                this.error('shared-into-mut', loc, message),
            );
    }
    /** A value is shared when it is a plain read, or an aggregate or branch that holds one. */
    private expressionMode(n: Linear, type?: Ty): Ty {
        // A scalar that is read is a copy, so it belongs to whoever reads it.
        const share = n.type === 'apply' && !!(n as { share?: boolean }).share;
        if ((share || n.type === 'id') && type && this.solver.copies(type)) {
            // What a plain name is read with is an `apply`, which lowering then makes a copy.
            if (share) this.builder.copies.add(this.builder.node(n));
            return OWNED;
        }
        const join = (parts: object[]): Ty => {
            const modes = parts.map((p) => this.ownership.modeOf(p));
            if (modes.some((m) => this.solver.modeOf(m) === 'shared')) return SHARED;
            // While a part is undecided so is the whole, and they decide together: what
            // writes to the whole must not find later that a part was shared.
            const [first, ...rest] = modes.filter((m) => this.solver.modeOf(m) === 'unknown');
            for (const m of rest) this.solver.unifyMode(first!, m, n.loc);
            return first ?? OWNED;
        };
        switch (n.type) {
            case 'id':
                return this.ownership.bindings.get(n)?.root.mode ?? OWNED;
            case 'apply':
                return this.ownership.resultModes.get(n) ?? OWNED;
            case 'tuple':
            case 'vector':
                return join(n.items);
            case 'constructor':
                return join(n.args);
            case 'record':
                return join(n.fields.map((f) => f.value));
            case 'update':
                return join(n.items.flatMap((i) => (i.value ? [i.value] : [])));
            case 'let':
            case 'inject':
                return this.ownership.modeOf(n.body);
            case 'need':
                // A plain binding's reads are shared; a dependency is read the same way.
                return SHARED;
            case 'case':
                return join(n.cases.map((c) => c.body).filter((b) => !this.divergent.has(b)));
            case 'try':
                return join(
                    [n.body, ...n.cases.map((c) => c.body)].filter((b) => !this.divergent.has(b)),
                );
            default:
                return OWNED;
        }
    }
    /** `expected` is what is already known of the type wanted here, if anything is. */
    linear(n: Linear, env: Env, expected?: Hint): Ty {
        const previous = this.current,
            around = this.solver.at;
        this.solver.at = n;
        this.current = n;
        // What is called is used as it is; any other use may be as another type of function.
        const called = n === this.callee;
        const cause = this.options.recovery?.regions.get(nodeId(n)!);
        try {
            if (cause) return this.recoveryNode(n, cause);
            this.visited.add(n);
            const found = this.linearInner(n, env, expected);
            // The definition being checked is published as it is, not used.
            const converted =
                !called && n !== this.rootFunction && makesFunctionValue(n, !!this.memberAt(n))
                    ? this.convert(found, n.loc)
                    : found;
            // The body is still that of the function that was written.
            if (n.type === 'fn' && converted !== found)
                this.builder.functions.findLast((f) => f.node === this.builder.node(n))!.type =
                    found;
            // What is read or returned may go where a function that does more is expected.
            const t =
                !called && /^(id|op|field|need|apply|index)$/.test(n.type)
                    ? this.solver.relaxEffects(converted, n.loc)
                    : converted;
            if (n.type === 'let')
                this.ownership.callsOnce.set(n, this.ownership.callsOnce.get(n.body));
            if (n.type === 'tuple' && n.items.length === 1)
                this.ownership.callsOnce.set(n, this.ownership.callsOnce.get(n.items[0]!));
            const mode = this.expressionMode(n, t);
            this.ownership.modes.set(n, mode);
            this.valueTypes.set(n, t);
            this.record(n, plain(t, mode));
            const wanted = this.tails.get(n);
            if (wanted && !this.trapped)
                this.expect(wanted, t, n.loc, () => ({
                    subject: 'the result of this function',
                    expected: 0,
                }));
            return t;
        } catch (e) {
            this.locate(e, n);
            throw endingAt(e, n);
        } finally {
            this.solver.at = around;
            this.current = previous;
        }
    }
    /** What `n` copies is moved instead, unless it is known to be shared. */
    private taken(n: Linear & { type: 'apply' }, env: Env): Ty {
        const [place] = n.args;
        if (place?.type !== 'lens' || place.lens.type !== 'id')
            throw new Error('Only a name is taken');
        const { mode } = this.lookup(env, place.lens.text, n.loc).root;
        if (this.solver.modeOf(mode ?? OWNED) === 'shared') return call(this, n, env, false).read;
        if (mode) this.solver.unifyMode(mode, OWNED, n.loc);
        this.builder.moves.add(this.builder.node(n));
        return this.linear(place.lens, env);
    }
    /** Where recovery may start looking for what to replace: the innermost node wins. */
    locate(error: unknown, node: object): void {
        if (!(error instanceof TypeDiagnostic) || error.site) return;
        error.site = node;
        if (this.trapped) error.dead = true;
    }
    /** Do `work`, whose mistakes are in `node` rather than in what is around it. */
    within<T>(node: object, work: () => T): T {
        try {
            return work();
        } catch (e) {
            this.locate(e, node);
            throw e;
        }
    }
    /** An expression that is not checked: it traps, so nothing follows it. */
    private recoveryNode(n: Linear, diagnostic: Diagnostic): Ty {
        const t = this.solver.fresh(),
            mode = this.solver.freshMode();
        this.diverged = true;
        this.trapped = true;
        this.divergent.add(n);
        this.ownership.modes.set(n, mode);
        this.valueTypes.set(n, t);
        this.record(n, plain(t, mode));
        this.builder.traps.push({ node: this.builder.node(n), diagnostic });
        return t;
    }
    /**
     * In a retry, hold each expression a function returns to a result type that is already
     * fully known, so that a disagreement is found at the arm that has it.
     */
    expectTails(body: Linear, wanted: Ty): void {
        let known = true;
        mapType(this.solver.resolve(wanted), (t) => {
            if (t.tag === 'meta' || t.tag === 'rigid' || t.tag === 'fn') known = false;
            return undefined;
        });
        if (!known) return;
        const visit = (n: Linear): void => {
            switch (n.type) {
                case 'let':
                case 'inject':
                    // A lexical borrow's body is checked the same way.
                    return visit(n.body);
                case 'case':
                    return n.cases.forEach((c) => visit(c.body));
                case 'try':
                    visit(n.body);
                    return n.cases.forEach((c) => visit(c.body));
                case 'tuple':
                    if (n.items.length === 1) return visit(n.items[0]!);
                    this.tails.set(n, wanted);
                    return;
                default:
                    this.tails.set(n, wanted);
            }
        };
        visit(body);
    }
    /**
     * The nodes that could be replaced to get past `error`, innermost first. Only what was
     * checked as a value can be, and never a whole definition. A mistake in a function
     * that is not in its body is first tried on the body, so that making the function is
     * not what traps.
     */
    static regionsFor(group: Group, error: TypeDiagnostic): string[] {
        for (const member of group.members) {
            if (!member.ast) continue;
            const parents = new Map<object, object | undefined>();
            let found = error.site;
            const walk = (value: unknown, parent: object | undefined): void => {
                if (!value || typeof value !== 'object') return;
                if (!Array.isArray(value) && 'type' in value) {
                    parents.set(value, parent);
                    parent = value;
                    // Where no node was being checked, the outermost one at the position.
                    if (
                        !error.site &&
                        !found &&
                        (error.siteId
                            ? nodeId(value) === error.siteId
                            : member.visited.has(value) &&
                              (value as { loc?: number }).loc === error.loc)
                    )
                        found = value;
                }
                for (const child of Object.values(value)) walk(child, parent);
            };
            walk(member.ast, undefined);
            if (!found || !parents.has(found)) continue;
            const chain: object[] = [];
            // A name a closure captures is looked up before its body is checked.
            if (error instanceof PoisonedUse || error.code === 'unbound-name') chain.push(found);
            for (let at: object | undefined = found; at; at = parents.get(at))
                if (member.visited.has(at) && at !== chain[0]) chain.push(at);
            const first = chain[0] as Linear | undefined;
            if (first?.type === 'fn' && member.visited.has(first.body)) chain.unshift(first.body);
            return chain.flatMap((node) =>
                node !== member.ast && nodeId(node) ? [nodeId(node)!] : [],
            );
        }
        return [];
    }
    private linearInner(n: Linear, env: Env, expected?: Hint): Ty {
        switch (n.type) {
            case 'id':
            case 'op': {
                const b = this.lookup(env, n.text, n.loc);
                this.use(n, b, 'value');
                this.ownership.callsOnce.set(
                    n,
                    b.scheme?.callsOnce ?? (!b.path.length ? b.root.callsOnce : undefined),
                );
                if (!b.scheme)
                    // What is called is a function, which moves.
                    return n === this.callee
                        ? this.ownership.consume(b, n.loc)
                        : this.readValue(n, b);
                const instance = this.instantiate(n.text, b.scheme, n);
                return n === this.callee || this.memberAt(n) ? instance : this.widen(instance);
            }
            case 'number':
                return this.literals.numberLiteral(n);
            case 'bool':
                return con('Bool');
            case 'char':
                return con('Char');
            case 'string':
                n.interp.forEach(({ value }) =>
                    this.solver.require('Display', this.linear(value, env), value.loc),
                );
                return con('String');
            case 'tuple':
                return n.items.length === 1
                    ? this.linear(n.items[0], env, expected)
                    : tuple(
                          ...this.operands(n.items, env, (i) => itemHint(this.solver, expected, i)),
                      );
            case 'record': {
                // Fields evaluate in source order; the type is order-independent.
                this.annotations.uniqueFields(n.fields, n.loc);
                const wrapper = this.nominal.recordType(n, expected),
                    key = wrapper && constructorKey(wrapper, wrapper);
                if (key) this.nominal.resolved.set(n, key);
                const backing = key
                    ? payloadMatcher(
                          this.solver,
                          this.nominal.constructors.get(key)!.scheme,
                          expected,
                      ).at(0, [])
                    : expected;
                const values = this.operands(
                    n.fields.map((f) => f.value),
                    env,
                    (i) => fieldHint(this.solver, backing, n.fields[i]!.name),
                );
                const written = new Set(n.fields.map((f) => f.name));
                // A nominal record fills the fields it omits from the type's own defaults,
                // whether it is written bare here or inside an explicit `Name.{...}` wrapper.
                const nominalName = wrapper ?? this.nominal.recordNominal.get(n);
                const definition = nominalName
                    ? this.nominal.typeDefinitions.get(nominalName)
                    : undefined;
                const nominal = definition?.kind === 'nominal' ? definition : undefined;
                const filled = nominal?.defaults
                    ? Object.entries(nominal.defaults).filter(([name]) => !written.has(name))
                    : [];
                const fields = n.fields.map((f, i) => ({ name: f.name, type: values[i]! }));
                if (filled.length) {
                    const declared = this.solver.prune(nominal!.backing);
                    if (declared.tag !== 'record')
                        throw new Error('A nominal record has no record');
                    const made: { name: string; type: Ty; value: LiteralValue }[] = [];
                    for (const [name, value] of filled) {
                        const field = declared.fields.find((f) => f.name === name);
                        if (!field) throw new Error(`A default names no field ${name}`);
                        fields.push({ name, type: field.type });
                        made.push({ name, type: field.type, value });
                    }
                    this.builder.recordDefaults.push({ node: this.builder.node(n), fields: made });
                }
                const made = record(fields);
                if (!wrapper) return made;
                const result = this.solver.fresh();
                this.nominal.constructorType(wrapper, [made], result, n.loc, n);
                return result;
            }
            case 'update':
                return update(this, n, env);
            case 'need': {
                const type = this.solver.requireEntry(this.ambient, n.name, n.loc);
                if (n.ownedArgs) this.solver.selfContained(type, n.loc, true);
                this.copyableDependency(type, n.loc);
                return type;
            }
            case 'inject': {
                const entry = this.bindNeeds(this.linear(n.value, env), n.value.loc);
                this.solver.selfContained(entry, n.value.loc);
                this.copyableDependency(entry, n.value.loc);
                const outer = this.ambient;
                // In front of any outer entry of the same name, which it hides.
                this.ambient = needs([{ name: n.name, type: entry }], outer);
                const supplied = this.injected,
                    effectful = this.effects.injectedEffects;
                this.injected = new Map(supplied).set(n.name, this.passedValues(n.value, entry));
                this.effects.injectedEffects = new Map(effectful).set(
                    n.name,
                    this.effectValues(n.value, entry),
                );
                try {
                    return this.linear(n.body, env, expected);
                } finally {
                    this.ambient = outer;
                    this.injected = supplied;
                    this.effects.injectedEffects = effectful;
                }
            }
            case 'constructor': {
                if ((n as { wrapper?: true }).wrapper) {
                    const key = this.nominal.constructorFor(n, n.name, expected);
                    const name = key ? typeOf(key) : undefined;
                    // The record inside `Name.{...}` fills that type's defaults, not the node.
                    if (name && n.args.length === 1 && n.args[0]!.type === 'record')
                        this.nominal.recordNominal.set(n.args[0]!, name);
                }
                const args = this.operands(
                    n.args,
                    env,
                    this.nominal.payloadHints(n, n.name, expected),
                );
                this.nominal.refuseSpreadDefaults(n);
                const result = this.solver.fresh();
                this.nominal.constructorType(
                    n.name,
                    this.nominal.fitPayload(n, n.name, args, expected),
                    result,
                    n.loc,
                    n,
                );
                return result;
            }
            case 'vector': {
                const element = this.solver.fresh();
                const wanted = argumentHint(this.solver, expected, 'Vector', 0);
                n.items.forEach((v, i) =>
                    this.expect(
                        element,
                        this.linear(v, env, either(this.solver, wanted, element)),
                        v.loc,
                        () => ({
                            subject: 'this element of the vector',
                            expected: 0,
                            related: i
                                ? this.explain.typedBy(
                                      n.items[0]!,
                                      (type) => `the first one is \`${type}\``,
                                  )
                                : [],
                        }),
                    ),
                );
                return con('Vector', element);
            }
            case 'field': {
                const b = this.fieldPlace(n, env);
                this.use(n, b, 'value');
                return this.readValue(n, b);
            }
            case 'index': {
                const constant = constantUnder(n);
                if (constant !== undefined) {
                    const error = new TypeDiagnostic(
                        'index-value',
                        n.loc,
                        `An element cannot be read straight from the constant \`${constant}\``,
                    );
                    error.help.push(
                        `copy it with \`let mut v = dup(${constant})\` first, then read it through a lens, as in \`!v[i]\``,
                    );
                    throw error;
                }
                return this.error(
                    'index-value',
                    n.loc,
                    'Vector elements are accessed through a lens, e.g. dup(~v[i]) or v[i] := x',
                );
            }
            case 'apply':
                return n.taken ? this.taken(n, env) : call(this, n, env, false).read;
            case 'assign':
                return this.assign(n, env);
            case 'let':
                return letBody(this, n, env, false, expected) as Ty;
            case 'fn':
                return lambda(this, n, env, expected);
            case 'case':
                return caseBody(this, n, env, expected);
            case 'for':
                return forBody(this, n, env);
            case 'throw':
                return throwValue(this, n, env);
            case 'try':
                return tryBody(this, n, env, expected);
        }
    }
    /** The name or field `n`, read for its value from `b`. */
    private readValue(n: Linear & { loc: number }, b: Binding): Ty {
        const copied = () => this.builder.copies.add(this.builder.node(n));
        const owned = n.type === 'id' ? n.dupOfOwned : undefined;
        return this.ownership.read(
            b,
            n.loc,
            copied,
            owned === undefined
                ? undefined
                : () =>
                      this.error(
                          'dup-of-owned',
                          n.loc,
                          `${owned} is \`mut\`, so \`dup(${owned})\` would move it; write \`dup(~${owned})\` to copy it`,
                      ),
        );
    }
    /** `place := value`, or `place = value`, whose errors say which assignment they are about. */
    private assign(n: Linear & { type: 'assign' }, env: Env): Ty {
        const context = n.drops ?? '';
        const inContext = <T>(work: () => T): T => {
            try {
                return work();
            } catch (e) {
                if (e instanceof TypeDiagnostic && !e.message.startsWith(context))
                    e.message = context + e.message;
                throw e;
            }
        };
        const view = inContext(() => {
            const view = this.lens(n.lens, env);
            if (view.readOnly)
                this.ownership.refuseWrite(view.readOnly, n.loc, 'write', lensName(n.lens));
            this.requireReplaceable(view, n.loc, 'assign to it');
            return view;
        });
        const states = view.targets.map((b) => this.ownership.revision(b));
        // What is wrong within the value stands as it is.
        const value = this.linear(
            n.value,
            env,
            this.declaredPart(view.targets, n.lens) ?? view.read,
        );
        return inContext(() => {
            this.requireOwned(
                n.value,
                n.value.loc,
                context +
                    'A plain (shared) value cannot be assigned into `mut` storage; `dup(x)` it first',
                value,
            );
            if (
                n.lens.type !== 'id' &&
                n.lens.type !== 'field' &&
                n.lens.type !== 'tuple' &&
                view.targets.some((b, i) => this.ownership.revision(b) !== states[i])
            )
                this.error(
                    'alias-conflict',
                    n.loc,
                    'Assignment RHS changes the owner of an active computed lens',
                );
            const previous = view.read;
            if (!n.drops && this.solver.copies(previous)) this.swapsNumber = true;
            if (!n.drops && !(this.discarded ??= discardedValues(this.ast)).has(n)) {
                const copies = view.targets.flatMap((b) =>
                    this.ownership.pendingWithin(b).map((e) => e.copy),
                );
                if (copies.length) this.oldValues.push({ copies, node: n });
            }
            const target = n.lens.type === 'id' ? this.lookup(env, n.lens.text, n.loc) : undefined;
            if (target && !target.path.length)
                this.ownership.callsOnce.set(n, target.root.callsOnce);
            this.matching(
                () => ({ subject: 'the value assigned here', expected: 0, at: n.value }),
                () => {
                    // An element keeps its type, which this says before its view ends.
                    if (ofElement(n.lens)) this.solver.unify(previous, value, n.loc);
                    view.put(value);
                },
            );
            if (target && !target.path.length)
                target.root.callsOnce = this.ownership.callsOnce.get(n.value);
            if (this.ownership.hasOpened(previous)) {
                if (n.lens.type !== 'id' && n.lens.type !== 'field')
                    this.error(
                        'partial-assign',
                        n.loc,
                        'Part of what this assigns over was moved out; assign to it by its own name',
                    );
                this.dropped(
                    previous,
                    n.loc,
                    context +
                        'This assignment drops what is left of the old value, so it cannot be linear',
                );
                this.builder.discards.push(this.builder.node(n));
                return tuple();
            }
            if (n.drops)
                this.dropped(
                    previous,
                    n.loc,
                    context +
                        '`=` drops the old value, so it cannot be linear; use `:=` and consume what it returns',
                );
            return previous;
        });
    }
    /**
     * In a group of several, the way to leave a row to be included once every body is
     * checked. A definition alone settles each of its own sinks as it ends.
     */
    later(): Later | undefined {
        const group = this.group;
        if (!group.mutual) return undefined;
        // What is in scope as a parameter here, before any result is added.
        const parameters = [...this.external];
        return {
            unfinished: (row) => this.isUnfinished(row.id, parameters),
            include: (into, from, loc, outside, origin, inherited) => {
                group.throwEdges.push({ into, from, loc, origin, inherited });
                group.openRows.push(into.row);
                if (outside) group.outsideRows.push(from);
            },
        };
    }
    /** Whether the row variable `id` is one that another body may still add to. */
    private isUnfinished(id: number, parameters: readonly Ty[]): boolean {
        const rows = [...this.group.members.map((m) => m.selfThrows), ...this.group.openRows];
        if (rows.some((row) => this.effects.throws.tail(row)?.id === id)) return true;
        // A function that a member not yet checked returns throws what its body will.
        const results: Ty[] = [],
            given = [...parameters];
        for (const member of this.group.members) {
            const type = member.monotype && this.solver.prune(member.monotype);
            if (type?.tag !== 'fn') continue;
            const parts = (f: FlowTy) => (f.tag === 'plain' ? [f.value] : [f.read, f.write]);
            given.push(...type.args.flatMap(parts));
            if (!member.type) results.push(...parts(type.result));
        }
        const free = (types: Ty[]) => types.some((t) => this.solver.free(t).has(id));
        return free(results) && !free(given);
    }
    private copyableDependency(type: Ty, loc: number): void {
        this.solver.require('Copyable', type, loc, [
            'linear-dependency',
            'A dependency is read any number of times, so it cannot be linear',
        ]);
    }
    /**
     * `inject` supplies what an injected function needs, there and then: the function stored
     * needs nothing. What is not known to be needed by now never will be.
     */
    bindNeeds(value: Ty, loc: number): Ty {
        const type = this.solver.prune(value);
        if (type.tag !== 'fn' || !type.needs) return value;
        let row = this.solver.prune(type.needs);
        if (row.tag === 'meta') this.solver.unify(row, NO_NEEDS, loc);
        else if (row.tag === 'needs' && row.rest) this.solver.unify(row.rest, NO_NEEDS, loc);
        row = this.solver.prune(type.needs);
        if (row.tag === 'needs' && row.entries.length) {
            if (type.args.some((a) => a.tag === 'flow'))
                this.error(
                    'unsupported-dependency',
                    loc,
                    'A function with dependencies cannot be injected if it takes a lens',
                );
            this.requireEntries(row.entries, loc);
        }
        return rebuildFn(type, { needs: undefined });
    }
    /** The surrounding code must hold the first entry of each name, at these types. */
    private requireEntries(entries: Need[], loc: number): void {
        const seen = new Set<string>();
        for (const e of entries) {
            if (seen.has(e.name)) continue;
            seen.add(e.name);
            const held = this.solver.requireEntry(this.ambient, e.name, loc, e.from ?? loc);
            const from = e.from;
            this.expect(held, e.type, loc, () => ({
                subject: `the dependency \`${e.name}\``,
                expected: 1,
                sentence: (needed, given) =>
                    `this needs the dependency \`${e.name}\` to be \`${needed}\`, but here it is \`${given}\``,
                related:
                    from !== undefined && from !== loc && from >= 0
                        ? [
                              {
                                  at: { loc: from },
                                  label: `\`${e.name}\` is needed because of this`,
                              },
                          ]
                        : [],
            }));
        }
    }
    /**
     * What a call's callee needs. A callee whose needs are a closed list takes just those from
     * the caller; otherwise the two rows are one, and the caller's record is passed on.
     */
    calleeNeeds(callee: Ty, member: Inferencer | undefined, loc: number): Ty | undefined {
        if (this.solver.isDependency(callee)) return undefined;
        // A recursive call is held to the list its target declares.
        if (member?.limit) {
            const row = this.solver.prune(member.limit.body);
            if (row.tag === 'needs') this.requireEntries(row.entries, loc);
            return member.limit.type;
        }
        const known = this.solver.prune(callee);
        if (known.tag !== 'fn') return this.ambient;
        if (!known.needs) return undefined;
        const row = this.solver.prune(known.needs);
        if (row.tag === 'needs' && !row.rest) {
            this.requireEntries(row.entries, loc);
            return row;
        }
        const ambient = this.solver.prune(this.ambient);
        // Report an entry a closed list lacks by name.
        if (ambient.tag === 'needs' && !ambient.rest && row.tag === 'needs')
            this.requireEntries(row.entries, loc);
        this.matching(
            ({ path, leaf }) => {
                const [step] = path;
                if (step?.kind !== 'dependency') return undefined;
                return {
                    subject: `the dependency \`${step.name}\``,
                    expected: 0,
                    sentence: (needed, given) =>
                        `this needs the dependency \`${step.name}\` to be \`${needed}\`, but here it is \`${given}\``,
                    within: { whole: leaf, steps: path.length },
                };
            },
            () => this.solver.unify(row, this.ambient, loc),
        );
        return this.ambient;
    }
    /**
     * A function whose own needs nothing else mentions needs nothing. It can still go where a
     * function with needs is expected: see `widen`.
     */
    private closeOwnNeeds(type: Ty, given: ReadonlySet<number>): void {
        const t = this.solver.prune(type);
        const row = t.tag === 'fn' && t.needs && this.solver.prune(t.needs);
        if (!row || row.tag !== 'meta' || this.solver.frozen.has(row.id) || given.has(row.id))
            return;
        let uses = 0;
        mapType(this.solver.resolve(t), (v) => {
            if (v.tag === 'meta' && v.id === row.id) uses++;
            return undefined;
        });
        if (uses === 1) this.solver.unify(row, NO_NEEDS, NOWHERE);
    }
    /**
     * A function value may be used where a function of other ownership is expected: one that
     * only reads a parameter takes ownership of it just as well, and an owned result can be
     * shared. The same goes for lenses that are only read: see `openLens`. So each position
     * that may change gets a mode that is open until the item is checked, and is what it was
     * unless the use says otherwise. Only a type already known here converts.
     */
    private convert(type: Ty, loc: number): Ty {
        const t = this.solver.prune(type);
        return t.tag === 'fn' ? this.openOwnership(t, false, loc) : type;
    }
    /** `supplied` inside a parameter, where the slot provides the function: all reverses. */
    private openOwnership(t: Ty & { tag: 'fn' }, supplied: boolean, loc: number): Ty {
        let changed = false;
        const position = (p: FlowTy, parameter: boolean): FlowTy => {
            if (p.tag !== 'plain') {
                const lens = openLens(this.solver, p, parameter !== supplied, loc);
                if (!lens) return p;
                changed = true;
                this.lensConversions.push(lens.settle);
                return lens.opened;
            }
            const held = this.solver.prune(p.value);
            const value =
                held.tag === 'fn'
                    ? this.openOwnership(held, parameter ? !supplied : supplied, loc)
                    : held;
            if (value !== held) changed = true;
            const from = parameter !== supplied ? 'shared' : 'owned';
            this.solver.settleOpenMode(p.mode);
            if (this.solver.modeOf(p.mode) !== from) return plain(value, p.mode);
            changed = true;
            const mode = this.solver.openMode(from === 'shared' ? SHARED : OWNED);
            this.conversions.push({ mode, from, parameter, value, loc });
            return plain(value, mode);
        };
        const args = t.args.map((a) => position(a, true)),
            result = position(t.result, false);
        return changed ? this.solver.alike(rebuildFn(t, { args, result }), t) : t;
    }
    /** What a conversion that happened requires of the values it passes. */
    private settleConversions(): void {
        // What a lens position turned out to be decides its permission, so it comes first.
        for (const settle of this.lensConversions) settle();
        this.lensConversions = [];
        this.solver.settleOpenModes();
        for (const { mode, from, parameter, value, loc } of this.conversions) {
            if (this.solver.modeOf(mode) === from) continue;
            if (!parameter) this.annotations.sharedResult(value, loc);
            else {
                // Whoever receives it may only read it, so may neither consume it nor object
                // to its being kept.
                const refusal: [string, string] = [
                    'linear-plain',
                    'A function that only reads this parameter cannot be given ownership of a linear value',
                ];
                this.solver.require('Copyable', value, loc, refusal);
                this.solver.require('Droppable', value, loc, refusal);
            }
        }
        this.conversions = [];
    }
    /**
     * A definition or import that needs nothing, used as a value, may stand for a function with
     * any needs: it ignores them. Lowering adds the adapter where one turns out to have some.
     */
    private widen(type: Ty): Ty {
        const t = this.solver.prune(type);
        if (t.tag !== 'fn' || !t.args.every((a) => a.tag === 'plain')) return type;
        const thrown = this.solver.prune(t.throws ?? NO_THROWS);
        const closed = !this.effects.throws.tail(thrown) && thrown.tag === 'record';
        if (t.needs && !closed) return type;
        let wider = thrown;
        if (closed) {
            const rest = this.effects.throws.freshRow(0);
            wider = this.solver.row(thrown.fields, rest, 0, 'union');
            this.effects.widenedThrows.push(rest);
        }
        return { ...t, needs: t.needs ?? this.solver.fresh(), throws: wider };
    }
    /**
     * A call of a parameter says nothing about who owns its arguments or its result, so a
     * signature may: whatever it states settles the modes the body left open, before they
     * default.
     */
    private statedModes(said: Ty, found: Ty): void {
        const a = this.solver.prune(said),
            b = this.solver.prune(found);
        const each = (left: Ty[], right: Ty[]) =>
            left.forEach((t, i) => right[i] && this.statedModes(t, right[i]!));
        if (a.tag === 'fn' && b.tag === 'fn') {
            if (b.open) this.solver.stateKind(b.open, a.capture);
            const position = (x: FlowTy, y: FlowTy | undefined) => {
                if (x.tag === 'flow' && y?.tag === 'flow') {
                    const mode = this.solver.lensMode(x.lensMode);
                    if (this.solver.lensMode(y.lensMode) !== 'unknown' || mode === 'own') return;
                    this.solver.unifyLensMode(y.lensMode, x.lensMode, NOWHERE);
                    // `settleConversions` says what follows if it is read-only.
                    if (mode === 'write')
                        this.solver.unifyReplaceable(y.replaceable, x.replaceable, NOWHERE);
                    return;
                }
                if (x.tag !== 'plain' || y?.tag !== 'plain') return;
                if (this.solver.modeOf(y.mode) === 'unknown')
                    this.solver.unifyMode(y.mode, x.mode, NOWHERE);
                this.statedModes(x.value, y.value);
            };
            // Parameters first: a result may be one of theirs.
            a.args.forEach((x, i) => position(x, b.args[i]));
            position(a.result, b.result);
        } else if (a.tag === 'tuple' && b.tag === 'tuple') each(a.items, b.items);
        else if (a.tag === 'con' && b.tag === 'con') each(a.args, b.args);
        else if (a.tag === 'union' && b.tag === 'union') this.statedModes(a.row, b.row);
        else if (a.tag === 'record' && b.tag === 'record')
            for (const f of a.fields) {
                const match = b.fields.find((g) => g.name === f.name);
                if (match) this.statedModes(f.type, match.type);
            }
    }
    /**
     * The definition as its signature may publish it. Parameters must agree exactly. An owned
     * result may be published as shared, which freezes it, but never the other way round.
     * `body` is the definition's own type, which the requirement of a frozen result is on.
     */
    private asDeclared(inferred: Ty, said: Ty, body: Ty, loc: number): Ty {
        const found = this.solver.prune(inferred),
            written = this.solver.prune(said),
            own = this.solver.prune(body);
        if (
            found.tag !== 'fn' ||
            written.tag !== 'fn' ||
            own.tag !== 'fn' ||
            found.result.tag !== 'plain' ||
            written.result.tag !== 'plain' ||
            own.result.tag !== 'plain'
        )
            return inferred;
        const is = this.solver.modeOf(found.result.mode),
            wanted = this.solver.modeOf(written.result.mode);
        if (wanted === 'owned' && is === 'shared')
            this.error(
                'shared-into-mut',
                loc,
                'The signature says the result is `mut`, but the definition returns a shared value; `dup` it',
            );
        if (wanted !== 'shared') return inferred;
        this.annotations.sharedResult(own.result.value, loc);
        return { ...found, result: plain(found.result.value, SHARED) };
    }
    /**
     * Values left behind by a scope, by a branch that kept what another consumed, or by a
     * function that never consumed its own parameter. Whether that is allowed is checked once
     * the item is done; an open kind has to hear of it before it is chosen.
     */
    private findAbandoned(): void {
        const left = (state: RawState) => !state.empty.some((path) => !path.length);
        for (const scope of this.builder.scopes) {
            const own = new Set(
                this.builder.bindings
                    .filter(
                        (b) =>
                            scope.bindings.includes(b.id) && b.kind === 'local' && !b.path.length,
                    )
                    .map((b) => b.place),
            );
            for (const state of scope.exit)
                if (own.has(state.place) && left(state)) this.solver.abandoned(state.type);
        }
        for (const branch of this.builder.branches)
            for (const after of branch.output)
                for (const arm of after.empty.length ? branch.arms : []) {
                    if (arm.diverges) continue;
                    const state = arm.output.find((s) => s.place === after.place);
                    for (const path of after.empty) {
                        if (!state || state.empty.some((p) => p.every((v, i) => path[i] === v)))
                            continue;
                        const part = this.ownership.partAt(state.type, path);
                        if (part) this.solver.abandoned(part);
                    }
                }
        for (const f of this.builder.functions) {
            const own = new Set(f.parameterPlaces.filter((_, i) => f.ownedParameters[i]).flat());
            for (const state of f.exit)
                if (own.has(state.place) && left(state)) this.solver.abandoned(state.type);
        }
    }
    /** The item itself must need nothing: nothing supplies it. */
    private requireNoNeeds(root: Ty, loc: number): void {
        let row = this.solver.prune(root);
        if (row.tag === 'needs' && row.entries.length) {
            const listed = [...new Set(row.entries.map((e) => e.name))];
            this.error(
                'missing-dependency',
                row.entries[0]!.from ?? loc,
                `Nothing provides ${listed.join(', ')}, needed here; \`inject\` ${
                    listed.length > 1 ? 'them' : 'it'
                } before this is reached`,
            );
        }
        if (row.tag === 'needs' && row.rest) row = this.solver.prune(row.rest);
        if (row.tag === 'meta') this.solver.unify(row, NO_NEEDS, loc);
    }
    private fieldTarget(loc: number, target?: Linear | Lens): never {
        const constant = target && constantUnder(target);
        if (constant !== undefined) {
            const error = new TypeDiagnostic(
                'field-target',
                loc,
                `A field cannot be read straight from the constant \`${constant}\` yet`,
            );
            error.help.push('bind it with `let` first, then take the field from that');
            throw error;
        }
        let part = target;
        while (part?.type === 'field') part = part.target;
        if (part?.type === 'index')
            this.error(
                'index-value',
                loc,
                'Vector elements are accessed through a lens, e.g. dup(~v[i].x) or v[i].x = e',
            );
        return this.error(
            'field-target',
            loc,
            'Fields can only be accessed on a variable or another field',
        );
    }
    /**
     * Resolve `r.a.b` (a variable followed by field names) to a binding at the field's
     * path. A value of unknown type becomes a record with at least that field.
     *
     * This only names the place. A borrow of one field leaves the others free, so the caller
     * checks access to the path it gets back, not to the variable the path starts from.
     */
    fieldPlace(n: (Linear | Lens) & { type: 'field' }, env: Env): Binding {
        const target = n.target;
        const base =
            target.type === 'field'
                ? this.fieldPlace(target, env)
                : target.type === 'id'
                  ? this.lookup(env, target.text, target.loc)
                  : this.fieldTarget(n.loc, target);
        if (base.scheme)
            this.error(
                'immutable-definition',
                n.loc,
                'Reusable definitions cannot be field-accessed',
            );
        // A read may have emptied it, and nothing that is there has a field.
        this.ownership.requireDecided(base, n.loc);
        const type = this.ownership.at(base.root.type, base.path, n.loc);
        const steps = this.fieldSteps(type, n.name, n.loc);
        const place: Binding = {
            ...base,
            id: undefined,
            path: [...base.path, ...steps],
        };
        this.ownership.declare(place, n.name, n, 'projection');
        return place;
    }
    /**
     * The steps from `type` to its field `name`. On a type known to be a nominal type over a
     * record, that is through what it wraps; an unknown is taken to be a structural record.
     */
    fieldSteps(type: Ty, name: string, loc: number): Step[] {
        this.nominal.requireRepresentation(type, loc);
        const t = this.solver.shape(type);
        if (!this.ownership.isWrappedRecord(t)) {
            this.requireField(t, name, loc);
            return [name];
        }
        const { whole, held } = this.ownership.unwrap(t, loc);
        const row = this.solver.prune(held);
        if (row.tag === 'record' && !row.fields.some((f) => f.name === name)) {
            const listed = row.fields.map((f) => f.name);
            this.error(
                'unknown-field',
                loc,
                `${
                    (whole as Ty & { tag: 'con' }).name
                } has no field ${name} (it has ${listed.join(', ')})${this.meant(name, listed)}`,
            );
        }
        this.requireField(held, name, loc);
        return [UNWRAP, name];
    }
    /** Refine `type`, a record or an unknown, until it shows a field `name`. */
    requireField(type: Ty, name: string, loc: number): void {
        const t = this.solver.shape(type);
        const add = (row: Ty) =>
            this.solver.unify(
                row,
                this.solver.row([{ name, type: this.solver.fresh() }], this.solver.fresh(), loc),
                loc,
            );
        if (t.tag === 'meta') return add(t);
        if (t.tag !== 'record')
            return this.error(
                'unknown-record',
                loc,
                `Cannot access field ${name} on ${printType(
                    this.solver.resolve(t),
                )}, which is not a record`,
            );
        if (t.fields.some((f) => f.name === name)) return;
        const rest = t.rest && this.solver.prune(t.rest);
        if (rest?.tag === 'meta') return add(rest);
        this.error(
            'unknown-field',
            loc,
            `Record has no field ${name} (it has ${
                t.fields.map((f) => f.name).join(', ') || 'none'
            })${this.meant(
                name,
                t.fields.map((f) => f.name),
            )}`,
        );
    }
    lens(n: Lens, env: Env): View {
        let v: View;
        try {
            v = this.lensInner(n, env);
        } catch (e) {
            throw endingAt(e, n);
        }
        // A lens occurrence has its own replacement metavariable for tooling.
        const write = this.solver.fresh();
        this.record(n, flow(v.read, write, v.replaceable));
        // A view of read-only places is read-only, however it is made.
        const readOnly = this.readOnlyView(n, v);
        return {
            get read() {
                return v.read;
            },
            replaceable: v.replaceable,
            lensMode: readOnly ? READ_LENS : v.lensMode,
            readOnly,
            holder: v.holder,
            parts: v.parts,
            get empty() {
                return v.empty;
            },
            targets: v.targets,
            holds: v.holds,
            provenance: v.provenance,
            put: (t) => {
                this.record(n, flow(v.read, write, v.replaceable));
                this.solver.unify(write, t, n.loc);
                v.put(t);
            },
        };
    }
    /**
     * Whether the lens `n`, viewed as `v`, is read-only: it stands on a place that is, or the
     * function that gave it says it is.
     */
    private readOnlyView(n: Lens, v: View): ReadOnly | null {
        if (v.readOnly !== undefined) return v.readOnly;
        return (
            this.ownership.readOnlyOf([...v.targets, ...(v.provenance ?? [])]) ??
            (v.lensMode && this.solver.lensMode(v.lensMode) === 'read'
                ? { name: lensName(n), source: 'either' as const, derived: true as const }
                : null)
        );
    }
    private lensInner(n: Lens, env: Env): View {
        switch (n.type) {
            case 'async':
                throw new Error('`desugarPlain` replaces every `async`');
            case 'field':
            case 'id': {
                const b = alias(this, n, env);
                this.ownership.accessible(b, n.loc);
                this.use(n, b, 'lens');
                const self = this;
                return {
                    get read() {
                        return self.ownership.get(b, n.loc);
                    },
                    get empty() {
                        return b.root.empty
                            .filter((p) => self.ownership.overlaps(p, b.path))
                            .map((p) => p.slice(b.path.length));
                    },
                    put: (t) => this.ownership.put(b, t, n.loc),
                    targets: [b],
                    replaceable: wholeFlag(b),
                    ...(this.ownership.isOwnedLens(b) ? { lensMode: OWN_LENS, holder: b } : {}),
                };
            }
            case 'tuple': {
                const views = this.lensParts(n.items, env);
                views.forEach((v, i) =>
                    this.requireReplaceable(v, n.items[i].loc, 'use it as a tuple item'),
                );
                const targets = views.flatMap((v) => v.targets);
                this.disjoint(targets, n.loc);
                return {
                    get read() {
                        return tuple(...views.map((v) => v.read));
                    },
                    get empty() {
                        return views.flatMap((v, i) => (v.empty ?? []).map((p) => [i, ...p]));
                    },
                    targets,
                    holds: views.flatMap(holdsOf),
                    provenance: views.flatMap((v) => v.provenance ?? v.targets),
                    readOnly: readOnlyPart(views),
                    parts: views.map((view, i) => ({ source: n.items[i]!, view })),
                    put: (t) =>
                        this.annotations
                            .components(t, views.length, n.loc)
                            .forEach((v, i) => views[i].end(v)),
                };
            }
            case 'apply':
                return call(this, n, env, true);
            case 'index':
                throw new Error('Vector index lenses are expanded before inference');
            case 'let':
                return letBody(this, n, env, true) as View;
            case 'case':
                return lensCase(this, n, env);
            case 'constructor': {
                this.nominal.constructorFor(n, n.name);
                const views = this.lensParts(n.args, env);
                // A recursive field holds more of the same spine, which is as fixed as this is.
                const spine = this.nominal.recursiveFields(this.nominal.constructorFor(n, n.name));
                views.forEach((v, i) => {
                    if (!spine[i])
                        this.requireReplaceable(v, n.args[i].loc, 'nest it in a constructor');
                });
                // The read side is the constructor applied to the fields' read types. The
                // write side applies it to their write types.
                const writeFields = views.map(() => this.solver.fresh());
                const key = this.nominal.constructorFor(n, n.name);
                const { read, write } = key
                    ? this.declaredLensType(n, key, views, writeFields)
                    : this.unionLensType(n, views, writeFields);
                const targets = views.flatMap((v) => v.targets);
                this.disjoint(targets, n.loc);
                return {
                    read,
                    get empty() {
                        return views.flatMap((v, i) => (v.empty ?? []).map((p) => [i, ...p]));
                    },
                    targets,
                    holds: views.flatMap(holdsOf),
                    provenance: views.flatMap((v) => v.provenance ?? v.targets),
                    readOnly: readOnlyPart(views),
                    // The cases of a structural union are not all known here, so it is
                    // treated as having more than one.
                    replaceable: this.constructorCount(key) === 1 ? REPLACEABLE : FIXED,
                    parts: views.map((view, i) => ({ source: n.args[i]!, view })),
                    put: (t) => {
                        this.solver.unify(t, write, n.loc);
                        views.forEach((v, i) => v.end(writeFields[i]!));
                    },
                };
            }
            case 'aslens':
                return this.aslens(n, env);
        }
    }
    private declaredLensType(
        n: Lens & { type: 'constructor' },
        key: string,
        views: View[],
        writeFields: Ty[],
    ): { read: Ty; write: Ty } {
        const read = this.solver.fresh(),
            write = this.solver.fresh();
        this.nominal.constructorType(
            n.name,
            views.map((v) => v.read),
            read,
            n.loc,
            n,
        );
        // Recorded as a second instantiation of the same node: the write instance, which is
        // independent of the read one.
        this.solver.unify(
            this.instantiate(key, this.nominal.constructors.get(key)!.scheme, n, true),
            fn(
                writeFields.map((a) => plain(a, this.solver.freshMode())),
                plain(write),
            ),
            n.loc,
        );
        return { read, write };
    }
    /** What is written may differ in what the case holds, but not in the other cases. */
    private unionLensType(
        n: Lens & { type: 'constructor' },
        views: View[],
        writeFields: Ty[],
    ): { read: Ty; write: Ty } {
        const rest = this.solver.fresh();
        const side = (args: Ty[]) => {
            const result = this.solver.fresh();
            this.nominal.constructorType(n.name, args, result, n.loc, n, rest);
            return result;
        };
        return { read: side(views.map((v) => v.read)), write: side(writeFields) };
    }
    /** Operations on the whole value of a lens (`:=`, aliasing, nesting) need it replaceable. */
    private requireReplaceable(view: View, loc: number, what: string): void {
        const { replaceable } = view;
        const fixed = replaceable && this.solver.replaceability({ replaceable }) === 'fixed';
        if (view.readOnly?.derived && fixed)
            this.error(
                'not-replaceable',
                loc,
                `Cannot ${what}: a function gives this read-only lens (\`~\`), which may be built from a constructor of borrowed fields; use it by itself`,
            );
        this.requireFlag(view.replaceable, loc, what);
    }
    requireFlag(flag: Ty | undefined, loc: number, what: string): void {
        try {
            this.solver.unify(flag ?? REPLACEABLE, REPLACEABLE, loc);
        } catch (e) {
            if (e instanceof TypeDiagnostic && e.code === 'type-mismatch')
                this.error(
                    'not-replaceable',
                    loc,
                    `Cannot ${what}: this lens is built from a constructor of borrowed fields and has no storage for the whole value; match on it instead`,
                );
            throw e;
        }
    }
    /** How many cases the type of the constructor `key` has (1 means no tag to change). */
    private constructorCount(key: string | undefined): number {
        return key ? this.nominal.casesOf(typeOf(key)).length : Infinity;
    }
    /**
     * No two targets may overlap; with `others`, no target may overlap one of those. Lenses of
     * a shared value may, since none of them writes it.
     */
    disjoint(targets: Binding[], loc: number, others?: Binding[]): void {
        targets.forEach((a, i) =>
            (others ?? targets.slice(i + 1)).forEach((b) => {
                if (
                    a.root === b.root &&
                    !a.root.shared &&
                    a.path
                        .slice(0, Math.min(a.path.length, b.path.length))
                        .every((p, i) => p === b.path[i])
                )
                    this.error('alias-conflict', loc, 'Overlapping lens targets');
            }),
        );
    }
    /** The cases named by the function types anywhere in `type`, or by the row `type`. */
    listedCases(type: Ty | undefined): string[] {
        if (!type) return [];
        return this.effects.listed(type).map((f) => f.name);
    }
    thrownWithin(type: Ty): string[] {
        const found = new Set<string>();
        mapType(this.solver.resolve(type), (t) => {
            if (t.tag === 'fn') for (const name of this.listedCases(t.throws)) found.add(name);
            return undefined;
        });
        return [...found];
    }
    neededNames(type: Ty): Set<string> {
        const found = new Set<string>();
        const t = this.solver.prune(type);
        const row = t.tag === 'fn' && t.needs && this.solver.prune(t.needs);
        if (row && row.tag === 'needs') for (const e of row.entries) found.add(e.name);
        return found;
    }
    /** The functions that the expression `n`, of type `type`, hands over. */
    passedValues(n: Linear, type: Ty | undefined): readonly PassedValue[] {
        if (n.type === 'fn') {
            const sightings = this.effects.closureSightings.get(n);
            return sightings ? [{ kind: 'inline', loc: n.loc, sightings }] : [];
        }
        const dependency = dependencyRoot(n);
        if (dependency) {
            const supplied = this.injected.get(dependency.name);
            if (supplied) return supplied;
        }
        const parts =
            n.type === 'tuple' || n.type === 'vector'
                ? n.items
                : n.type === 'record'
                  ? n.fields.map((f) => f.value)
                  : n.type === 'constructor'
                    ? n.args
                    : undefined;
        if (parts)
            return parts.flatMap((part) => this.passedValues(part, this.valueTypes.get(part)));
        const cases = type ? this.thrownWithin(type) : [];
        const name = n.type === 'id' || n.type === 'op' ? n.text : undefined;
        if (name !== undefined && (n.type === 'op' || this.ownership.bindings.get(n)?.scheme)) {
            const definition =
                this.group.byName.get(name)?.builder.context.id ??
                this.calleeDefinitions.get(n) ??
                this.options.definitions?.get(name);
            // A member of this group may not have said what it throws yet.
            if (definition !== undefined) return [{ kind: 'named', name, definition, cases }];
        }
        return cases.length ? [{ kind: 'other', ...(name ? { name } : {}), cases }] : [];
    }
    /** The effect variables of every arrow and lens within `type`. */
    effectsWithin(type: Ty): number[] {
        const found: number[] = [];
        mapEffects(this.solver.resolve(type), (id) => {
            found.push(id);
            return id;
        });
        return found;
    }
    /** As `passedValues`, for effects, which are not known until everything is solved. */
    effectValues(n: Linear, type: Ty | undefined): readonly FunctionValue[] {
        if (n.type === 'fn') {
            const performs = this.effects.closurePerforms.get(n);
            return performs === undefined ? [] : [{ kind: 'inline', loc: n.loc, performs }];
        }
        const dependency = dependencyRoot(n);
        if (dependency) {
            const supplied = this.effects.injectedEffects.get(dependency.name);
            if (supplied) return supplied;
        }
        const parts =
            n.type === 'tuple' || n.type === 'vector'
                ? n.items
                : n.type === 'record'
                  ? n.fields.map((f) => f.value)
                  : n.type === 'constructor'
                    ? n.args
                    : undefined;
        if (parts)
            return parts.flatMap((part) => this.effectValues(part, this.valueTypes.get(part)));
        const vars = type ? this.effectsWithin(type) : [];
        if (!vars.length) return [];
        const name = n.type === 'id' || n.type === 'op' ? n.text : undefined;
        if (name !== undefined && (n.type === 'op' || this.ownership.bindings.get(n)?.scheme)) {
            const definition =
                this.group.byName.get(name)?.builder.context.id ??
                this.calleeDefinitions.get(n) ??
                this.options.definitions?.get(name);
            if (definition !== undefined) return [{ kind: 'named', name, definition, vars }];
        }
        return [{ kind: 'other', ...(name ? { name } : {}), vars }];
    }
    /**
     * Check that a value of the global `actual` may be passed as a parameter whose type is the
     * function type of the global `requiredName`: the call `f(actual)` where `f :: (required) => ()`.
     * That is the one question a platform's requirement asks of an application's definition.
     * It is answered as the checker answers that call: the name is read as a value (see the
     * `id` case of `linearInner` and `linear`), the closure is fitted to its parameter (see
     * `argumentType`), the two function types are unified, and what the item leaves open is
     * settled as `finishGroup` does. Throws the `TypeDiagnostic` that call would have.
     */
    acceptsAsArgument(actual: string, requiredName: string): void {
        const node = { type: 'tuple', items: [], loc: 0 } as Linear;
        const global = (name: string) => this.group.imports.values.get(name)!.scheme;
        const value = this.solver.relaxEffects(
            this.convert(this.widen(this.solver.instantiate(global(actual))), 0),
            0,
        );
        // The parameter of a callee that takes it, so that the effects it limits are the
        // callee's to limit: a type that is only handed out leaves them to the use.
        const required = global(requiredName);
        const callee = this.solver.instantiate({
            ...required,
            body: fn([plain(required.body, this.solver.freshMode())], plain(tuple(), SHARED)),
        }) as Ty & { tag: 'fn' };
        const parameter = (callee.args[0] as FlowTy & { tag: 'plain' }).value;
        recheckArgument(this, callee, 0, value, undefined, node);
        const passed = argumentType(this, callee, 0, value, undefined, node);
        const used = fn(
            [plain(passed, this.solver.freshMode())],
            plain(this.solver.fresh(), this.solver.freshMode()),
        );
        this.matching(
            () => ({
                subject: 'the definition',
                expected: 0,
                within: { whole: [parameter, passed], steps: 1 },
            }),
            () => this.solver.unify(callee, used, 0),
        );
        this.deferred.forEach((check) => check());
        this.solver.checkEffects();
        this.settleConversions();
        this.solver.settleOpenKinds();
        this.solver.finishBounds(
            { quantified: [], body: tuple() },
            new Map(),
            this.group.capabilities,
            this.nominal.declaredLinear,
        );
        this.solver.clearBounds();
    }
    private aslens(n: Lens & { type: 'aslens' }, env: Env): View {
        const read = this.linear(n.value, env);
        const temporary = this.ownership.freshBinding(read);
        this.ownership.declare(temporary, '$temporary', n, 'local');
        const bound = new Set(names(n.pat));
        const dependencies = [...new Set(free(n.body))]
            .filter((name) => !bound.has(name))
            .flatMap((name) => {
                const b = this.lookup(env, name, n.loc);
                return b.scheme ? [] : [b];
            });
        // Its cleanup runs wherever the lens ends, and may write through what it names. A shared
        // value can be read there as it can anywhere, and nothing writes it.
        const readOnly = this.ownership.readOnlyOf(dependencies.filter((b) => !b.root.shared));
        if (readOnly)
            this.error(
                'readonly-lens-write',
                n.loc,
                `A computed lens (\`~{ ... }\`) cleans up through what it uses, so it cannot use \`${readOnly.name}\`, which is a read-only lens (\`~\`); declare it \`mut ~\` or copy it with \`dup(~${readOnly.name})\``,
            );
        const record: (typeof this.builder.temporaryLenses)[number] = {
            node: this.builder.node(n),
            initial: this.builder.node(n.value),
            temporary: temporary.id!,
            cleanup: this.builder.node(n.body),
            dependencies: [temporary.id!, ...dependencies.map((b) => b.id!)],
            staged: [],
            cleaned: [],
        };
        this.builder.temporaryLenses.push(record);
        const put = (type: Ty) => {
            this.ownership.put(temporary, type, n.loc);
            record.staged = [...this.ownership.states(env), this.ownership.state(temporary.root)];
            // Transfer the owned final contents into cleanup-local storage. These
            // bindings do not borrow an enclosing owner and need not be refilled.
            const final = this.ownership.consume(temporary, n.loc);
            const sub = env.child();
            this.pattern(n.pat, final, sub);
            this.nominal.closeMatch([n.pat], n.loc);
            // A cleanup runs when its lens ends, perhaps outside the block that created it.
            const surrounding = this.ambient;
            this.ambient = NO_NEEDS;
            const surroundingSink = this.sink,
                // It may wait, but is not itself cancelled.
                cleanupThrows: Sink = { ...this.effects.throws.sink(), aside: {} };
            this.sink = cleanupThrows;
            const scope = this.ownership.inScope();
            // Nothing leaves a cleanup by throwing.
            const handlers = this.effects.handlers.length;
            this.effects.newHandler(scope);
            try {
                this.linear(n.body, sub);
                this.effects.throws.settle(cleanupThrows, this.externalVariables(), this.later());
                this.effects.requireNoCleanupThrows(cleanupThrows, n.loc);
                if (cleanupThrows.aside!.cancelled)
                    this.builder.cancellations.push({
                        node: record.node,
                        presence: cleanupThrows.aside!.cancelled,
                    });
            } catch (e) {
                if (e instanceof TypeDiagnostic && e.code === 'missing-dependency')
                    this.error(
                        'dependency-in-cleanup',
                        e.loc,
                        'The cleanup of a lens cannot use a dependency yet; read it into a binding before the lens',
                    );
                throw e;
            } finally {
                this.effects.handlers.length = handlers;
                this.sink = surroundingSink;
                this.ambient = surrounding;
            }
            const locals = names(n.pat).map((name) => sub.get(name)!);
            this.builder.scopes.push({
                node: this.builder.node(n),
                bindings: locals.map((b) => b.id!),
                exit: locals.map((b) => this.ownership.state(b.root)),
            });
            this.ownership.forget(scope);
            record.cleaned = [...this.ownership.states(env), this.ownership.state(temporary.root)];
        };
        return {
            read,
            targets: [temporary, ...dependencies],
            provenance: [],
            // It is of its own temporary, whatever its cleanup reads.
            readOnly: null,
            put,
        };
    }
    /** An arm is the scope of what its pattern binds. */
    bindingScope(arm: { pat: ArmPat; body: Linear }, sub: Env): void {
        const bound = names(arm.pat).map((name) => sub.get(name)!);
        if (bound.length)
            this.builder.scopes.push({
                node: this.builder.node(arm.body),
                bindings: bound.map((b) => b.id!),
                exit: bound.map((b) => this.ownership.state(b.root)),
            });
    }
    /**
     * Check the paths of a branch one after another, each from the state it starts in, and
     * join what they leave. A path that throws leaves nothing behind.
     */
    joinArms(n: Linear, env: Env, roots: Root[], arms: BranchArm[]): void {
        const branchRecord: (typeof this.builder.branches)[number] = {
            node: this.builder.node(n),
            input: this.ownership.states(env),
            arms: [],
            output: [],
        };
        const initial = roots.map((r) => this.ownership.pathState(r));
        // Per outer place: whether some arm moved it, and whether some arm left it unrestorable.
        const moved = roots.map(() => false),
            unrestorable = roots.map(() => false);
        const before = this.diverged,
            beforeTrapped = this.trapped;
        let anyTrapped = false;
        const finished: PathState[][] = [],
            all: PathState[][] = [];
        for (const arm of arms) {
            this.ownership.restorePaths(roots, arm.start?.() ?? initial);
            this.diverged = false;
            this.trapped = false;
            // A `match` binds its pattern before what the arm itself does is recorded.
            const firstTransition = this.builder.transitions.length;
            const scope = this.ownership.inScope();
            const body = arm.run();
            const start = body ? this.builder.transitions.length : firstTransition;
            body?.();
            this.ownership.forget(scope);
            const diverges = this.diverged,
                trapped = this.trapped;
            anyTrapped ||= trapped;
            if (diverges) this.divergent.add(arm.node);
            else {
                finished.push(roots.map((r) => this.ownership.pathState(r)));
                roots.forEach((r, i) => {
                    if (r.moved) moved[i] = true;
                    else if (r.empty.length) unrestorable[i] = true;
                });
            }
            all.push(roots.map((r) => this.ownership.pathState(r)));
            branchRecord.arms.push({
                node: this.builder.node(arm.node),
                output: this.ownership.states(env),
                transitions: [start, this.builder.transitions.length],
                ...(diverges ? { diverges: true as const } : {}),
                ...(trapped ? { trapped: true as const } : {}),
            });
        }
        // Where every path throws, nothing follows, and any state will do.
        const joined = this.ownership.joinStates(finished.length ? finished : [all[0]!], n.loc);
        this.diverged = before || !finished.length;
        this.trapped = beforeTrapped || (!finished.length && anyTrapped);
        this.ownership.restorePaths(roots, joined);
        roots.forEach((r, i) => {
            // A path that keeps a lens another moved ends it, so it must be whole there.
            if (moved[i])
                for (const state of finished)
                    for (const { copy } of state[i]!.pending?.values() ?? [])
                        this.ownership.requireCopy(copy, () =>
                            this.error(
                                'unrestored-lens',
                                n.loc,
                                'An owned lens that one branch moves must hold a value in the others',
                            ),
                        );
            // Moved on one path is moved afterwards; the other paths end it at the branch edge.
            if (moved[i] && unrestorable[i])
                this.error(
                    'unrestored-lens',
                    n.loc,
                    'An owned lens that one branch moves must hold a value in the others',
                );
            r.moved = moved[i] || initial[i]!.moved;
            // The paths that kept a lens another moved end it at the branch edge.
            if (
                r.ownedLens &&
                moved[i] &&
                !initial[i]!.moved &&
                finished.some((states) => !states[i]!.moved)
            )
                this.effects.performsEnd(r.ownedLens.effects, n.loc);
        });
        branchRecord.output = this.ownership.states(env);
        this.builder.branches.push(branchRecord);
    }
}
