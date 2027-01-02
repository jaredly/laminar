import type { PlatformAuthority } from '../../check-options.ts';
import type { Diagnostic } from '../../diagnostics.ts';
import type { Step } from '../elaborated.ts';
import type { Spot } from '../mismatch.ts';
import type { Lens, Linear, Term, Type } from '../ast.ts';
import type { Scheme, Solver, Ty } from '../types.ts';
import type { Pending } from '../../unwind.ts';
import type { MethodTarget } from '../methods.ts';
import type { OrderShape } from '../order-shapes.ts';
import type { AbstractNominalDefinition, NominalDefinition } from '../nominal.ts';
import type { Copies, Copy } from './copies.ts';

/**
 * Shared state types of the inferencer, moved out of `infer.ts` unchanged so that the concerns
 * under `infer/` can name them without importing the `Inferencer` class.
 */
export type Borrow = {
    path: Step[];
    parent?: Borrow;
    id: string;
    at?: Spot;
    /** The owner of a borrowed match: empty to the checker while it is open, though nothing moves. */
    focus?: boolean;
};
export type OnceParameters = readonly number[] | undefined;
/** A write path, how many times it was written and where last; the path is kept beside its key. */
export type Revision = { readonly path: Step[]; readonly count: number; readonly at?: Spot };
/** A moved-out path and what it held. */
export type Vacated = { readonly path: Step[]; readonly type: Ty };
/** A moved-out path and where it was moved from. */
export type VacatedAt = { readonly path: Step[]; readonly spot: Spot };
/**
 * What makes a lens read-only: that it is of a shared value, or that it comes from a lens
 * parameter written `~A`. The parameter takes mutable or shared storage alike, so its body
 * knows `either`. This is what a message says to change; `Root.shared` is what it allows.
 */
export type LensSource = 'shared' | 'constant' | 'either';
/** A place that may be read but not written or moved out of, and what says so. */
export type ReadOnly = {
    /** What names it in a message: the lens parameter or shared binding it is, or an ancestor. */
    name: string;
    source: LensSource;
    /** `name` is what a function result is, not a lens parameter that can be declared `mut ~`. */
    derived?: true;
};
export type Root = {
    /**
     * Set when this place is the focus of a read-only lens, or a view of one. Every binding on
     * the root, so every alias, projection and pattern name, reads it and cannot write it, move
     * out of it or pass it on as a writable lens.
     */
    readOnly?: ReadOnly;
    /**
     * Set, with `readOnly`, when all that a lens of this place reaches is shared, so nothing
     * ever writes it. Its lenses borrow nothing: any number of them may overlap, and the value
     * can still be read by name. A parameter written `~A` may stand on `mut` storage, so it is
     * never this.
     */
    shared?: true;
    /** Evidence for the function value currently occupying this whole place. */
    callsOnce?: OnceParameters;
    /** Whether the value here is shared, for a name whose uses follow its value (`evaluated`). */
    mode?: Ty;
    /** Provenance retained while this computed focus owns deferred restoration. */
    owners?: Binding[];
    // Exclusive protection is independent of permission to retain owned backing.
    protectedOwners?: Binding[];
    /** For the focus of a computed lens or a match: what ending it may touch. See `View.holds`. */
    holds?: Binding[];
    place?: string;
    type: Ty;
    empty: Step[][];
    /**
     * The type each emptied path held when it was last moved out; a move leaves unit behind.
     * Only read for a path that is empty now.
     */
    vacated?: Map<string, Vacated>;
    /** Paths a read may or may not have emptied: see `Copy`. */
    pending?: Copies;
    borrows: Set<Borrow>;
    revisions: Map<string, Revision>;
    /**
     * Set when this place is an owned lens. `permit` is the one its own binding holds: a
     * reborrow has a different one, so only the whole, original binding can move.
     */
    ownedLens?: { permit?: Borrow; effects: number };
    /** The owned lens left for another holder, which also ends it. */
    moved?: boolean;
    /** Where each emptied path was last moved from, and the lens as a whole. */
    vacatedAt?: Map<string, VacatedAt>;
    movedAt?: Spot;
};
/** What a path may change about a place that outlives it. */
export type PathState = {
    type: Ty;
    empty: Step[][];
    pending?: Copies;
    revisions: Map<string, Revision>;
    moved?: boolean;
    callsOnce?: OnceParameters;
};
/** One path through a branch. `run` may return the part whose effects are the path's own. */
export type BranchArm = {
    node: Linear;
    start?: () => PathState[];
    run: () => void | (() => void);
};
export type Binding = {
    id?: string;
    root: Root;
    path: Step[];
    scheme?: Scheme;
    /** A name, or a part of one, for a lens: see `BindingAccess`. */
    lens?: true;
    /** A value that was bound `mut`, which only its binder or a capture of it says. */
    mutable?: true;
    /**
     * Set, with `scheme`, on what a body may name without owning it: a published definition, a
     * member of its group or a method its `where` clause gives it. Any number of these are in
     * scope, so the elaboration lists one, and `id` is set, only once something uses it.
     */
    global?: { name: string; definition: string };
    permit?: Borrow;
    /** For a target of a lens-valued `case`: the loans its arms left open, which it may pass. */
    through?: ReadonlySet<Borrow>;
    /**
     * Set on a user-written alias of a non-replaceable lens (`let r = ~find(...)`): the whole
     * value has no storage, so it cannot be assigned, moved out or passed as a stored lens.
     * Absent means replaceable. Only the whole binding (empty path) is affected; aliases copy
     * it, except the owner alias that `normalizeBorrowed` generates for a match, which has it
     * as `spine`.
     */
    replaceable?: Ty;
    /** How long `path` is where `replaceable` applies: a name for a recursive field has a path. */
    replaceableAt?: number;
    /** The flag of a match's owner, which its parts in recursive fields share. */
    spine?: Ty;
};
/**
 * The flag on the whole of what `b` names. A lens built from constructors has a fixed spine:
 * neither it nor a part in a field declared as the same type can be replaced.
 */
export const wholeFlag = (b: Binding): Ty | undefined =>
    b.path.length === (b.replaceableAt ?? 0) ? b.replaceable : undefined;
/**
 * The published definitions a body can see. Each is imported and bound the first time `get` is
 * asked for it, and is one binding from then on; `has` and `names` import nothing.
 */
export interface Globals {
    get(name: string): Binding | undefined;
    has(name: string): boolean;
    /** In the order they were published. */
    names(): Iterable<string>;
}
/**
 * The names in scope, in two layers. The globals are the published definitions every scope of
 * a checker sees, each with a scheme. The locals are what a scope binds, and what a group's
 * members are bound as. `child` copies only the locals, so a scope or branch that binds names
 * leaves its parent as it was, and every scope shares the globals: one that is first looked up
 * inside a scope is the same binding outside it.
 */
export class Env {
    constructor(
        private readonly globals: Globals,
        private readonly own: Map<string, Binding> = new Map(),
    ) {}
    /** An environment with no globals and no locals. */
    static empty(): Env {
        return new Env({ get: () => undefined, has: () => false, names: () => [] });
    }
    get(name: string): Binding | undefined {
        return this.own.get(name) ?? this.globals.get(name);
    }
    has(name: string): boolean {
        return this.own.has(name) || this.globals.has(name);
    }
    /** Bind `name` as a local, shadowing any global of that name. */
    set(name: string, binding: Binding): void {
        this.own.set(name, binding);
    }
    /** A scope inside this one: its own locals, starting from these, and the same globals. */
    child(): Env {
        return new Env(this.globals, new Map(this.own));
    }
    /**
     * Every name in scope, each once, in the order a single map of the globals and then the
     * locals would give. For spelling suggestions, where ties are decided by order.
     */
    names(): string[] {
        return [
            ...this.globals.names(),
            ...[...this.own.keys()].filter((name) => !this.globals.has(name)),
        ];
    }
    /**
     * The locals, with their names, in the order the same single map would give: a local that
     * shadows a global keeps that global's place, which comes first. Globals are not included.
     * Group members are locals, so a caller that must skip those with a scheme does so itself.
     */
    locals(): [string, Binding][] {
        const shadowing: [string, Binding][] = [],
            others: [string, Binding][] = [];
        for (const entry of this.own) (this.globals.has(entry[0]) ? shadowing : others).push(entry);
        if (shadowing.length > 1) {
            // Few scopes shadow two globals, so only those pay for the order of all of them.
            const order = new Map([...this.globals.names()].map((name, i) => [name, i]));
            shadowing.sort((a, b) => order.get(a[0])! - order.get(b[0])!);
        }
        return [...shadowing, ...others];
    }
}
/** A spread's value: what it holds now, what it held before any moves, and the emptied fields. */
export type SpreadValue = {
    current: Ty;
    original: Ty;
    holes: Set<string>;
    /** The fields that something was read from, and may have emptied. */
    read: { name: string; copy: Copy }[];
};
export type View = {
    /** Stage final focus contents now; the returned action completes restoration. */
    provenance?: Binding[];
    empty?: Step[][];
    read: Ty;
    put: (type: Ty) => void;
    targets: Binding[];
    /**
     * Every binding that ending this lens may touch: what it is of, what it keeps borrowed, and
     * what its deferred restorations and cleanups name. Absent means `targets`. A function
     * returning a lens may release a parameter only if nothing here reaches it.
     */
    holds?: Binding[];
    /**
     * Whether the whole value can be replaced; absent means `REPLACEABLE`. Only a
     * constructor of lenses over a multi-constructor type is `FIXED`.
     */
    replaceable?: Ty;
    /** The lens mode: whether this lens may move to another holder; absent means writable borrowed. */
    lensMode?: Ty;
    /**
     * Set when the lens is read-only: its places cannot be written or moved out of. A view of
     * a read-only lens is one, whatever builds it; there is no way to a writable lens from it.
     * `null` is a lens known to be writable, and absent leaves it to the places it targets.
     */
    readOnly?: ReadOnly | null;
    /** The binding that loses the lens if it moves; absent for a temporary. */
    holder?: Binding;
    /** The lenses a tuple or constructor of lenses is built from, which move together. */
    parts?: { source: Lens; view: View }[];
};
export const holdsOf = (view: View): Binding[] => view.holds ?? view.targets;

/** One lens argument of a call, from its setup until the call returns it or takes it. */
export type LensArgument = {
    source: Lens;
    view: View;
    /** The targets' revisions just after setup. */
    revisions: number[];
    replacement: Ty;
    /** Unknown until the callee is: its signature says whether this call borrows or moves. */
    lensMode: Ty;
    /** The effect variable of ending it, here or wherever it moves. */
    effects: number;
    end: Pending<Root>;
};

export type InferOptions = Pick<PlatformAuthority, 'effectAliases' | 'selected'> & {
    /** Canonical defining-scope metadata used only while expanding a checked alias body. */
    aliasDefinitions?: TypeDefinitions;
    plainBinders?: ReadonlySet<number>;
    /** Source offsets of the binders that are `mut`, written or not: see `desugarPlain`. */
    mutBinders?: ReadonlySet<number>;
    /** Where the types of earlier items were declared. */
    declarations?: ReadonlyMap<string, { loc: number; end?: number }>;
    /**
     * Every type and member the source declares, whether or not it has been checked, for
     * saying what an unbound name may have meant.
     */
    declaredNames?: DeclaredNames;
    /**
     * The member a dot call on nominal `owner` selects, from the checker's published
     * environment. Inference finds every member that is visible by name, so it only asks this
     * for one that is not, and for the diagnostic that says so.
     */
    methodMember?: (owner: string, member: string, loc: number) => MethodTarget;
    /** The `compare` of the structural types of a shape. Without it, they have no order. */
    structuralCompare?: StructuralCompare;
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
    /** Told when `allowEntryThrows` accepts something that strict checking would not. */
    onLeniency?: () => void;
};
/** The generated definition of `compare` for one shape, checked and ready to be used. */
export type StructuralCompare = (shape: OrderShape) => { scheme: Scheme; definition: string };
/** What expression recovery needs; absent, a body checks exactly as in strict mode. */
export type ExpressionRecovery = {
    /** Nodes to replace by a trap, with the diagnostic each reports. */
    regions: ReadonlyMap<string, Diagnostic>;
    /** Names that could not be defined, with why. */
    poisoned: ReadonlyMap<string, Diagnostic>;
};

export type DeclaredNames = {
    types: ReadonlySet<string>;
    members: ReadonlySet<string>;
    /** The identity of each declared type that a module graph names by one, by its spelling. */
    spelled: ReadonlyMap<string, string>;
};

/** Declared type names. A nominal type is a type of its own; an alias expands at each use. */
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

export type TypeDefinitions = ReadonlyMap<string, TypeDefinition>;

/**
 * A type whose declaration has not resolved yet. Only its name, arity and flags are known,
 * so that nothing can take it for a type with a backing or with cases.
 */
export type TypeHeader = {
    kind: 'header';
    params: string[];
    linear?: boolean;
    opaque?: boolean;
    resource?: boolean;
    deriveEq?: { loc: number };
    deriveSchema?: { loc: number; wire?: true };
};

/**
 * What every concern of the inferencer may use: the solver, the options it was given, and the
 * diagnostic helpers. `Inferencer` implements it; concerns that split out of it take this instead.
 */
export interface InferContext {
    readonly solver: Solver;
    readonly options: InferOptions;
    /** Throws a type diagnostic at `loc`, with the other places that explain it. */
    error(
        code: string,
        loc: number,
        message: string,
        ...related: ({ at: Spot; label: string } | undefined)[]
    ): never;
    /** A label on `at`, if there is such a place. */
    labelled(at: Spot | undefined, label: string): { at: Spot; label: string } | undefined;
    /** "Did you mean ...?", when `name` looks like one of `known` written wrong. */
    meant(name: string, known: Iterable<string>): string;
}

/** `a`, `a and b` or `a, b and c`. */
export const listed = (items: string[], joint: string): string =>
    items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${joint} ${items.at(-1)}`;

/**
 * What ending a lens or leaving by a throw needs to know of the places in scope: which roots
 * there are, and how to read, rebuild and empty the types they hold. `PlaceEnvironment` answers
 * for it.
 */
export interface RootEnds {
    /** The places in scope, with what a throw may not lose. */
    readonly places: Map<Root, { name: string; kept?: boolean }>;
    /** Values built for an expression that is not finished. */
    readonly temporaries: { type: Ty; loc: number }[];
    /** The part of `type` at `path`. */
    at(type: Ty, path: Step[], loc: number): Ty;
    /** The part at `path` that a lens has put back, in a type that may not be known yet. */
    putBack(type: Ty, path: Step[], loc: number): Ty;
    /** `type` with the part at `path` replaced by `value`. */
    replaceAt(type: Ty, path: Step[], value: Ty, loc: number): Ty;
    /** `type` with every wrapper that has nothing `empty` under it closed again. */
    closeWrappers(type: Ty, empty: Step[][], loc: number): Ty;
    /** `type` with each of the `empty` paths made empty. */
    erase(type: Ty, empty: Step[][]): Ty;
}

/** The identity of the node a parse gave `node`, if it has one. */
export const nodeId = (node: object): string | undefined => (node as { nodeId?: string }).nodeId;

/** What a body gives, which is what its last expression does. */
export const resultOf = (body: Term): Spot => {
    if (body.type === 'lens') return body.lens;
    let result: Linear = body;
    while (result.type === 'let' || result.type === 'inject') result = result.body;
    return result;
};

/** `#log` or `#r.log`: what a dependency is, or holds. */
export function dependencyRoot(n: Linear): { name: string; written: string } | undefined {
    if (n.type === 'need') return { name: n.name, written: `#${n.name}` };
    // Reading a field of a dependency introduces a temporary and a shared read.
    if (n.type === 'let' && n.value.type === 'need' && n.pat.type === 'id') {
        let at: Linear | Lens = n.body;
        if (at.type === 'apply' && at.share && at.args[0]?.type === 'lens') at = at.args[0].lens;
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
