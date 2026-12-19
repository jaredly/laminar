import { isHostService } from '../host-services.ts';
import type { PlatformAuthority } from '../check-options.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { movedBuiltinNames } from './builtin-table.ts';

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
    ['spawn', { operation: 'Task.spawn', platform: 'demo-net' }],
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
import { coversPatterns, coveredConstructors } from '../pattern-coverage.ts';
import { sourceDomain, sourcePattern } from '../lowering/pattern-coverage.ts';
import { isScalarType, isWordType, maxInt, maxWord, minInt } from '../scalars.ts';
import { comparableUnions, type Capture } from './constraints.ts';
import {
    ElaborationBuilder,
    type Elaboration,
    type ElaborationContext,
    type BindingRecord,
    type RawState,
    type Step,
    OPENED,
    UNWRAP,
} from './elaborated.ts';
import { captureUses } from './captures.ts';
import { nonLiteral, type LiteralValue } from './literal-data.ts';
import { vectorImports } from './normalize-vectors.ts';
import { stronglyConnected, typeNames } from './dependencies.ts';
import { explainMismatch, type Reason, type Spot } from './mismatch.ts';
import { isLinear } from './linear.ts';
import {
    free,
    names,
    type Linear,
    type Lens,
    type Pat,
    type Term,
    type Type,
    type Decl,
    type EffectTerm,
    type Id,
    type Focus,
    type TypeDecl,
    type RecordItem,
    type NeedsItem,
} from './ast.ts';
import {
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
    fn as fnType,
    plain,
    flow,
    mono,
    mapEffects,
    mapFlow,
    printType,
    FIXED,
    OWNED,
    BORROWED_LENS,
    OWNED_LENS,
    REPLACEABLE,
    SHARED,
    CHANNEL,
    kindRank,
    reads,
    mapType,
    needs,
    NO_NEEDS,
    type Need,
    type Ty,
    type FlowTy,
    type Scheme,
    type RecordTy,
    NO_THROWS,
} from './types.ts';
import {
    Throws,
    type Later,
    type Passed,
    type PassedValue,
    type Sink,
    type ThrowOrigin,
    type ThrowSighting,
    type Variable,
} from '../throws.ts';
import { EffectTrace, type EffectSightings, type FunctionValue } from '../effect-sightings.ts';
import { freshEffect, type EffectEntry } from '../effects.ts';
import { similarName } from './similar-name.ts';
import { methodTargetFromScheme, requireMethodEligibility, type MethodTarget } from './methods.ts';
import { builtinTypeArity, isBuiltinTypeName } from './type-names.ts';
export { isBuiltinTypeName };
import {
    Matcher,
    argumentHint,
    caseHints,
    either,
    fieldHint,
    itemHint,
    known as knownHint,
    parameterHint,
    payloadMatcher,
    resultHint,
    valueOf,
    type Hint,
} from './hints.ts';
import { unwind, overlapping, type Handler, type Hazard, type Pending } from '../unwind.ts';

/** Whether a pattern takes every value of its type. */
const irrefutable = (p: Pat): boolean =>
    p.type === 'id' ||
    p.type === 'drop' ||
    (p.type === 'tuple' && p.items.every(irrefutable)) ||
    (p.type === 'record' && p.fields.every((f) => irrefutable(f.pat))) ||
    // A wrapper has one shape.
    (p.type === 'constructor' && !!p.wrapper && p.args.every(irrefutable));
/**
 * A structural key for solver types, for comparing two resolved types without unifying them.
 * Metas that are still unknown compare by identity, so attempting a comparison commits nothing.
 * Effects are not part of type identity, as in `typeKey`.
 */
const tyKey = (t: Ty): string => {
    switch (t.tag) {
        case 'meta':
            return `m${t.id}`;
        case 'rigid':
            return `r${t.id}`;
        case 'con':
            return `c${JSON.stringify([t.name, t.args.map(tyKey)])}`;
        case 'tuple':
            return `t${JSON.stringify(t.items.map(tyKey))}`;
        case 'record':
            return `o${JSON.stringify([
                t.fields.map((f) => [f.name, tyKey(f.type)]),
                t.rest ? tyKey(t.rest) : null,
            ])}`;
        case 'union':
            return `u${tyKey(t.row)}`;
        case 'needs':
            return `n${JSON.stringify([
                t.entries.map((e) => [e.name, tyKey(e.type)]),
                t.rest ? tyKey(t.rest) : null,
            ])}`;
        case 'fn':
            return `f${JSON.stringify([
                t.args.map(flowTyKey),
                flowTyKey(t.result),
                t.needs ? tyKey(t.needs) : null,
                t.throws ? tyKey(t.throws) : null,
            ])}`;
    }
};
const flowTyKey = (f: FlowTy): string =>
    f.tag === 'plain'
        ? `p:${tyKey(f.value)}:${tyKey(f.mode)}`
        : `l:${tyKey(f.read)}:${tyKey(f.write)}:${tyKey(f.replaceable)}:${tyKey(f.owned)}`;
/** Whether a written type lists needs anywhere. */
/** Every `!` term written in `type`. */
const effectTerms = (type: unknown, found = new Set<object>()): Set<object> => {
    if (!type || typeof type !== 'object') return found;
    const { effects } = type as { effects?: object[] };
    effects?.forEach((term) => found.add(term));
    // A lens type has a suffix and also parts that may hold more.
    for (const [key, part] of Object.entries(type)) if (key !== 'effects') effectTerms(part, found);
    return found;
};
const statesNeeds = (type: unknown): boolean =>
    !!type &&
    typeof type === 'object' &&
    ((type as { needs?: unknown }).needs !== undefined || Object.values(type).some(statesNeeds));
type Borrow = {
    path: Step[];
    parent?: Borrow;
    id: string;
    at?: Spot;
    /** The owner of a borrowed match: empty to the checker while it is open, though nothing moves. */
    focus?: boolean;
};
type OnceParameters = readonly number[] | undefined;
const commonOnceParameters = (a: OnceParameters, b: OnceParameters): OnceParameters =>
    a && b && a.filter((i) => b.includes(i));
type Root = {
    /** Evidence for the function value currently occupying this whole place. */
    callsOnce?: OnceParameters;
    /** Provenance retained while this computed focus owns deferred restoration. */
    owners?: Binding[];
    // Exclusive protection is independent of permission to retain owned backing.
    protectedOwners?: Binding[];
    place?: string;
    type: Ty;
    empty: Step[][];
    /**
     * The type each emptied path held when it was last moved out; a move leaves unit behind.
     * Only read for a path that is empty now.
     */
    vacated?: Map<string, Ty>;
    borrows: Set<Borrow>;
    revisions: Map<string, number>;
    /**
     * Set when this place is an owned lens. `permit` is the one its own binding holds: a
     * reborrow has a different one, so only the whole, original binding can move.
     */
    ownedLens?: { permit?: Borrow; effects: number };
    /** The owned lens left for another holder, which also ends it. */
    moved?: boolean;
    /** Where each emptied path was last moved from, and the lens as a whole. */
    vacatedAt?: Map<string, Spot>;
    movedAt?: Spot;
};
/** What a path may change about a place that outlives it. */
type PathState = {
    type: Ty;
    empty: Step[][];
    revisions: Map<string, number>;
    moved?: boolean;
    callsOnce?: OnceParameters;
};
/** One path through a branch. `run` may return the part whose effects are the path's own. */
type BranchArm = {
    node: Linear;
    start?: () => PathState[];
    run: () => void | (() => void);
};
type Binding = {
    id?: string;
    root: Root;
    path: Step[];
    scheme?: Scheme;
    permit?: Borrow;
    /** For a target of a lens-valued `case`: the loans its arms left open, which it may pass. */
    through?: ReadonlySet<Borrow>;
    /**
     * Set on a user-written alias of a non-replaceable lens (`let r = ~find(...)`): the whole
     * value has no storage, so it cannot be assigned, moved out or passed as a stored lens.
     * Absent means replaceable. Only the whole binding (empty path) is affected; aliases copy
     * it, except the owner alias that `normalizeBorrowed` generates for a match.
     */
    replaceable?: Ty;
};
type Env = Map<string, Binding>;
/** A spread's value: what it holds now, what it held before any moves, and the emptied fields. */
type SpreadValue = { current: Ty; original: Ty; holes: Set<string> };
type View = {
    /** Stage final focus contents now; the returned action completes restoration. */
    provenance?: Binding[];
    empty?: Step[][];
    read: Ty;
    put: (type: Ty) => void;
    targets: Binding[];
    /**
     * Whether the whole value can be replaced; absent means `REPLACEABLE`. Only a
     * constructor of lenses over a multi-constructor type is `FIXED`.
     */
    replaceable?: Ty;
    /** Whether this lens may move to another holder; absent means borrowed. */
    owned?: Ty;
    /** The binding that loses the lens if it moves; absent for a temporary. */
    holder?: Binding;
};
/** One lens argument of a call, from its setup until the call returns it or takes it. */
type LensArgument = {
    source: Lens;
    view: View;
    /** The targets' revisions just after setup. */
    revisions: number[];
    replacement: Ty;
    /** Unknown until the callee is: its signature says whether this call borrows or moves. */
    owned: Ty;
    /** The effect variable of ending it, here or wherever it moves. */
    effects: number;
    end: Pending<Root>;
};
export type InferOptions = Pick<PlatformAuthority, 'effectAliases' | 'selected'> & {
    /** Coordinator-certified task operations, independent of effect names. */
    spawnOperations?: ReadonlySet<string>;
    /** Linear types exist, so a closure may take an owned lens or become linear. */
    linearTypes?: boolean;
    /** Canonical defining-scope metadata used only while expanding a checked alias body. */
    aliasDefinitions?: TypeDefinitions;
    plainBinders?: ReadonlySet<number>;
    /** Where the types of earlier items were declared. */
    declarations?: ReadonlyMap<string, { loc: number; end?: number }>;
    /**
     * Every type and member the source declares, whether or not it has been checked, for
     * saying what an unbound name may have meant.
     */
    declaredNames?: DeclaredNames;
    /**
     * The member a dot call on nominal `owner` selects, from the checker's published
     * environment. Inference checks its own group first, so a recursive method is found here
     * only when it is visible already.
     */
    methodMember?: (owner: string, member: string, loc: number) => MethodTarget;
    /**
     * The stable identity of each visible name, for the call edges that throw provenance
     * records. Inference itself never needs it; only a caller inspecting `throwSightings` does.
     */
    definitions?: ReadonlyMap<string, string>;
    recovery?: ExpressionRecovery;
    /**
     * Defer mode: a top-level expression may throw beyond the entry's empty row. Its throws
     * stay in the IR and are marked uncaught there. A named definition still reports.
     */
    allowEntryThrows?: boolean;
};
/** What expression recovery needs; absent, a body checks exactly as in strict mode. */
export type ExpressionRecovery = {
    /** Nodes to replace by a trap, with the diagnostic each reports. */
    regions: ReadonlyMap<string, Diagnostic>;
    /** Names that could not be defined, with why. */
    poisoned: ReadonlyMap<string, Diagnostic>;
};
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
const nodeId = (node: object): string | undefined => (node as { nodeId?: string }).nodeId;
export type DeclaredNames = {
    types: ReadonlySet<string>;
    members: ReadonlySet<string>;
    /** The identity of each declared type that a module graph names by one, by its spelling. */
    spelled: ReadonlyMap<string, string>;
};
/** The full name of a member, such as `Point.add`. */
const memberName = (name: string) => {
    const declaration = decodeDeclarationIdentity(name);
    return declaration ? declaration.path.length > 1 : /^[A-Z][\w']*(\.[\w']+)+$/.test(name);
};
/** `a`, `a and b` or `a, b and c`. */
const listed = (items: string[], joint: string): string =>
    items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${joint} ${items.at(-1)}`;
export type TypeEnvironment = ReadonlyMap<string, Scheme>;
/** Declared type names. A \`:=\` type is a type of its own; an alias expands at each use. */
export type TypeDefinition =
    | NominalDefinition
    | AbstractNominalDefinition
    | {
          kind: 'alias';
          params: string[];
          body: Type;
          effectId?: string;
          effectLocation?: { sourceId: string; loc: number };
      };
// `NominalDefinition` and `AbstractNominalDefinition` live in `nominal.ts`; re-exported here
// so existing import sites keep working.
import type { AbstractNominalDefinition, NominalDefinition } from './nominal.ts';
export type { AbstractNominalDefinition, NominalDefinition } from './nominal.ts';

export type TypeDefinitions = ReadonlyMap<string, TypeDefinition>;
/**
 * A type whose declaration has not resolved yet. Only its name, arity and flags are known,
 * so that nothing can take it for a type with a backing or with cases.
 */
type TypeHeader = {
    kind: 'header';
    params: string[];
    linear?: boolean;
    opaque?: boolean;
    resource?: boolean;
    deriveEq?: { loc: number };
    deriveSchema?: { loc: number; wire?: true };
};
/** A constructor is identified by its type and its tag: `Color/Red`. */
/** The tags that mean a case of a builtin type where nothing says what they are. */
const preludeDefaults: Record<string, string> = Object.assign(Object.create(null), {
    Some: 'Option',
    None: 'Option',
});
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

/** A function whose kind cannot be shared or copied, so every position of it is owned. */
const isKinded = (t: Ty): boolean => t.tag === 'fn' && !!t.capture;
/** Whether a written type has a function type anywhere in it. */
const writesFunction = (type: unknown): boolean =>
    !!type &&
    typeof type === 'object' &&
    ((type as { type?: unknown }).type === 'fn' || Object.values(type).some(writesFunction));
/** The expressions that yield a function themselves, rather than passing one along. */
/** The constant whose value `n` is, or is a part of, if it is of one. */
const constantUnder = (n: Linear | Lens): string | undefined => {
    if (n.type === 'field' || n.type === 'index') return constantUnder(n.target);
    return n.type === 'apply' && 'constant' in n ? n.constant : undefined;
};
/** What a body gives, which is what its last expression does. */
const resultOf = (body: Term): Spot => {
    if (body.type === 'lens') return body.lens;
    let result: Linear = body;
    while (result.type === 'let' || result.type === 'inject') result = result.body;
    return result;
};

/** A call with the wrong number of arguments, said in terms of the call. */
const miscounted = (
    error: unknown,
    n: (Linear | Lens) & { type: 'apply' },
    callee: Ty,
    args: readonly Term[] = n.args,
    calleeNode: Linear = n.fn,
) => {
    if (
        !(error instanceof TypeDiagnostic) ||
        error.code !== 'arity-mismatch' ||
        error.reasoned ||
        callee.tag !== 'fn' ||
        callee.args.length === args.length
    )
        return error;
    const name = calleeNode.type === 'id' ? `\`${calleeNode.text}\`` : 'this function';
    const count = callee.args.length;
    error.message = `${name} takes ${count} argument${
        count === 1 ? '' : 's'
    }, but this call gives it ${args.length}`;
    error.reasoned = true;
    return error;
};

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
    /** Spawned calls of members, judged once every member's errors are known. */
    readonly silentTasks: (() => void)[] = [];
    /** Restricted closures given to a member, which has to be shown to call them once. */
    readonly restricted: {
        target: Inferencer;
        index: number;
        node: Linear;
        capture: Capture;
    }[] = [];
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
export class Inferencer {
    readonly solver: Solver;
    private types = new Map<object, FlowTy>();
    /** The ownership of each expression: shared if it is a plain read or holds one. */
    private modes = new Map<object, Ty>();
    private resultModes = new Map<object, Ty>();
    private bindings = new Map<object, Binding>();
    private builder: ElaborationBuilder;
    private current?: object;
    /** Variable reads that consume a closure exactly once: calls, and accepting arguments. */
    private consumingUses = new Set<string>();
    private rootFunction?: object;
    private rootDeclaration?: Decl;
    private callsOnce = new WeakMap<object, OnceParameters>();
    private valueTypes = new WeakMap<object, Ty>();
    /**
     * Checks that need every type known. A function can turn out to be one-use after a call
     * that passed it has been checked, when a channel carries it further on.
     */
    private deferred: (() => void)[] = [];
    /** The literals written without a point, whose types are checked once they are settled. */
    private integerLiterals: { digits: string; type: Ty; loc: number }[] = [];
    private globalParameters = new Map<string, { local: number; parameter: string }[]>();
    private typeDefinitions: ReadonlyMap<string, TypeDefinition | TypeHeader>;
    /** The finished definitions, for what reads whole types. */
    private declared: TypeDefinitions;
    private resolvingAlias = false;
    /** Every constructor of every nominal type, by its type and tag. */
    private constructors: Map<string, Scheme>;
    /**
     * The constructor each node that builds or matches a nominal type has turned out to use.
     * A node that is a case of a structural union is there too, with none.
     */
    private resolved = new WeakMap<object, string | undefined>();
    /**
     * The nominal record an explicit `Name.{...}` wrapper builds. Its inner record fills the
     * type's defaults itself; the wrapper constructor is recorded on the outer node only.
     */
    private recordNominal = new WeakMap<object, string>();
    /**
     * The type whose cases each bare pattern means, going by the other arms of its match:
     * the one a qualified arm names, or the prelude's for a `Some` or `None`.
     */
    private patternHints = new WeakMap<object, { type: string; tag?: string }>();
    constructor(
        private globals: TypeEnvironment = new Map(),
        constructors: TypeEnvironment = new Map(),
        context: ElaborationContext = { id: 'unit/expression' },
        /** As given; a header joins them only while the group it is in resolves. */
        typeDefinitions: TypeDefinitions = new Map(),
        private options: InferOptions = {},
        readonly group: Group = new Group(),
    ) {
        this.solver = group.solver;
        this.throws = new Throws(this.solver);
        this.silenced = group.silenced;
        this.typeDefinitions = typeDefinitions;
        this.declared = typeDefinitions;
        this.builder = new ElaborationBuilder(context);
        this.declarations = new Map(options.declarations);
        this.solver.plainEntries = !!options.linearTypes;
        this.solver.singleUseFunctions = !options.linearTypes;
        this.solver.declaredConstructors = [...new Set([...constructors.keys()].map(tagOf))];
        this.solver.nominalTypes = new Map(
            [...typeDefinitions].flatMap(([name, d]) =>
                d.kind === 'nominal' ? [[name, { cases: d.cases, wraps: !!d.wraps }] as const] : [],
            ),
        );
        // Re-home externally supplied variables so solver IDs never collide.
        const imports = (table: TypeEnvironment, constructor = false) =>
            new Map(
                [...table].map(([name, scheme]) => {
                    const source = new Solver();
                    const vars = [...source.free(scheme.body)];
                    if (vars.some((id) => !scheme.quantified.includes(id)))
                        throw new TypeDiagnostic(
                            'open-signature',
                            0,
                            `External signature ${name} contains unquantified variables`,
                        );
                    // A parameter may be no part of the type: see `retainArguments`.
                    const replacements = new Map(
                        [...new Set([...vars, ...scheme.quantified])].map((id) => [
                            id,
                            this.solver.fresh(),
                        ]),
                    );
                    const body = this.replace(scheme.body, replacements);
                    const quantified = scheme.quantified.map(
                        (id) => (replacements.get(id) as Ty & { tag: 'meta' }).id,
                    );
                    const definition = constructor
                        ? `constructor/${name}`
                        : (context.definitions?.get(name) ?? `native/${name}`);
                    this.globalParameters.set(
                        (constructor ? 'constructor:' : 'value:') + name,
                        quantified.map((local, i) => ({
                            local,
                            parameter: `${definition}/q${i}`,
                        })),
                    );
                    return [name, { ...scheme, body, quantified }];
                }),
            );
        this.globals = imports(globals);
        this.constructors = imports(constructors, true);
    }
    private replace(t: Ty, vars: Map<number, Ty>): Ty {
        switch (t.tag) {
            case 'meta':
                return vars.get(t.id) ?? t;
            case 'rigid':
                return t;
            case 'con':
                return { ...t, args: t.args.map((v) => this.replace(v, vars)) };
            case 'tuple':
                return tuple(...t.items.map((v) => this.replace(v, vars)));
            case 'record':
                return record(
                    t.fields.map((f) => ({
                        name: f.name,
                        type: this.replace(f.type, vars),
                    })),
                    t.rest && this.replace(t.rest, vars),
                );
            case 'union':
                return union(this.replace(t.row, vars));
            case 'fn':
                return fn(
                    t.args.map((v) => mapFlow(v, (t) => this.replace(t, vars))),
                    mapFlow(t.result, (t) => this.replace(t, vars)),
                    t.capture,
                    t.needs && this.replace(t.needs, vars),
                    t.throws && this.replace(t.throws, vars),
                    t.effects,
                );
            case 'needs':
                return needs(
                    t.entries.map((e) => ({ ...e, type: this.replace(e.type, vars) })),
                    t.rest && this.replace(t.rest, vars),
                );
        }
    }
    private error(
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
    private labelled(at: Spot | undefined, label: string) {
        return at && { at, label };
    }
    /** "Did you mean ...?", when `name` looks like one of `known` written wrong. */
    private meant(name: string, known: Iterable<string>): string {
        const found = similarName(name, known);
        return found ? `. Did you mean ${found}?` : '';
    }
    /** Where each type was declared, by `type X`. */
    readonly declarations: Map<string, Spot>;
    /** Where what `path` held was moved from `root`, if that is known. */
    private movedAt(root: Root, path: Step[]) {
        let at: Spot | undefined;
        for (const [moved, spot] of root.vacatedAt ?? [])
            if (this.overlaps(JSON.parse(moved), path)) at = spot;
        return this.labelled(at, 'it is moved here');
    }
    /** Do `work`, and if two types turn out to differ, say why they had to match. */
    private matching<T>(why: (mismatch: Mismatch) => Reason | undefined, work: () => T): T {
        try {
            return work();
        } catch (e) {
            throw explainMismatch(this.solver, e, why);
        }
    }
    /** Make two types the same, for the reason `why` gives if they cannot be. */
    private expect(a: Ty, b: Ty, loc: number, why: (mismatch: Mismatch) => Reason): void {
        this.matching(why, () => this.solver.unify(a, b, loc));
    }
    /** The type of an expression that has been checked, as one word or so. */
    private shownType(node: object): string | undefined {
        const type = this.valueTypes.get(node as Linear);
        return type && this.solver.printTogether([type])[0];
    }
    /**
     * A label on the source `label`, and where it is a name, one on what gave the name its
     * type, if that is somewhere else.
     */
    private typedBy(node: Linear, label: (type: string) => string): { at: Spot; label: string }[] {
        const type = this.shownType(node);
        if (type === undefined) return [];
        const found = [{ at: node as Spot, label: label(type) }];
        const origin =
            node.type === 'id' ? this.solver.originOf(this.valueTypes.get(node)!) : undefined;
        if (node.type === 'id' && origin && origin.loc !== node.loc && origin.loc >= 0)
            found.push({
                at: origin,
                label: `\`${node.text}\` is \`${type}\` because of this`,
            });
        return found;
    }
    /** Why the callee of `n` and what the call passes it had to match. */
    private callReason(
        n: (Linear | Lens) & { type: 'apply' },
        callee: Ty,
        used: Ty & { tag: 'fn' },
        { path }: Mismatch,
        /** The arguments as given, which a dot call's receiver has been prepended to. */
        args: readonly Term[] = n.args,
        calleeNode: Linear = n.fn,
    ): Reason {
        const name =
            calleeNode.type === 'id' || calleeNode.type === 'op' ? calleeNode.text : undefined;
        const step = path[0],
            known = this.solver.prune(callee);
        const constant = constantUnder(calleeNode);
        if (constant !== undefined && calleeNode.type === 'apply' && known.tag !== 'fn')
            return {
                subject: 'what is called here',
                expected: 1,
                sentence: (_, found) =>
                    `\`${constant}\` is a constant, whose value \`${found}\` is not a function, so it cannot be called; leave out the parentheses`,
            };
        if (step?.kind !== 'parameter' || known.tag !== 'fn')
            return {
                subject: 'what is called here',
                expected: 1,
            };
        const index = step.index,
            argument = args[index]!;
        // What is written another way is called by what it is written as.
        const first = args[0];
        const negation =
            name === '*' &&
            first?.type === 'number' &&
            first.value === -1 &&
            first.loc === (n as Spot).loc;
        const written: Record<string, string[]> = {
            cons: ['this element of the list', 'the rest of the list'],
            '[]': ['what is indexed', 'the index'],
            '[:push:]': ['the vector', 'this element of the vector'],
        };
        // A declared name is spelled by its identity (`@<source>@name`), which is no operator.
        const operator =
            !negation &&
            name !== undefined &&
            /^[^\w[]/.test(name) &&
            decodeDeclarationIdentity(name) === undefined &&
            args.length === 2;
        const subject = negation
            ? 'what `-` negates'
            : name !== undefined && written[name]?.[index]
              ? written[name][index]
              : operator
                ? `the ${index ? 'right' : 'left'} side of \`${name}\``
                : name === 'not' || name === 'Bool.not'
                  ? 'what `not` applies to'
                  : `argument ${index + 1} of ${name === undefined ? 'this call' : `\`${name}\``}`;
        const value = (t: FlowTy) => (t.tag === 'plain' ? t.value : t.read);
        const other = operator && index === 1 ? first : undefined;
        return {
            subject,
            expected: 0,
            at: argument.type === 'lens' ? argument.lens : argument,
            within: {
                whole: [value(known.args[index]!), value(used.args[index]!)],
                steps: 1,
            },
            related:
                other && other.type !== 'lens'
                    ? this.typedBy(other, (type) => `the left side is \`${type}\``)
                    : [],
        };
    }
    /** What a match was written as, which `if`, `&&` and `||` also are. */
    private branchKind(n: Linear & { type: 'case' }): 'match' | 'if' | '&&' | '||' {
        const [yes, no] = n.cases;
        // The parts of what is written another way have the position of the whole.
        if (!yes || !no || yes.pat.type !== 'bool' || yes.pat.loc !== n.loc) return 'match';
        const value = (n.value as Spot).loc,
            made = (body: Linear) => body.type === 'bool' && body.loc === value;
        return made(no.body) ? '&&' : made(yes.body) ? '||' : 'if';
    }
    /** Why the arm at `at` had to give what the match as a whole does. */
    private armReason(n: Linear & { type: 'case' }, at: number): Reason {
        const kind = this.branchKind(n);
        if (kind === '&&' || kind === '||') {
            const written = n.cases[kind === '&&' ? 0 : 1]!.body;
            // Whichever arm disagrees, it is the side that was written that is wrong.
            return {
                subject: `the right side of \`${kind}\``,
                expected: n.cases[at]!.body === written ? 0 : 1,
                at: written,
            };
        }
        const first = n.cases[0]!.body as Linear;
        const arm = kind === 'if' ? 'branch' : 'arm';
        const body = n.cases[at]!.body as Linear;
        // A missing `else` has the position of the whole `if`.
        if (kind === 'if' && at === 1 && body.type === 'tuple' && body.loc === n.loc)
            return {
                subject: 'an `if` without `else`',
                expected: 1,
                sentence: (_, found) =>
                    `an \`if\` without \`else\` gives \`()\`, but its block gives \`${found}\``,
                at: first,
            };
        return {
            subject: `this ${arm} of the \`${kind}\``,
            expected: 0,
            related: at > 0 ? this.typedBy(first, (type) => `the first ${arm} is \`${type}\``) : [],
        };
    }
    /** Two branches that leave one binding at different types. */
    private explainBranchStates(error: unknown): void {
        explainMismatch(this.solver, error, () => ({
            subject: 'a binding',
            expected: 0,
            sentence: (one, other) => `one branch leaves it \`${one}\` and another \`${other}\``,
        }));
    }
    /** Why a value being matched had to be what the pattern `p` takes. */
    private patternReason(): Reason {
        return {
            subject: 'this pattern',
            expected: 0,
            sentence: (value, pattern) =>
                `this pattern matches \`${pattern}\`, but the value matched is \`${value}\``,
        };
    }
    private env(): Env {
        return new Map(
            [...this.globals].map(([name, scheme]) => {
                const b = { ...this.freshBinding(scheme.body), scheme };
                this.declare(
                    b,
                    name,
                    undefined,
                    'global',
                    this.builder.context.definitions?.get(name) ?? `native/${name}`,
                );
                return [name, b];
            }),
        );
    }
    private declare(
        b: Binding,
        name: string,
        node: object | undefined,
        kind: BindingRecord['kind'],
        definition?: string,
    ): void {
        // Naming a place does not use it: whoever uses it checks that it may.
        const initialType = this.at(b.root.type, b.path, NOWHERE);
        const loc = (node as { loc?: number } | undefined)?.loc;
        if (kind === 'local' && loc !== undefined && this.options.plainBinders?.has(loc))
            this.solver.require('Copyable', initialType, loc, [
                'linear-plain',
                `${name} holds a linear value, so it must be declared \`mut\``,
            ]);
        // A temporary lens's backing is its cleanup's, not a scope's.
        if (kind !== 'global' && name !== '$temporary' && !this.places.has(b.root))
            this.places.set(b.root, {
                name: name.startsWith('$') ? 'a matched value' : `\`${name}\``,
                kept:
                    this.sharedPattern ||
                    name.startsWith('$plain') ||
                    (loc !== undefined && !!this.options.plainBinders?.has(loc)),
            });
        b.id = this.builder.binding({
            name,
            declaration: node ? this.builder.node(node) : undefined,
            definition,
            place: b.root.place!,
            path: [...b.path],
            kind,
            borrow: b.permit?.id,
            initialType,
        });
    }
    private state(root: Root): RawState {
        return {
            place: root.place!,
            type: root.type,
            empty: root.empty.map((p) => [...p]),
            borrows: [...new Set([...root.borrows].map((b) => b.id))],
        };
    }
    private states(env: Env): RawState[] {
        return [...new Set([...env.values()].filter((b) => !b.scheme).map((b) => b.root))]
            .filter((r) => r.place)
            .map((r) => this.state(r));
    }
    private transition(
        kind: Elaboration['transitions'][number]['kind'],
        b: Binding,
        before: RawState,
    ): void {
        if (b.root.place && this.current)
            this.builder.transitions.push({
                node: this.builder.node(this.current),
                kind,
                path: [...b.path],
                before,
                after: this.state(b.root),
            });
    }
    /** Whether `t` is a `:=` type over a record, whole or partly moved out of. */
    private isWrappedRecord(t: Ty): t is Ty & { tag: 'con' } {
        return t.tag === 'con' && (t.name === OPENED || !!this.nominalRecord(t.name));
    }
    /** The record that `t` holds, and the type it is when nothing is moved out of it. */
    private unwrap(t: Ty, loc: number): { whole: Ty; held: Ty } {
        if (!this.isWrappedRecord(t))
            return this.error('alias-shape', loc, 'Aliased value no longer has its original shape');
        return t.name === OPENED
            ? { whole: this.solver.prune(t.args[0]!), held: t.args[1]! }
            : { whole: t, held: this.backingOf(t) };
    }
    /** What the \`:=\` type \`t\` wraps, with its arguments filled in. */
    private backingOf(t: Ty & { tag: 'con' }): Ty {
        const definition = this.nominalRecord(t.name)!;
        let backing = definition.backing;
        if (definition.effects) {
            const fresh = this.solver.effects.instantiate(
                definition.effects,
                new Set(),
                this.solver.at?.loc ?? NOWHERE,
                false,
            );
            backing = mapEffects(backing, (id) => fresh.get(id) ?? id);
        }
        return mapType(backing, (v) =>
            v.tag === 'meta' && definition.quantified.includes(v.id)
                ? t.args[definition.quantified.indexOf(v.id)]
                : undefined,
        );
    }
    /**
     * `type` with every wrapper that has nothing `empty` under it closed again. What it holds
     * must then be what its type says, so a field cannot change type for good.
     */
    private closeWrappers(type: Ty, empty: Step[][], loc: number, at: Step[] = []): Ty {
        const p = this.solver.prune(type);
        if (!this.hasOpened(p)) return type;
        if (p.tag === 'con' && p.name === OPENED) {
            const { whole, held } = this.unwrap(p, loc);
            const under = [...at, UNWRAP];
            const inner = this.closeWrappers(held, empty, loc, under);
            if (empty.some((path) => under.every((step, i) => path[i] === step)))
                return con(OPENED, whole, inner);
            this.solver.unify(this.backingOf(whole as Ty & { tag: 'con' }), inner, loc);
            return whole;
        }
        if (p.tag === 'tuple')
            return tuple(...p.items.map((v, i) => this.closeWrappers(v, empty, loc, [...at, i])));
        if (p.tag === 'record')
            return record(
                p.fields.map((f) => ({
                    name: f.name,
                    type: this.closeWrappers(f.type, empty, loc, [...at, f.name]),
                })),
                p.rest,
            );
        return type;
    }
    /** Whether some part of `t`, a value's own storage, is partly moved out of a wrapper. */
    private hasOpened(t: Ty): boolean {
        const p = this.solver.prune(t);
        if (p.tag === 'tuple') return p.items.some((v) => this.hasOpened(v));
        if (p.tag === 'record') return p.fields.some((f) => this.hasOpened(f.type));
        return p.tag === 'con' && p.name === OPENED;
    }
    /**
     * What a field of a wrapper must be filled with, which the place no longer says once the
     * field is moved out.
     */
    private declaredPart(targets: Binding[], lens: Lens): Ty | undefined {
        const [target] = targets;
        if (lens.type !== 'field' || !target?.path.includes(UNWRAP)) return undefined;
        const from = target.path.lastIndexOf(UNWRAP);
        const wrapper = this.partAt(target.root.type, target.path.slice(0, from));
        const found = wrapper && this.solver.prune(wrapper);
        if (!found || !this.isWrappedRecord(found)) return undefined;
        const whole = this.unwrap(found, NOWHERE).whole as Ty & { tag: 'con' };
        return this.partAt(this.backingOf(whole), target.path.slice(from + 1));
    }
    private replaceAt(type: Ty, path: Step[], value: Ty, loc: number): Ty {
        const [step, ...rest] = path;
        if (step === undefined) return value;
        const p = this.solver.prune(type);
        if (step === UNWRAP) {
            const { whole, held } = this.unwrap(p, loc);
            return con(OPENED, whole, this.replaceAt(held, rest, value, loc));
        }
        if (typeof step === 'string') {
            if (p.tag !== 'record' || !p.fields.some((f) => f.name === step))
                return this.error('alias-shape', loc, 'Aliased record shape changed');
            return record(
                p.fields.map((f) =>
                    f.name === step ? { ...f, type: this.replaceAt(f.type, rest, value, loc) } : f,
                ),
                p.rest,
            );
        }
        if (p.tag !== 'tuple' || step >= p.items.length)
            return this.error('alias-shape', loc, 'Aliased tuple shape changed');
        return tuple(
            ...p.items.map((v, i) => (i === step ? this.replaceAt(v, rest, value, loc) : v)),
        );
    }
    private use(node: object, b: Binding, mode: 'value' | 'lens'): void {
        this.bindings.set(node, b);
        this.builder.uses.push({
            node: this.builder.node(node),
            binding: b.id!,
            mode,
        });
    }
    private instantiate(name: string, scheme: Scheme, node: object, constructor = false): Ty {
        const result = this.solver.instantiateWithArguments(
            scheme,
            false,
            (node as { loc: number }).loc,
        );
        const target = constructor ? undefined : this.group.byName.get(name);
        const recursive = !!target;
        if (target) this.recursiveUses.push(target);
        for (const [label, from] of Object.entries(scheme.loopedErrors ?? {}))
            this.loopedErrors.set(label, from);
        // A use within the group is completed once every member's scheme is known.
        const parameters = recursive
            ? []
            : (this.globalParameters.get((constructor ? 'constructor:' : 'value:') + name) ?? []);
        this.builder.instantiations.push({
            node: this.builder.node(node),
            definition: constructor
                ? `constructor/${name}`
                : target
                  ? target.builder.context.id
                  : (this.builder.context.definitions?.get(name) ?? `native/${name}`),
            ...(target ? { recursive: true } : {}),
            type: result.type,
            arguments: parameters.map((p) => ({
                parameter: p.parameter,
                type: result.arguments.get(p.local)!,
            })),
        });
        return result.type;
    }
    private selfName?: string;
    /** How many uses of the definition itself have been checked. */
    /** The type the signature of the definition being checked states, if it has one. */
    private signature?: Ty & { tag: 'fn' };
    /**
     * Give a parameter the type something states for it before the body is checked, so that
     * what the body does with it is checked knowing that type. A disagreement is left for the
     * later comparison of the whole, which says more about it.
     */
    private seed(type: Ty, stated: Hint, written?: Type): void {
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
    /** Whether nothing in `type` is a function, whose kind and ownership only a use settles. */
    private isData(type: Ty): boolean {
        let data = true;
        mapType(this.solver.resolve(type), (t) => {
            if (t.tag === 'fn' || t.tag === 'needs') data = false;
            return undefined;
        });
        return data;
    }
    /** The uses of members of the group that have been checked, in order. */
    private recursiveUses: Inferencer[] = [];
    /** The member of the group that `node`, a name already looked up, refers to. */
    private memberAt(node: object): Inferencer | undefined {
        const name = (node as { text?: string }).text;
        return name !== undefined && this.bindings.get(node)?.scheme
            ? this.group.byName.get(name)
            : undefined;
    }
    /** For each use of a name passed to a parameter of a member, which one it is. */
    private forwards = new Map<string, { target: Inferencer; index: number }>();
    /** The parameters shown so far to be called exactly once, in a group of several. */
    private proven = new Set<number>();
    private rootAccepting?: () => number[];
    /** The types of the definition's own parameters, which a caller has a say in. */
    private parameterTypes: Ty[] = [];
    /** What the definition's own body throws, as against what only its row lists. */
    private ownErrors: ReadonlyMap<string, number> = new Map();
    /** What each body did that may perform an effect. */
    private readonly trace = new EffectTrace();
    /** The effect variables of the definition's own body and of its returned lens's end. */
    private ownPerforms?: { body: number; cleanup?: number };
    /** The effect variable of each closure's body, for the calls that are given it. */
    private closurePerforms = new WeakMap<object, number>();
    /** What `injected` holds, as far as effects are concerned. */
    private injectedEffects: ReadonlyMap<string, readonly FunctionValue[]> = new Map();
    /** Every place the definition's own body saw each case. */
    private ownSightings: ReadonlyMap<string, readonly ThrowSighting[]> = new Map();
    /** The stable identity of a member a dot call selected, keyed by the node it built. */
    private calleeDefinitions = new WeakMap<object, string>();
    /** What each closure's own body saw thrown, for the calls that are given it. */
    private closureSightings = new WeakMap<object, ReadonlyMap<string, readonly ThrowSighting[]>>();
    /** The functions each `inject` around the code being checked supplies, by name. */
    private injected: ReadonlyMap<string, readonly PassedValue[]> = new Map();
    /** The group's, so that a member's scheme says why, whichever body required it. */
    private readonly silenced: Set<string>;
    /** The `silenced` of what the item uses. */
    private inherited = new Set<string>();
    /** The `loopedErrors` of what the item uses. */
    private loopedErrors = new Map<string, string>();
    private readonly throws: Throws;
    /** The effect variable of the body being checked, which what it calls goes into. */
    private performs = freshEffect();
    /** The effect variables each scope of type names has, by what each is written as. */
    private effectVariables = new WeakMap<Map<string, Ty>, Map<string, number>>();
    /**
     * The `!` terms of the definition's own signature, and the variable each name among them
     * stands for. Every reading of the signature shares them, and the body may not decide
     * what they hold.
     */
    private signatureTerms = new Set<object>();
    private signatureEffects = new Map<string, number>();
    /** Whether the annotation being read is of what a function is given. */
    private parameterEffects = false;
    /** The lens types read that were written with a `!` suffix. */
    private statedLensEffects = new WeakSet<FlowTy>();
    /** Where what is thrown by the code being checked goes. */
    private sink!: Sink;
    /** What the item itself throws: what a call of itself does. */
    private selfThrows!: Ty;
    /**
     * Types that something outside the code being checked has a say in: parameters, and what
     * the definition itself throws. See `Throws.settle`.
     */
    private external: Ty[] = [];
    /** The throws rows opened by `widen`, which are empty unless something fills them. */
    private widenedThrows: Ty[] = [];
    /** The path being checked has thrown, so what follows on it never runs. */
    private diverged = false;
    /** The path being checked has met a recovery trap, so nothing on it need be left in order. */
    private trapped = false;
    private visited = new Set<object>();
    private tails = new Map<object, Ty>();
    /** The places in scope, with what a throw may not lose. */
    private places = new Map<Root, { name: string; kept?: boolean }>();
    /** Lenses whose ends are pending, oldest first. */
    private pending: Pending<Root>[] = [];
    /** Values built for an expression that is not finished. */
    private temporaries: { type: Ty; loc: number }[] = [];
    private handlers: Handler<Root>[] = [];
    /** What would go wrong if rows turn out to throw, judged once every type is known. */
    private hazards: Hazard[] = [];
    /** Places a throw could leave still holding something, if its row can throw. */
    private liveAtThrow: { root: Root; row: Ty }[] = [];
    /** The branches that always throw, which say nothing about what follows. */
    private divergent = new WeakSet<object>();
    private sharedPattern = false;
    /** Set while matching the pattern of a focus arm, whose names are bound to its view. */
    private matchingFocus = false;
    /** The expression being called, which is not used as a value of its own. */
    private callee?: object;
    /** The row of dependencies the code being checked may use. */
    private ambient: Ty = NO_NEEDS;
    /** A closed list the definition declares for its body, and the open row of its type. */
    private limit?: { body: Ty; type: Ty };
    private conversions: {
        mode: Ty;
        from: 'owned' | 'shared';
        parameter: boolean;
        value: Ty;
        loc: number;
    }[] = [];
    /** Whether an arrow that says nothing about needs has them inferred. */
    private inferOmitted = true;
    /** Collects the rows made for such arrows while a signature is read. */
    private omitted?: number[];
    /** A name a closure captures is unbound where the body first uses it. */
    private found(
        env: Env,
        name: string,
        uses: ReadonlyMap<string, object>,
        /** What the closure itself binds, one of which the name may have meant. */
        own: readonly string[],
    ): void {
        const use = uses.get(name) as { loc: number } | undefined;
        if (!use || env.has(name)) return;
        try {
            this.lookup(env, name, use.loc, own);
        } catch (e) {
            this.locate(e, use);
            throw endingAt(e, use);
        }
    }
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
    private lookup(env: Env, name: string, loc: number, near: readonly string[] = []): Binding {
        return env.get(name) ?? this.unbound(env, name, loc, near);
    }
    private unbound(env: Env, name: string, loc: number, near: readonly string[]): never {
        if (this.options.selected && isHostService(name))
            this.error(
                ['spawn', 'chanNew', 'chanSend', 'chanRecv', 'sleep'].includes(name)
                    ? 'platform/unauthorized-task'
                    : 'platform/unauthorized-operation',
                loc,
                `Selected platform does not grant ${name}`,
            );
        const cause = this.options.recovery?.poisoned.get(name);
        if (cause) throw new PoisonedUse(name, loc, cause);
        const members = new Set(
            [...(this.options.declaredNames?.members ?? []), ...env.keys()].filter((v) =>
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
                this.typeDefinitions.has(owner) ||
                !!this.options.declaredNames?.types.has(owner);
            // `C.Red.x` reads the same as a member of a type `C.Red`, but `Red` is a case.
            const last = type.lastIndexOf('.');
            if (
                !declared &&
                last >= 0 &&
                this.constructors.has(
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
        if (moved)
            this.error(
                'unbound-name',
                loc,
                `Unbound name ${name}. The builtin is now \`${moved}\`; write \`${moved}\``,
            );
        const hosted = movedHostServiceNames.get(name);
        if (hosted)
            this.error(
                'unbound-name',
                loc,
                `Unbound name ${name}. It is now a platform operation; import a platform that declares it (for example \`${hosted.operation}\` from \`${hosted.platform}\`).`,
            );
        const found = [...members].filter((v) => v.slice(v.lastIndexOf('.') + 1) === name);
        const owners = found.map((v) => `\`${v.slice(0, v.lastIndexOf('.'))}\``);
        this.error(
            'unbound-name',
            loc,
            found.length
                ? `Unbound name ${name}. \`${name}\` is a member of ${listed(
                      owners,
                      'and',
                  )}; write ${listed(
                      found.map((v) => `\`${v}\``),
                      'or',
                  )}`
                : `Unbound name ${name}${this.meant(name, [...near, ...env.keys()])}`,
        );
    }
    private overlaps(a: Step[], b: Step[]): boolean {
        return a.slice(0, Math.min(a.length, b.length)).every((v, i) => v === b[i]);
    }
    // A computed focus depends on its logical path, including ancestor and
    // descendant writes, rather than the identity of its containing tuple type.
    private revision(b: Binding): number {
        return [...b.root.revisions].reduce(
            (n, [path, count]) => n + (this.overlaps(JSON.parse(path), b.path) ? count : 0),
            0,
        );
    }
    private joinRevisions(states: Map<string, number>[]): Map<string, number> {
        return new Map(
            [...new Set(states.flatMap((s) => [...s.keys()]))].map((path) => [
                path,
                Math.max(...states.map((s) => s.get(path) ?? 0)),
            ]),
        );
    }
    private accessible(b: Binding, loc: number): void {
        if (b.root.moved)
            this.error(
                'use-after-move',
                loc,
                'This owned lens has moved to another holder, which now ends it',
                this.labelled(b.root.movedAt, 'it moves here'),
            );
        const permits = new Set<Borrow>(b.through);
        for (let p = b.permit; p; p = p.parent) permits.add(p);
        for (const borrow of b.root.borrows) {
            if (this.overlaps(b.path, borrow.path) && !permits.has(borrow))
                this.error(
                    'use-while-borrowed',
                    loc,
                    'Binding is exclusively borrowed until its aliases leave scope',
                    this.labelled(borrow.at, 'it is borrowed here'),
                );
        }
    }
    private available(b: Binding): boolean {
        return !b.root.empty.some((path) => this.overlaps(path, b.path));
    }
    private get(b: Binding, loc: number): Ty {
        this.accessible(b, loc);
        return this.at(b.root.type, b.path, loc);
    }
    private at(type: Ty, path: Step[], loc: number): Ty {
        let t = type;
        for (const step of path) {
            const p = this.solver.prune(t);
            if (step === UNWRAP) {
                t = this.unwrap(p, loc).held;
                continue;
            }
            if (typeof step === 'string' ? p.tag !== 'record' : p.tag !== 'tuple')
                this.error('alias-shape', loc, 'Aliased value no longer has its original shape');
            t =
                (typeof step === 'string'
                    ? (p as RecordTy).fields.find((f) => f.name === step)?.type
                    : (p as Ty & { tag: 'tuple' }).items[step]) ??
                this.error('alias-shape', loc, 'Aliased component is missing');
        }
        return t;
    }
    private put(b: Binding, value: Ty, loc: number, record = true, vacating = false): void {
        const before = this.state(b.root);
        this.accessible(b, loc);
        if (b.scheme)
            this.error('immutable-definition', loc, 'Reusable definitions cannot be lens targets');
        b.root.callsOnce = undefined;
        b.root.type = this.replaceAt(b.root.type, b.path, value, loc);
        const revisionPath = JSON.stringify(b.path);
        b.root.revisions.set(revisionPath, (b.root.revisions.get(revisionPath) ?? 0) + 1);
        b.root.empty = b.root.empty.filter((path) => !this.overlaps(path, b.path));
        // While moving out, `vacate` has yet to say what is empty.
        if (!vacating && b.path.includes(UNWRAP))
            b.root.type = this.closeWrappers(b.root.type, b.root.empty, loc);
        if (record) this.transition('write', b, before);
    }
    private consume(b: Binding, loc: number): Ty {
        if (!b.path.length && b.replaceable) this.requireFlag(b.replaceable, loc, 'move it out');
        const type = this.get(b, loc);
        if (!this.available(b))
            this.error(
                'use-after-move',
                loc,
                'Value has already been consumed',
                this.movedAt(b.root, b.path),
            );
        this.vacate(b, type, loc);
        return type;
    }
    private vacate(b: Binding, type: Ty, loc: number): void {
        const before = this.state(b.root);
        this.put(b, tuple(), loc, false, true);
        b.root.empty.push(b.path);
        (b.root.vacated ??= new Map()).set(JSON.stringify(b.path), type);
        if (this.solver.at)
            (b.root.vacatedAt ??= new Map()).set(JSON.stringify(b.path), this.solver.at);
        this.transition('move', b, before);
    }
    private restored(b: Binding, loc: number): void {
        this.accessible(b, loc);
        if (!this.available(b))
            this.error(
                'unrestored-lens',
                loc,
                'Lens must contain a value at the end of its lifetime',
                this.movedAt(b.root, b.path),
            );
    }
    private isOwnedLens(b: Binding): boolean {
        return !!b.root.ownedLens && !b.path.length && b.permit === b.root.ownedLens.permit;
    }
    /** The final contents of a lens that is ending, or that already left for another holder. */
    private ending(b: Binding, loc: number): Ty {
        if (b.root.moved) return b.root.type;
        this.restored(b, loc);
        return this.get(b, loc);
    }
    /** An owned lens takes its restore with it, so it must have a value to restore from. */
    private movable(b: Binding, loc: number): void {
        this.accessible(b, loc);
        if (!this.available(b))
            this.error('unrestored-lens', loc, 'An owned lens must hold a value when it moves');
    }
    /** Close the scope of everything declared since `before`. */
    private forget(before: ReadonlySet<Root>): void {
        for (const root of this.places.keys()) if (!before.has(root)) this.places.delete(root);
    }
    private inScope(): Set<Root> {
        return new Set(this.places.keys());
    }
    /** Keep each operand while the ones after it are evaluated. */
    private operands(
        items: Linear[],
        env: Env,
        hint?: (index: number, earlier: readonly Ty[]) => Hint,
    ): Ty[] {
        const mark = this.temporaries.length;
        const types: Ty[] = [];
        items.forEach((v, i) => types.push(this.hold(v, this.linear(v, env, hint?.(i, types)))));
        this.temporaries.length = mark;
        return types;
    }
    private hold(node: Linear, type: Ty): Ty {
        // A shared value is someone else's too, so nothing is lost with it.
        if (this.solver.modeOf(this.modeOf(node)) !== 'shared')
            this.temporaries.push({ type, loc: (node as { loc: number }).loc });
        return type;
    }
    /** Run `run`, collecting what it performs in `effects` and not in the body around it. */
    private under<T>(effects: number, run: () => T): T {
        const surrounding = this.performs;
        this.performs = effects;
        try {
            return run();
        } finally {
            this.performs = surrounding;
        }
    }
    /** The body being checked ends a lens, or may: it performs what that does. */
    private performsEnd(effects: number, at = this.solver.at?.loc ?? NOWHERE): void {
        this.includeEnd(effects, this.performs, this.solver.at?.loc ?? NOWHERE, at);
    }
    /** `into` performs the end of a lens, which provenance places at `at`. */
    private includeEnd(effects: number, into: number, loc: number, at = loc): void {
        this.solver.effects.include(effects, into, loc, 'end');
        this.trace.record(into, { kind: 'end', loc: at, effects });
    }
    /** End a lens here: `run` is its end, and `effects` collects what that performs. */
    private endLens(effects: number, run: () => void, at?: number): void {
        this.under(effects, run);
        this.performsEnd(effects, at);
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
            this.pending.push(end);
            return Object.assign(view, {
                end: (t: Ty) => this.endLens(effects, () => view.put(t), part.loc),
            });
        });
        pending.forEach((end) => this.endPending(end));
        return views;
    }
    private endPending(end: Pending<Root>): void {
        this.pending.splice(this.pending.lastIndexOf(end), 1);
    }
    /** End a lens, learning what that puts back where it left nothing. */
    private watch(end: Pending<Root>, run: () => void): void {
        this.endPending(end);
        const before = [...this.places.keys()].map(
            (root) => [root, root.empty.map((p) => [...p])] as const,
        );
        run();
        end.restores = before.flatMap(([root, empty]) =>
            empty
                .filter(
                    (path) => !root.empty.some((p) => JSON.stringify(p) === JSON.stringify(path)),
                )
                .map((path) => ({
                    root,
                    path,
                    type: this.at(root.type, path, NOWHERE),
                })),
        );
    }
    private neverThrows(row: Ty): boolean {
        const t = this.solver.prune(row);
        return t.tag === 'record' && !t.fields.length && !t.rest;
    }
    private throwPoint(row: Ty, loc: number, what: string): void {
        if (this.neverThrows(row)) return;
        // Leaving by throwing ends the lenses this body still holds on the way to the handler.
        const { pending, outer } = this.handlers[this.handlers.length - 1]!;
        for (const end of this.pending.slice(pending))
            if (end.effects !== undefined && !end.holds?.root.moved)
                this.performsEnd(end.effects, loc);
        for (const [root] of this.places)
            if (root.ownedLens && !root.moved && !outer.has(root))
                this.performsEnd(root.ownedLens.effects, loc);
        this.handlers[this.handlers.length - 1]!.points.push({
            row,
            loc,
            what,
            places: [...this.places].map(([root, place]) => ({
                root,
                ...place,
                type: root.type,
                empty: root.empty.map((p) => [...p]),
                moved: root.moved,
                owned: !!root.ownedLens,
            })),
            temporaries: [...this.temporaries],
            pending: [...this.pending],
        });
    }
    private newHandler(outer: Set<Root>): Handler<Root> {
        const handler: Handler<Root> = {
            outer,
            pending: this.pending.length,
            temporaries: this.temporaries.length,
            points: [],
        };
        this.handlers.push(handler);
        return handler;
    }
    private erase(type: Ty, empty: Step[][]): Ty {
        const root: Root = {
            type,
            empty: [],
            borrows: new Set(),
            revisions: new Map(),
        };
        // An empty ancestor subsumes all of its descendants.
        for (const path of [...empty].sort((a, b) => b.length - a.length))
            if (!empty.some((p) => p.length < path.length && this.overlaps(p, path)))
                this.put({ root, path }, tuple(), 0, false, true);
        return root.type;
    }
    private unwound(point: Handler<Root>['points'][number], handler: Handler<Root>) {
        const result = unwind(point, handler, {
            at: (type, path) => this.at(type, path, point.loc),
            replace: (type, path, value, empty) =>
                this.closeWrappers(this.replaceAt(type, path, value, point.loc), empty, point.loc),
            erase: (type, empty) => this.erase(type, empty),
        });
        this.hazards.push(...result.hazards);
        result.lost.forEach((root) => this.liveAtThrow.push({ root, row: point.row }));
        return result;
    }
    /**
     * Judge each thing a throw would leave wrong, now that types are known. Where the row may
     * still be anything, such as a callback's, the first resort is to require that it throw
     * nothing.
     */
    private resolveHazards(items: readonly Ty[]): void {
        // A row no member's type mentions is one nothing can add to any more. A recursive
        // call in a function that throws nothing is such a case.
        const mentioned = new Set(items.flatMap((t) => [...this.solver.free(t)]));
        for (const { row } of this.hazards) {
            const tail = this.throws.tail(row);
            if (tail && !mentioned.has(tail.id)) this.solver.closeRow(tail, NOWHERE);
        }
        const certain = (h: Hazard) =>
            h.kind === 'hole' ||
            (h.kind === 'lost' && isLinear(this.solver.resolve(h.type), this.declaredLinear));
        for (const hazard of this.hazards.filter(certain)) this.forbidThrow(hazard, mentioned);
        for (const hazard of this.hazards.filter((h) => !certain(h))) {
            if (this.neverThrows(hazard.row)) continue;
            if (hazard.kind === 'lost') {
                // What is dropped on the way out must be something that can be dropped.
                this.solver.abandoned(hazard.type);
                this.solver.require('Droppable', hazard.type, hazard.loc, [
                    'linear-live-at-throw',
                    `${this.describe(
                        hazard,
                    )}. To hold a linear value across it, write a signature in which it throws nothing, as in \`={e, []}>\``,
                ]);
            } else if (hazard.kind === 'retyped') {
                const same = (a: Ty, b: Ty) =>
                    JSON.stringify(this.solver.resolve(a)) ===
                    JSON.stringify(this.solver.resolve(b));
                if (same(hazard.found, hazard.expected)) continue;
                // A row not yet known gives way before the types do: a lens that may change
                // type stays able to, and what it is given has to throw nothing.
                const row = this.solver.prune(hazard.row);
                const tail = this.throws.tail(row);
                if (
                    !(row.tag === 'record' && row.fields.length) &&
                    tail &&
                    this.silence(tail, hazard.loc, mentioned, () => this.describe(hazard))
                )
                    continue;
                try {
                    this.solver.unify(hazard.found, hazard.expected, hazard.loc);
                } catch (e) {
                    if (!(e instanceof TypeDiagnostic)) throw e;
                    this.forbidThrow(hazard, mentioned);
                }
            }
        }
        this.hazards = [];
    }
    /** The throw at fault must be one that never happens. */
    private forbidThrow(hazard: Hazard, mentioned: ReadonlySet<number>): void {
        const row = this.solver.prune(hazard.row);
        const named = row.tag === 'record' && row.fields.length > 0;
        const tail = this.throws.tail(row);
        const why = () => this.describe(hazard);
        if (named || (tail && !this.silence(tail, hazard.loc, mentioned, why)))
            this.error(
                hazard.kind === 'lost' ? 'linear-live-at-throw' : 'unrestored-lens-on-throw',
                hazard.loc,
                this.describe(hazard),
            );
    }
    private describe(hazard: Hazard): string {
        const row = this.solver.prune(hazard.row);
        const listed = row.tag === 'record' ? row.fields.map((f) => f.name).join(', ') : '';
        const throws = `${hazard.what} ${listed ? `can throw ${listed}` : 'may throw'}`;
        switch (hazard.kind) {
            case 'hole':
                return `${hazard.name} is empty where ${throws}, so a throw there would leave nothing to restore. Put a value back first`;
            case 'lost':
                return `${hazard.name} is still live where ${throws}, and a throw there would lose it`;
            case 'retyped':
                return `${hazard.name} is ${printType(
                    this.solver.resolve(hazard.found),
                    undefined,
                    this.options.linearTypes,
                )} where ${throws}, but a throw must leave it ${printType(
                    this.solver.resolve(hazard.expected),
                    undefined,
                    this.options.linearTypes,
                )}`;
        }
    }
    private declaredLinear = (name: string): boolean => {
        const definition = this.typeDefinitions.get(name);
        return !!definition && definition.kind !== 'alias' && !!definition.linear;
    };
    private freshBinding(type: Ty): Binding {
        return {
            root: {
                place: this.builder.place(),
                type,
                empty: [],
                borrows: new Set(),
                revisions: new Map(),
            },
            path: [],
        };
    }
    private record(node: object, t: FlowTy): void {
        this.types.set(node, t);
        this.builder.record(node, t);
    }

    /**
     * Validate declarations that may refer to each other, against themselves and the
     * definitions already in scope. Each is known by its header while the others resolve,
     * and nothing is returned unless all of them hold.
     */
    typeDeclarations(nodes: readonly TypeDecl[]): {
        definitions: Map<string, TypeDefinition>;
        constructors: Map<string, Scheme>;
    } {
        const previous = this.typeDefinitions;
        const reserved = new Map(previous);
        const headers = nodes.map((node) => {
            const header = this.reserveType(node, reserved);
            reserved.set(
                node.name.text,
                node.type === 'nominal'
                    ? {
                          kind: 'header',
                          params: [...header.params.keys()],
                          ...(node.linear ? { linear: true } : {}),
                          ...(node.opaque ? { opaque: true } : {}),
                          ...(node.resource ? { resource: true } : {}),
                          ...(node.deriveEq ? { deriveEq: node.deriveEq } : {}),
                          ...(node.deriveSchema ? { deriveSchema: node.deriveSchema } : {}),
                      }
                    : {
                          kind: 'alias',
                          params: [...header.params.keys()],
                          body: node.alias,
                          ...(node.effectId
                              ? {
                                    effectId: node.effectId,
                                    effectLocation: {
                                        sourceId: decodeDeclarationIdentity(node.effectId)!
                                            .sourceId,
                                        loc: node.loc,
                                    },
                                }
                              : {}),
                      },
            );
            return header;
        });
        // Every expansion below then ends: at a type of its own, or at a type with no alias.
        this.refuseRecursiveAliases(nodes);
        this.typeDefinitions = reserved;
        try {
            const definitions = new Map<string, TypeDefinition>();
            const nominals: {
                node: TypeDecl & { type: 'nominal' };
                params: Map<string, Ty>;
                backing: Ty;
                loc: number;
                defaults: { name: string; type: Type; value: Linear }[];
            }[] = [];
            for (const { node, params } of headers) {
                if (node.type !== 'nominal') {
                    this.annotation(node.alias, params, true);
                    definitions.set(node.name.text, {
                        kind: 'alias',
                        params: [...params.keys()],
                        body: node.alias,
                        ...(node.effectId
                            ? {
                                  effectId: node.effectId,
                                  effectLocation: {
                                      sourceId: decodeDeclarationIdentity(node.effectId)!.sourceId,
                                      loc: node.loc,
                                  },
                              }
                            : {}),
                    });
                    continue;
                }
                // Nothing here has needs to infer, so a bare arrow needs nothing.
                this.inferOmitted = false;
                const loc = node.backing.loc ?? node.loc;
                // The fields whose defaults this declaration carries. They belong to the
                // nominal type rather than the backing record, so the backing keeps none.
                const defaults =
                    node.backing.type === 'record'
                        ? node.backing.fields.flatMap((f) =>
                              'name' in f && f.default !== undefined
                                  ? [{ name: f.name, type: f.type, value: f.default }]
                                  : [],
                          )
                        : [];
                if (defaults.length) {
                    const [first] = defaults;
                    if (node.args?.length)
                        this.error(
                            'default-generic',
                            first!.value.loc,
                            `A parameterized type cannot declare a field default: \`${node.name.text}\` would need to substitute its parameters into it`,
                        );
                    if (node.linear)
                        this.error(
                            'default-linear',
                            first!.value.loc,
                            'A linear type cannot declare a field default: building its value from that literal again would duplicate it',
                        );
                    if (node.backing.type === 'record' && node.backing.rest)
                        this.error(
                            'default-position',
                            first!.value.loc,
                            'A field default is not allowed in an open record, whose fields are not all known',
                        );
                }
                // The backing's own record drops the defaults, which are checked below.
                const backingType =
                    node.backing.type === 'record'
                        ? {
                              ...node.backing,
                              fields: node.backing.fields.map((f) => ({
                                  ...f,
                                  default: undefined,
                              })),
                          }
                        : node.backing;
                const backing = this.valueAnnotation(backingType, params, true);
                this.requireClosed(backing, loc, 'A `:=` type');
                nominals.push({ node, params, backing, loc, defaults });
                this.inferOmitted = true;
            }
            this.requireUniform(nominals);
            const constructors = new Map<string, Scheme>();
            for (const { node, params, backing, loc } of nominals) {
                const name = node.name.text;
                definitions.set(
                    name,
                    this.nominalDefinition(node, params, backing, loc, constructors),
                );
            }
            // Defaults are checked once, with every type and constructor of the group known.
            const checkedTypes = new Map<string, TypeDefinition | TypeHeader>([
                ...reserved,
                ...definitions,
            ]);
            const checkedConstructors = new Map([...this.constructors, ...constructors]);
            for (const { node, backing, defaults } of nominals) {
                if (!defaults.length) continue;
                const definition = definitions.get(node.name.text);
                if (definition?.kind !== 'nominal') continue;
                const record = this.solver.prune(backing);
                const checked: Record<string, LiteralValue> = {};
                for (const field of defaults) {
                    const fieldType =
                        record.tag === 'record'
                            ? record.fields.find((f) => f.name === field.name)?.type
                            : undefined;
                    if (
                        fieldType &&
                        isLinear(fieldType, (name) => {
                            const found = checkedTypes.get(name);
                            return found !== undefined && found.kind !== 'alias' && !!found.linear;
                        })
                    )
                        throw new TypeDiagnostic(
                            'default-literal',
                            field.value.loc,
                            `The default for field \`${field.name}\` cannot be literal data: its type is linear, so the same value could not be built again`,
                        );
                    const problem = nonLiteral(field.value);
                    if (problem) {
                        const error = new TypeDiagnostic(
                            'default-literal',
                            problem.node.loc,
                            `The default for field \`${field.name}\` must be literal data, but ${problem.reason}`,
                        );
                        error.end = (problem.node as { end?: number }).end;
                        error.help.push(
                            'write a value such as a number, string, or constructor of literals',
                        );
                        throw error;
                    }
                    checked[field.name] = this.checkedDefault(
                        field.name,
                        field.value,
                        field.type,
                        checkedTypes,
                        checkedConstructors,
                    );
                }
                definition.defaults = checked;
            }
            const summaries = comparableUnions(
                [...this.constructors, ...constructors].map(([name, s]) => ({
                    definition: `constructor/${name}`,
                    type: s.body,
                })),
                this.abstractCapabilities,
                [
                    ...this.nominalIdentities,
                    ...[...definitions].map(([name, definition]) => ({
                        name,
                        ...definition,
                    })),
                ],
            );
            for (const { node } of nominals)
                if (node.deriveEq && summaries.get(node.name.text)?.equalityImpossible)
                    this.error(
                        'impossible-derive',
                        node.deriveEq.loc,
                        'Cannot derive eq: the backing contains functions or opaque data without derived equality',
                    );
            this.refuseLinearResults(constructors);
            return { definitions, constructors };
        } finally {
            this.typeDefinitions = previous;
            this.inferOmitted = true;
        }
    }
    /** Expand an already checked alias in its defining scope, including unused parameters. */
    aliasBody(name: string): FlowTy {
        const definition = this.typeDefinitions.get(name);
        if (!definition || definition.kind !== 'alias') throw Error(`Not an alias: ${name}`);
        const params = new Map(definition.params.map((param) => [param, this.solver.fresh()]));
        return this.expandAlias(definition, params);
    }
    private expandAlias(
        definition: TypeDefinition & { kind: 'alias' },
        params: Map<string, Ty>,
    ): FlowTy {
        const previous = this.resolvingAlias;
        this.resolvingAlias = true;
        try {
            return this.annotation(definition.body, params, true);
        } finally {
            this.resolvingAlias = previous;
        }
    }

    private get nominalIdentities() {
        return [...this.typeDefinitions].flatMap(([name, definition]) =>
            definition.kind !== 'alias' ? [{ name, ...definition }] : [],
        );
    }

    /** Abstract imports supply the same structural facts as their hidden constructors. */
    private get abstractCapabilities() {
        return new Map(
            [...this.typeDefinitions].flatMap(([name, definition]) =>
                definition.kind === 'abstract'
                    ? [
                          [
                              name,
                              {
                                  impossible: definition.capabilities.impossible,
                                  required: new Set(definition.capabilities.required),
                                  equalityImpossible:
                                      definition.capabilities.equalityImpossible ?? true,
                                  equalityRequired:
                                      definition.capabilities.equalityRequired &&
                                      new Set(definition.capabilities.equalityRequired),
                              },
                          ] as const,
                      ]
                    : [],
            ),
        );
    }

    /** Check what a declaration says of itself, before anything it refers to is read. */
    private reserveType(
        node: TypeDecl,
        reserved: ReadonlyMap<string, unknown>,
    ): { node: TypeDecl; params: Map<string, Ty> } {
        const name = node.name.text;
        if (isBuiltinTypeName(name) || reserved.has(name))
            this.error(
                'duplicate-type',
                node.name.loc,
                `Type ${name} already exists`,
                this.labelled(this.declarations.get(`type ${name}`), 'it is declared here'),
            );
        this.declarations.set(`type ${name}`, node.name);
        const params = new Map<string, Ty>();
        for (const arg of node.args ?? []) {
            if (params.has(arg.text))
                this.error(
                    'duplicate-type-parameter',
                    arg.loc,
                    `Duplicate type parameter ${arg.text}`,
                    this.labelled(
                        node.args!.find((a) => a.text === arg.text),
                        'it is first here',
                    ),
                );
            params.set(arg.text, this.solver.fresh());
        }
        if (
            node.type === 'nominal' &&
            !/^[A-Z]/.test(decodeDeclarationIdentity(name)?.path[0] ?? name)
        )
            this.error(
                'type-name-case',
                node.name.loc,
                `The name of a \`:=\` type starts with a capital letter, since \`${name}.\` would be read as a field of \`${name}\``,
            );
        return { node, params };
    }
    /** An alias stands for what it is written as, so it cannot be written in terms of itself. */
    private refuseRecursiveAliases(nodes: readonly TypeDecl[]): void {
        const aliases = nodes.flatMap((n) => (n.type === 'type-alias' ? [n] : []));
        const index = new Map(aliases.map((n, i) => [n.name.text, i]));
        const edges = aliases.map((node) => {
            const written: string[] = [];
            typeNames(node.alias, written);
            return written.flatMap((name) => (index.has(name) ? [index.get(name)!] : []));
        });
        for (const members of stronglyConnected(aliases.length, (i) => edges[i]!)) {
            const [first] = members;
            if (members.length === 1 && !edges[first!]!.includes(first!)) continue;
            // The shortest way from the first member back to itself.
            const from = new Map<number, number>();
            const queue = [first!];
            for (let at = 0; at < queue.length && !from.has(first!); at++)
                for (const to of edges[queue[at]!]!)
                    if (!from.has(to)) {
                        from.set(to, queue[at]!);
                        queue.push(to);
                    }
            const cycle = [first!];
            for (let at = from.get(first!)!; at !== first; at = from.get(at)!) cycle.unshift(at);
            cycle.unshift(first!);
            const shown = cycle.map((i) => aliases[i]!.name.text).join(' -> ');
            this.error(
                'recursive-alias',
                aliases[first!]!.name.loc,
                `A type alias cannot expand to itself: ${shown}. Declare one of them with \`:=\``,
                ...cycle.slice(1, -1).map((i) => ({
                    at: aliases[i]!.name as Spot,
                    label: 'which goes through this',
                })),
            );
        }
    }

    /** Nothing a declaration holds may be open: every value of it must have one layout. */
    private requireClosed(type: Ty, loc: number, holder: string): void {
        mapType(type, (t) => {
            if (t.tag === 'fn' && t.throws) {
                const thrown = this.solver.prune(t.throws);
                if (thrown.tag === 'record' && thrown.rest)
                    this.error(
                        'open-throws-in-union',
                        loc,
                        `A function that ${holder[0]!.toLowerCase()}${holder.slice(
                            1,
                        )} holds may throw listed errors or a type parameter, not both yet`,
                    );
            }
            if (t.tag === 'union') {
                const row = this.solver.prune(t.row);
                // A parameter stands for a whole union, and prints as one.
                if (row.tag !== 'record' || row.rest)
                    this.error(
                        'open-union-in-union',
                        loc,
                        `${holder} cannot hold an open structural union yet; make the whole union a type parameter`,
                    );
            }
            if (t.tag === 'record' && t.rest)
                this.error(
                    'open-record-in-union',
                    loc,
                    `${holder} cannot hold an open record yet; make the whole record a type parameter`,
                );
            return undefined;
        });
    }

    /**
     * Check one field default as a value of `field`, and canonicalize it to plain data. It is
     * checked in a checker of its own, so that it adds nothing to the definition being made.
     */
    private checkedDefault(
        name: string,
        value: Linear,
        field: Type,
        typeDefinitions: ReadonlyMap<string, TypeDefinition | TypeHeader>,
        constructors: Map<string, Scheme>,
    ): LiteralValue {
        const checker = new Inferencer(
            this.globals,
            constructors,
            { id: 'unit/field-default' },
            typeDefinitions as TypeDefinitions,
            this.options,
        );
        try {
            checker.infer({
                type: 'fn',
                args: [],
                ann: field,
                body: value,
                loc: value.loc,
            });
        } catch (error) {
            // A mismatch is still at the value, but the field is why it had to match.
            if (error instanceof TypeDiagnostic && error.code === 'type-mismatch')
                error.message = error.message.replace(
                    /^the result of this function/,
                    `the default for field \`${name}\``,
                );
            throw error;
        }
        if (checker.ast.type !== 'fn') throw new Error('A default is not a function');
        return checker.canonicalLiteral(checker.ast.body);
    }

    /** The value tree of a checked default, whose leaves are literals and constructors. */
    private canonicalLiteral(node: Term): LiteralValue {
        switch (node.type) {
            case 'bool':
                return { kind: 'bool', value: node.value };
            case 'char':
                return { kind: 'char', value: node.value };
            case 'string':
                return { kind: 'string', value: node.head };
            case 'number': {
                if (node.int === undefined) return { kind: 'float', value: node.value };
                const type = this.valueTypes.get(node);
                const found = type && this.solver.resolve(type);
                const scalar = found?.tag === 'con' ? found.name : 'Int';
                return scalar === 'Float'
                    ? { kind: 'float', value: Number(node.int) }
                    : { kind: 'int', text: node.int, scalar };
            }
            case 'tuple':
                return {
                    kind: 'tuple',
                    items: node.items.map((item) => this.canonicalLiteral(item)),
                };
            case 'vector':
                return {
                    kind: 'vector',
                    items: node.items.map((item) => this.canonicalLiteral(item)),
                };
            case 'record': {
                // Construction inside a default applies defaults too, so the canonical value
                // has the fields that construction filled.
                const filled =
                    this.builder.recordDefaults.find((d) => d.node === nodeId(node))?.fields ?? [];
                const fields = node.fields
                    .map((f) => ({ name: f.name, value: this.canonicalLiteral(f.value) }))
                    .sort((a, b) => (a.name < b.name ? -1 : 1));
                for (const field of filled)
                    if (!fields.some((f) => f.name === field.name))
                        fields.push({ name: field.name, value: field.value });
                return {
                    kind: 'record',
                    fields: fields.sort((a, b) => (a.name < b.name ? -1 : 1)),
                };
            }
            case 'constructor': {
                const key = this.resolved.get(node);
                if (key === undefined)
                    return {
                        kind: 'tag',
                        name: node.name,
                        args: node.args.map((arg) => this.canonicalLiteral(arg)),
                    };
                const type = typeOf(key),
                    tag = tagOf(key);
                const args = node.args.map((arg) => this.canonicalLiteral(arg));
                if (type === 'List') {
                    if (tag === 'nil') return { kind: 'list', items: [] };
                    if (tag === 'cons' && args[1]?.kind === 'list')
                        return { kind: 'list', items: [args[0]!, ...args[1].items] };
                }
                if (type === 'Option')
                    return { kind: 'option', value: tag === 'Some' ? args[0]! : null };
                return { kind: 'constructor', type, tag, args };
            }
            // A vector literal normalizes to the runtime's empty and push calls.
            case 'apply': {
                const callee = node.fn.type === 'id' ? node.fn.text : undefined;
                if (callee === vectorImports.empty) return { kind: 'vector', items: [] };
                const [base, item] = node.args;
                if (
                    callee === vectorImports.push &&
                    base?.type !== 'lens' &&
                    item?.type !== 'lens'
                ) {
                    const vector = this.canonicalLiteral(base);
                    if (vector.kind === 'vector')
                        return {
                            kind: 'vector',
                            items: [...vector.items, this.canonicalLiteral(item)],
                        };
                }
                throw new Error('A checked default is not literal data');
            }
            default:
                throw new Error('A checked default is not literal data');
        }
    }

    /** \`type Name := Backing\`, once every type in its backing type is known. */
    private nominalDefinition(
        node: TypeDecl & { type: 'nominal' },
        params: Map<string, Ty>,
        backing: Ty,
        loc: number,
        constructors: Map<string, Scheme>,
    ): NominalDefinition {
        const name = node.name.text;
        // Reading the backing type takes fresh effect variables that say what these do.
        const held = this.solver.generalize(backing, []);
        const definition: NominalDefinition = {
            kind: 'nominal',
            ...(held.effects ? { effects: held.effects } : {}),
            params: [...params.keys()],
            ...(node.linear ? { linear: true } : {}),
            ...(node.opaque ? { opaque: true } : {}),
            ...(node.resource ? { resource: true } : {}),
            ...(node.deriveEq ? { deriveEq: node.deriveEq } : {}),
            ...(node.deriveSchema ? { deriveSchema: node.deriveSchema } : {}),
            quantified: [...params.values()].map((t) => (t as Ty & { tag: 'meta' }).id),
            backing: held.effects ? held.body : this.solver.resolve(backing),
            cases: [],
        };
        const found = this.solver.prune(backing);
        const result = plain(con(name, ...params.values()));
        const declare = (tag: string, args: Ty[]) =>
            constructors.set(
                constructorKey(name, tag),
                this.solver.generalize(fn(args.map(reads), result), []),
            );
        if (found.tag !== 'union') {
            definition.wraps = true;
            definition.cases = [name];
            declare(name, [backing]);
        } else {
            const row = this.solver.prune(found.row);
            if (row.tag !== 'record') throw Error('Checked backing union is not closed');
            definition.cases = this.declaredOrder(node.backing);
            for (const tag of definition.cases) {
                const payload = this.solver.prune(row.fields.find((f) => f.name === tag)!.type);
                if (payload.tag !== 'tuple') throw new Error(`Case ${tag} lacks its arguments`);
                declare(tag, payload.items);
            }
        }
        return definition;
    }

    /**
     * Types that refer back to each other, once aliases are expanded, pass their parameters
     * on unchanged and in order: otherwise one would need a new layout at every depth.
     */
    private requireUniform(
        nominals: readonly {
            node: TypeDecl;
            params: Map<string, Ty>;
            backing: Ty;
            loc: number;
        }[],
    ): void {
        const index = new Map(nominals.map((n, i) => [n.node.name.text, i]));
        const mentions = nominals.map(({ backing }) => {
            const found: (Ty & { tag: 'con' })[] = [];
            mapType(this.solver.resolve(backing), (t) => {
                if (t.tag === 'con' && index.has(t.name)) found.push(t);
                return undefined;
            });
            return found;
        });
        const components = stronglyConnected(nominals.length, (i) =>
            mentions[i]!.map((t) => index.get(t.name)!),
        );
        const component = new Map(components.flatMap((c, at) => c.map((i) => [i, at] as const)));
        nominals.forEach(({ node, params, loc }, source) => {
            const quantified = [...params.values()].map((t) => (t as Ty & { tag: 'meta' }).id);
            for (const t of mentions[source]!) {
                const target = index.get(t.name)!;
                if (component.get(target) !== component.get(source)) continue;
                if (
                    t.args.length === quantified.length &&
                    t.args.every((a, i) => a.tag === 'meta' && a.id === quantified[i])
                )
                    continue;
                const name = node.name.text;
                this.error(
                    'changing-type-recursion',
                    loc,
                    target === source
                        ? `${name} can only mention itself with its own parameters, unchanged and in order`
                        : `${name} and ${t.name} refer to each other, so ${name} can only mention ${t.name} with its own parameters, all of them, unchanged and in order`,
                );
            }
        });
    }

    /**
     * The tags of a union in the order they are written, an alias or a spliced union in it
     * counting where it is named.
     */
    private declaredOrder(type: Type): string[] {
        if (type.type === 'union')
            return [
                ...type.cases.map((c) => c.name),
                ...(type.rest ? this.declaredOrder(type.rest) : []),
            ];
        const name = type.type === 'id' ? type.text : type.type === 'constr' ? type.name.text : '';
        const alias = this.typeDefinitions.get(name) ?? this.options.aliasDefinitions?.get(name);
        return alias?.kind === 'alias' ? this.declaredOrder(alias.body) : [];
    }

    /**
     * Check what the written types of a declaration require, which nothing else will. A type
     * parameter is checked where a value of it is made.
     */
    private refuseLinearResults(declared: Map<string, Scheme>): void {
        this.solver.finishBounds(
            { quantified: [], body: tuple() },
            new Map(),
            comparableUnions(
                [...this.constructors, ...declared].map(([name, s]) => ({
                    definition: `constructor/${name}`,
                    type: s.body,
                })),
                this.abstractCapabilities,
                this.nominalIdentities,
            ),
            this.declaredLinear,
        );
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
        let current: Inferencer | undefined;
        try {
            // Every member has its type, and its declared contract, before any body is read.
            for (const { inferencer, ast, declaration } of bodies)
                (current = inferencer).prepare(ast, declaration);
            for (const m of group.members) (current = m).bindMembers();
            if (group.mutual) for (const m of group.members) (current = m).seedShape();
            for (const m of group.members) (current = m).checkBody();
            current = undefined;
            return Inferencer.finishGroup(group);
        } catch (e) {
            if (e instanceof TypeDiagnostic) {
                Inferencer.hintRecursion(group, e, current?.declaration);
                e.regions = Inferencer.regionsFor(group, e);
            }
            throw e;
        }
    }
    /**
     * A use of a member has the one type the member does, so a `catch` around it can leave
     * what it names among the errors the group throws.
     */
    private static hintRecursion(group: Group, e: TypeDiagnostic, declaration?: Decl): void {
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
    /**
     * Require that an unknown row hold nothing. If something outside has a say in it, a
     * caller may later find it cannot pass what it meant to, and `why` is what to tell it.
     */
    private silence(
        row: Ty,
        loc: number,
        outside: ReadonlySet<number>,
        why: () => string,
    ): boolean {
        const tail = this.throws.tail(row);
        if (!tail) return false;
        const reason = outside.has(tail.id) ? why() : undefined;
        if (!this.solver.closeRow(tail, loc)) return false;
        if (reason) this.silenced.add(reason);
        return true;
    }
    /** Fit an argument or a call to the callee named `name`, saying why if errors differ. */
    private fitting<T>(name: string | undefined, scheme: Scheme | undefined, fit: () => T): T {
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
            if (r.tag === 'fn') return !r.throws || this.neverThrows(r.throws);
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
        this.signatureTerms = effectTerms(declaration.ann);
        if (ast.constant) this.constantType(ast.name!, declaration);
        const type = this.annotation(declaration.ann, new Map());
        if (type.tag !== 'plain' || type.value.tag !== 'fn')
            this.error(
                'annotation-mismatch',
                declaration.loc,
                'Definition signature must be a function type',
            );
        let signature = type.value;
        this.closeOwnVariable(signature, []);
        // A body would have inferred what an arrow does not say, and this one needs nothing.
        this.closeOwnNeeds(signature, new Set());
        // As for a checked definition, listed needs leave the function's type open, so that
        // a caller may hold more.
        const stated = signature.needs && this.solver.prune(signature.needs);
        if (
            declaration.ann.type === 'fn' &&
            declaration.ann.needs?.every((item) => this.isClosedNeed(item)) &&
            stated?.tag === 'needs' &&
            stated.entries.length
        )
            signature = {
                ...signature,
                needs: needs(stated.entries, this.solver.fresh()),
            };
        const scheme = this.solver.generalize(signature, []);
        // What writing the signature requires of its variables, such as a shared result.
        this.solver.finishBounds(
            scheme,
            new Map(),
            comparableUnions(
                [...this.constructors].map(([name, s]) => ({
                    definition: `constructor/${name}`,
                    type: s.body,
                })),
                this.abstractCapabilities,
                this.nominalIdentities,
            ),
            this.declaredLinear,
        );
        this.solver.clearBounds();
        return scheme;
    }

    private ast!: Linear;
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
        const prepared = this.builder.prepare(ast, declaration);
        this.ast = ast = prepared.ast;
        this.declaration = declaration = prepared.declaration;
        if (declaration) this.signatureTerms = effectTerms(declaration.ann);
        this.scope = this.env();
        // Evaluating a top-level item can use no dependency but those it injects itself.
        this.rootNeeds = this.ambient = this.solver.fresh();
        this.limit = undefined;
        if (
            declaration?.ann.type === 'fn' &&
            declaration.ann.needs?.every((item) => this.isClosedNeed(item)) &&
            ast.type === 'fn'
        ) {
            const stated = this.annotation(declaration.ann, new Map());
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
        this.selfThrows = this.statedLimit ?? this.throws.freshRow(ast.loc);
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
                ? this.typeDefinitions.get(aliased.text)
                : aliased?.type === 'constr'
                  ? this.typeDefinitions.get(aliased.name.text)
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
            const binding = { ...this.freshBinding(type), scheme: mono(type) };
            this.declare(
                binding,
                name,
                member === this ? this.ast : undefined,
                'global',
                member.builder.context.id,
            );
            this.scope.set(name, binding);
        }
        if (this.ast.type === 'fn' && this.monotype && !this.group.mutual)
            this.seedOwnership(this.ast, this.monotype);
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
                ? lens(a.ownedLens ? OWNED_LENS : BORROWED_LENS)
                : plain(
                      this.solver.fresh(),
                      a.shared === undefined ? this.solver.freshMode() : a.shared ? SHARED : OWNED,
                  ),
        );
        const result =
            n.body.type === 'lens'
                ? lens(this.resultOwnership(n))
                : plain(this.solver.fresh(), this.solver.freshMode());
        this.expect(
            this.monotype,
            fn(args, result, undefined, this.limit?.type ?? this.solver.fresh(), this.selfThrows),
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
            if (a.typ) this.seed(value(args[i]!), valueOf(this.annotation(a.typ, vars)), a.typ);
        });
        if (this.signature) this.seed(value(result), valueOf(this.signature.result));
        if (n.ann) this.seed(value(result), valueOf(this.annotation(n.ann, vars)), n.ann);
    }
    /** What the member's one type says of parameter `index`, as far as it says anything. */
    private sharedParameter(index: number): Ty | undefined {
        const type = this.monotype && this.solver.prune(this.monotype);
        return type?.tag === 'fn' ? valueOf(type.args[index]) : undefined;
    }
    private checkBody(): void {
        const ast = this.ast;
        const item = (this.sink = this.itemSink = this.throws.sink());
        // Nothing catches what the item itself throws, so nothing needs to be left in order.
        this.newHandler(new Set());
        const type = (this.type = this.linear(ast, this.scope));
        this.handlers.pop();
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
                [...members.flatMap((m) => m.parameterTypes), ...group.outsideRows].flatMap((t) => [
                    ...solver.free(t),
                ]),
            );
        if (group.mutual) Inferencer.settleGroupThrows(group, given);
        for (const m of members) {
            m.deferred.forEach((check) => check());
            m.requireNoNeeds(m.rootNeeds, m.ast.loc);
            m.requireNoThrows(m.itemSink);
            m.requireNoConstantEffects();
        }
        group.silentTasks.forEach((check) => check());
        if (group.mutual) Inferencer.settleGroupCallbacks(group);
        for (const m of members) {
            const protect = given();
            m.closeOwnNeeds(m.type!, protect);
            m.closeOwnThrows(m.type!, m.declaration?.ann, protect);
        }
        // A throw found by any body is judged against what every row has turned out to be.
        first.hazards = members.flatMap((m) => {
            const found = m.hazards;
            m.hazards = [];
            return found;
        });
        first.resolveHazards(types());
        // A signature limits the body itself, with its own effect variables fixed, so that
        // what is refused is reported where the body does it.
        for (const m of members) {
            if (!m.declaration) continue;
            const written = m.annotation(m.declaration.ann, new Map());
            if (written.tag === 'plain') solver.linkEffects(m.type!, written.value);
        }
        solver.checkEffects();
        const stated = members.map((m) => {
            const omitted: number[] = (m.omitted = []);
            const declared = m.declaration && m.annotation(m.declaration.ann, new Map());
            m.omitted = undefined;
            if (declared?.tag === 'plain') m.closeOwnVariable(declared.value, omitted);
            if (declared?.tag === 'plain') m.statedModes(declared.value, m.type!);
            return { declared, omitted };
        });
        for (const m of members) m.settleConversions();
        for (const m of members) m.findAbandoned();
        solver.settleOpenKinds();
        const signed = members.filter((_, i) => stated[i]!.declared);
        /** What a signature may yet decide a literal's type to be. */
        const waiting = new Set(signed.flatMap((m) => [...solver.free(m.type!)]));
        for (const m of members) m.defaultLiterals(signed.length ? waiting : undefined);
        if (!signed.length) for (const m of members) m.checkLiterals();
        for (const m of members) m.scheme = solver.generalize(m.type!, [...m.globals.values()]);
        const contracts = members.map((m, i) => {
            const { declared, omitted } = stated[i]!;
            return declared && m.checkContract(declared, omitted);
        });
        solver.frozen.clear();
        solver.checkEffects();
        if (signed.length) {
            const instance = (id: number) =>
                contracts.find((c) => c?.instance.has(id))?.instance.get(id);
            for (const m of members) m.checkLiterals(instance);
        }
        members.forEach((m, i) => {
            if (contracts[i]) m.scheme = contracts[i]!.finish();
        });
        if (group.mutual) Inferencer.retainArguments(group);
        const unions = comparableUnions(
            [...first.constructors].map(([name, s]) => ({
                definition: `constructor/${name}`,
                type: s.body,
            })),
            first.abstractCapabilities,
            first.nominalIdentities,
        );
        solver.defaultNumbers(members.map((m) => [m.scheme, m.bodyVariables]));
        for (const m of members)
            solver.finishBounds(m.scheme, m.bodyVariables, unions, m.declaredLinear);
        solver.clearBounds();
        const results = members.map((m) => m.publish());
        return {
            members: results,
            droppable: (lost) => Inferencer.droppable(group, lost),
        };
    }
    /**
     * Include each row that was left until now, until nothing new arrives. Rows stay
     * distinct: a body throws what its calls can, not what the whole group does.
     */
    private static settleGroupThrows(group: Group, given: () => Set<number>): void {
        const solver = group.solver,
            first = group.members[0]!,
            throws = first.throws;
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
            const tail = this.throws.tail(from);
            if (!tail || !this.throws.bindable(tail)) return;
            if (into.origins.has(name) || this.solver.rowLacks(tail.id)?.has(name)) continue;
            const t = this.solver.prune(from);
            if (t.tag === 'record' && t.fields.some((f) => f.name === name)) continue;
            this.solver.markRow(tail, 'union', loc);
            const rest = this.throws.freshRow(loc);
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
                m.callsOnce.set(
                    m.ast,
                    [...m.proven].sort((a, b) => a - b),
                );
        for (const { target, index, node, capture } of group.restricted)
            if (!target.proven.has(index)) target.unaccepted(node, capture);
    }
    /**
     * Compare what a signature states with what was inferred, rigidly. Returns what each
     * inferred variable became, and how to make the published scheme once every signature of
     * the group has been compared.
     */
    private checkContract(
        declared: FlowTy,
        omitted: readonly number[],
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
        const written = this.solver.generalize(stated, []);
        // Needs the signature does not state are inferred, so they stay open.
        const contractInstance = this.solver.instantiateWithArguments(
            written,
            true,
            declaration.loc,
            new Set(omitted),
        );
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
                const contract = this.solver.generalize(named(contractInstance.type), []);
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
                        for (const id of group.solver.generalize(argument, []).quantified)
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
                    const local = `${member.builder.context.id}/t`;
                    if (id.startsWith(local)) dropped.add(Number(id.slice(local.length)));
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
        const own = this.ownPerforms,
            type = this.solver.prune(this.type!);
        if (!own || type.tag !== 'fn') return undefined;
        const graph = this.solver.effects,
            trace = this.trace,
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
    /** The finished scheme and the elaboration that goes with it. */
    private publish(): Inference {
        const ast = this.ast,
            scheme = this.scheme,
            type = this.type!;
        const callsOnce = this.callsOnce.get(ast);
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
        const elaboration = this.builder.finish(
            ast,
            this.declaration,
            this.solver,
            scheme,
            type,
            this.bodyVariables,
            uses,
        );
        const bindingRecords = new Map(elaboration.bindings.map((b) => [b.id, b]));
        return {
            elaboration,
            acceptsLinear: new Set(callsOnce),
            type: this.solver.resolve(type),
            scheme,
            throwSightings: this.ownSightings,
            effectSightings: this.effectSightings(),
            types: new Map(
                [...this.types].map(([n, t]) => [n, mapFlow(t, (v) => this.solver.resolve(v))]),
            ),
            bindings: new Map(
                [...this.bindings].map(([node, binding]) => [
                    node,
                    bindingRecords.get(binding.id!)!,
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
        const stated = this.annotation(declaration.ann, new Map());
        if (stated.tag !== 'plain' || stated.value.tag !== 'fn') return undefined;
        this.closeOwnVariable(stated.value, []);
        const row = this.solver.prune(stated.value.throws ?? NO_THROWS);
        const tail = this.throws.tail(row);
        if (tail?.tag === 'meta') this.solver.frozen.add(tail.id);
        return row;
    }
    /** The function type a definition's signature writes, with fresh variables of its own. */
    private statedType(declaration: Decl): (Ty & { tag: 'fn' }) | undefined {
        const stated = this.annotation(declaration.ann, new Map());
        return stated.tag === 'plain' && stated.value.tag === 'fn' ? stated.value : undefined;
    }
    /** The item itself must not throw: nothing would catch it. */
    private requireNoThrows(item: Sink): void {
        this.throws.settle(item, new Set());
        const row = this.solver.prune(item.row);
        if (row.tag === 'record' && row.fields.length) {
            // In defer mode a top-level expression may throw beyond the entry's row: the throw
            // escapes and aborts the run. A named definition, strict mode, and every other
            // item still report it, since none of them has anywhere to carry it.
            const named = this.ast.type === 'fn' && !!this.ast.name;
            if (named || !this.options.allowEntryThrows) {
                const listed = row.fields.map((f) => f.name);
                this.error(
                    'uncaught-error',
                    item.origins.get(listed[0]!) ?? NOWHERE,
                    `Nothing catches ${listed.join(', ')}, thrown here`,
                );
            }
        }
        const tail = this.throws.tail(row);
        if (tail) this.solver.closeRow(tail, NOWHERE);
    }
    /**
     * Evaluating a constant must have no effects. Its value is the body of the function that
     * stands for it, so that function's arrow is what must have none. This does not rest on
     * `constant-literal`, which refuses every call by its syntax.
     */
    private requireNoConstantEffects(): void {
        const n = this.ast;
        if (n.type !== 'fn' || !n.constant) return;
        const type = this.solver.prune(this.type!);
        if (type.tag !== 'fn') return;
        const found = this.solver.effects.held(type.effects);
        if (!found) return;
        this.error(
            'effect-in-constant',
            found.path.filter((e) => e.loc >= 0).at(-1)?.loc ?? n.loc,
            `The constant \`${n.name}\` can have no effects, but this performs \`${found.written}\``,
        );
    }
    /**
     * An arrow the definition answers with throws only what its body does: a remainder that
     * nothing else mentions is empty. It can still go where more may be thrown: see `widen`.
     */
    private closeOwnThrows(
        type: Ty,
        written: Type | undefined,
        /** What a parameter of some member mentions, so a caller has a say in. */
        given: ReadonlySet<number>,
    ): void {
        const uses = new Map<number, number>();
        mapType(this.solver.resolve(type), (v) => {
            if (v.tag === 'meta') uses.set(v.id, (uses.get(v.id) ?? 0) + 1);
            return undefined;
        });
        // Where a signature lists errors, it says what that arrow throws.
        const visit = (type: Ty, said: Type | undefined): void => {
            const t = this.solver.prune(type);
            const written = said?.type === 'mut' ? said.value : said;
            if (t.tag === 'tuple')
                t.items.forEach((v, i) =>
                    visit(v, written?.type === 'tuple' ? written.items[i] : undefined),
                );
            if (t.tag !== 'fn') return;
            const arrow = written?.type === 'fn' ? written : undefined;
            const tail = t.throws && this.throws.tail(t.throws);
            if (
                tail &&
                uses.get(tail.id) === 1 &&
                !given.has(tail.id) &&
                arrow?.needs === undefined
            )
                this.solver.closeRow(tail, NOWHERE);
            if (t.result.tag === 'plain') visit(t.result.value, arrow?.body);
        };
        visit(type, written);
        // What `widen` opened and no use filled, and no member's type mentions.
        const mentioned = new Set(
            this.group.members.flatMap((m) => [...this.solver.free(m.type!)]),
        );
        for (const row of this.widenedThrows) {
            const tail = this.throws.tail(row);
            if (tail && !mentioned.has(tail.id)) this.solver.closeRow(tail, NOWHERE);
        }
        this.widenedThrows = [];
    }
    /** The variables that something outside the code being checked has a say in. */
    private externalVariables(): Set<number> {
        // What any member throws stays open while another body can still add to it.
        return new Set(
            [
                ...this.external,
                ...this.group.members.map((m) => m.selfThrows),
                ...this.group.openRows,
            ].flatMap((t) => [...this.solver.free(t)]),
        );
    }
    /**
     * A self-call sees only a type variable while the body is checked, and an unknown callee
     * borrows. Where the signature says otherwise, give the recursion that shape up front.
     */
    private seedOwnership(n: Linear & { type: 'fn' }, self: Ty): void {
        const owns = n.args.some((a) => a.ownedLens);
        const produces = n.body.type === 'lens' && this.resultOwnership(n) === OWNED_LENS;
        if (!owns && !produces) return;
        const lens = (owned: Ty) =>
            flow(this.solver.fresh(), this.solver.fresh(), this.solver.fresh(), owned);
        const value = () => plain(this.solver.fresh(), this.solver.freshMode());
        this.solver.unify(
            self,
            fn(
                n.args.map((a) =>
                    a.pat.type === 'lens'
                        ? lens(a.ownedLens ? OWNED_LENS : BORROWED_LENS)
                        : value(),
                ),
                n.body.type === 'lens' ? lens(this.resultOwnership(n)) : value(),
                undefined,
                this.limit?.type ?? this.solver.fresh(),
                this.selfThrows,
            ),
            n.loc,
        );
    }
    /** A lens a function returns is owned exactly when the function borrows no lens. */
    private resultOwnership(n: Linear & { type: 'fn' }): Ty {
        return n.args.some((a) => a.pat.type === 'lens' && !a.ownedLens)
            ? BORROWED_LENS
            : OWNED_LENS;
    }
    /**
     * Resolve a named type. Builtins and declared types win over type variables; in a
     * `closed` scope (type declaration bodies) every variable must already be bound.
     */
    private constr(id: Id, args: Type[], vars: Map<string, Ty>, closed: boolean): FlowTy {
        const arity = (expected: number) => {
            if (args.length !== expected)
                this.error(
                    'type-arity',
                    id.loc,
                    `Type ${id.text} expects ${expected} argument${
                        expected === 1 ? '' : 's'
                    }, found ${args.length}`,
                );
        };
        if (isBuiltinTypeName(id.text)) {
            arity(builtinTypeArity[id.text]);
            const named = con(id.text, ...args.map((t) => this.valueAnnotation(t, vars, closed)));
            this.solver.channels(named);
            return plain(named);
        }
        const definition =
            this.typeDefinitions.get(id.text) ??
            (this.resolvingAlias ? this.options.aliasDefinitions?.get(id.text) : undefined);
        if (definition) {
            arity(definition.params.length);
            const values = args.map((t) => this.valueAnnotation(t, vars, closed));
            if (definition.kind !== 'alias') return plain(con(id.text, ...values));
            // Alias bodies were validated as closed over their parameters at declaration.
            return this.expandAlias(
                definition,
                new Map(definition.params.map((name, i) => [name, values[i]])),
            );
        }
        if (args.length || !/^[a-z]/.test(id.text) || (closed && !vars.has(id.text)))
            this.error(
                'unknown-type',
                id.loc,
                `Unknown type ${id.text}${this.meant(id.text, [
                    ...Object.keys(builtinTypeArity),
                    ...this.typeDefinitions.keys(),
                ])}`,
            );
        if (!vars.has(id.text)) vars.set(id.text, this.solver.fresh());
        return plain(vars.get(id.text)!);
    }
    private annotation(t: Type, vars: Map<string, Ty>, closed = false): FlowTy {
        try {
            return this.annotationInner(t, vars, closed);
        } catch (e) {
            throw endingAt(e, t);
        }
    }
    private annotationInner(t: Type, vars: Map<string, Ty>, closed: boolean): FlowTy {
        switch (t.type) {
            case 'id': {
                return this.constr(t, [], vars, closed);
            }
            case 'lens': {
                const a = this.valueAnnotation(t.left, vars, closed);
                const lens = flow(
                    a,
                    t.right ? this.valueAnnotation(t.right, vars, closed) : a,
                    t.replaceable === false ? FIXED : REPLACEABLE,
                    t.owned ? OWNED_LENS : BORROWED_LENS,
                    t.effects ? this.effectSet(t.effects, t.loc ?? NOWHERE, vars) : freshEffect(),
                );
                if (t.effects) this.statedLensEffects.add(lens);
                return lens;
            }
            case 'constr': {
                return this.constr(t.name, t.args ?? [], vars, closed);
            }
            case 'tuple':
                return plain(tuple(...t.items.map((v) => this.valueAnnotation(v, vars, closed))));
            case 'record': {
                const fields = this.uniqueFields(t.fields, t.loc).map((f) => {
                    if (f.default !== undefined)
                        this.error(
                            'default-position',
                            f.default.loc ?? t.loc,
                            'field defaults are only allowed in a nominal record backing',
                        );
                    return { name: f.name, type: this.valueAnnotation(f.type, vars, closed) };
                });
                const rest = !t.rest
                    ? undefined
                    : t.rest.text === '_' && !closed
                      ? this.solver.fresh()
                      : this.valueAnnotation(t.rest, vars, closed);
                return plain(this.solver.row(fields, rest, t.loc));
            }
            case 'union':
                return plain(this.unionAnnotation(t, vars, closed));
            case 'mut':
                this.error(
                    'invalid-mut',
                    t.loc,
                    '`mut` marks a parameter in a function type, as in `(mut a) => b`',
                );
            case 'fn': {
                const parameter = this.parameterEffects;
                const args = t.args.map((v) => this.parameterType(v, vars, closed));
                let needed: Ty | undefined, thrown: Ty | undefined;
                this.parameterEffects = parameter;
                const effects = this.arrowEffects(t, vars);
                const items = t.needs?.filter((item) => !('effects' in item));
                if (items) ({ needed, thrown } = this.effectsAnnotation(items, vars, closed));
                else if (this.inferOmitted) {
                    needed = this.solver.fresh();
                    thrown = this.freshThrows(0);
                    for (const row of [needed, thrown])
                        this.omitted?.push((row as Ty & { tag: 'meta' }).id);
                }
                const result = this.resultType(t.body, args, vars, closed);
                if (t.kind && !this.options.linearTypes)
                    this.error('dual-only', NOWHERE, `\`${t.kind}\` needs dual mode`);
                const capture: Capture | undefined =
                    t.kind === 'once' ? 'state' : t.kind ? 'linear' : undefined;
                return plain(fn(args, result, capture, needed, thrown, effects));
            }
        }
    }
    private unionAnnotation(
        t: Type & { type: 'union' },
        vars: Map<string, Ty>,
        closed: boolean,
    ): Ty {
        const seen = new Map<string, Spot>();
        const cases = t.cases.map((c) => {
            const first = seen.get(c.name);
            if (first)
                this.error(
                    'duplicate-case',
                    c.loc,
                    `Duplicate union case ${c.name}`,
                    this.labelled(first, 'it is first here'),
                );
            seen.set(c.name, c);
            return {
                name: c.name,
                args: c.args.map((a) => this.valueAnnotation(a, vars, closed)),
            };
        });
        const rest = !t.rest
            ? undefined
            : t.rest.text === '_' && !closed
              ? this.solver.fresh()
              : this.unionRow(this.valueAnnotation(t.rest, vars, closed), t.rest.loc);
        return this.solver.cases(cases, rest, t.loc);
    }
    /**
     * The row `...r` splices: `r` names a union, as `{...r}` names a record. A name seen
     * nowhere else yet becomes a union over a new row.
     */
    private unionRow(spliced: Ty, loc: number): Ty {
        const t = this.solver.prune(spliced);
        if (t.tag === 'union') return t.row;
        if (t.tag === 'meta' && this.solver.rowKind(t.id) === undefined) {
            const row = this.solver.fresh() as Ty & { tag: 'meta' };
            this.solver.markRow(row, 'union', loc);
            this.solver.unify(t, union(row), loc);
            return row;
        }
        return this.error(
            'type-mismatch',
            loc,
            `Only a union can be spliced into a union, found ${printType(
                this.solver.resolve(t),
                undefined,
                this.options.linearTypes,
            )}`,
        );
    }
    private parameterAnnotation(t: Type, vars: Map<string, Ty>, closed = false): FlowTy {
        const outer = this.parameterEffects;
        this.parameterEffects = true;
        try {
            return this.annotation(t, vars, closed);
        } finally {
            this.parameterEffects = outer;
        }
    }
    /**
     * The effect variable of a written arrow, from its `!` terms. With none it is inferred;
     * with any, they are all it may perform.
     */
    private arrowEffects(t: Type & { type: 'fn' }, vars: Map<string, Ty>): number {
        const items = t.needs?.flatMap((item) => ('effects' in item ? [item] : [])) ?? [];
        const loc = t.loc ?? NOWHERE;
        if (!items.length) {
            // A declared type has no body to infer from.
            if (!this.inferOmitted)
                this.error(
                    'missing-effects',
                    loc,
                    'A function that a `:=` type holds must say what effects it has',
                );
            return freshEffect();
        }
        if (items.length > 1 && items.some((item) => !item.effects.length))
            this.error(
                'invalid-effects',
                items.find((item) => !item.effects.length)!.loc,
                '`![]` says there are no effects, so no other `!` term can be beside it',
            );
        return this.effectSet(
            items.flatMap((item) => item.effects),
            loc,
            vars,
        );
    }
    /** A variable limited to what the terms of one arrow or lens list. */
    private effectSet(terms: readonly EffectTerm[], loc: number, vars: Map<string, Ty>): number {
        // A declared type has no body to infer from.
        const declared = !this.inferOmitted;
        const names = new Set<string>(),
            variables = new Set<number>();
        let scope = this.effectVariables.get(vars);
        if (!scope) this.effectVariables.set(vars, (scope = new Map()));
        for (const term of terms) {
            const { name, loc } = term;
            const own = this.signatureTerms.has(term);
            const held = own ? this.signatureEffects : scope;
            if (/^[a-z_]/.test(name.text)) {
                if (declared)
                    this.error(
                        'open-effects',
                        loc,
                        `A \`:=\` type has no effect parameters, so \`!${name.text}\` cannot be used in what it holds`,
                    );
                let found = held.get(name.text);
                if (found === undefined) {
                    held.set(name.text, (found = freshEffect()));
                    if (own) this.solver.effects.rigid(found, name.text, loc);
                }
                variables.add(found);
            } else for (const effect of this.namedEffects(name, loc, new Set())) names.add(effect);
        }
        if (!names.size && variables.size === 1) return [...variables][0]!;
        const effects = freshEffect();
        for (const name of names) this.solver.effects.add(effects, name, NOWHERE);
        for (const variable of variables) this.solver.effects.include(variable, effects, NOWHERE);
        this.solver.effects.limit(effects, {
            names: [...names].sort(),
            vars: [...variables],
            loc,
            ...(this.parameterEffects ? { parameter: true as const } : {}),
        });
        return effects;
    }
    /** An effect, or those an alias such as `type Io = [Stdout, Stdin]` lists. */
    private namedEffects(name: Id, loc: number, seen: Set<string>): string[] {
        const definition =
            this.typeDefinitions.get(name.text) ?? this.options.aliasDefinitions?.get(name.text);
        if (definition?.kind === 'alias' && definition.effectId) return [definition.effectId];
        const aliased = this.options.effectAliases?.get(name.text);
        if (aliased) return [aliased];
        if (definition?.kind === 'alias' && !definition.params.length && !seen.has(name.text)) {
            seen.add(name.text);
            const body = definition.body;
            if (body.type === 'id') return this.namedEffects(body, loc, seen);
            if (body.type === 'union' && body.cases.every((c) => !c.args.length))
                return [
                    ...body.cases.flatMap((c) =>
                        this.namedEffects(
                            { type: 'id', text: c.effectReference ?? c.name, loc: c.loc },
                            loc,
                            new Set(seen),
                        ),
                    ),
                    ...(body.rest ? this.namedEffects(body.rest, loc, seen) : []),
                ];
        }
        return this.error('unknown-effect', loc, `Unknown effect ${name.text}`);
    }
    /** A declared type has no body to infer a lens's effects from either. */
    private requireLensEffects(lens: FlowTy, loc: number): void {
        if (!this.inferOmitted && !this.statedLensEffects.has(lens))
            this.error(
                'missing-effects',
                loc,
                'A lens in a function that a `:=` type holds must say what ending it may perform, as in `~A![]`',
            );
    }
    /**
     * A parameter of a written function type. In dual mode, as in a definition, an unmarked one
     * only reads its argument and a `mut` one takes ownership of it. A lens says so itself.
     */
    private parameterType(t: Type, vars: Map<string, Ty>, closed: boolean): FlowTy {
        const dual = this.options.linearTypes;
        if (t.type === 'mut') {
            if (!dual) this.error('dual-only', t.loc, '`mut` needs dual mode');
            return plain(this.valueAnnotation(t.value, vars, closed), OWNED);
        }
        const a = this.parameterAnnotation(t, vars, closed);
        if (a.tag === 'flow') {
            const owned = this.solver.lensOwnership(a.owned) === 'owned';
            if (!owned && this.statedLensEffects.has(a))
                this.error(
                    'invalid-effects',
                    t.loc ?? NOWHERE,
                    'A borrowed lens parameter is never ended by the function that takes it, so it has no effects; remove the `!` suffix, or write `mut ~A` if the function takes the lens',
                );
            if (owned) this.requireLensEffects(a, t.loc ?? NOWHERE);
        }
        if (!dual || a.tag !== 'plain') return a;
        return plain(a.value, isKinded(a.value) ? OWNED : SHARED);
    }
    /**
     * The result of a written function type. In dual mode an unmarked one is shared, so it
     * cannot be linear, and a `mut` one is the caller's. A lens says its own ownership, which
     * has to be the one its parameters give it.
     */
    private resultType(t: Type, args: FlowTy[], vars: Map<string, Ty>, closed: boolean): FlowTy {
        const dual = this.options.linearTypes;
        const loc = t.loc ?? NOWHERE;
        if (t.type === 'mut') {
            if (!dual) this.error('dual-only', loc, '`mut` needs dual mode');
            return plain(this.valueAnnotation(t.value, vars, closed), OWNED);
        }
        const result = this.annotation(t, vars, closed);
        if (result.tag === 'flow') {
            this.requireLensEffects(result, loc);
            const borrows = args.some(
                (a) => a.tag === 'flow' && this.solver.lensOwnership(a.owned) !== 'owned',
            );
            const owned = this.solver.lensOwnership(result.owned) === 'owned';
            if (owned === borrows)
                this.error(
                    'lens-ownership-mismatch',
                    loc,
                    borrows
                        ? 'This function borrows a lens, so the lens it returns is borrowed: write it without `mut`'
                        : 'This function borrows no lens, so the lens it returns is owned: write it `mut ~A`',
                );
            return result;
        }
        if (!dual) return result;
        // A kind that cannot be shared says the result is owned by itself.
        if (isKinded(result.value)) return result;
        this.sharedResult(result.value, loc);
        return plain(result.value, SHARED);
    }
    private sharedResult(type: Ty, loc: number): void {
        this.solver.require('Copyable', type, loc, [
            'linear-plain',
            'A result not written `mut` is shared, so it cannot be linear; write `=> mut T`',
        ]);
    }
    /** Whether an item of `={...}>` names particular entries, rather than a row variable. */
    private isClosedNeed(item: NeedsItem): boolean {
        if ('effects' in item) return true;
        if ('rest' in item) return false;
        return 'name' in item || !this.isRowName(item.include);
    }
    private isRowName(type: Type): type is Id {
        return (
            type.type === 'id' &&
            /^[a-z]/.test(type.text) &&
            !isBuiltinTypeName(type.text) &&
            !this.typeDefinitions.has(type.text)
        );
    }
    /** A throws row that nothing has said anything about yet. */
    private freshThrows(loc: number): Ty {
        const row = this.solver.fresh() as Ty & { tag: 'meta' };
        this.solver.markRow(row, 'union', loc);
        return row;
    }
    /**
     * `={...}>`. Records and fields are what a function needs, merged, with at most one row
     * variable. Unions are what it throws. Where there is a union, the unions are all it
     * throws; otherwise a row variable stands for what is needed and for what is thrown.
     */
    private effectsAnnotation(
        items: NeedsItem[],
        vars: Map<string, Ty>,
        closed: boolean,
    ): { needed: Ty; thrown?: Ty } {
        const entries: Need[] = [];
        let rest: Ty | undefined;
        /** The name of the row variable, which names a throws row too. */
        let variable: Id | undefined;
        const thrown: { row: Ty; loc: number }[] = [];
        const add = (name: string, type: Ty, loc: number) => {
            if (entries.some((e) => e.name === name))
                this.error('duplicate-dependency', loc, `The dependency ${name} is listed twice`);
            this.solver.selfContained(type, loc);
            entries.push({ name, type, from: loc });
        };
        const remainder = (id: Id) => {
            if (rest) this.error('invalid-needs', id.loc, 'At most one row variable can be listed');
            variable = id;
            rest =
                id.text === '_' && !closed
                    ? this.solver.fresh()
                    : this.valueAnnotation(id, vars, closed);
        };
        for (const item of items) {
            if ('effects' in item) continue;
            if ('rest' in item) remainder(item.rest);
            else if ('name' in item) {
                if (item.default !== undefined)
                    this.error(
                        'default-position',
                        item.default.loc,
                        'A dependency cannot have a default; field defaults are only allowed in a nominal record backing',
                    );
                add(item.name, this.valueAnnotation(item.type, vars, closed), item.loc);
            } else if (this.isRowName(item.include)) remainder(item.include);
            else {
                const type = this.solver.prune(this.valueAnnotation(item.include, vars, closed));
                if (type.tag === 'union') thrown.push({ row: type.row, loc: item.loc });
                else if (type.tag !== 'record' || type.rest)
                    this.error(
                        'invalid-needs',
                        item.loc,
                        'A list in `={...}>` names closed record types, fields, unions that are thrown, and one row variable',
                    );
                else type.fields.forEach((f) => add(f.name, f.type, item.loc));
            }
        }
        const needed = needs(entries, rest);
        if (thrown.length) return { needed, thrown: this.mergedThrows(thrown) };
        // A union declaration infers nothing, so there a variable only stands for needs.
        if (!variable || closed) return { needed };
        const key = `$throws:${variable.text}`;
        let row = variable.text === '_' ? undefined : vars.get(key);
        if (!row) {
            row = this.freshThrows(variable.loc);
            if (variable.text !== '_') vars.set(key, row);
        }
        return { needed, thrown: row };
    }
    /** Several unions as one throws row: no case twice, and at most one of them open. */
    private mergedThrows(unions: { row: Ty; loc: number }[]): Ty {
        if (unions.length === 1) return this.solver.prune(unions[0]!.row);
        const fields = new Map<string, Ty>();
        let rest: Ty | undefined;
        for (const { row, loc } of unions) {
            let t: Ty | undefined = this.solver.prune(row);
            if (t.tag === 'record') {
                for (const f of t.fields) {
                    if (fields.has(f.name))
                        this.error('duplicate-case', loc, `The error ${f.name} is listed twice`);
                    fields.set(f.name, f.type);
                }
                t = t.rest;
            }
            if (!t) continue;
            if (rest)
                this.error('invalid-needs', loc, 'At most one of the unions thrown can be open');
            rest = t;
        }
        return this.solver.row(
            [...fields].map(([name, type]) => ({ name, type })),
            rest,
            unions[0]!.loc,
            'union',
        );
    }
    /**
     * A throws row that only the signature's own arrow mentions brings nothing: no argument
     * can say what is in it.
     */
    private closeOwnVariable(signature: Ty, omitted: readonly number[]): void {
        const t = this.solver.prune(signature);
        const row = t.tag === 'fn' && t.throws && this.solver.prune(t.throws);
        const tail = row ? (row.tag === 'record' ? row.rest : row) : undefined;
        if (!tail || tail.tag !== 'meta' || omitted.includes(tail.id)) return;
        let uses = 0;
        mapType(this.solver.resolve(t), (v) => {
            if (v.tag === 'meta' && v.id === tail.id) uses++;
            return undefined;
        });
        if (uses === 1) this.solver.closeRow(tail, NOWHERE);
    }
    private valueAnnotation(t: Type, vars: Map<string, Ty>, closed = false): Ty {
        const a = this.annotation(t, vars, closed);
        if (a.tag !== 'plain')
            return this.error(
                'mode-mismatch',
                t.loc ?? NOWHERE,
                'Lens types are only allowed in function argument/result positions',
            );
        return a.value;
    }
    private uniqueFields<F extends { name: string; loc: number }>(fields: F[], loc: number): F[] {
        const seen = new Map<string, F>();
        for (const f of fields) {
            const first = seen.get(f.name);
            if (first)
                this.error(
                    'duplicate-field',
                    f.loc ?? loc,
                    `Duplicate record field ${f.name}`,
                    this.labelled(first, 'it is first here'),
                );
            seen.set(f.name, f);
        }
        return fields;
    }
    private components(type: Ty, count: number, loc: number): Ty[] {
        const items = Array.from({ length: count }, () => this.solver.fresh());
        this.solver.unify(type, tuple(...items), loc);
        return items;
    }
    private reserved(identity: string, loc: number): void {
        // A module graph names a declaration by its identity; the word is what was written.
        const name = decodeDeclarationIdentity(identity)?.path.join('.') ?? identity;
        if (name === 'try' || name === 'catch' || name === 'throw')
            this.error('reserved-word', loc, `\`${name}\` is a keyword, so it cannot be a name`);
    }
    /** `1.0` is a `Float`; `1` is whichever number its surroundings make it. */
    private numberLiteral(n: { int?: string; loc: number }): Ty {
        if (n.int === undefined) return con('Float');
        const type = this.solver.fresh();
        this.solver.markLiteral(type, n);
        this.solver.require('Numeric', type, n.loc, [
            'type-mismatch',
            'A number literal must be a number type',
        ]);
        this.integerLiterals.push({ digits: n.int, type, loc: n.loc });
        return type;
    }
    /**
     * Make each literal that nothing has decided an `Int`, apart from those whose type is in
     * `waiting`, which a signature may yet decide. A literal never makes a definition generic.
     */
    private defaultLiterals(waiting: ReadonlySet<number> = new Set()): void {
        for (const { type, loc } of this.integerLiterals) {
            const found = this.solver.prune(type);
            if (found.tag === 'meta' && !waiting.has(found.id))
                this.solver.unify(found, con('Int'), loc);
        }
    }
    /**
     * Check each literal against the type it has ended up with. `instance` says what a
     * signature made of a variable of the inferred type.
     */
    private checkLiterals(instance: (id: number) => Ty | undefined = () => undefined): void {
        for (const { digits, type, loc } of this.integerLiterals) {
            let found = this.solver.prune(type);
            const stated = found.tag === 'meta' ? instance(found.id) : undefined;
            if (stated) {
                found = this.solver.prune(stated);
                if (found.tag === 'meta') {
                    this.solver.unify(found, con('Int'), loc);
                    found = con('Int');
                }
            }
            const name = found.tag === 'con' ? found.name : undefined;
            if (name === 'Int') {
                const value = BigInt(digits);
                if (value < minInt || value > maxInt)
                    this.error('literal-range', loc, `${digits} does not fit in an Int`);
            } else if (name && isWordType(name)) {
                const value = BigInt(digits);
                if (value < 0n || value > maxWord(name))
                    this.error(
                        'literal-range',
                        loc,
                        `${digits} does not fit in a ${name}, which holds 0 to ${maxWord(name)}`,
                    );
            } else if (name === 'Float') {
                if (BigInt(Number(digits)) !== BigInt(digits))
                    this.error(
                        'literal-range',
                        loc,
                        `A Float cannot hold ${digits} exactly; write it with a point to accept the nearest Float`,
                    );
            } else if (found.tag === 'rigid')
                this.error(
                    'type-mismatch',
                    loc,
                    `The literal ${digits} is one particular number type, so its type cannot be a type parameter`,
                );
            else
                this.error(
                    'type-mismatch',
                    loc,
                    `Cannot use the number ${digits} as ${printType(
                        this.solver.resolve(found),
                        undefined,
                        this.options.linearTypes,
                    )}`,
                );
        }
    }
    private pattern(
        p: Pat,
        type: Ty,
        env: Env,
        source?: Binding,
        seen = new Map<string, Spot>(),
    ): void {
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
            this.requireRepresentation(type, p.loc);
        if (p.type === 'constructor') this.constructorFor(p, p.name, type);
        if (p.type === 'id') this.reserved(p.text, p.loc);
        this.record(p, plain(type));
        switch (p.type) {
            case 'id': {
                if (this.matchingFocus) return;
                if (seen.has(p.text))
                    this.error(
                        'duplicate-pattern',
                        p.loc,
                        `Duplicate pattern name ${p.text}`,
                        this.labelled(seen.get(p.text), 'it is first here'),
                    );
                seen.set(p.text, p);
                const b = source ? { ...source } : this.freshBinding(type);
                this.declare(b, p.text, p, source ? 'alias' : 'local');
                env.set(p.text, b);
                this.bindings.set(p, b);
                return;
            }
            case 'drop':
                return;
            case 'bool':
                this.expect(type, con('Bool'), p.loc, () => this.patternReason());
                return;
            case 'char':
                this.expect(type, con('Char'), p.loc, () => this.patternReason());
                return;
            case 'number':
                this.expect(type, this.numberLiteral(p), p.loc, () => this.patternReason());
                return;
            case 'string':
                this.expect(type, con('String'), p.loc, () => this.patternReason());
                return;
            case 'tuple': {
                this.matching(
                    () => this.patternReason(),
                    () => this.components(type, p.items.length, p.loc),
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
                const wrapper = this.recordType(p, type);
                let shape = type;
                if (wrapper) {
                    if (source)
                        this.error(
                            'unsupported-lens-pattern',
                            p.loc,
                            'Constructor aliases require restoration checking',
                        );
                    this.resolved.set(p, constructorKey(wrapper, wrapper));
                    shape = this.solver.fresh();
                    this.constructorType(wrapper, [shape], type, p.loc, p);
                }
                if (source && p.rest)
                    this.error(
                        'unsupported-lens-rest',
                        p.rest.loc,
                        'A lens pattern cannot bind `...rest`; name the fields it focuses',
                    );
                if (p.rest && p.rest.type !== 'id' && p.rest.type !== 'drop')
                    this.error('invalid-rest', p.rest.loc, '`...` takes a name or `_`');
                const fields = this.uniqueFields(p.fields, p.loc).map((f) => ({
                    ...f,
                    type: this.solver.fresh(),
                }));
                const types = fields.map((f) => ({ name: f.name, type: f.type }));
                // The fields the pattern does not name.
                const tail = p.exact ? undefined : this.solver.fresh();
                const matched = this.solver.row(types, tail, p.loc);
                try {
                    this.expect(shape, matched, p.loc, () => this.patternReason());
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
                this.constructorFor(p, p.name, type);
                this.constructorType(p.name, args, type, p.loc, p);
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
    private dropped(type: Ty, loc: number, message: string): void {
        if (this.options.linearTypes)
            this.solver.require('Droppable', type, loc, ['linear-unconsumed', message]);
    }
    /**
     * Rebuild a case a borrowed match took apart. The value goes back with the type it had,
     * the other cases of an open union included, so what the case holds keeps its types.
     */
    private restoreCase(name: string, args: Ty[], type: Ty, loc: number): Ty {
        const matched = this.solver.prune(type);
        const row = matched.tag === 'union' && this.solver.prune(matched.row);
        const payload =
            row && row.tag === 'record'
                ? this.solver.prune(row.fields.find((f) => f.name === name)!.type)
                : undefined;
        if (payload?.tag !== 'tuple') throw new Error(`Rebuilt case ${name} was never matched`);
        args.forEach((a, i) => {
            try {
                this.solver.unify(payload.items[i]!, a, loc);
            } catch (e) {
                explainMismatch(this.solver, e, () => ({
                    subject: 'what the case holds',
                    expected: 0,
                    sentence: (held, put) => `it holds \`${held}\`, and would hold \`${put}\``,
                }));
                if (e instanceof TypeDiagnostic && e.code === 'type-mismatch')
                    this.error(
                        'union-borrow-retype',
                        loc,
                        `A borrowed match cannot change the types a case of a structural union holds, and this changes ${name}: ${e.message}`,
                    );
                throw e;
            }
        });
        return type;
    }
    /**
     * The declared constructor that `node`, which writes the tag `name`, builds or matches.
     * Without one it is a case of a structural union.
     */
    private constructorFor(
        node: { of?: Id; loc?: number },
        name: string,
        /** What is already known of the type the node builds or matches. */
        expected?: Hint,
    ): string | undefined {
        // The first to ask knows what is expected there, so what it decides stands.
        if (this.resolved.has(node)) return this.resolved.get(node);
        const key = node.of
            ? this.qualified(node.of, name, !!(node as { wrapper?: true }).wrapper)
            : this.bare(node, name, expected);
        this.resolved.set(node, key);
        return key;
    }
    /**
     * A tag written without a type. It belongs to the `:=` type that is already expected, or
     * that another arm of the same match names. Otherwise it is structural, apart from the
     * prelude's `Some` and `None`.
     */
    private bare(node: { loc?: number }, name: string, expected: Hint): string | undefined {
        this.requireRepresentation(knownHint(this.solver, expected), node.loc ?? NOWHERE);
        this.requireRepresentation(this.patternHints.get(node)?.type, node.loc ?? NOWHERE);
        // List syntax, which `[]`, `[x]` and `[x, ...rest]` are, always means `List`.
        if (name === 'nil' || name === 'cons') return constructorKey('List', name);
        const context = knownHint(this.solver, expected);
        const hint = context
            ? context.tag === 'con' && this.nominalUnion(context.name)
                ? { type: context.name }
                : undefined
            : this.patternHints.get(node);
        if (hint) {
            const key = constructorKey(hint.type, name);
            if (this.constructors.has(key)) return key;
            return this.missingCase(hint.type, name, node.loc ?? NOWHERE, hint.tag);
        }
        if (context) return undefined;
        // With nothing to say what they are, these are an `Option`'s.
        const fallback = constructorKey(preludeDefaults[name] ?? '', name);
        return this.constructors.has(fallback) ? fallback : undefined;
    }
    /**
     * Imported opaque identities are abstract in the source view. Full definitions only
     * enter inference in their declaring file; compiler layout metadata never grants access.
     */
    private requireRepresentation(type: Ty | string | undefined, loc: number): void {
        const t = typeof type === 'string' ? con(type) : type && this.solver.shape(type);
        if (t?.tag !== 'con') return;
        const definition = this.typeDefinitions.get(t.name);
        if (definition?.kind !== 'abstract') return;
        const error = new TypeDiagnostic(
            'opaque-representation',
            loc,
            `The representation of opaque type ${t.name} is private to its declaring module`,
        );
        if (definition.declaration)
            error.related.push({
                ...definition.declaration,
                label: 'opaque type declared here',
                hideSource: true,
            });
        throw error;
    }
    private nominalRecord(name: string): NominalDefinition | undefined {
        const definition = this.typeDefinitions.get(name);
        return definition?.kind === 'nominal' &&
            definition.wraps &&
            definition.backing.tag === 'record'
            ? definition
            : undefined;
    }
    /**
     * The \`:=\` type over a record that a record written at \`node\` belongs to, if it is
     * already expected there or another arm of the match names it.
     */
    private recordType(node: { loc?: number }, expected: Hint): string | undefined {
        const context = knownHint(this.solver, expected);
        const name = context
            ? context.tag === 'con'
                ? context.name
                : undefined
            : this.patternHints.get(node)?.type;
        this.requireRepresentation(name, node.loc ?? NOWHERE);
        return name !== undefined && this.nominalRecord(name) ? name : undefined;
    }
    /**
     * A record built with a spread cannot yet lean on defaults: the spread's field set has
     * to be statically known for that. Refuse only a defaulted field the expression neither
     * writes nor certainly receives from a closed spread.
     */
    private refuseSpreadDefaults(n: Linear & { type: 'constructor' }): void {
        if (!(n as { wrapper?: true }).wrapper) return;
        const key = this.resolved.get(n);
        const name = key ? typeOf(key) : undefined;
        const definition = name ? this.typeDefinitions.get(name) : undefined;
        if (definition?.kind !== 'nominal' || !definition.defaults) return;
        const update = n.args.find((arg) => arg.type === 'update');
        if (update?.type !== 'update') return;
        const provided = new Set<string>();
        for (const item of update.items)
            if (item.kind === 'field' && item.name) provided.add(item.name);
        const type = this.valueTypes.get(update);
        const record = type && this.solver.prune(type);
        if (record?.tag === 'record') for (const f of record.fields) provided.add(f.name);
        const missing = Object.keys(definition.defaults).filter((field) => !provided.has(field));
        if (!missing.length) return;
        this.error(
            'default-spread',
            update.loc,
            `A record built with \`...\` cannot rely on field defaults yet; give ${listed(
                missing.map((field) => `\`${field}\``),
                'and',
            )} explicitly`,
        );
    }
    private nominalUnion(name: string): NominalDefinition | undefined {
        const definition = this.typeDefinitions.get(name);
        return definition?.kind === 'nominal' && !definition.wraps ? definition : undefined;
    }
    private casesOf(type: string): string[] {
        return [...this.constructors.keys()].filter((k) => typeOf(k) === type).map(tagOf);
    }
    /** `byDefault` is the tag whose prelude default is why `type` was expected. */
    private missingCase(type: string, name: string, loc: number, byDefault?: string): never {
        const tags = this.casesOf(type);
        return this.error(
            'unknown-constructor',
            loc,
            `${type} has no case ${name}; it has ${tags.join(', ')}${this.meant(name, tags)}${
                byDefault
                    ? `. The bare \`${byDefault}\` of another arm makes this a match on an \`${type}\`; a signature can say it is something else`
                    : ''
            }`,
        );
    }
    /**
     * Before any arm of a match is checked: where one pattern names the type matched there,
     * the bare patterns at the same position mean its cases. Each position is judged apart
     * from the others.
     */
    private hintPatterns(patterns: (Pat | undefined)[]): void {
        let at = patterns.map((p) => (p?.type === 'lens' || p?.type === 'others' ? p.inner : p));
        const constructors = at.flatMap((p) => (p?.type === 'constructor' ? [p] : []));
        let named: (Pat & { type: 'constructor' }) | undefined;
        for (const p of constructors) {
            if (!p.of) continue;
            if (named && named.of!.text !== p.of.text)
                this.error(
                    'conflicting-qualified',
                    p.of.loc,
                    `This pattern names ${p.of.text}, but another arm of the match names ${
                        named.of!.text
                    } for the same value`,
                    { at: named.of!, label: `${named.of!.text} is named here` },
                );
            named = p;
        }
        // A match whose only hint is a `None` arm is a match on an `Option`.
        const byDefault = constructors.find((p) => preludeDefaults[p.name] !== undefined)?.name;
        const hint = named
            ? { type: named.of!.text }
            : byDefault !== undefined && this.casesOf(preludeDefaults[byDefault]!).length
              ? { type: preludeDefaults[byDefault]!, tag: byDefault }
              : undefined;
        if (hint)
            for (const p of at)
                if ((p?.type === 'constructor' && !p.of) || p?.type === 'record')
                    this.patternHints.set(p, hint);
        at = at.map((p) => this.wrappedPattern(p));
        const cases = at.flatMap((p) => (p?.type === 'constructor' ? [p] : []));
        for (const name of new Set(cases.map((p) => p.name))) {
            const same = cases.filter((p) => p.name === name);
            const arity = Math.max(...same.map((p) => p.args.length));
            for (let i = 0; i < arity; i++) this.hintPatterns(same.map((p) => p.args[i]));
        }
        const tuples = at.flatMap((p) => (p?.type === 'tuple' ? [p] : []));
        const width = Math.max(0, ...tuples.map((p) => p.items.length));
        for (let i = 0; i < width; i++) this.hintPatterns(tuples.map((p) => p.items[i]));
        const records = at.flatMap((p) => (p?.type === 'record' ? [p] : []));
        for (const name of new Set(records.flatMap((p) => p.fields.map((f) => f.name))))
            this.hintPatterns(records.map((p) => p.fields.find((f) => f.name === name)?.pat));
    }
    /** How a value of the nominal type `type` is built and matched. */
    private writtenAs(type: string, wraps: boolean): string {
        return wraps
            ? `${type} wraps one value, so it is written \`${type}.(x)\`, or \`${type}.{...}\` for a record`
            : `${type} is built from its cases, as in \`${type}.${this.casesOf(type)[0]}\``;
    }
    /** `Color.Red`: the case `Red` of the type `Color`. */
    private qualified(of: Id, name: string, wrapper: boolean): string {
        // `G.Id(x)` reads as a case of `G`, where it has none, but `G.Id` may be a type.
        this.requireRepresentation(of.text, of.loc);
        const full = `${of.text}.${name}`;
        this.requireRepresentation(full, of.loc);
        const nested = this.typeDefinitions.get(full);
        if (
            !wrapper &&
            nested?.kind === 'nominal' &&
            !this.constructors.has(constructorKey(of.text, name))
        )
            this.error('wrapper-form', of.loc, this.writtenAs(full, !!nested.wraps));
        const definition = this.typeDefinitions.get(of.text);
        const wraps = definition?.kind === 'nominal' && !!definition.wraps;
        if (definition?.kind === 'nominal' && wrapper !== wraps)
            this.error('wrapper-form', of.loc, this.writtenAs(of.text, wraps));
        if (definition?.kind === 'alias')
            this.error(
                'not-nominal',
                of.loc,
                `${of.text} is an alias, so its cases are written without it; declare it with \`:=\` to make it a type of its own`,
            );
        const key = constructorKey(of.text, name);
        if (this.constructors.has(key)) return key;
        if (!this.casesOf(of.text).length)
            this.error(
                'unknown-type',
                of.loc,
                `Unknown type ${of.text}${this.meant(of.text, this.typeDefinitions.keys())}`,
            );
        return this.missingCase(of.text, name, of.loc);
    }
    /** What each argument of the constructor is expected to be. */
    private payloadHints(
        node: { of?: Id },
        name: string,
        expected: Hint,
    ): (index: number, earlier: readonly Ty[]) => Hint {
        const key = this.constructorFor(node, name, expected);
        if (key) return payloadMatcher(this.solver, this.constructors.get(key)!, expected).at;
        const items = caseHints(this.solver, expected, name);
        return (index) => items?.[index];
    }
    /**
     * What an expected structural union says a case holds states the kind of any function in
     * it, as a declared constructor does.
     */
    private fitPayload(node: object, name: string, args: Ty[], expected: Hint): Ty[] {
        if (this.resolved.get(node)) return args;
        const items = caseHints(this.solver, expected, name);
        return items ? args.map((a, i) => this.fitKind(a, items[i])) : args;
    }
    /** Returns whether `name` is declared; an undeclared one makes `result` a structural union. */
    private constructorType(
        name: string,
        args: Ty[],
        result: Ty,
        loc: number,
        node: object,
        /** The other cases of a structural union, if some other type must share them. */
        rest: Ty = this.solver.fresh(),
    ): boolean {
        const key = this.constructorFor(node as { of?: Id }, name);
        if (!key) {
            // Only a capitalized name is taken as new, so a misspelled `cons` is not one.
            if (!/^[A-Z]/.test(name))
                this.error(
                    'unknown-constructor',
                    loc,
                    `Unknown constructor ${name}${this.meant(
                        name,
                        this.solver.declaredConstructors,
                    )}`,
                );
            this.solver.unify(result, this.solver.cases([{ name, args }], rest, loc), loc);
            return false;
        }
        const instance = this.instantiate(key, this.constructors.get(key)!, node, true);
        const made = this.solver.prune(instance);
        const used = fn(
            args.map((a, i) => {
                const field = made.tag === 'fn' ? made.args[i] : undefined;
                return plain(
                    field?.tag === 'plain' ? this.fitKind(a, field.value) : a,
                    this.solver.freshMode(),
                );
            }),
            plain(result),
        ) as Ty & { tag: 'fn' };
        try {
            this.matching(
                ({ path }) => {
                    const step = path[0],
                        known = this.solver.prune(instance);
                    if (known.tag !== 'fn' || !step) return undefined;
                    const value = (t: FlowTy) => (t.tag === 'plain' ? t.value : t.read);
                    if (step.kind === 'parameter')
                        return {
                            subject:
                                name === 'cons'
                                    ? ['this element of the list', 'the rest of the list'][
                                          step.index
                                      ]!
                                    : `argument ${step.index + 1} of \`${name}\``,
                            expected: 0,
                            at: (node as { args?: Spot[] }).args?.[step.index],
                            within: {
                                whole: [value(known.args[step.index]!), args[step.index]!],
                                steps: 1,
                            },
                        };
                    return {
                        subject: `\`${name}\``,
                        expected: 1,
                        sentence: (needed, made) =>
                            `\`${name}\` makes \`${made}\`, but \`${needed}\` is needed here`,
                        within: { whole: [value(known.result), result], steps: 1 },
                    };
                },
                () => this.solver.unify(instance, used, loc),
            );
        } catch (e) {
            if (e instanceof TypeDiagnostic && e.code === 'arity-mismatch' && made.tag === 'fn') {
                const count = made.args.length;
                e.message = `\`${name}\` takes ${count} argument${
                    count === 1 ? '' : 's'
                }, but is given ${args.length}`;
            }
            throw e;
        }
        return true;
    }
    /** Close inferred union shapes, then independently validate whole-pattern coverage. */
    private closeMatch(patterns: (Pat | undefined)[], loc: number, caught = false): void {
        this.closeShape(patterns, loc, caught);
        if (caught) return;
        const first = patterns.find((p) => p !== undefined);
        const root = first?.type === 'lens' ? first.inner : first;
        const type = root && this.types.get(root);
        if (!type) return;
        const value = type.tag === 'plain' ? type.value : type.read;
        this.deferred.push(() => {
            if (
                !coversPatterns(
                    sourceDomain(value, (t) => this.solver.resolve(t), this.declared),
                    patterns.map(sourcePattern),
                )
            )
                this.error(
                    'non-exhaustive-match',
                    loc,
                    'These patterns do not cover every value; add a catch-all or use an irrefutable binding',
                );
        });
    }
    private coveredCases(type: Ty, patterns: Pat[]): Set<string> {
        return coveredConstructors(
            sourceDomain(type, (t) => this.solver.resolve(t), this.declared),
            patterns.map(sourcePattern),
        );
    }
    /** Infer each union position's accepted tags without treating that as a coverage proof. */
    private closeShape(patterns: (Pat | undefined)[], loc: number, caught = false): void {
        // What a wrapper holds is judged as the whole of its position: there is one shape.
        const at = patterns.map((p) => this.wrappedPattern(p?.type === 'lens' ? p.inner : p));
        const open =
            caught ||
            at.some((p) => !p || p.type === 'id' || p.type === 'drop' || p.type === 'others');
        const constructors = at.flatMap((p) => (p?.type === 'constructor' ? [p] : []));
        if (constructors.length) {
            const type = this.types.get(constructors[0]!);
            const t = type?.tag === 'plain' && this.solver.prune(type.value);
            const handled = new Set(constructors.map((p) => p.name));
            if (!open && t && t.tag === 'union')
                this.closeUnion(t, handled, constructors[0]!.loc ?? loc);
            if (!open && t && t.tag === 'con')
                this.closeNominal(t, handled, constructors[0]!.loc ?? loc);
            for (const name of new Set(constructors.map((p) => p.name))) {
                const named = constructors.filter((p) => p.name === name);
                named[0]!.args.forEach((_, i) =>
                    this.closeShape(
                        named.map((p) => p.args[i]),
                        loc,
                        open,
                    ),
                );
            }
        }
        const tuples = at.flatMap((p) => (p?.type === 'tuple' ? [p] : []));
        tuples[0]?.items.forEach((_, i) =>
            this.closeShape(
                tuples.map((p) => p.items[i]),
                loc,
                open,
            ),
        );
        const records = at.flatMap((p) => (p?.type === 'record' ? [p] : []));
        for (const name of new Set(records.flatMap((p) => p.fields.map((f) => f.name))))
            this.closeShape(
                // A record pattern that does not name a field matches anything there.
                records.map((p) => p.fields.find((f) => f.name === name)?.pat),
                loc,
                open,
            );
    }
    /** `UserId.(p)` as `p`, and any other pattern as it is. */
    private wrappedPattern(p: Pat | undefined): Pat | undefined {
        return p?.type === 'constructor' && p.wrapper ? this.wrappedPattern(p.args[0]) : p;
    }
    /** The pattern of arm `at` of a match on a value of type `scrutinee`. */
    private armPattern(arms: { pat: Pat }[], at: number, scrutinee: Ty, env: Env): void {
        const pat = arms[at]!.pat;
        if (pat.type !== 'others') return this.pattern(pat, scrutinee, env);
        if (at !== arms.length - 1)
            this.error('invalid-rest', pat.loc, 'A `...rest` arm must be the last one');
        if (pat.inner.type !== 'id' && pat.inner.type !== 'drop')
            this.error('invalid-rest', pat.loc, '`...` takes a name or `_`');
        this.requireRepresentation(scrutinee, pat.loc);
        this.record(pat, plain(scrutinee));
        // A case is handled if an arm takes it whatever it holds.
        const handled = this.coveredCases(
            scrutinee,
            arms.slice(0, at).map((arm) => arm.pat),
        );
        this.pattern(pat.inner, this.otherCases(scrutinee, handled, pat.loc), env);
    }
    /** The cases of a `:=` type over a union other than `handled`, as a structural union. */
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
                    this.solver.instantiate(this.constructors.get(constructorKey(type.name, tag))!),
                );
                if (made.tag !== 'fn') throw new Error(`Constructor ${tag} is no function`);
                this.solver.unify(valueOf(made.result)!, type, loc);
                return { name: tag, args: made.args.map((a) => valueOf(a)!) };
            });
        return this.solver.cases(cases, undefined, loc);
    }
    /**
     * What a `...rest` arm binds: the structural union `type` without the cases in
     * `handled`, which it is known to list. A `:=` type over a union is unwrapped first.
     */
    private otherCases(type: Ty, handled: Set<string>, loc: number): Ty {
        this.requireRepresentation(type, loc);
        let t = this.solver.shape(type);
        const definition = t.tag === 'con' ? this.nominalUnion(t.name) : undefined;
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
                    undefined,
                    this.options.linearTypes,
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
    /** A match on a `:=` type over a union handles every case it declares. */
    private closeNominal(type: Ty & { tag: 'con' }, handled: Set<string>, loc: number): void {
        const definition = this.typeDefinitions.get(type.name);
        if (definition?.kind !== 'nominal') return;
        const missing = definition.cases.filter((c) => !handled.has(c));
        if (missing.length)
            this.error(
                'non-exhaustive-match',
                loc,
                `This match does not handle ${missing.join(', ')} of ${
                    type.name
                }; add an arm for it, or a catch-all`,
            );
    }
    /** Nothing handles another case of `type`, so it has no cases but those in `handled`. */
    private closeUnion(type: Ty & { tag: 'union' }, handled: Set<string>, loc: number): void {
        const shown = () =>
            printType(this.solver.resolve(type), undefined, this.options.linearTypes);
        let row: Ty | undefined = this.solver.prune(type.row);
        if (row.tag === 'record') {
            const missing = row.fields.filter((f) => !handled.has(f.name)).map((f) => f.name);
            if (missing.length)
                this.error(
                    'non-exhaustive-match',
                    loc,
                    `This match does not handle ${missing.join(
                        ', ',
                    )} of ${shown()}; add an arm for it, or a catch-all`,
                );
            row = row.rest && this.solver.prune(row.rest);
        }
        if (row && !this.solver.closeRow(row, loc))
            this.error(
                'non-exhaustive-match',
                loc,
                `${shown()} may have cases this match does not handle; add a catch-all`,
            );
    }
    private modeOf(n: object): Ty {
        return this.modes.get(n) ?? OWNED;
    }
    /**
     * `value` goes into owned storage: an undecided mode (a call whose callee is not known yet)
     * must turn out owned, and a shared one is an error.
     */
    private requireOwned(value: object, loc: number, message: string): void {
        const mode = this.modeOf(value);
        if (this.solver.modeOf(mode) === 'unknown') this.solver.unifyMode(mode, OWNED, loc);
        if (this.solver.modeOf(mode) === 'shared') this.error('shared-into-mut', loc, message);
    }
    /** A value is shared when it is a plain read, or an aggregate or branch that holds one. */
    private expressionMode(n: Linear): Ty {
        const join = (parts: object[]): Ty => {
            const modes = parts.map((p) => this.modeOf(p));
            if (modes.some((m) => this.solver.modeOf(m) === 'shared')) return SHARED;
            // While a part is undecided so is the whole, and they decide together: what
            // writes to the whole must not find later that a part was shared.
            const [first, ...rest] = modes.filter((m) => this.solver.modeOf(m) === 'unknown');
            for (const m of rest) this.solver.unifyMode(first!, m, n.loc);
            return first ?? OWNED;
        };
        switch (n.type) {
            case 'apply':
                return this.resultModes.get(n) ?? OWNED;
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
                return this.modeOf(n.body);
            case 'need':
                // A plain binding's reads are shared; a dependency is read the same way.
                return this.options.linearTypes ? SHARED : OWNED;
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
    private linear(n: Linear, env: Env, expected?: Hint): Ty {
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
            // What is read or returned may go where a function that does more is expected.
            const t =
                !called && /^(id|op|field|need|apply|index)$/.test(n.type)
                    ? this.solver.relaxEffects(converted, n.loc)
                    : converted;
            if (n.type === 'let') this.callsOnce.set(n, this.callsOnce.get(n.body));
            if (n.type === 'tuple' && n.items.length === 1)
                this.callsOnce.set(n, this.callsOnce.get(n.items[0]!));
            const mode = this.expressionMode(n);
            this.modes.set(n, mode);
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
    /** Where recovery may start looking for what to replace: the innermost node wins. */
    private locate(error: unknown, node: object): void {
        if (!(error instanceof TypeDiagnostic) || error.site) return;
        error.site = node;
        if (this.trapped) error.dead = true;
    }
    /** Do `work`, whose mistakes are in `node` rather than in what is around it. */
    private within<T>(node: object, work: () => T): T {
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
        this.modes.set(n, mode);
        this.valueTypes.set(n, t);
        this.record(n, plain(t, mode));
        this.builder.traps.push({ node: this.builder.node(n), diagnostic });
        return t;
    }
    /**
     * In a retry, hold each expression a function returns to a result type that is already
     * fully known, so that a disagreement is found at the arm that has it.
     */
    private expectTails(body: Linear, wanted: Ty): void {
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
                this.callsOnce.set(
                    n,
                    b.scheme?.callsOnce ?? (!b.path.length ? b.root.callsOnce : undefined),
                );
                if (!b.scheme) return this.consume(b, n.loc);
                const instance = this.instantiate(n.text, b.scheme, n);
                return n === this.callee || this.memberAt(n) ? instance : this.widen(instance);
            }
            case 'number':
                return this.numberLiteral(n);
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
                this.uniqueFields(n.fields, n.loc);
                const wrapper = this.recordType(n, expected),
                    key = wrapper && constructorKey(wrapper, wrapper);
                if (key) this.resolved.set(n, key);
                const backing = key
                    ? payloadMatcher(this.solver, this.constructors.get(key)!, expected).at(0, [])
                    : expected;
                const values = this.operands(
                    n.fields.map((f) => f.value),
                    env,
                    (i) => fieldHint(this.solver, backing, n.fields[i]!.name),
                );
                const written = new Set(n.fields.map((f) => f.name));
                // A nominal record fills the fields it omits from the type's own defaults,
                // whether it is written bare here or inside an explicit `Name.{...}` wrapper.
                const nominalName = wrapper ?? this.recordNominal.get(n);
                const definition = nominalName ? this.typeDefinitions.get(nominalName) : undefined;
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
                this.constructorType(wrapper, [made], result, n.loc, n);
                return result;
            }
            case 'update':
                return this.update(n, env);
            case 'need': {
                const type = this.solver.requireEntry(this.ambient, n.name, n.loc);
                this.copyableDependency(type, n.loc);
                return type;
            }
            case 'inject': {
                const entry = this.bindNeeds(this.linear(n.value, env), n.value.loc);
                this.solver.selfContained(entry, n.value.loc);
                if (this.options.linearTypes) this.copyableDependency(entry, n.value.loc);
                else this.onlyTopLevelFunctions(n.value, entry, env);
                const outer = this.ambient;
                // In front of any outer entry of the same name, which it hides.
                this.ambient = needs([{ name: n.name, type: entry }], outer);
                const supplied = this.injected,
                    effectful = this.injectedEffects;
                this.injected = new Map(supplied).set(n.name, this.passedValues(n.value, entry));
                this.injectedEffects = new Map(effectful).set(
                    n.name,
                    this.effectValues(n.value, entry),
                );
                try {
                    return this.linear(n.body, env, expected);
                } finally {
                    this.ambient = outer;
                    this.injected = supplied;
                    this.injectedEffects = effectful;
                }
            }
            case 'constructor': {
                if ((n as { wrapper?: true }).wrapper) {
                    const key = this.constructorFor(n, n.name, expected);
                    const name = key ? typeOf(key) : undefined;
                    // The record inside `Name.{...}` fills that type's defaults, not the node.
                    if (name && n.args.length === 1 && n.args[0]!.type === 'record')
                        this.recordNominal.set(n.args[0]!, name);
                }
                const args = this.operands(n.args, env, this.payloadHints(n, n.name, expected));
                this.refuseSpreadDefaults(n);
                const result = this.solver.fresh();
                this.constructorType(
                    n.name,
                    this.fitPayload(n, n.name, args, expected),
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
                                ? this.typedBy(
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
                return this.consume(b, n.loc);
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
                        'bind it with `let mut` first, then read it through a lens, as in `!v[i]`',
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
                return this.call(n, env, false).read;
            case 'assign': {
                const view = this.lens(n.lens, env);
                this.requireReplaceable(view, n.loc, 'assign to it');
                const states = view.targets.map((b) => this.revision(b));
                const value = this.linear(
                    n.value,
                    env,
                    this.declaredPart(view.targets, n.lens) ?? view.read,
                );
                this.requireOwned(
                    n.value,
                    n.value.loc,
                    'A plain (shared) value cannot be assigned into `mut` storage; `dup(x)` it first',
                );
                if (
                    n.lens.type !== 'id' &&
                    n.lens.type !== 'field' &&
                    n.lens.type !== 'tuple' &&
                    view.targets.some((b, i) => this.revision(b) !== states[i])
                )
                    this.error(
                        'alias-conflict',
                        n.loc,
                        'Assignment RHS changes the owner of an active computed lens',
                    );
                const previous = view.read;
                const target =
                    n.lens.type === 'id' ? this.lookup(env, n.lens.text, n.loc) : undefined;
                if (target && !target.path.length) this.callsOnce.set(n, target.root.callsOnce);
                this.matching(
                    () => ({
                        subject: 'the value assigned here',
                        expected: 0,
                        at: n.value,
                    }),
                    () => view.put(value),
                );
                if (target && !target.path.length)
                    target.root.callsOnce = this.callsOnce.get(n.value);
                if (this.hasOpened(previous)) {
                    if (n.lens.type !== 'id' && n.lens.type !== 'field')
                        this.error(
                            'partial-assign',
                            n.loc,
                            'Part of what this assigns over was moved out; assign to it by its own name',
                        );
                    this.dropped(
                        previous,
                        n.loc,
                        'This assignment drops what is left of the old value, so it cannot be linear',
                    );
                    this.builder.discards.push(this.builder.node(n));
                    return tuple();
                }
                return previous;
            }
            case 'let':
                return this.letBody(n, env, false, expected) as Ty;
            case 'fn':
                return this.lambda(n, env, expected);
            case 'case':
                return this.caseBody(n, env, expected);
            case 'throw':
                return this.throwValue(n, env);
            case 'try':
                return this.tryBody(n, env, expected);
        }
    }
    private throwValue(n: Linear & { type: 'throw' }, env: Env): Ty {
        // What is thrown is structural, so a bare tag here is too.
        const value = this.linear(n.value, env, union(this.solver.fresh()));
        let t = this.solver.shape(value);
        if (t.tag === 'meta') {
            this.expect(t, union(this.throws.freshRow(n.loc)), n.loc, () => ({
                subject: 'what `throw` throws',
                expected: 1,
            }));
            t = this.solver.prune(value);
        }
        if (t.tag !== 'union') {
            const shown = printType(this.solver.resolve(t), undefined, this.options.linearTypes);
            return this.error(
                'throw-not-union',
                n.loc,
                t.tag === 'con' && this.typeDefinitions.get(t.name)?.kind === 'nominal'
                    ? `${shown} is a type of its own, so it cannot be thrown; wrap it in a case of its own, as in \`throw Failed(e)\``
                    : `Only a structural union can be thrown, and this is ${shown}`,
            );
        }
        this.throws.include(this.sink, t.row, n.loc, { kind: 'throw' });
        this.throwPoint(t.row, n.loc, '`throw`');
        this.diverged = true;
        // Nothing comes back, so this stands for any type.
        return this.solver.fresh();
    }
    /** `try body catch {...}`: the arms match a union of everything the body can throw. */
    private tryBody(n: Linear & { type: 'try' }, env: Env, expected?: Hint): Ty {
        const surrounding = this.sink,
            thrown: Sink = { ...this.throws.sink(), caught: true },
            result = this.solver.fresh(),
            caught = union(thrown.row);
        if (!n.cases.length) this.error('empty-case', n.loc, '`catch` requires at least one arm');
        const roots = [...new Set([...env.values()].map((b) => b.root))];
        /** The state each arm starts in: what the throws in the body leave. */
        let found = roots.map((r) => this.pathState(r));
        /** A body that traps may have lost the throws the arms are for. */
        let unfinished = false;
        this.joinArms(n, env, roots, [
            {
                node: n.body,
                run: () => {
                    this.sink = thrown;
                    const handler = this.newHandler(this.inScope());
                    const uses = this.recursiveUses.length;
                    try {
                        const found = this.linear(n.body, env, expected);
                        if (!this.trapped) this.solver.unify(result, found, n.body.loc);
                        const callee = this.recursiveUses[uses];
                        if (callee)
                            for (const { pat } of n.cases)
                                if (pat.type === 'constructor' && !this.group.caught.has(pat.name))
                                    this.group.caught.set(pat.name, {
                                        caller: this.selfName!,
                                        callee: callee.selfName!,
                                    });
                    } finally {
                        this.sink = surrounding;
                        this.handlers.pop();
                    }
                    // Arms may then name cases that nothing left in the body throws.
                    if (this.trapped) this.includeNamed(thrown, n.cases);
                    unfinished = this.trapped;
                    this.settleTry(thrown);
                    found = this.caughtState(handler, roots, found, n.loc);
                },
            },
            ...n.cases.map((arm, at) => ({
                node: arm.body,
                start: () => found,
                run: () => {
                    if (!unfinished) this.requireCatchable(arm.pat, thrown);
                    const sub = new Map(env);
                    this.armPattern(n.cases, at, caught, sub);
                    const wanted = either(this.solver, expected, result);
                    const value = this.linear(arm.body, sub, wanted);
                    if (!this.trapped)
                        this.within(arm.body, () =>
                            this.expect(result, value, arm.body.loc, () => ({
                                subject: 'this arm of the `catch`',
                                expected: 0,
                                related: this.typedBy(
                                    n.body,
                                    (type) => `the \`try\` gives \`${type}\``,
                                ),
                            })),
                        );
                    this.bindingScope(arm, sub);
                },
            })),
        ]);
        // A catch is never closed: what its arms do not match is thrown on.
        this.closeMatch(
            n.cases.map((arm) => arm.pat),
            n.loc,
            true,
        );
        // What is thrown on leaves from the state the arms start in.
        const after = roots.map((r) => this.pathState(r));
        const joined = this.builder.branches.at(-1)!;
        this.restorePaths(roots, found);
        joined.caught = this.states(env);
        this.rethrow(n, thrown, surrounding);
        this.restorePaths(roots, after);
        return result;
    }
    /** Have `thrown` hold each case the arms name, whether or not anything throws it. */
    private includeNamed(thrown: Sink, arms: readonly { pat: Pat }[]): void {
        for (const { pat } of arms) {
            if (pat.type !== 'constructor' || pat.of) continue;
            const row = this.solver.prune(thrown.row);
            if (row.tag === 'record' && row.fields.some((f) => f.name === pat.name)) continue;
            const held = tuple(...pat.args.map(() => this.solver.fresh()));
            this.throws.include(thrown, record([{ name: pat.name, type: held }]), pat.loc, {
                kind: 'throw',
            });
        }
    }
    /**
     * What a `catch` finds: the places that outlive its `try`, as the throws that reach it
     * leave them. A place one throw emptied is empty, so what another left there is lost.
     */
    private caughtState(
        handler: Handler<Root>,
        roots: Root[],
        entry: PathState[],
        loc: number,
    ): PathState[] {
        const reaching = handler.points
            .filter((point) => !this.neverThrows(point.row))
            .map((point) => {
                const { states } = this.unwound(point, handler);
                return {
                    point,
                    states: roots.map((root, i): PathState => {
                        const state = states.get(root);
                        if (!state) return entry[i]!;
                        return {
                            type: state.type,
                            empty: state.empty,
                            moved: state.moved,
                            revisions: new Map(root.revisions),
                        };
                    }),
                };
            });
        if (!reaching.length) return entry;
        const joined = this.joinStates(
            reaching.map((r) => r.states),
            loc,
        );
        // An owned lens that one throw leaves behind and another has moved ends on the way.
        for (const { point, states } of reaching)
            joined.forEach((after, i) => {
                const lens = roots[i]!.ownedLens;
                if (lens && after.moved && !states[i]!.moved) this.performsEnd(lens.effects, loc);
                if (after.moved && !states[i]!.moved && states[i]!.empty.length)
                    this.hazards.push({
                        kind: 'hole',
                        row: point.row,
                        loc: point.loc,
                        what: point.what,
                        name: this.places.get(roots[i]!)?.name ?? 'an owned lens',
                    });
            });
        for (const { point, states } of reaching)
            joined.forEach((after, i) => {
                const place = this.places.get(roots[i]!);
                if (!place || place.kept) return;
                for (const path of after.empty) {
                    if (states[i]!.empty.some((p) => overlapping(p, path))) continue;
                    const part = this.partAt(states[i]!.type, path);
                    if (part)
                        this.hazards.push({
                            kind: 'lost',
                            row: point.row,
                            loc: point.loc,
                            what: point.what,
                            name: place.name,
                            type: part,
                        });
                }
            });
        return joined;
    }
    /** The `try` body is done: close the part of what it throws that nothing can add to. */
    private settleTry(thrown: Sink): void {
        const external = this.externalVariables();
        this.throws.settle(thrown, external, this.later());
        const tail = this.throws.tail(thrown.row);
        // Still open if what the group's other bodies throw is yet to arrive.
        if (tail?.tag === 'meta' && !this.externalVariables().has(tail.id))
            this.solver.closeRow(tail, NOWHERE);
    }
    /**
     * In a group of several, the way to leave a row to be included once every body is
     * checked. A definition alone settles each of its own sinks as it ends.
     */
    private later(): Later | undefined {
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
        if (rows.some((row) => this.throws.tail(row)?.id === id)) return true;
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
    /** An arm for something that is never thrown is most likely a misspelled case. */
    private requireCatchable(pat: Pat, thrown: Sink): void {
        if (pat.type !== 'constructor' || pat.of) return;
        const row = this.solver.prune(thrown.row);
        if (row.tag !== 'record' || row.rest) return;
        const listed = row.fields.map((f) => f.name);
        if (listed.includes(pat.name)) return;
        const meant = similarName(pat.name, listed);
        this.error(
            'unreachable-catch',
            pat.loc,
            `Nothing in this \`try\` throws ${pat.name}${meant ? `. Did you mean ${meant}?` : ''}`,
        );
    }
    private rethrow(n: Linear & { type: 'try' }, thrown: Sink, into: Sink): void {
        if (n.cases.some((c) => ['id', 'drop', 'others'].includes(c.pat.type))) return;
        // A case is caught if an arm takes it whatever it holds.
        const handled = this.coveredCases(
            union(thrown.row),
            n.cases.map((c) => c.pat),
        );
        const row = this.solver.prune(thrown.row);
        const rest =
            row.tag === 'record'
                ? this.solver.row(
                      row.fields.filter((f) => !handled.has(f.name)),
                      row.rest,
                      n.loc,
                      'union',
                  )
                : row;
        this.throws.include(into, rest, n.loc, { kind: 'rethrow' }, thrown);
        this.throwPoint(rest, n.loc, 'this `try`');
    }
    /**
     * Pure mode: `#name` copies an entry each time, and a function value is never copied. A
     * top-level function is the exception, since it can always be used again. So the only
     * functions in an entry are ones named at the `inject`, alone or in data built there;
     * whatever else goes in must hold no function.
     */
    private onlyTopLevelFunctions(n: Linear, type: Ty, env: Env): void {
        if ((n.type === 'id' || n.type === 'op') && this.lookup(env, n.text, n.loc).scheme) return;
        const parts =
            n.type === 'tuple' || n.type === 'vector'
                ? n.items
                : n.type === 'record'
                  ? n.fields.map((f) => f.value)
                  : n.type === 'constructor'
                    ? n.args
                    : undefined;
        if (parts) {
            for (const part of parts)
                this.onlyTopLevelFunctions(part, this.valueTypes.get(part)!, env);
            return;
        }
        this.solver.require('Copyable', type, n.loc, [
            'local-function-dependency',
            'In pure mode the only functions a dependency can hold are top-level ones, named at the `inject`',
        ]);
    }
    private copyableDependency(type: Ty, loc: number): void {
        if (this.options.linearTypes)
            this.solver.require('Copyable', type, loc, [
                'linear-dependency',
                'A dependency is read any number of times, so it cannot be linear',
            ]);
    }
    /**
     * `inject` supplies what an injected function needs, there and then: the function stored
     * needs nothing. What is not known to be needed by now never will be.
     */
    private bindNeeds(value: Ty, loc: number): Ty {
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
        return fn(type.args, type.result, type.capture, undefined, type.throws, type.effects);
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
    private calleeNeeds(callee: Ty, member: Inferencer | undefined, loc: number): Ty | undefined {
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
     * shared. So each position that may change gets a mode that is open until the item is
     * checked, and is what it was unless the use says otherwise. Only a type already known
     * here converts.
     */
    private convert(type: Ty, loc: number): Ty {
        const t = this.solver.prune(type);
        return t.tag === 'fn' ? this.openOwnership(t, false, loc) : type;
    }
    /** `supplied` inside a parameter, where the slot provides the function: all reverses. */
    private openOwnership(t: Ty & { tag: 'fn' }, supplied: boolean, loc: number): Ty {
        let changed = false;
        const position = (p: FlowTy, parameter: boolean): FlowTy => {
            if (p.tag !== 'plain') return p;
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
        return changed
            ? this.solver.alike(fn(args, result, t.capture, t.needs, t.throws, t.effects), t)
            : t;
    }
    /** What a conversion that happened requires of the values it passes. */
    private settleConversions(): void {
        this.solver.settleOpenModes();
        for (const { mode, from, parameter, value, loc } of this.conversions) {
            if (!this.options.linearTypes || this.solver.modeOf(mode) === from) continue;
            if (!parameter) this.sharedResult(value, loc);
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
        const closed = !this.throws.tail(thrown) && thrown.tag === 'record';
        if (t.needs && !closed) return type;
        let wider = thrown;
        if (closed) {
            const rest = this.throws.freshRow(0);
            wider = this.solver.row(thrown.fields, rest, 0, 'union');
            this.widenedThrows.push(rest);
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
            !this.options.linearTypes ||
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
        this.sharedResult(own.result.value, loc);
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
                for (const arm of branch.arms.filter((a) => !a.diverges)) {
                    const state = arm.output.find((s) => s.place === after.place);
                    for (const path of after.empty) {
                        if (!state || state.empty.some((p) => p.every((v, i) => path[i] === v)))
                            continue;
                        const part = this.partAt(state.type, path);
                        if (part) this.solver.abandoned(part);
                    }
                }
        for (const f of this.builder.functions) {
            const own = new Set(f.parameterPlaces.filter((_, i) => f.ownedParameters[i]).flat());
            for (const state of f.exit)
                if (own.has(state.place) && left(state)) this.solver.abandoned(state.type);
        }
    }
    private partAt(type: Ty, path: readonly Step[]): Ty | undefined {
        let at: Ty | undefined = type;
        for (const step of path) {
            if (!at) return undefined;
            const t: Ty = this.solver.prune(at);
            if (step === UNWRAP) {
                at = this.isWrappedRecord(t) ? this.unwrap(t, NOWHERE).held : undefined;
                continue;
            }
            at =
                typeof step === 'number'
                    ? t.tag === 'tuple'
                        ? t.items[step]
                        : undefined
                    : t.tag === 'record'
                      ? t.fields.find((f) => f.name === step)?.type
                      : undefined;
        }
        return at;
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
    /** `r` or `r.a.b` naming storage, as opposed to an expression that makes a new value. */
    private isPlace(n: Linear, env: Env): boolean {
        if (n.type === 'field') return this.isPlace(n.target, env);
        if (n.type !== 'id') return false;
        const b = env.get(n.text);
        return !!b && !b.scheme;
    }
    /**
     * Move a record out of a spread place. Fields may already be empty; the caller requires an
     * operation to remove or replace each of those.
     */
    private takeSpread(n: Linear, env: Env): SpreadValue {
        let b =
            n.type === 'field' ? this.fieldPlace(n, env) : this.lookup(env, (n as Id).text, n.loc);
        this.accessible(b, n.loc);
        this.requireRepresentation(this.get(b, n.loc), n.loc);
        // A \`:=\` type spreads the record it wraps, which is all that moves: the place keeps the
        // wrapper, with nothing in it.
        if (this.isWrappedRecord(this.solver.shape(this.get(b, n.loc)))) {
            if (!b.path.length && b.replaceable)
                this.requireFlag(b.replaceable, n.loc, 'move it out');
            b = { ...b, id: undefined, path: [...b.path, UNWRAP] };
            this.declare(b, '$spread', n, 'projection');
        }
        const within = (path: Step[]) =>
            path.length > b.path.length && b.path.every((step, i) => path[i] === step);
        if (b.root.empty.some((path) => !within(path) && this.overlaps(path, b.path)))
            this.error('use-after-move', n.loc, 'Value has already been consumed');
        if (!b.path.length && b.replaceable) this.requireFlag(b.replaceable, n.loc, 'move it out');
        const current = this.get(b, n.loc);
        const holes = b.root.empty.filter(within);
        // Restore the moved parts' types, outermost first, to see what the record held.
        let original = current;
        for (const path of [...holes].sort((x, y) => x.length - y.length))
            original = this.replaceAt(
                original,
                path.slice(b.path.length),
                b.root.vacated?.get(JSON.stringify(path)) ?? tuple(),
                n.loc,
            );
        this.use(n, b, 'value');
        this.record(n, plain(current, OWNED));
        this.modes.set(n, OWNED);
        this.vacate(b, current, n.loc);
        return {
            current,
            // Nothing is missing from it, so no wrapper in it is open.
            original: this.closeWrappers(original, [], n.loc),
            holes: new Set(holes.map((path) => path[b.path.length] as string)),
        };
    }
    /**
     * `{...a, x: e, y = e, -z, -w = e}`: the items apply left to right to an empty record.
     * Operands run first, then the spreads that are places are taken, so an operand can move
     * a field out of a record that is about to be spread, if an operation replaces it.
     */
    private update(n: Linear & { type: 'update' }, env: Env): Ty {
        if (!n.items.some((i) => i.kind === 'spread'))
            this.error(
                'record-literal-op',
                n.loc,
                'A record without a spread can only add fields, written `name: value`',
            );
        const values = new Map<RecordItem, SpreadValue>(),
            operands = new Map<RecordItem, Ty>();
        const held = this.temporaries.length;
        for (const item of n.items) {
            if (item.kind === 'field') {
                if (item.value)
                    operands.set(item, this.hold(item.value, this.linear(item.value, env)));
            } else if (!this.isPlace(item.value, env)) {
                let type = this.hold(item.value, this.linear(item.value, env));
                const made = this.solver.shape(type);
                this.requireRepresentation(made, item.loc);
                if (this.isWrappedRecord(made)) type = this.unwrap(made, item.loc).held;
                values.set(item, { current: type, original: type, holes: new Set() });
            }
        }
        this.temporaries.length = held;
        for (const item of n.items)
            if (item.kind === 'spread' && !values.has(item))
                values.set(item, this.takeSpread(item.value, env));
        const spreads = [...values.keys()];
        const unknown = spreads.filter((item) => {
            const t = this.solver.prune(values.get(item)!.original);
            return t.tag === 'meta' || t.tag === 'rigid' || (t.tag === 'record' && !!t.rest);
        });
        if (spreads.length > 1 && unknown.length > 1)
            this.error(
                'unknown-spread',
                unknown[1]!.loc,
                'Records can be merged only when at most one of them has unknown fields at this point',
            );
        type Field = { type: Ty; current: Ty; hole: boolean };
        const fields = new Map<string, Field>();
        let rest: Ty | undefined;
        const add = (name: string, field: Field, loc: number) => {
            if (fields.has(name))
                this.error('duplicate-field', loc, `Duplicate record field ${name}`);
            if (rest) this.solver.requireLacks(rest, name, loc);
            fields.set(name, field);
        };
        /** Move fields that unification has revealed out of the remainder. */
        const settle = () => {
            const t = rest && this.solver.prune(rest);
            if (t?.tag !== 'record') return;
            for (const f of t.fields)
                fields.set(f.name, { type: f.type, current: f.type, hole: false });
            rest = t.rest;
        };
        const require = (name: string, loc: number): Field => {
            settle();
            if (!fields.has(name)) {
                const tail = rest && this.solver.prune(rest);
                if (tail?.tag !== 'meta')
                    this.error(
                        'unknown-field',
                        loc,
                        `Record has no field ${name}${this.meant(name, fields.keys())}`,
                    );
                this.requireField(tail!, name, loc);
                settle();
            }
            return fields.get(name)!;
        };
        const drop = (field: Field, loc: number) =>
            this.dropped(
                field.current,
                loc,
                'This operation drops the old field value, so it cannot be linear',
            );
        for (const item of n.items) {
            settle();
            if (item.kind === 'spread') {
                const value = values.get(item)!;
                const t = this.solver.prune(value.original);
                if (t.tag === 'record') {
                    const current = this.solver.prune(value.current) as RecordTy;
                    for (const f of t.fields)
                        add(
                            f.name,
                            {
                                type: f.type,
                                current: current.fields.find((g) => g.name === f.name)!.type,
                                hole: value.holes.has(f.name),
                            },
                            item.loc,
                        );
                }
                const tail = t.tag === 'record' ? t.rest : t;
                if (tail) {
                    // Only one spread has unknown fields, so there is no remainder yet.
                    const row = this.solver.prune(tail);
                    if (row.tag !== 'meta' && row.tag !== 'rigid')
                        this.error(
                            'type-mismatch',
                            item.loc,
                            `Only a record can be spread, found ${printType(
                                this.solver.resolve(row),
                                undefined,
                                this.options.linearTypes,
                            )}`,
                        );
                    this.solver.markRow(row as Ty & { tag: 'meta' | 'rigid' });
                    for (const name of fields.keys()) this.solver.requireLacks(row, name, item.loc);
                    rest = row;
                }
                continue;
            }
            const type = operands.get(item)!;
            if (item.op === 'extend') {
                add(item.name, { type, current: type, hole: false }, item.loc);
                continue;
            }
            const old = require(item.name, item.loc);
            if (item.op === 'update')
                this.expect(old.type, type, item.loc, () => ({
                    subject: `the new value of field \`${item.name}\``,
                    expected: 0,
                }));
            drop(old, item.loc);
            if (item.op === 'remove') fields.delete(item.name);
            else fields.set(item.name, { type, current: type, hole: false });
        }
        settle();
        for (const [name, field] of fields)
            if (field.hole)
                this.error(
                    'use-after-move',
                    n.loc,
                    `Field ${name} was moved out, so the spread must remove or replace it`,
                );
        return this.solver.row(
            [...fields].map(([name, f]) => ({ name, type: f.type })),
            rest,
            n.loc,
        );
    }
    /**
     * A function that throws leaves the lenses it borrowed as if it had returned: full, and
     * holding what its caller expects of them.
     */
    private leaveByThrowing(
        handler: Handler<Root>,
        exits: { root: Binding; read: Ty; write: Ty }[],
        returnsLens: boolean,
        /** The owned lenses the closure captured, which it ends as it leaves. */
        captured: { captured: Binding; final: Ty }[],
    ): void {
        for (const point of handler.points) {
            if (this.neverThrows(point.row)) continue;
            const { states } = this.unwound(point, handler);
            for (const { captured: lens, final } of captured) {
                const state = states.get(lens.root);
                // An empty one is a hole, which the unwinding has found already.
                if (state && !state.moved && !state.empty.length)
                    this.hazards.push({
                        row: point.row,
                        loc: point.loc,
                        what: point.what,
                        kind: 'retyped',
                        name: this.places.get(lens.root)?.name ?? 'a captured lens',
                        found: state.type,
                        expected: final,
                    });
            }
            for (const exit of exits) {
                const state = states.get(exit.root.root);
                if (!state || state.moved) continue;
                const base = { row: point.row, loc: point.loc, what: point.what };
                const name = this.places.get(exit.root.root)!.name;
                if (state.empty.length) {
                    this.hazards.push({ ...base, kind: 'hole', name });
                    continue;
                }
                this.hazards.push({
                    ...base,
                    kind: 'retyped',
                    name,
                    found: state.type,
                    expected: exit.write,
                });
                // A returned lens decides what is written back, and a throw returns none.
                if (returnsLens)
                    this.hazards.push({
                        ...base,
                        kind: 'retyped',
                        name,
                        found: exit.read,
                        expected: exit.write,
                    });
            }
        }
    }
    private lambda(n: Linear & { type: 'fn' }, env: Env, expected?: Hint): Ty {
        const outerPlaces = this.inScope();
        const bound = new Set(n.args.flatMap((a) => names(a.pat)));
        const {
            values: captures,
            lenses: borrowed,
            firstUses,
        } = captureUses(n.body, bound, (node) =>
            Boolean(this.options.recovery?.regions.has(nodeId(node)!)),
        );
        const sub = new Map(env),
            vars = new Map<string, Ty>();
        const captureRoots: Root[] = [];
        const lensCaptures = new Map<string, Binding>();
        for (const name of borrowed) {
            this.found(
                env,
                name,
                firstUses,
                n.args.flatMap((a) => names(a.pat)),
            );
            const b = this.lookup(env, name, n.loc);
            if (b.scheme) continue;
            if (!this.options.linearTypes || !this.isOwnedLens(b))
                this.error(
                    'borrowed-capture',
                    (firstUses.get(name) as Spot | undefined)?.loc ?? n.loc,
                    `Closure cannot borrow outer binding ${name}`,
                    this.labelled(n as Spot, 'in this closure'),
                );
            lensCaptures.set(name, b);
        }
        const captureTypes: Ty[] = [];
        // Captured `mut` values, which the closure holds on to and may change.
        const stateTypes: Ty[] = [];
        // An owned lens is captured whole, by move: the closure now ends it.
        const lensEnds: { captured: Binding; final: Ty }[] = [];
        for (const [name, b] of lensCaptures) {
            this.movable(b, n.loc);
            const type = this.get(b, n.loc),
                final = this.solver.fresh(),
                captured = this.freshBinding(type);
            // Whatever ends the lens in the body is what the producer's cleanup receives.
            this.put(b, final, n.loc);
            b.root.moved = true;
            b.root.movedAt = this.solver.at;
            captured.root.ownedLens = { effects: b.root.ownedLens!.effects };
            this.declare(captured, name, n, 'capture');
            this.builder.captures.push({
                node: this.builder.node(n),
                from: b.id!,
                to: captured.id!,
                type,
            });
            this.builder.lensMoves.push({
                node: this.builder.node(n),
                binding: b.id!,
                write: final,
                effects: captured.root.ownedLens.effects,
            });
            sub.set(name, captured);
            captureRoots.push(captured.root);
            lensEnds.push({ captured, final });
        }
        for (const name of captures) {
            if (lensCaptures.has(name)) continue;
            this.found(
                env,
                name,
                firstUses,
                n.args.flatMap((a) => names(a.pat)),
            );
            const b = this.lookup(env, name, n.loc);
            if (!b.scheme) {
                const once = !b.path.length ? b.root.callsOnce : undefined;
                const type = this.consume(b, n.loc),
                    captured = this.freshBinding(type);
                captured.root.callsOnce = once;
                this.declare(captured, name, n, 'capture');
                this.builder.captures.push({
                    node: this.builder.node(n),
                    from: b.id!,
                    to: captured.id!,
                    type,
                });
                sub.set(name, captured);
                captureRoots.push(captured.root);
                captureTypes.push(type);
                // The dual rewrite's own copy of a plain capture is plain again in the body.
                if (!name.startsWith('$plain')) stateTypes.push(type);
            }
        }
        const surroundingPerforms = this.performs,
            performs = (this.performs = freshEffect());
        this.trace.closure(performs);
        this.closurePerforms.set(n, performs);
        const surrounding = this.ambient;
        const limited = n === this.rootFunction ? this.limit : undefined;
        // Creating a closure needs nothing: its caller supplies what its body uses.
        const needed = (this.ambient = limited?.body ?? this.solver.fresh());
        // Nor does it throw anything: its caller catches what its body throws.
        const surroundingDiverged = this.diverged,
            surroundingTrapped = this.trapped;
        this.diverged = false;
        // What its body uses is what its caller injects, not what is injected around it.
        const surroundingInjected = this.injected;
        this.injected = new Map();
        const surroundingEffects = this.injectedEffects;
        this.injectedEffects = new Map();
        this.trapped = false;
        const surroundingSink = this.sink,
            own = n === this.rootFunction,
            thrown = (this.sink = this.throws.sink(own ? this.selfThrows : undefined)),
            outside = this.external.length;
        const exits: { root: Binding; read: Ty; write: Ty }[] = [];
        const seen = new Map<string, Spot>();
        const parameters: string[][] = [],
            parameterPlaces: string[][] = [];
        // What a definition's signature says, which its body is checked knowing.
        const root = n === this.rootFunction ? this.signature : undefined;
        const args = n.args.map((a, i): FlowTy => {
            const read = this.solver.fresh();
            const annotated = a.typ && this.parameterAnnotation(a.typ, vars);
            const stated =
                root && this.rootDeclaration?.ann.type === 'fn'
                    ? this.rootDeclaration.ann.args[i]
                    : undefined;
            this.seed(read, root ? valueOf(root.args[i]) : undefined, stated);
            this.seed(read, valueOf(annotated), a.typ);
            // What a callee that is already checked passes here. A function's kind and
            // ownership are left for the call to settle.
            const passed = root
                ? undefined
                : knownHint(this.solver, parameterHint(this.solver, expected, i));
            if (passed && this.isData(passed)) this.seed(read, passed);
            // What other members have already said their calls pass here, likewise.
            const shared =
                n === this.rootFunction && this.group.mutual ? this.sharedParameter(i) : undefined;
            if (shared && this.solver.prune(shared).tag !== 'meta' && this.isData(shared))
                this.seed(read, shared);
            let type: FlowTy;
            if (a.pat.type === 'lens') {
                const root = this.freshBinding(read),
                    write = this.solver.fresh(),
                    permission = this.solver.fresh();
                root.replaceable = permission;
                const effects = freshEffect();
                if (a.ownedLens) root.root.ownedLens = { effects };
                this.trace.lens(effects, {
                    kind: 'parameter',
                    name: names(a.pat)[0] ?? 'a lens',
                });
                // The caller's storage, which a throw has rules of its own for.
                this.places.set(root.root, {
                    name: names(a.pat)[0] ? `\`${names(a.pat)[0]}\`` : 'a lens parameter',
                    kept: true,
                });
                this.pattern(a.pat.inner, read, sub, root, seen);
                this.closeMatch([a.pat], n.loc);
                exits.push({ root, read, write });
                type = flow(
                    read,
                    write,
                    permission,
                    a.ownedLens ? OWNED_LENS : BORROWED_LENS,
                    effects,
                );
            } else {
                // A plain parameter's value is not the function's to drop.
                this.sharedPattern = !!a.shared;
                this.pattern(a.pat, read, sub, undefined, seen);
                this.closeMatch([a.pat], n.loc);
                this.sharedPattern = false;
                type = plain(
                    read,
                    a.shared === undefined ? this.solver.freshMode() : a.shared ? SHARED : OWNED,
                );
            }
            this.external.push(...(type.tag === 'plain' ? [type.value] : [type.read, type.write]));
            parameters.push(names(a.pat).map((name) => sub.get(name)!.id!));
            parameterPlaces.push(
                a.pat.type === 'lens'
                    ? [exits[exits.length - 1].root.root.place!]
                    : [...new Set(names(a.pat).map((name) => sub.get(name)!.root.place!))],
            );
            if (annotated) {
                this.matching(
                    () => ({ subject: 'this parameter, as annotated,', expected: 1 }),
                    () => this.solver.unifyFlow(type, annotated, a.pat.loc, false),
                );
            }
            // A call of a parameter takes its modes from the call unless its type is known, and
            // a declaration is otherwise only compared after the body. So it speaks first.
            const written =
                n === this.rootFunction && this.rootDeclaration?.ann.type === 'fn'
                    ? this.rootDeclaration.ann.args[i]
                    : undefined;
            const declared = written?.type === 'mut' ? written.value : written;
            if (
                declared &&
                ((this.options.linearTypes && writesFunction(declared)) ||
                    (declared.type === 'fn' &&
                        (declared.args.some(
                            (t) => t.type === 'mut' || (t.type === 'lens' && t.owned),
                        ) ||
                            statesNeeds(declared))))
            )
                this.solver.unifyFlow(type, this.annotation(declared, vars), a.pat.loc, false);
            return type;
        });
        const parameterIds = new Set(parameters.flat());
        const functionRoots = [
            ...new Set([
                ...captureRoots,
                ...[...sub.values()].filter((b) => parameterIds.has(b.id!)).map((b) => b.root),
                ...exits.map((e) => e.root.root),
            ]),
        ];
        const functionEntry = functionRoots.map((r) => this.state(r));
        const bodyStart = this.builder.transitions.length,
            branchStart = this.builder.branches.length;
        let result: FlowTy;
        /** The owned parameters the returned lens still rests on, which its end ends. */
        const passedOn = new Set<Root>();
        /** The effects of ending the returned lens, if the function returns one. */
        let ofResult: number | undefined;
        /** Whether an arm of the returned lens may itself end what another keeps. */
        let mayEndHere = true;
        const handler = this.newHandler(outerPlaces);
        if (n.body.type === 'lens') {
            const view = this.lens(n.body.lens, sub),
                write = this.solver.fresh();
            const owners = (b: Binding): Binding[] =>
                b.root.owners ? b.root.owners.flatMap(owners) : [b];
            if (
                (view.provenance ?? view.targets)
                    .flatMap(owners)
                    .some((t) => !exits.some((e) => e.root.root === t.root))
            )
                this.error('escaping-lens', n.loc, 'Returned lens must refer to a lens parameter');
            const read = view.read;
            // What ending the returned lens does is the caller's, not this body's.
            const returned = (ofResult = freshEffect());
            mayEndHere = hasBranch(n.body.lens);
            this.under(returned, () => view.put(write));
            const rests = new Set(
                (view.provenance ?? view.targets).flatMap(owners).map((t) => t.root),
            );
            const used = new Set(view.targets.flatMap(owners).map((t) => t.root));
            for (const { root } of exits) {
                const lens = root.root.ownedLens;
                if (!lens || !(rests.has(root.root) || used.has(root.root))) continue;
                this.includeEnd(lens.effects, returned, n.loc);
                // Where an arm may leave it behind, this body may end it too.
                if (rests.has(root.root) && !hasBranch(n.body.lens)) passedOn.add(root.root);
            }
            result = flow(read, write, view.replaceable, this.resultOwnership(n), returned);
        } else {
            const wanted = either(
                this.solver,
                root && valueOf(root.result),
                n.ann ? valueOf(this.annotation(n.ann, vars)) : undefined,
                resultHint(this.solver, expected),
            );
            const stated = root
                ? valueOf(root.result)
                : n.ann
                  ? valueOf(this.annotation(n.ann, vars))
                  : undefined;
            if (this.options.recovery && stated) this.expectTails(n.body, stated);
            const value = this.linear(n.body, sub, wanted);
            result = plain(value, this.modeOf(n.body));
        }
        this.handlers.pop();
        this.leaveByThrowing(handler, exits, n.body.type === 'lens', lensEnds);
        // A body that traps never gives anything back.
        const trapped = this.trapped;
        exits.forEach((v) => {
            if (!trapped) this.solver.unify(v.write, this.ending(v.root, n.loc), n.loc);
            else if (this.solver.prune(v.write).tag === 'meta')
                this.solver.unify(v.write, v.read, n.loc);
        });
        // An owned lens this body still holds ends as it returns. Where what it returns is
        // a lens, that waits for the end of the result.
        for (const { root } of [...exits, ...lensEnds.map((v) => ({ root: v.captured }))]) {
            const lens = root.root.ownedLens;
            if (!lens || root.root.moved || passedOn.has(root.root)) continue;
            if (ofResult !== undefined) this.includeEnd(lens.effects, ofResult, n.loc);
            if (mayEndHere) this.performsEnd(lens.effects, n.loc);
        }
        lensEnds.forEach((v) => {
            if (!trapped) this.solver.unify(v.final, this.ending(v.captured, n.loc), n.loc);
            else if (this.solver.prune(v.final).tag === 'meta')
                this.solver.unify(v.final, v.captured.root.type, n.loc);
        });
        if (n.ann) {
            const stated = this.annotation(n.ann, vars);
            this.matching(
                () => ({
                    subject: 'the result of this function',
                    expected: 1,
                    at: resultOf(n.body),
                    related: [{ at: n.ann as Spot, label: 'it is annotated here' }],
                }),
                () => this.solver.unifyFlow(result, stated, n.loc, false),
            );
        }
        this.builder.functions.push({
            node: this.builder.node(n),
            parameters,
            parameterPlaces,
            ownedParameters: n.args.map((a) => a.pat.type !== 'lens' && a.shared !== true),
            body: this.builder.node(n.body),
            transitions: [bodyStart, this.builder.transitions.length],
            entry: functionEntry,
            exit: trapped ? [] : functionRoots.map((r) => this.state(r)),
        });
        if (this.options.linearTypes) {
            const accepting = () => this.acceptingParameters(n, args, parameters, sub, branchStart);
            // What a member hands another counts once that one is shown to take it.
            if (n === this.rootFunction && this.group.mutual) this.rootAccepting = accepting;
            else this.callsOnce.set(n, accepting());
        }
        const capture: Capture | undefined = !this.options.linearTypes
            ? undefined
            : lensEnds.length > 0 ||
                captureTypes.some((t) => isLinear(this.solver.resolve(t), this.declaredLinear))
              ? 'linear'
              : stateTypes.some((t) => this.mayChange(this.solver.resolve(t)))
                ? 'state'
                : undefined;
        this.ambient = surrounding;
        if (own) this.parameterTypes = this.external.slice(outside);
        const later = this.later();
        this.external.push(
            ...(result.tag === 'plain' ? [result.value] : [result.read, result.write]),
        );
        const variables = this.externalVariables();
        // What the definition itself throws is settled by its own body.
        if (own) variables.delete(this.throws.tail(this.selfThrows)?.id ?? -1);
        this.throws.settle(thrown, variables, later);
        if (own) {
            this.ownErrors = thrown.origins;
            this.ownSightings = thrown.sightings;
        }
        this.external.length = outside;
        this.sink = surroundingSink;
        this.injected = surroundingInjected;
        this.injectedEffects = surroundingEffects;
        if (own) this.ownPerforms = { body: performs, cleanup: ofResult };
        this.closureSightings.set(n, thrown.sightings);
        this.diverged = surroundingDiverged;
        this.trapped = surroundingTrapped;
        this.forget(outerPlaces);
        this.performs = surroundingPerforms;
        return fn(args, result, capture, limited?.type ?? needed, thrown.row, performs);
    }
    /**
     * Whether a value of this type might be changed by whoever holds it, so that two holders
     * must not reach the same one. Anything not yet known might be.
     */
    private mayChange(t: Ty): boolean {
        switch (t.tag) {
            case 'con':
                // A channel is a handle, shared between tasks, whatever it carries.
                return !isScalarType(t.name) && t.name !== 'Chan';
            case 'tuple':
                return t.items.some((v) => this.mayChange(v));
            case 'record':
                return !!t.rest || t.fields.some((f) => this.mayChange(f.type));
            case 'fn':
                return !!t.capture;
            default:
                // A number is never changed where it is, whichever kind it turns out to be.
                return !this.solver.isNumberVariable(t);
        }
    }
    /**
     * A function parameter takes a restricted closure when the body can be seen to consume it:
     * every use calls it or passes it to a parameter that does, and every path has a use.
     */
    private acceptingParameters(
        n: Linear & { type: 'fn' },
        args: FlowTy[],
        parameters: string[][],
        sub: Env,
        branchStart: number,
    ): number[] {
        const accepted: number[] = [];
        n.args.forEach((a, i) => {
            const type = args[i];
            if (a.pat.type !== 'id' || a.shared !== false || type.tag !== 'plain') return;
            if (this.solver.prune(type.value).tag !== 'fn') return;
            const id = parameters[i][0],
                root = sub.get(a.pat.text)!.root;
            const consumed = (s: RawState) => s.empty.some((path) => !path.length);
            if (
                !this.liveAtThrow.some((l) => l.root === root && !this.neverThrows(l.row)) &&
                consumed(this.state(root)) &&
                !this.builder.captures.some((c) => c.from === id) &&
                this.builder.uses
                    .filter((u) => u.binding === id)
                    .every((u) => {
                        const forwarded = this.forwards.get(u.node);
                        return (
                            u.mode === 'value' &&
                            (this.consumingUses.has(u.node) ||
                                !!forwarded?.target.proven.has(forwarded.index))
                        );
                    }) &&
                this.builder.branches.slice(branchStart).every((branch) => {
                    const agrees = (joined: RawState[], arms: RawState[][]) => {
                        const after = joined.find((s) => s.place === root.place);
                        return (
                            !after ||
                            !consumed(after) ||
                            arms.every((arm) => consumed(arm.find((s) => s.place === root.place)!))
                        );
                    };
                    // A lens branch also runs a cleanup per arm, after its setup.
                    return (
                        agrees(
                            branch.output,
                            branch.arms.map((arm) => arm.output),
                        ) &&
                        (!branch.restored ||
                            agrees(
                                branch.restored,
                                branch.arms.map((arm) => arm.restored!),
                            ))
                    );
                })
            )
                accepted.push(i);
        });
        return accepted;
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
    private fieldPlace(n: (Linear | Lens) & { type: 'field' }, env: Env): Binding {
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
        const type = this.at(base.root.type, base.path, n.loc);
        const steps = this.fieldSteps(type, n.name, n.loc);
        const place: Binding = {
            ...base,
            id: undefined,
            path: [...base.path, ...steps],
        };
        this.declare(place, n.name, n, 'projection');
        return place;
    }
    /**
     * The steps from `type` to its field `name`. On a type known to be a `:=` type over a
     * record, that is through what it wraps; an unknown is taken to be a structural record.
     */
    private fieldSteps(type: Ty, name: string, loc: number): Step[] {
        this.requireRepresentation(type, loc);
        const t = this.solver.shape(type);
        if (!this.isWrappedRecord(t)) {
            this.requireField(t, name, loc);
            return [name];
        }
        const { whole, held } = this.unwrap(t, loc);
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
    /**
     * The place a variable or field-path receiver names, without evaluating or consuming it.
     * A receiver that is not a place, such as a call's result, has no type yet.
     */
    private placeReceiverType(n: Linear | Lens, env: Env): Ty | undefined {
        if (n.type === 'id') {
            const b = env.get(n.text);
            if (!b || b.scheme) return undefined;
            // What a consumed receiver names is not there to select a method on.
            if (!this.available(b))
                this.error(
                    'use-after-move',
                    n.loc,
                    'Value has already been consumed',
                    this.movedAt(b.root, b.path),
                );
            return this.at(b.root.type, b.path, n.loc);
        }
        if (n.type !== 'field') return undefined;
        const target = this.placeReceiverType(n.target, env);
        if (target === undefined) return undefined;
        return this.at(target, this.fieldSteps(target, n.name, n.loc), n.loc);
    }
    /**
     * The canonical name of the type whose visible members a dot call may select. Type
     * arguments take no part; a type variable or a structural type has no members to select.
     */
    private nominalOwner(type: Ty): string | undefined {
        const t = this.solver.shape(type);
        if (t.tag !== 'con') return undefined;
        const kind = this.typeDefinitions.get(t.name)?.kind;
        // An imported opaque type is abstract here: its representation is hidden, but its
        // public members are still selected by the same canonical identity.
        return kind === 'nominal' || kind === 'abstract' || isBuiltinTypeName(t.name)
            ? t.name
            : undefined;
    }
    /** The qualified member a dot call selects, refusing one that cannot take a receiver. */
    private methodCallee(owner: string, member: string, loc: number, env: Env): Linear {
        const qualified = `${owner}.${member}`;
        const scheme = env.get(qualified)?.scheme;
        let definition: string | undefined;
        if (scheme !== undefined) {
            // A member of the group being checked may not have a type yet, but what it is
            // written as still says whether it can take a receiver.
            const body = this.solver.prune(scheme.body);
            const member = this.group.byName.get(qualified);
            if (body.tag !== 'fn' && member?.ast.type === 'fn')
                requireMethodEligibility(
                    member.ast.args.length,
                    member.ast.args[0]?.pat.type === 'lens',
                    qualified,
                    loc,
                );
            else methodTargetFromScheme({ ...scheme, body }, qualified, qualified, loc);
            definition = member?.builder.context.id ?? this.options.definitions?.get(qualified);
        } else if (this.options.methodMember)
            definition = this.options.methodMember(owner, member, loc).definition;
        else
            throw new TypeDiagnostic(
                'unknown-member',
                loc,
                `\`${owner}\` has no member \`${member}\``,
            );
        const node: Linear = { type: 'id', text: qualified, loc };
        if (definition !== undefined) this.calleeDefinitions.set(node, definition);
        return node;
    }
    /** A temporary receiver whose type is not nominal: there is no field call to fall back to. */
    private methodReceiver(type: Ty, name: string, loc: number): never {
        const shown = printType(this.solver.resolve(type), undefined, this.options.linearTypes);
        const error = new TypeDiagnostic(
            'method-receiver',
            loc,
            `The receiver of \`.${name}\` has type \`${shown}\`, which is not a nominal type, so no method is selected`,
        );
        error.help.push('write the qualified member, or bind the receiver to call a record field');
        throw error;
    }
    /** Refine `type`, a record or an unknown, until it shows a field `name`. */
    private requireField(type: Ty, name: string, loc: number): void {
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
                    undefined,
                    this.options.linearTypes,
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
    private alias(n: Lens, env: Env): Binding {
        if (n.type === 'field') return this.fieldPlace(n, env);
        if (n.type !== 'id')
            return this.error(
                'unsupported-alias',
                n.loc,
                'Persistent aliases currently require a variable lens',
            );
        const b = this.lookup(env, n.text, n.loc);
        if (b.scheme)
            this.error(
                'immutable-definition',
                n.loc,
                'Reusable definitions cannot be lens targets',
            );
        return b;
    }
    private letBody(
        n: (Linear | Lens) & { type: 'let' },
        env: Env,
        isLens: boolean,
        expected?: Hint,
    ): Ty | View {
        const sub = new Map(env);
        const p: Pat =
            n.pat.type === 'drop' && n.value.type === 'fn' && n.value.name
                ? { type: 'id', text: n.value.name, loc: n.value.loc }
                : n.pat;
        if (n.value.type === 'lens' && n.value.lens.type !== 'id' && n.value.lens.type !== 'field')
            return this.computedAlias(n, env, sub, p, isLens, expected);
        if (n.value.type === 'lens') {
            const b = this.alias(n.value.lens, env);
            const type = this.get(b, n.loc);
            this.use(n.value.lens, b, 'lens');
            const before = this.state(b.root);
            const borrow: Borrow = {
                path: b.path,
                parent: b.permit,
                id: this.builder.borrow(),
                at: n,
                focus: n.borrowedOwner,
            };
            this.builder.borrows.push({
                id: borrow.id,
                node: this.builder.node(n),
                place: b.root.place!,
                path: [...b.path],
                parent: b.permit?.id,
            });
            b.root.borrows.add(borrow);
            this.transition('borrow-open', b, before);
            const alias = {
                ...b,
                permit: borrow,
                replaceable: n.borrowedOwner ? undefined : b.replaceable,
            };
            const scope = this.inScope();
            this.pattern(p, type, sub, alias);
            this.closeMatch([p], n.loc);
            const end: Pending<Root> = {
                what: 'a borrow',
                holds: {
                    root: b.root,
                    path: b.path,
                    name: this.places.get(b.root)?.name ?? 'a lens',
                },
            };
            this.pending.push(end);
            const close = () => {
                this.endPending(end);
                this.forget(scope);
                // End the borrow before checking the owner's restored state.
                const before = this.state(b.root);
                b.root.borrows.delete(borrow);
                if (!this.trapped) this.restored(b, n.loc);
                if (n.value.type === 'lens')
                    this.record(n.value.lens, flow(type, this.get(b, n.loc)));
                this.transition('borrow-close', b, before);
                this.builder.scopes.push({
                    node: this.builder.node(n),
                    bindings: names(p).map((name) => sub.get(name)!.id!),
                    exit: this.trapped ? [] : [this.state(b.root)],
                });
            };
            if (isLens) {
                const view = this.lens(n.body as Lens, sub);
                return {
                    ...view,
                    owned: undefined,
                    holder: undefined,
                    put: (t) => {
                        view.put(t);
                        close();
                    },
                };
            }
            const result = this.linear(n.body as Linear, sub, expected);
            close();
            return result;
        }
        const type = this.linear(n.value, env);
        if (n.mut)
            this.requireOwned(
                n.value,
                n.value.loc,
                // `normalizeAssignments` binds an assigned value ahead of its assignment.
                p.type === 'id' && p.text.startsWith('%')
                    ? 'A plain (shared) value cannot be assigned into `mut` storage; `dup(x)` it first'
                    : 'A plain (shared) value cannot initialize a `mut` binding; `dup(x)` it first',
            );
        const scope = this.inScope();
        this.pattern(p, type, sub);
        this.closeMatch([p], n.loc);
        if (p.type === 'id') sub.get(p.text)!.root.callsOnce = this.callsOnce.get(n.value);
        // First-class functions are affine monotypes; only top-level definitions are reusable schemes.
        const close = () => {
            this.forget(scope);
            this.builder.scopes.push({
                node: this.builder.node(n),
                bindings: names(p).map((name) => sub.get(name)!.id!),
                exit: this.trapped ? [] : names(p).map((name) => this.state(sub.get(name)!.root)),
            });
        };
        if (isLens) {
            const view = this.lens(n.body as Lens, sub);
            return {
                ...view,
                owned: undefined,
                holder: undefined,
                put: (t) => {
                    view.put(t);
                    close();
                },
            };
        }
        const result = this.linear(n.body as Linear, sub, expected);
        close();
        return result;
    }
    private computedAlias(
        n: (Linear | Lens) & { type: 'let' },
        env: Env,
        sub: Env,
        p: Pat,
        isLens: boolean,
        expected?: Hint,
    ): Ty | View {
        if (n.value.type !== 'lens') throw new Error('Expected lens');
        const view = this.lens(n.value.lens, env);
        const read = view.read;
        const focus = this.freshBinding(read);
        // A match over a constructor lens names its scrutinee through a generated alias,
        // which is only matched and restored with the same constructor. A user-written
        // alias keeps the flag, so every whole-value use of it is checked.
        if (!n.borrowedOwner && view.replaceable) focus.replaceable = view.replaceable;
        focus.root.owners = view.provenance ?? view.targets;
        focus.root.protectedOwners = view.targets;
        focus.root.empty = view.empty?.map((p) => [...p]) ?? [];
        const loan: Borrow = { path: [], id: this.builder.borrow() };
        /** What ending this lens performs, whoever ends it. */
        const effects = freshEffect();
        if (view.owned && this.solver.lensOwnership(view.owned) === 'owned' && !n.borrowedOwner)
            focus.root.ownedLens = { permit: loan, effects };
        const protections = view.targets.map((target) => {
            this.accessible(target, n.loc);
            const borrow: Borrow = {
                path: target.path,
                parent: target.permit,
                id: loan.id,
                at: n,
            };
            target.root.borrows.add(borrow);
            return { target, borrow };
        });
        this.builder.borrows.push({
            id: loan.id,
            node: this.builder.node(n),
            place: focus.root.place!,
            path: [],
            owners: view.targets.map((b) => ({
                place: b.root.place!,
                path: [...b.path],
                permit: b.permit?.id,
            })),
        });
        focus.root.borrows.add(loan);
        const scope = this.inScope();
        // The focus is the lens's, which its end deals with.
        const name = names(p)[0] ? `\`${names(p)[0]}\`` : 'a lens';
        this.places.set(focus.root, { name, kept: true });
        this.pattern(p, read, sub, { ...focus, permit: loan });
        this.closeMatch([p], n.loc);
        const end: Pending<Root> = {
            what: 'a lens',
            holds: { root: focus.root, path: [], name },
            effects,
        };
        this.pending.push(end);
        const close = () => {
            focus.root.borrows.delete(loan);
            const final = this.ending(focus, n.loc);
            if (!focus.root.moved) end.final = final;
            protections.forEach(({ target, borrow }) => target.root.borrows.delete(borrow));
            // The producer's cleanup is checked here wherever the lens ends.
            this.watch(end, () => this.under(effects, () => view.put(final)));
            // One that moved is its new holder's to end.
            if (!focus.root.moved) this.performsEnd(effects, n.loc);
            this.forget(scope);
            this.builder.scopes.push({
                node: this.builder.node(n),
                bindings: names(p).map((name) => sub.get(name)!.id!),
                exit: [this.state(focus.root), ...view.targets.map((b) => this.state(b.root))],
            });
        };
        if (isLens) {
            const result = this.lens(n.body as Lens, sub);
            return {
                ...result,
                owned: undefined,
                holder: undefined,
                put: (type) => {
                    result.put(type);
                    close();
                },
            };
        }
        const result = this.linear(n.body as Linear, sub, expected);
        close();
        return result;
    }
    /** The name of the lens that a case with focus arms borrows. */
    private focusOwner(n: (Linear | Lens) & { type: 'case' }, env: Env): Binding {
        const value = n.value as Id;
        return this.lookup(env, value.text, value.loc);
    }
    /** Check a focus arm's pattern against what it matches, binding nothing. */
    private matchFocus(pat: Pat, scrutinee: Ty): void {
        this.matchingFocus = true;
        try {
            this.pattern(pat, scrutinee, new Map());
        } finally {
            this.matchingFocus = false;
        }
    }
    /**
     * What a focus arm borrows: the parts its pattern binds or passes over, in the shape of
     * the pattern. What a literal matches is not part of it.
     */
    private viewType(p: Pat): Ty {
        switch (p.type) {
            case 'id':
            case 'drop':
                return valueOf(this.types.get(p)!)!;
            case 'constructor':
                return p.args.length === 1
                    ? this.viewType(p.args[0]!)
                    : tuple(...p.args.map((v) => this.viewType(v)));
            case 'tuple':
                return tuple(...p.items.map((v) => this.viewType(v)));
            case 'record':
                return tuple(...p.fields.map((f) => this.viewType(f.pat)));
            default:
                return tuple();
        }
    }
    /** Bind a focus pattern's names to their places in `view`. */
    private bindView(p: Pat, view: Binding, env: Env, seen: Map<string, Spot>): void {
        const each = (parts: Pat[]) =>
            parts.forEach((v, i) =>
                this.bindView(v, { ...view, path: [...view.path, i] }, env, seen),
            );
        switch (p.type) {
            case 'id':
                this.pattern(p, this.at(view.root.type, view.path, p.loc), env, view, seen);
                return;
            case 'constructor':
                if (p.args.length === 1) this.bindView(p.args[0]!, view, env, seen);
                else each(p.args);
                return;
            case 'tuple':
                each(p.items);
                return;
            case 'record':
                each(p.fields.map((f) => f.pat));
                return;
        }
    }
    /**
     * The value an arm puts back: the shape `matched` matched, holding what `view` ends as.
     * The types are recorded on `written`, the arm's pattern binding nothing.
     */
    private rebuilt(matched: Pat, written: Pat, view: Ty): Ty {
        try {
            const made = this.rebuiltInner(matched, written, view);
            this.record(written, plain(made));
            return made;
        } catch (e) {
            throw endingAt(e, matched);
        }
    }
    private rebuiltInner(matched: Pat, written: Pat, view: Ty): Ty {
        /** The parts of `view`, one for each of `parts`. */
        const each = (parts: Pat[], of: Pat[]): Ty[] => {
            const views = this.components(view, parts.length, matched.loc);
            return parts.map((p, i) => this.rebuilt(p, of[i]!, views[i]!));
        };
        switch (matched.type) {
            case 'bool':
                return con('Bool');
            case 'char':
                return con('Char');
            case 'string':
                return con('String');
            case 'number':
                return this.numberLiteral(matched);
            case 'tuple':
                return tuple(...each(matched.items, (written as typeof matched).items));
            case 'record': {
                const fields = (written as typeof matched).fields;
                const types = each(
                    matched.fields.map((f) => f.pat),
                    fields.map((f) => f.pat),
                );
                const made = record(
                    matched.fields.map((f, i) => ({ name: f.name, type: types[i]! })),
                );
                // The record a `:=` type wraps goes back wrapped.
                const key = this.resolved.get(matched);
                if (!key) return made;
                const result = this.solver.fresh();
                this.resolved.set(written, key);
                this.constructorType(typeOf(key), [made], result, matched.loc, written);
                return result;
            }
            case 'constructor': {
                const parts = (written as typeof matched).args;
                const args =
                    matched.args.length === 1
                        ? [this.rebuilt(matched.args[0]!, parts[0]!, view)]
                        : matched.args.length
                          ? each(matched.args, parts)
                          : [];
                // It is built by the constructor that matched it.
                const key = this.resolved.get(matched);
                this.resolved.set(written, key);
                const was = this.types.get(matched)!;
                if (!key) return this.restoreCase(matched.name, args, valueOf(was)!, matched.loc);
                const result = this.solver.fresh();
                this.constructorType(matched.name, args, result, matched.loc, written);
                return result;
            }
            default:
                return view;
        }
    }
    /**
     * Lend a focus arm its view of the lens `owner`, binding the arm's names in `env`. The
     * match has emptied the owner, as far as the checker can tell, though nothing moves: the
     * returned action ends the focus, putting the rebuilt value there.
     */
    private openFocus(
        arm: { pat: Pat; body: Linear | Lens; focus?: Focus },
        owner: Binding,
        env: Env,
    ): () => void {
        const { written } = arm.focus!;
        const at = arm.body as Spot;
        const view = this.freshBinding(this.viewType(arm.pat));
        view.root.owners = [owner];
        view.root.protectedOwners = [owner];
        const loan: Borrow = { path: [], id: this.builder.borrow() };
        this.accessible(owner, at.loc);
        const protection: Borrow = {
            path: owner.path,
            parent: owner.permit,
            id: loan.id,
            at,
        };
        owner.root.borrows.add(protection);
        this.builder.borrows.push({
            id: loan.id,
            node: this.builder.node(written),
            place: view.root.place!,
            path: [],
            owners: [
                {
                    place: owner.root.place!,
                    path: [...owner.path],
                    permit: owner.permit?.id,
                },
            ],
        });
        view.root.borrows.add(loan);
        const scope = this.inScope();
        // The view is the lens's, which its end deals with.
        const bound = names(arm.pat)[0];
        const name = bound ? `\`${bound}\`` : 'a lens';
        this.places.set(view.root, { name, kept: true });
        this.bindView(arm.pat, { ...view, permit: loan }, env, new Map());
        const end: Pending<Root> = {
            what: 'a lens',
            holds: { root: view.root, path: [], name },
        };
        this.pending.push(end);
        return () => {
            view.root.borrows.delete(loan);
            const final = this.ending(view, at.loc);
            if (!view.root.moved) end.final = final;
            owner.root.borrows.delete(protection);
            // What the end puts back is checked here wherever the lens ends.
            this.watch(end, () => this.put(owner, this.rebuilt(arm.pat, written, final), at.loc));
            this.forget(scope);
        };
    }
    /** The lens an arm of a lens-valued match gives while its focus is open. */
    private focusLens(
        arm: { pat: Pat; body: Lens; focus?: Focus },
        owner: Binding,
        env: Env,
    ): View {
        const close = this.openFocus(arm, owner, env);
        const result = this.lens(arm.body, env);
        return {
            ...result,
            owned: undefined,
            holder: undefined,
            put: (type) => {
                result.put(type);
                close();
            },
        };
    }
    private lens(n: Lens, env: Env): View {
        let v: View;
        try {
            v = this.lensInner(n, env);
        } catch (e) {
            throw endingAt(e, n);
        }
        // A lens occurrence has its own replacement metavariable for tooling.
        const write = this.solver.fresh();
        this.record(n, flow(v.read, write, v.replaceable));
        return {
            get read() {
                return v.read;
            },
            replaceable: v.replaceable,
            owned: v.owned,
            holder: v.holder,
            get empty() {
                return v.empty;
            },
            targets: v.targets,
            provenance: v.provenance,
            put: (t) => {
                this.record(n, flow(v.read, write, v.replaceable));
                this.solver.unify(write, t, n.loc);
                v.put(t);
            },
        };
    }
    private lensInner(n: Lens, env: Env): View {
        switch (n.type) {
            case 'field':
            case 'id': {
                const b = this.alias(n, env);
                this.accessible(b, n.loc);
                this.use(n, b, 'lens');
                const self = this;
                return {
                    get read() {
                        return self.get(b, n.loc);
                    },
                    get empty() {
                        return b.root.empty
                            .filter((p) => self.overlaps(p, b.path))
                            .map((p) => p.slice(b.path.length));
                    },
                    put: (t) => this.put(b, t, n.loc),
                    targets: [b],
                    replaceable: b.path.length ? undefined : b.replaceable,
                    ...(this.isOwnedLens(b) ? { owned: OWNED_LENS, holder: b } : {}),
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
                    provenance: views.flatMap((v) => v.provenance ?? v.targets),
                    put: (t) =>
                        this.components(t, views.length, n.loc).forEach((v, i) => views[i].end(v)),
                };
            }
            case 'apply':
                return this.call(n, env, true);
            case 'index':
                throw new Error('Vector index lenses are expanded before inference');
            case 'let':
                return this.letBody(n, env, true) as View;
            case 'case':
                return this.lensCase(n, env);
            case 'constructor': {
                this.constructorFor(n, n.name);
                const views = this.lensParts(n.args, env);
                views.forEach((v, i) =>
                    this.requireReplaceable(v, n.args[i].loc, 'nest it in a constructor'),
                );
                // The read side is the constructor applied to the fields' read types. The
                // write side applies it to their write types.
                const writeFields = views.map(() => this.solver.fresh());
                const key = this.constructorFor(n, n.name);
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
                    provenance: views.flatMap((v) => v.provenance ?? v.targets),
                    // The cases of a structural union are not all known here, so it is
                    // treated as having more than one.
                    replaceable: this.constructorCount(key) === 1 ? REPLACEABLE : FIXED,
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
        this.constructorType(
            n.name,
            views.map((v) => v.read),
            read,
            n.loc,
            n,
        );
        // Recorded as a second instantiation of the same node: the write instance, which is
        // independent of the read one.
        this.solver.unify(
            this.instantiate(key, this.constructors.get(key)!, n, true),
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
            this.constructorType(n.name, args, result, n.loc, n, rest);
            return result;
        };
        return { read: side(views.map((v) => v.read)), write: side(writeFields) };
    }
    /** Operations on the whole value of a lens (`:=`, aliasing, nesting) need it replaceable. */
    private requireReplaceable(view: View, loc: number, what: string): void {
        this.requireFlag(view.replaceable, loc, what);
    }
    private requireFlag(flag: Ty | undefined, loc: number, what: string): void {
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
        if (!key) return Infinity;
        const type = typeOf(key);
        return [...this.constructors.keys()].filter((k) => typeOf(k) === type).length;
    }
    /** No two targets may overlap; with `others`, no target may overlap one of those. */
    private disjoint(targets: Binding[], loc: number, others?: Binding[]): void {
        targets.forEach((a, i) =>
            (others ?? targets.slice(i + 1)).forEach((b) => {
                if (
                    a.root === b.root &&
                    a.path
                        .slice(0, Math.min(a.path.length, b.path.length))
                        .every((p, i) => p === b.path[i])
                )
                    this.error('alias-conflict', loc, 'Overlapping lens targets');
            }),
        );
    }
    /** The cases named by the function types anywhere in `type`, or by the row `type`. */
    private listedCases(type: Ty | undefined): string[] {
        if (!type) return [];
        const row = this.solver.prune(type);
        return row.tag === 'record' ? row.fields.map((f) => f.name) : [];
    }
    private thrownWithin(type: Ty): string[] {
        const found = new Set<string>();
        mapType(this.solver.resolve(type), (t) => {
            if (t.tag === 'fn') for (const name of this.listedCases(t.throws)) found.add(name);
            return undefined;
        });
        return [...found];
    }
    private neededNames(type: Ty): Set<string> {
        const found = new Set<string>();
        const t = this.solver.prune(type);
        const row = t.tag === 'fn' && t.needs && this.solver.prune(t.needs);
        if (row && row.tag === 'needs') for (const e of row.entries) found.add(e.name);
        return found;
    }
    /**
     * Which parameters a callee may throw through: those that mention what is left open in
     * its throws row, or that say what they throw. An unknown callee may use any.
     */
    private parametersThatThrow(signature: Ty | undefined, count: number): boolean[] {
        if (signature?.tag !== 'fn') return new Array(count).fill(true);
        // Most calls: nothing is thrown, so nothing needs to be looked into.
        if (!signature.throws || this.neverThrows(signature.throws))
            return new Array(count).fill(false);
        const tail = this.throws.tail(signature.throws);
        return Array.from({ length: count }, (_, i) => {
            const parameter = valueOf(signature.args[i]);
            if (!parameter) return true;
            if (tail && this.solver.free(parameter).has(tail.id)) return true;
            return this.thrownWithin(parameter).length > 0;
        });
    }
    /** The functions that the expression `n`, of type `type`, hands over. */
    private passedValues(n: Linear, type: Ty | undefined): readonly PassedValue[] {
        if (n.type === 'fn') {
            const sightings = this.closureSightings.get(n);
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
        if (name !== undefined && (n.type === 'op' || this.bindings.get(n)?.scheme)) {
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
    private effectsWithin(type: Ty): number[] {
        const found: number[] = [];
        mapEffects(this.solver.resolve(type), (id) => {
            found.push(id);
            return id;
        });
        return found;
    }
    /** As `passedValues`, for effects, which are not known until everything is solved. */
    private effectValues(n: Linear, type: Ty | undefined): readonly FunctionValue[] {
        if (n.type === 'fn') {
            const performs = this.closurePerforms.get(n);
            return performs === undefined ? [] : [{ kind: 'inline', loc: n.loc, performs }];
        }
        const dependency = dependencyRoot(n);
        if (dependency) {
            const supplied = this.injectedEffects.get(dependency.name);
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
        if (name !== undefined && (n.type === 'op' || this.bindings.get(n)?.scheme)) {
            const definition =
                this.group.byName.get(name)?.builder.context.id ??
                this.calleeDefinitions.get(n) ??
                this.options.definitions?.get(name);
            if (definition !== undefined) return [{ kind: 'named', name, definition, vars }];
        }
        return [{ kind: 'other', ...(name ? { name } : {}), vars }];
    }
    /** Which parameters of a callee it may perform the effects of. An unknown one may any. */
    private parametersThatPerform(signature: Ty | undefined, count: number): boolean[] {
        if (signature?.tag !== 'fn') return new Array(count).fill(true);
        const reached = this.solver.effects.reach(signature.effects);
        return Array.from({ length: count }, (_, i) => {
            const parameter = valueOf(signature.args[i]);
            return !parameter || this.effectsWithin(parameter).some((v) => reached.has(v));
        });
    }
    private call(n: (Linear | Lens) & { type: 'apply' }, env: Env, lensResult: boolean): View {
        // A direct dot call may select a visible member of a known nominal receiver. The
        // receiver then goes first, as it does in the qualified call, and everything else is
        // the ordinary call path.
        let calleeNode = n.fn;
        let argsNodes: readonly Term[] = n.args;
        let receiverValue: Ty | undefined;
        const candidate = n.method && n.fn.type === 'field' ? n.fn : undefined;
        /** A receiver whose type is known only once it is inferred, so after lens setup. */
        let pendingReceiver: Linear | undefined;
        if (candidate) {
            const placeType = this.placeReceiverType(candidate.target, env);
            if (placeType !== undefined) {
                const owner = this.nominalOwner(placeType);
                if (owner !== undefined) {
                    const qualified = `${owner}.${n.method!.name}`;
                    if (env.get(qualified)?.scheme !== undefined) {
                        calleeNode = this.methodCallee(owner, n.method!.name, n.method!.loc, env);
                        argsNodes = [candidate.target, ...n.args];
                    } else if (!this.isWrappedRecord(this.solver.shape(placeType)))
                        // A nominal type that is not a record has no field to fall back to.
                        this.methodCallee(owner, n.method!.name, n.method!.loc, env);
                }
            } else {
                // A temporary or chained receiver is evaluated once, in first-argument place.
                pendingReceiver = candidate.target;
                argsNodes = [candidate.target, ...n.args];
            }
        }
        // Match decomposition: lenses are set up before the callee and the ordinary
        // arguments, wherever they are written, in the order they are written.
        const lenses = new Map<number, LensArgument>();
        argsNodes.forEach((a, i) => {
            if (a.type !== 'lens') return;
            const view = this.lens(a.lens, env);
            for (const earlier of lenses.values())
                this.disjoint(view.targets, n.loc, earlier.view.targets);
            const effects = freshEffect();
            const end: Pending<Root> = { what: 'a lens argument', effects };
            this.pending.push(end);
            lenses.set(i, {
                effects,
                source: a.lens,
                view,
                revisions: view.targets.map((b) => this.revision(b)),
                replacement: this.solver.fresh(),
                owned: this.solver.fresh(),
                end,
            });
        });
        if (pendingReceiver) {
            receiverValue = this.linear(pendingReceiver, env);
            const owner = this.nominalOwner(receiverValue);
            if (owner === undefined)
                this.methodReceiver(receiverValue, n.method!.name, n.method!.loc);
            calleeNode = this.methodCallee(owner, n.method!.name, n.method!.loc, env);
        }
        if (calleeNode !== n.fn)
            this.builder.methodCalls.push({
                node: this.builder.node(n),
                callee: this.builder.node(calleeNode),
            });
        this.callee = calleeNode;
        const held = this.temporaries.length;
        const callee = this.linear(calleeNode, env);
        if (!(calleeNode.type === 'id' && this.bindings.get(calleeNode)?.scheme))
            this.hold(calleeNode, callee);
        const signature = this.solver.prune(callee);
        // Read before the arguments are unified with the parameters.
        const own = this.listedCases(signature.tag === 'fn' ? signature.throws : undefined);
        const carries = this.parametersThatThrow(
            this.group.byName.has((calleeNode as { text?: string }).text ?? '')
                ? undefined
                : signature,
            argsNodes.length,
        );
        const needNames = this.neededNames(signature);
        const performsOwn =
            signature.tag === 'fn'
                ? this.trace.names(this.solver.effects, [signature.effects])
                : [];
        const performsThrough = this.parametersThatPerform(
            this.group.byName.has((calleeNode as { text?: string }).text ?? '')
                ? undefined
                : signature,
            argsNodes.length,
        );
        for (const [i, { view }] of lenses) {
            const parameter = signature.tag === 'fn' ? signature.args[i] : undefined;
            if (
                view.holder &&
                parameter?.tag === 'flow' &&
                this.solver.lensOwnership(parameter.owned) === 'owned'
            )
                this.movable(view.holder, n.loc);
        }
        if (calleeNode.type === 'id') this.consumingUses.add(this.builder.node(calleeNode));
        const global =
            calleeNode.type === 'id' && this.bindings.get(calleeNode)?.scheme
                ? calleeNode.text
                : undefined;
        const target = global === undefined ? undefined : this.group.byName.get(global);
        const recursive = !!target;
        /** Another member, whose own metadata is not finished. */
        const other = target && target !== this ? target : undefined;
        const scheme = global === undefined ? undefined : this.bindings.get(calleeNode)?.scheme;
        const accepts = this.callsOnce.get(calleeNode);
        const operation =
            this.calleeDefinitions.get(calleeNode) ??
            (calleeNode.type === 'id' ? this.options.definitions?.get(calleeNode.text) : undefined);
        const spawning = operation !== undefined && this.options.spawnOperations?.has(operation);
        // A copy of a callable has the same callback contract as its source.
        const copied = global === 'dup' ? lenses.get(0)?.source : undefined;
        const copy = copied?.type === 'id' ? this.lookup(env, copied.text, n.loc) : undefined;
        const copiedOnce = copy && !copy.path.length ? copy.root.callsOnce : undefined;
        /** What the channel being sent on carries, as far as it is known. */
        let carriedBy: Ty | undefined;
        // A call of the definition itself sees only a variable, but its signature says more.
        // An unsigned member of a larger group still has its shape.
        const parameters = target
            ? (target.signature ?? (this.group.mutual ? signature : undefined))
            : signature;
        const matcher = new Matcher(this.solver, () => true),
            passedTypes: Ty[] = [];
        const wanted = (i: number): Hint => {
            if (parameters?.tag !== 'fn') return undefined;
            passedTypes.forEach((t, j) => {
                const parameter = valueOf(parameters.args[j]);
                if (parameter && t) matcher.learn(parameter, t);
            });
            const parameter = valueOf(parameters.args[i]);
            return parameter && matcher.fill(parameter);
        };
        const args = argsNodes.map((a, i) => {
            if (a.type === 'lens') {
                const { view, replacement, owned, effects } = lenses.get(i)!;
                passedTypes[i] = view.read;
                // A lens that does less fits where one that may do more is expected.
                const passed = freshEffect();
                this.solver.effects.include(effects, passed, a.lens.loc);
                return flow(view.read, replacement, view.replaceable, owned, passed);
            }
            // A temporary receiver was inferred once already, where a first argument goes.
            const value = i === 0 && receiverValue ? receiverValue : this.linear(a, env, wanted(i));
            const expected = parameters?.tag === 'fn' ? parameters.args[i] : undefined;
            const callback =
                expected?.tag === 'plain' ? this.solver.prune(expected.value) : undefined;
            const actual = this.solver.prune(value);
            if (spawning && i === 0 && actual.tag === 'fn')
                this.requireSilentTask(actual.throws ?? NO_THROWS, n.loc);
            let supplied = value;
            if (
                accepts?.includes(i) &&
                callback?.tag === 'fn' &&
                !callback.needs &&
                actual.tag === 'fn' &&
                actual.needs
            ) {
                // Resolve the callback's row after its recursion group is known, while
                // retaining the dependency environment at this particular call site.
                const ambient = this.ambient;
                this.deferred.push(() => {
                    const surrounding = this.ambient;
                    this.ambient = ambient;
                    try {
                        this.bindNeeds(value, n.loc);
                    } finally {
                        this.ambient = surrounding;
                    }
                });
                supplied = fn(
                    actual.args,
                    actual.result,
                    actual.capture,
                    undefined,
                    actual.throws,
                    actual.effects,
                );
                this.builder.supplies.add(this.builder.node(a));
            }
            passedTypes[i] = supplied;
            if (global === 'chanSend' && i === 0) {
                const channel = this.solver.prune(value);
                if (channel.tag === 'con' && channel.name === CHANNEL) carriedBy = channel.args[0];
            }
            if (accepts?.includes(i) && a.type === 'id')
                this.consumingUses.add(this.builder.node(a));
            const forwarded =
                target && this.group.mutual
                    ? this.forwardTo(target, i, callee, value, a)
                    : undefined;
            const passed =
                forwarded ??
                this.fitting(global, scheme, () => {
                    this.recheckArgument(callee, i, supplied, accepts, a);
                    return global === 'chanSend' && i === 1
                        ? this.sent(value, carriedBy)
                        : this.argumentType(callee, i, supplied, accepts, a);
                });
            this.hold(a, value);
            return plain(passed, this.solver.freshMode());
        });
        // The callee has them all now.
        this.temporaries.length = held;
        for (const { source, view, revisions } of lenses.values())
            if (
                source.type !== 'id' &&
                source.type !== 'field' &&
                source.type !== 'tuple' &&
                view.targets.some((b, i) => this.revision(b) !== revisions[i])
            )
                this.error(
                    'alias-conflict',
                    n.loc,
                    'Arguments change the owner of an active computed lens',
                );
        const read = this.solver.fresh(),
            write = this.solver.fresh(),
            // Unknown until the callee's result is known (a self-call resolves it from the body).
            replaceable = this.solver.fresh(),
            resultMode = this.solver.freshMode(),
            resultOwned = this.solver.fresh();
        if (!lensResult && target?.signature?.result.tag === 'plain')
            this.seed(read, target.signature.result.value);
        const needed = this.calleeNeeds(callee, target, n.loc);
        const known = this.solver.prune(callee);
        // A call of a member throws what that member does.
        const thrown = target
            ? target.selfThrows
            : known.tag === 'fn'
              ? (known.throws ?? NO_THROWS)
              : this.throws.freshRow(n.loc);
        const performed = freshEffect(),
            resultEffects = freshEffect();
        /** Filled as lens arguments turn out to move. */
        const moved: number[] = [];
        const used = fn(
            args,
            lensResult
                ? flow(read, write, replaceable, resultOwned, resultEffects)
                : plain(read, resultMode),
            known.tag === 'fn' ? known.capture : undefined,
            needed,
            recursive && known.tag === 'fn' ? known.throws : thrown,
            performed,
        ) as Ty & { tag: 'fn' };
        // A call says nothing about the kind of what it calls.
        if (known.tag === 'fn') this.solver.alike(used, known);
        else used.unstated = true;
        const given = this.solver.prune(callee);
        this.fitting(global, scheme, () => {
            try {
                this.matching(
                    (mismatch) => this.callReason(n, callee, used, mismatch, argsNodes, calleeNode),
                    () => this.solver.unify(callee, used, n.loc),
                );
            } catch (e) {
                throw miscounted(e, n, given, argsNodes, calleeNode);
            }
        });
        this.solver.effects.include(performed, this.performs, n.loc, 'call');
        {
            const dependency = dependencyRoot(calleeNode);
            const name =
                global ??
                (calleeNode.type === 'id' || calleeNode.type === 'op'
                    ? calleeNode.text
                    : undefined);
            const definition =
                target?.builder.context.id ??
                this.calleeDefinitions.get(calleeNode) ??
                (name ? this.options.definitions?.get(name) : undefined);
            // A value of this body, such as a closure written here.
            const local = !dependency && !global && !target && calleeNode.type !== 'op';
            const passed: { value: FunctionValue; dependency?: string }[] = [];
            const needed = new Set(this.neededNames(signature));
            argsNodes.forEach((a, i) => {
                if (a.type === 'lens' || !performsThrough[i]) return;
                for (const value of this.effectValues(a, passedTypes[i])) passed.push({ value });
                for (const need of this.neededNames(passedTypes[i]!)) needed.add(need);
            });
            for (const need of dependency ? [dependency.name] : needed)
                for (const value of this.injectedEffects.get(need) ?? [])
                    passed.push({ value, dependency: need });
            const written = name ?? dependency?.written;
            this.trace.record(this.performs, {
                kind: 'call',
                moved,
                loc: n.loc,
                performs: performed,
                ...(written ? { callee: { name: written, ...(local ? {} : { definition }) } } : {}),
                own: performsOwn,
                passed,
                ...(dependency ? { direct: true as const } : {}),
                ...(local ? { local: true as const } : {}),
            });
            if (lensResult)
                this.trace.lens(resultEffects, {
                    kind: 'producer',
                    name: written ?? 'a function',
                    ...(local || !definition ? {} : { definition }),
                });
        }
        // A detached call's spawn effect comes only from the selected platform's checked
        // operation (its generated wrapper); inference never introduces one by name.
        if ((n as { detached?: boolean }).detached) {
            if (other) this.group.silentTasks.push(() => this.requireSilentTask(thrown, n.loc));
            else this.requireSilentTask(thrown, n.loc);
        } else {
            // An operator is spelled by its `op` node, which names a builtin intrinsic
            // (`/` is `native//`), so it resolves the same way a named callee does.
            const name =
                global ??
                (calleeNode.type === 'id' || calleeNode.type === 'op'
                    ? calleeNode.text
                    : undefined);
            const definition =
                target?.builder.context.id ??
                this.calleeDefinitions.get(calleeNode) ??
                (name ? this.options.definitions?.get(name) : undefined);
            const dependency = dependencyRoot(calleeNode);
            const passed: Passed[] = [];
            if (!this.neverThrows(thrown)) {
                argsNodes.forEach((a, i) => {
                    if (a.type === 'lens' || !carries[i]) return;
                    for (const value of this.passedValues(a, passedTypes[i]))
                        passed.push({ value });
                    for (const need of this.neededNames(passedTypes[i]!)) needNames.add(need);
                });
                for (const need of dependency ? [dependency.name] : needNames)
                    for (const value of this.injected.get(need) ?? [])
                        passed.push({ value, dependency: need });
            }
            const written = name ?? dependency?.written;
            this.throws.include(this.sink, thrown, n.loc, {
                kind: 'call',
                ...(written ? { callee: { name: written, definition } } : {}),
                own,
                ...(passed.length ? { passed } : {}),
                ...(dependency ? { direct: true as const } : {}),
            });
        }
        const what =
            calleeNode.type === 'id' || calleeNode.type === 'op'
                ? `\`${calleeNode.text}\``
                : 'this call';
        // A callee that says nothing borrows.
        for (const flag of [
            ...[...lenses.values()].map((l) => l.owned),
            ...(lensResult ? [resultOwned] : []),
        ])
            if (this.solver.lensOwnership(flag) === 'unknown')
                this.solver.unify(flag, BORROWED_LENS, n.loc);
        const borrowed: LensArgument[] = [];
        for (const argument of lenses.values())
            if (this.solver.lensOwnership(argument.owned) === 'owned') {
                moved.push(argument.effects);
                this.watch(argument.end, () => this.moveLens(n, argument));
            } else borrowed.push(argument);
        // Lenses end like nested scopes: the last one set up is restored first.
        const restore = () =>
            [...borrowed]
                .reverse()
                .forEach((l) =>
                    this.watch(l.end, () =>
                        this.endLens(l.effects, () => l.view.put(l.replacement), n.loc),
                    ),
                );
        // What a member's signature publishes as shared, its callers in the group get so too.
        const published =
            other?.signature?.result.tag === 'plain' &&
            this.options.linearTypes &&
            this.solver.modeOf(other.signature.result.mode) === 'shared';
        this.resultModes.set(
            n,
            (n as { share?: boolean }).share || published ? SHARED : resultMode,
        );
        argsNodes.forEach((a, i) => {
            const param = args[i];
            if (a.type === 'lens' || param.tag !== 'plain') return;
            const argument = this.solver.modeOf(this.modeOf(a));
            if (argument === 'shared' && this.solver.ownership(param) === 'unknown')
                // A shared argument can only go to a position that reads: settle an open one.
                this.solver.unifyMode(param.mode, SHARED, a.loc);
            if (this.solver.ownership(param) === 'owned')
                this.requireOwned(
                    a,
                    a.loc,
                    'A plain (shared) value cannot go where a `mut` one is expected; `dup(x)` it first',
                );
        });
        if (!lensResult) {
            restore();
            // A callee that throws leaves its lenses as one that returns does.
            this.throwPoint(thrown, n.loc, what);
            if (copy && !copy.path.length) {
                copy.root.callsOnce = copiedOnce;
                this.callsOnce.set(n, copiedOnce);
            }
            return { read, put: () => {}, targets: [] };
        }
        // A callee that throws gives no lens, so what it borrows is still to be put back.
        this.throwPoint(thrown, n.loc, what);
        // A moved lens is the callee's now, so the result does not hang off the caller's storage.
        return {
            read,
            targets: borrowed.flatMap((l) => l.view.targets),
            provenance: borrowed.flatMap((l) => l.view.provenance ?? l.view.targets),
            replaceable,
            owned: resultOwned,
            put: (t) => {
                this.solver.unify(write, t, n.loc);
                // The callee's cleanup runs here.
                this.performsEnd(resultEffects, n.loc);
                restore();
            },
        };
    }
    /**
     * Argument `index` of a call to a member. Whether the member calls a closure exactly
     * once is not known until every body is, so a name passed on is noted, and what a
     * restricted closure is passed as is returned: one that leaves the parameter's kind to
     * the member, which is then required to take it.
     */
    private forwardTo(
        target: Inferencer,
        index: number,
        callee: Ty,
        value: Ty,
        node: Linear,
    ): Ty | undefined {
        if (node.type === 'id') this.forwards.set(this.builder.node(node), { target, index });
        const argument = this.solver.prune(value),
            known = this.solver.prune(callee);
        if (argument.tag !== 'fn' || !argument.capture || argument.open) return undefined;
        const parameter = known.tag === 'fn' ? valueOf(known.args[index]) : undefined;
        const expected = parameter && this.solver.prune(parameter);
        // A parameter typed to take it needs nothing shown of the body that has it.
        if (expected?.tag === 'fn') {
            if (expected.capture === 'linear' || expected.open) return undefined;
            if (argument.capture === expected.capture) return undefined;
        } else if (expected && expected.tag !== 'meta') return undefined;
        this.group.restricted.push({
            target,
            index,
            node,
            capture: argument.capture,
        });
        const passed = fn(
            argument.args,
            argument.result,
            expected?.tag === 'fn' ? expected.capture : undefined,
            argument.needs,
            argument.throws,
            argument.effects,
        ) as Ty & { tag: 'fn' };
        if (expected?.tag !== 'fn') passed.unstated = true;
        return passed;
    }
    /** Nothing waits for a spawned task, so nothing could catch what it threw. */
    private requireSilentTask(thrown: Ty, loc: number): void {
        const row = this.solver.prune(thrown);
        const named = row.tag === 'record' ? row.fields.map((f) => f.name) : [];
        const tail = this.throws.tail(row);
        const why = () => 'it is called in a spawned task, where nothing could catch an error';
        if (named.length || (tail && !this.silence(tail, loc, this.externalVariables(), why)))
            this.error(
                'throw-in-task',
                loc,
                `A spawned task cannot throw${
                    named.length ? `, and this one can throw ${named.join(', ')}` : ''
                }; catch the errors inside it`,
            );
    }
    private moveLens(n: Linear | Lens, { source, view, replacement, effects }: LensArgument): void {
        const loc = (n as { loc: number }).loc;
        if (!view.owned || this.solver.lensOwnership(view.owned) !== 'owned')
            this.error(
                'borrowed-lens-move',
                loc,
                'This lens is borrowed, so it cannot move into a `mut ~` parameter. A lens is owned when it comes from a function that borrows no lens, or is itself a `mut ~` parameter',
            );
        if (view.holder) this.movable(view.holder, loc);
        // Its new holder ends it, so nothing here performs what that does.
        this.under(effects, () => view.put(replacement));
        if (view.holder) {
            this.solver.effects.include(view.holder.root.ownedLens!.effects, effects, loc);
            view.holder.root.moved = true;
            view.holder.root.movedAt = this.solver.at;
            this.builder.lensMoves.push({
                node: this.builder.node(source),
                binding: view.holder.id!,
            });
        }
    }
    /**
     * What goes onto a channel carrying `expected`. Sending does not decide what kind of
     * function the channel carries: one of any kind may go where it is must-call.
     */
    private sent(value: Ty, expected: Ty | undefined): Ty {
        const t = this.solver.prune(value),
            e = expected && this.solver.prune(expected);
        if (t.tag === 'fn') {
            if (t.open) return value;
            if (e?.tag === 'fn' && !e.open) return this.fitKind(t, e);
            const copy = fn(t.args, t.result, 'linear', t.needs, t.throws, t.effects) as Ty & {
                tag: 'fn';
            };
            if (!e || e.tag !== 'fn') {
                this.solver.openKind(copy, kindRank(t.capture));
                return copy;
            }
            e.open!.floor = Math.max(e.open!.floor, kindRank(t.capture));
            return this.solver.alike(copy, e);
        }
        return this.withParts(value, e, (v, w) => this.sent(v, w));
    }
    /**
     * A function that restricts its holder less than the expected kind may go there: it can
     * always be held to more.
     */
    private fitKind(value: Ty, expected: Ty | undefined): Ty {
        const t = this.solver.prune(value),
            e = expected && this.solver.prune(expected);
        if (t.tag === 'fn')
            return e?.tag === 'fn' &&
                !t.open &&
                !e.open &&
                kindRank(t.capture) < kindRank(e.capture)
                ? fn(t.args, t.result, e.capture, t.needs, t.throws, t.effects)
                : value;
        return e ? this.withParts(value, e, (v, w) => this.fitKind(v, w)) : value;
    }
    /** `value` with each part replaced, alongside the matching part of `expected`. */
    private withParts(
        value: Ty,
        expected: Ty | undefined,
        part: (value: Ty, expected: Ty | undefined) => Ty,
    ): Ty {
        const t = this.solver.prune(value),
            e = expected;
        let changed = false;
        const each = (v: Ty, w: Ty | undefined) => {
            const next = part(v, w);
            if (next !== v) changed = true;
            return next;
        };
        let result = value;
        if (t.tag === 'tuple') {
            const items = t.items.map((v, i) =>
                each(v, e?.tag === 'tuple' ? e.items[i] : undefined),
            );
            result = tuple(...items);
        } else if (t.tag === 'record') {
            const fields = t.fields.map((f) => ({
                name: f.name,
                type: each(
                    f.type,
                    e?.tag === 'record' ? e.fields.find((g) => g.name === f.name)?.type : undefined,
                ),
            }));
            result = record(fields, t.rest);
        } else if (t.tag === 'union') {
            result = union(each(t.row, e?.tag === 'union' ? e.row : undefined));
        } else if (t.tag === 'con' && t.name !== CHANNEL) {
            const args = t.args.map((v, i) => each(v, e?.tag === 'con' ? e.args[i] : undefined));
            result = con(t.name, ...args);
        }
        return changed ? result : value;
    }
    private recheckArgument(
        callee: Ty,
        index: number,
        value: Ty,
        accepts: OnceParameters,
        node: Linear,
    ): void {
        const known = this.solver.prune(callee);
        if (known.tag !== 'fn' || accepts?.includes(index)) return;
        const parameter = known.args[index];
        if (parameter?.tag !== 'plain') return;
        const expected = this.solver.prune(parameter.value);
        if (expected.tag !== 'fn' || expected.capture === 'linear') return;
        // What the parameter takes now: the types may yet change, if one is sent on a channel.
        const taken = expected.capture;
        this.deferred.push(() => {
            const argument = this.solver.prune(value);
            if (argument.tag === 'fn' && argument.capture && argument.capture !== taken)
                this.unaccepted(node, argument.capture);
        });
    }
    private unaccepted(node: Linear, capture: Capture): never {
        return this.error(
            capture === 'linear' ? 'linear-unconsumed' : 'shared-closure',
            (node as { loc: number }).loc,
            capture === 'linear'
                ? 'This closure must be called exactly once, and the function may drop or reuse it. Take it as a `mut` parameter and call it exactly once on every path'
                : 'This closure captured a `mut` value, so it cannot be shared, and the function may share or reuse it. Take it as a `mut` parameter and call it exactly once on every path',
        );
    }
    /**
     * Unification keeps restricted closures apart from ordinary ones. One may still go to a
     * function parameter that is known to call it exactly once.
     */
    private argumentType(
        callee: Ty,
        index: number,
        value: Ty,
        accepts: OnceParameters,
        node: Linear,
    ): Ty {
        const argument = this.solver.prune(value);
        if (argument.tag !== 'fn') return value;
        const known = this.solver.prune(callee);
        if (known.tag !== 'fn') return value;
        const parameter = known.args[index];
        if (parameter?.tag !== 'plain') return value;
        const expected = this.solver.prune(parameter.value);
        // A type variable takes the closure as it is; the definition's drop and copy bounds apply.
        if (expected.tag !== 'fn') return value;
        if (argument.open) return value;
        // Defer mode: the value may throw cases the parameter does not list.
        const coerced = this.coercedThrows(argument, expected, node);
        const thrown = coerced ?? argument.throws;
        const as = (capture: Capture | undefined) =>
            fn(argument.args, argument.result, capture, argument.needs, thrown, argument.effects);
        if (expected.open) {
            expected.open.floor = Math.max(expected.open.floor, kindRank(argument.capture));
            return this.solver.alike(as(expected.capture), expected);
        }
        if (argument.capture === expected.capture) return coerced ? as(expected.capture) : value;
        // Calling a function once is always allowed, so a less restricted one may go where a
        // more restricted one is expected.
        if (expected.capture === 'linear' || !argument.capture) return as(expected.capture);
        if (!accepts?.includes(index)) this.unaccepted(node, argument.capture);
        return as(expected.capture);
    }
    /**
     * Defer mode: a function value may throw cases its parameter's row does not list. Accept it
     * when every case both rows name has the same payload type; the cases only the value names
     * escape uncaught at the boundary lowering builds. Returns the row to fit the call with (the
     * parameter's), or `undefined` when the argument still fits as it is.
     *
     * The comparison is structural and commits no substitution. Open rows other than the empty
     * remainder `widen` adds are left to the ordinary unify/widen path.
     */
    private coercedThrows(
        argument: Ty & { tag: 'fn' },
        expected: Ty & { tag: 'fn' },
        node: Linear,
    ): Ty | undefined {
        if (!this.options.allowEntryThrows) return undefined;
        const actual = this.solver.prune(argument.throws ?? NO_THROWS);
        const wanted = this.solver.prune(expected.throws ?? NO_THROWS);
        if (actual.tag !== 'record' || wanted.tag !== 'record') return undefined;
        // What the parameter says it can catch must be settled.
        if (this.throws.tail(wanted)) return undefined;
        const tail = this.throws.tail(actual);
        if (tail && !this.openedByWiden(tail)) return undefined;
        let extra = false;
        for (const field of actual.fields) {
            const match = wanted.fields.find((f) => f.name === field.name);
            if (!match) {
                extra = true;
                continue;
            }
            // A shared case must carry the same payload, or the consumer's arm binds wrongly.
            if (tyKey(this.solver.resolve(field.type)) !== tyKey(this.solver.resolve(match.type)))
                return undefined;
        }
        // The accepted direction is `widen`'s, and records nothing here.
        if (!extra) return undefined;
        const loc = (node as { loc: number }).loc;
        // Only `widen`'s own remainder may be closed here; nothing else can add to it.
        if (tail && !this.solver.closeRow(tail, loc)) return undefined;
        const actualType = fn(
            argument.args,
            argument.result,
            argument.capture,
            argument.needs,
            this.solver.prune(argument.throws ?? NO_THROWS),
            argument.effects,
        );
        this.builder.throwsCoercions.push({
            node: this.builder.node(node),
            expected,
            actual: actualType,
        });
        return wanted;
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
        const value = this.solver.relaxEffects(
            this.convert(this.widen(this.solver.instantiate(this.globals.get(actual)!)), 0),
            0,
        );
        // The parameter of a callee that takes it, so that the effects it limits are the
        // callee's to limit: a type that is only handed out leaves them to the use.
        const required = this.globals.get(requiredName)!;
        const callee = this.solver.instantiate({
            ...required,
            body: fn([plain(required.body, this.solver.freshMode())], plain(tuple(), SHARED)),
        }) as Ty & { tag: 'fn' };
        const parameter = (callee.args[0] as FlowTy & { tag: 'plain' }).value;
        this.recheckArgument(callee, 0, value, undefined, node);
        const passed = this.argumentType(callee, 0, value, undefined, node);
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
            comparableUnions([], this.abstractCapabilities, this.nominalIdentities),
            this.declaredLinear,
        );
        this.solver.clearBounds();
    }
    /** Whether `row` is a remainder that `widen` opened, which nothing else can fill. */
    private openedByWiden(row: Variable): boolean {
        return this.widenedThrows.some((opened) => {
            const t = this.solver.prune(opened);
            return (t.tag === 'meta' || t.tag === 'rigid') && t.id === row.id;
        });
    }
    /** A cleanup runs while an error may already be on its way out. */
    private requireNoCleanupThrows(cleanup: Sink, loc: number): void {
        const row = this.solver.prune(cleanup.row);
        const names = row.tag === 'record' ? row.fields.map((f) => f.name) : [];
        const tail = this.throws.tail(row);
        const why = () => 'it is called in the cleanup of a lens, which cannot throw';
        if (names.length || (tail && !this.silence(tail, loc, this.externalVariables(), why)))
            this.error(
                'throw-in-cleanup',
                cleanup.origins.get(names[0]!) ?? loc,
                'The cleanup of a lens cannot throw; catch the error inside it',
            );
    }
    private aslens(n: Lens & { type: 'aslens' }, env: Env): View {
        const read = this.linear(n.value, env);
        const temporary = this.freshBinding(read);
        this.declare(temporary, '$temporary', n, 'local');
        const bound = new Set(names(n.pat));
        const dependencies = [...new Set(free(n.body))]
            .filter((name) => !bound.has(name))
            .flatMap((name) => {
                const b = this.lookup(env, name, n.loc);
                return b.scheme ? [] : [b];
            });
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
            this.put(temporary, type, n.loc);
            record.staged = [...this.states(env), this.state(temporary.root)];
            // Transfer the owned final contents into cleanup-local storage. These
            // bindings do not borrow an enclosing owner and need not be refilled.
            const final = this.consume(temporary, n.loc);
            const sub = new Map(env);
            this.pattern(n.pat, final, sub);
            this.closeMatch([n.pat], n.loc);
            // A cleanup runs when its lens ends, perhaps outside the block that created it.
            const surrounding = this.ambient;
            this.ambient = NO_NEEDS;
            const surroundingSink = this.sink,
                cleanupThrows = (this.sink = this.throws.sink());
            const scope = this.inScope();
            // Nothing leaves a cleanup by throwing.
            const handlers = this.handlers.length;
            this.newHandler(scope);
            try {
                this.linear(n.body, sub);
                this.throws.settle(cleanupThrows, this.externalVariables(), this.later());
                this.requireNoCleanupThrows(cleanupThrows, n.loc);
            } catch (e) {
                if (e instanceof TypeDiagnostic && e.code === 'missing-dependency')
                    this.error(
                        'dependency-in-cleanup',
                        e.loc,
                        'The cleanup of a lens cannot use a dependency yet; read it into a binding before the lens',
                    );
                throw e;
            } finally {
                this.handlers.length = handlers;
                this.sink = surroundingSink;
                this.ambient = surrounding;
            }
            const locals = names(n.pat).map((name) => sub.get(name)!);
            this.builder.scopes.push({
                node: this.builder.node(n),
                bindings: locals.map((b) => b.id!),
                exit: locals.map((b) => this.state(b.root)),
            });
            this.forget(scope);
            record.cleaned = [...this.states(env), this.state(temporary.root)];
        };
        return {
            read,
            targets: [temporary, ...dependencies],
            provenance: [],
            put,
        };
    }
    private lensCase(n: Lens & { type: 'case' }, env: Env): View {
        if (n.value.type === 'lens')
            return this.error(
                'unsupported-lens-case',
                n.loc,
                'Matching a lens requires scoped restoration checking',
            );
        const scrutinee = this.linear(n.value, env);
        if (!n.cases.length) this.error('empty-case', n.loc, 'Case requires at least one branch');
        this.hintPatterns(n.cases.map((arm) => arm.pat));
        const roots = [...new Set([...env.values()].map((b) => b.root))];
        type Snapshot = {
            type: Ty;
            empty: Step[][];
            borrows: Set<Borrow>;
            revisions: Map<string, number>;
            moved?: boolean;
            callsOnce?: OnceParameters;
        }[];
        const snapshot = (): Snapshot =>
            roots.map((r) => ({
                type: r.type,
                empty: r.empty.map((p) => [...p]),
                borrows: new Set(r.borrows),
                revisions: new Map(r.revisions),
                moved: r.moved,
                callsOnce: r.callsOnce,
            }));
        const restore = (states: Snapshot) =>
            roots.forEach((r, i) =>
                Object.assign(r, {
                    ...states[i],
                    empty: [...states[i].empty],
                    borrows: new Set(states[i].borrows),
                    revisions: new Map(states[i].revisions),
                }),
            );
        const initial = snapshot();
        const join = (states: Snapshot[]): Snapshot =>
            roots.map((_, i) => {
                const empty = states.flatMap((s) => s[i].empty);
                const erase = (type: Ty) => {
                    const root: Root = {
                        type,
                        empty: [],
                        borrows: new Set(),
                        revisions: new Map(),
                    };
                    for (const path of empty.filter(
                        (p) => !empty.some((q) => q.length < p.length && this.overlaps(p, q)),
                    ))
                        this.put({ root, path }, tuple(), n.loc, false, true);
                    return root.type;
                };
                const type = erase(states[0][i].type);
                for (const state of states.slice(1)) {
                    try {
                        this.solver.unify(type, erase(state[i].type), n.loc);
                    } catch (e) {
                        this.explainBranchStates(e);
                        if (e instanceof TypeDiagnostic)
                            this.error(
                                'branch-state',
                                n.loc,
                                `Branches leave incompatible binding types: ${e.message}`,
                            );
                        throw e;
                    }
                }
                if (states.some((s) => !s[i].moved !== !states[0][i].moved))
                    this.error(
                        'branch-state',
                        n.loc,
                        'Every branch of a lens must move the same owned lenses',
                    );
                return {
                    type,
                    empty,
                    moved: states[0][i].moved,
                    callsOnce: states.map((s) => s[i].callsOnce).reduce(commonOnceParameters),
                    borrows: new Set(initial[i].borrows),
                    revisions: this.joinRevisions(states.map((s) => s[i].revisions)),
                };
            });
        const read = this.solver.fresh();
        const record: (typeof this.builder.branches)[number] = {
            node: this.builder.node(n),
            input: this.states(env),
            arms: [],
            output: [],
        };
        const replaceable = this.solver.fresh();
        const arms = n.cases.map((arm, at) => {
            restore(initial);
            const sub = new Map(env);
            if (arm.focus) this.matchFocus(arm.pat, scrutinee);
            else this.armPattern(n.cases, at, scrutinee, sub);
            const start = this.builder.transitions.length;
            const view = arm.focus
                ? this.focusLens(arm, this.focusOwner(n, env), sub)
                : this.lens(arm.body, sub);
            this.expect(read, view.read, arm.body.loc, () => ({
                subject: 'this arm of the `match`',
                expected: 0,
            }));
            this.solver.unifyReplaceable(
                replaceable,
                view.replaceable ?? REPLACEABLE,
                arm.body.loc,
            );
            const state = snapshot();
            record.arms.push({
                node: this.builder.node(arm.body),
                output: this.states(env),
                transitions: [start, this.builder.transitions.length],
            });
            return { view, state, empty: view.empty?.map((p) => [...p]) ?? [] };
        });
        this.closeMatch(
            n.cases.map((arm) => arm.pat),
            n.loc,
        );
        // An arm's lens ends when the joined one does, so the loans it left open stay open
        // until then, locking their owners whichever arm is selected.
        const opened = arms.map((a) =>
            a.state.map((s, j) => [...s.borrows].filter((b) => !initial[j].borrows.has(b))),
        );
        const loans = roots.map((_, j) => new Set(opened.flatMap((o) => o[j])));
        const covers = (outer: Step[], path: Step[]) =>
            outer.length <= path.length && outer.every((v, k) => path[k] === v);
        // What each arm moved out of an outer place, and which places only look empty,
        // being the owner of a borrowed match.
        const consumed: Step[][][][] = [],
            held: Step[][][] = roots.map(() => []);
        arms.forEach((a, i) => {
            consumed.push(
                a.state.map((s, j) =>
                    s.empty.filter((path) => {
                        if (initial[j].empty.some((p) => covers(p, path))) return false;
                        const focused = opened[i]![j]!.some((b) => b.focus && covers(b.path, path));
                        if (focused) held[j]!.push(path);
                        return !focused;
                    }),
                ),
            );
        });
        const setup = join(arms.map((a) => a.state)).map((s, j) => ({
            ...s,
            borrows: new Set([...s.borrows, ...loans[j]!]),
        }));
        restore(setup);
        record.output = this.states(env);
        record.held = roots.flatMap((r, j) =>
            r.place ? held[j]!.map((path) => ({ place: r.place!, path })) : [],
        );
        this.builder.branches.push(record);
        const external = (b: Binding): Binding[] => {
            // Existing computed focuses are outer storage with their own permits.
            // Only branch-local backing needs tracing to its retained owners.
            if (!roots.includes(b.root))
                return (b.root.protectedOwners ?? b.root.owners)?.flatMap(external) ?? [];
            const j = roots.indexOf(b.root);
            let permit = b.permit;
            while (permit && !initial[j].borrows.has(permit)) permit = permit.parent;
            return [{ ...b, permit, through: loans[j] }];
        };
        // A place one arm consumes is dropped by the others, so their lenses cannot point
        // into it or borrow it. What only a cleanup names is not part of that: it may refill it.
        arms.forEach((arm, i) => {
            const uses = [
                ...(arm.view.provenance ?? arm.view.targets).flatMap(external),
                ...opened[i]!.flatMap((list, j) => list.map((b) => ({ root: roots[j]!, ...b }))),
            ];
            for (const use of uses) {
                const j = roots.indexOf(use.root);
                const lost = consumed.some((c, k) =>
                    c[j]!.some(
                        (path) =>
                            k !== i &&
                            this.overlaps(path, use.path) &&
                            !consumed[i]![j]!.some((p) => covers(p, path)),
                    ),
                );
                if (lost) {
                    const name = [...env].find(([, b]) => b.root === use.root)?.[0];
                    this.error(
                        'branch-state',
                        n.loc,
                        `One arm of this lens consumes ${
                            name ? `\`${name}\`` : 'a value'
                        }, which the lens of another arm still uses`,
                    );
                }
            }
        });
        const targets = arms
            .flatMap((a) => a.view.targets.flatMap(external))
            .filter(
                (b, i, all) =>
                    !all.some(
                        (other, j) =>
                            other.root === b.root &&
                            other.permit === b.permit &&
                            other.path.length <= b.path.length &&
                            other.path.every((v, k) => b.path[k] === v) &&
                            (other.path.length < b.path.length || j < i),
                    ),
            );
        return {
            read,
            replaceable,
            targets,
            empty: arms.flatMap((a) => a.empty),
            provenance: arms.flatMap((a) => a.view.provenance ?? a.view.targets),
            put: (type) => {
                const current = snapshot();
                const outputs: Snapshot[] = [];
                // Nothing has touched what an arm's loan covers since setup, so each arm
                // finds it as that arm left it.
                const unlocked = current.map((s, j) => ({
                    ...s,
                    borrows: new Set([...s.borrows].filter((b) => !loans[j]!.has(b))),
                }));
                arms.forEach((arm, i) => {
                    restore(
                        unlocked.map((s, j) => {
                            const locked = [...loans[j]!]
                                .map((b) => b.path)
                                .sort((a, b) => a.length - b.length)
                                .filter(
                                    (path, k, all) => !all.slice(0, k).some((p) => covers(p, path)),
                                );
                            let { type, empty } = s;
                            for (const path of locked) {
                                const own = arm.state[j];
                                type = this.replaceAt(
                                    type,
                                    path,
                                    this.at(own.type, path, n.loc),
                                    n.loc,
                                );
                                empty = [
                                    ...empty.filter((p) => !this.overlaps(p, path)),
                                    ...own.empty.filter((p) => this.overlaps(p, path)),
                                ];
                            }
                            return {
                                ...s,
                                type,
                                empty,
                                borrows: new Set([...s.borrows, ...opened[i]![j]!]),
                            };
                        }),
                    );
                    arm.view.put(type);
                    outputs.push(snapshot());
                    record.arms[i].restored = this.states(env);
                });
                restore(join(outputs).map((s, i) => ({ ...s, borrows: unlocked[i]!.borrows })));
                record.restored = this.states(env);
            },
        };
    }
    /** An arm is the scope of what its pattern binds. */
    private bindingScope(arm: { pat: Pat; body: Linear }, sub: Env): void {
        const bound = names(arm.pat).map((name) => sub.get(name)!);
        if (bound.length)
            this.builder.scopes.push({
                node: this.builder.node(arm.body),
                bindings: bound.map((b) => b.id!),
                exit: bound.map((b) => this.state(b.root)),
            });
    }
    /** What a path may change about a place that outlives it. */
    private pathState(r: Root): PathState {
        return {
            type: r.type,
            empty: [...r.empty],
            revisions: new Map(r.revisions),
            moved: r.moved,
            callsOnce: r.callsOnce,
        };
    }
    private restorePaths(roots: Root[], states: PathState[]): void {
        roots.forEach((r, i) => {
            const state = states[i]!;
            r.type = state.type;
            r.empty = [...state.empty];
            r.revisions = new Map(state.revisions);
            r.moved = state.moved;
            r.callsOnce = state.callsOnce;
        });
    }
    /**
     * One state for the places `roots` after any of several paths, each given as how they
     * leave them. A place a path emptied is empty, and what the others kept there is dropped.
     */
    private joinStates(states: PathState[][], loc: number): PathState[] {
        return states.slice(1).reduce((joined, next) => {
            return joined.map((before, i) => {
                const after = next[i]!;
                try {
                    const empty = [...before.empty, ...after.empty];
                    const erase = (type: Ty): Ty => {
                        const root: Root = {
                            type,
                            empty: [],
                            borrows: new Set(),
                            revisions: new Map(),
                        };
                        for (const path of empty.sort((a, b) => b.length - a.length)) {
                            // An empty ancestor subsumes all of its descendants.
                            if (
                                !empty.some((p) => p.length < path.length && this.overlaps(p, path))
                            )
                                this.put({ root, path }, tuple(), loc, true, true);
                        }
                        return root.type;
                    };
                    const type = erase(before.type);
                    this.solver.unify(type, erase(after.type), loc);
                    return {
                        callsOnce: commonOnceParameters(before.callsOnce, after.callsOnce),
                        type,
                        empty,
                        revisions: this.joinRevisions([before.revisions, after.revisions]),
                        moved: before.moved || after.moved,
                    };
                } catch (e) {
                    this.explainBranchStates(e);
                    if (e instanceof TypeDiagnostic)
                        this.error(
                            'branch-state',
                            loc,
                            `Branches leave incompatible binding types: ${e.message}`,
                        );
                    throw e;
                }
            });
        }, states[0]!);
    }
    /**
     * Check the paths of a branch one after another, each from the state it starts in, and
     * join what they leave. A path that throws leaves nothing behind.
     */
    private joinArms(n: Linear, env: Env, roots: Root[], arms: BranchArm[]): void {
        const branchRecord: (typeof this.builder.branches)[number] = {
            node: this.builder.node(n),
            input: this.states(env),
            arms: [],
            output: [],
        };
        const initial = roots.map((r) => this.pathState(r));
        // Per outer place: whether some arm moved it, and whether some arm left it unrestorable.
        const moved = roots.map(() => false),
            unrestorable = roots.map(() => false);
        const before = this.diverged,
            beforeTrapped = this.trapped;
        let anyTrapped = false;
        const finished: PathState[][] = [],
            all: PathState[][] = [];
        for (const arm of arms) {
            this.restorePaths(roots, arm.start?.() ?? initial);
            this.diverged = false;
            this.trapped = false;
            // A `match` binds its pattern before what the arm itself does is recorded.
            const firstTransition = this.builder.transitions.length;
            const scope = this.inScope();
            const body = arm.run();
            const start = body ? this.builder.transitions.length : firstTransition;
            body?.();
            this.forget(scope);
            const diverges = this.diverged,
                trapped = this.trapped;
            anyTrapped ||= trapped;
            if (diverges) this.divergent.add(arm.node);
            else {
                finished.push(roots.map((r) => this.pathState(r)));
                roots.forEach((r, i) => {
                    if (r.moved) moved[i] = true;
                    else if (r.empty.length) unrestorable[i] = true;
                });
            }
            all.push(roots.map((r) => this.pathState(r)));
            branchRecord.arms.push({
                node: this.builder.node(arm.node),
                output: this.states(env),
                transitions: [start, this.builder.transitions.length],
                ...(diverges ? { diverges: true as const } : {}),
                ...(trapped ? { trapped: true as const } : {}),
            });
        }
        // Where every path throws, nothing follows, and any state will do.
        const joined = this.joinStates(finished.length ? finished : [all[0]!], n.loc);
        this.diverged = before || !finished.length;
        this.trapped = beforeTrapped || (!finished.length && anyTrapped);
        this.restorePaths(roots, joined);
        roots.forEach((r, i) => {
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
                this.performsEnd(r.ownedLens.effects, n.loc);
        });
        branchRecord.output = this.states(env);
        this.builder.branches.push(branchRecord);
    }
    private caseBody(n: Linear & { type: 'case' }, env: Env, expected?: Hint): Ty {
        if (n.value.type === 'lens')
            return this.error(
                'unsupported-lens-case',
                n.loc,
                'Matching a lens requires scoped restoration checking',
            );
        const scrutinee = this.linear(n.value, env),
            result = this.solver.fresh();
        if (!n.cases.length) this.error('empty-case', n.loc, 'Case requires at least one branch');
        this.hintPatterns(n.cases.map((arm) => arm.pat));
        const roots = [...new Set([...env.values()].map((b) => b.root))];
        const kind = this.branchKind(n);
        // Said here, before the patterns that stand for `then` and `else` would say it.
        if (kind !== 'match')
            this.within(n.value, () =>
                this.expect(scrutinee, con('Bool'), (n.value as Spot).loc, () => ({
                    subject:
                        kind === 'if' ? 'the condition of an `if`' : `the left side of \`${kind}\``,
                    expected: 1,
                    at: n.value as Spot,
                })),
            );
        this.joinArms(
            n,
            env,
            roots,
            n.cases.map((branch, at) => ({
                node: branch.body,
                run: () => {
                    const sub = new Map(env);
                    if (branch.focus) this.matchFocus(branch.pat, scrutinee);
                    else this.armPattern(n.cases, at, scrutinee, sub);
                    return () => {
                        const close =
                            branch.focus && this.openFocus(branch, this.focusOwner(n, env), sub);
                        const found = this.linear(
                            branch.body,
                            sub,
                            either(this.solver, expected, result),
                        );
                        close?.();
                        if (!this.trapped)
                            this.within(branch.body, () =>
                                this.expect(result, found, branch.body.loc, () =>
                                    this.armReason(n, at),
                                ),
                            );
                        this.bindingScope(branch, sub);
                    };
                },
            })),
        );
        this.closeMatch(
            n.cases.map((arm) => arm.pat),
            n.loc,
        );
        this.callsOnce.set(
            n,
            n.cases.map((arm) => this.callsOnce.get(arm.body)).reduce(commonOnceParameters),
        );
        return result;
    }
}

/** `#log` or `#r.log`: what a dependency is, or holds. */
/** Whether a lens expression chooses between lenses anywhere. */
function hasBranch(tree: unknown): boolean {
    if (!tree || typeof tree !== 'object') return false;
    if ((tree as { type?: unknown }).type === 'case') return true;
    return Object.values(tree).some(hasBranch);
}

function dependencyRoot(n: Linear): { name: string; written: string } | undefined {
    if (n.type === 'need') return { name: n.name, written: `#${n.name}` };
    // Pure mode reads a field of a dependency out of a temporary copy of it.
    if (n.type === 'let' && n.value.type === 'need' && n.pat.type === 'id') {
        let at = n.body;
        const path: string[] = [];
        while (at.type === 'field') {
            path.unshift(at.name);
            at = at.target;
        }
        if (at.type === 'id' && at.text === n.pat.text)
            return {
                name: n.value.name,
                written: [`#${n.value.name}`, ...path].join('.'),
            };
    }
    if (n.type !== 'field') return undefined;
    const root = dependencyRoot(n.target);
    return root && { name: root.name, written: `${root.written}.${n.name}` };
}
