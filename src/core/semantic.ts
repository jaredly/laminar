// The shared semantic vocabulary: the type, scheme and effect definitions every phase speaks,
// with no dependencies of its own. The checker (`frontend/`), typed IR, boundary and backends
// all import these names from here; their former homes re-export them unchanged.
import { child, key } from '../keys.ts';

/** An upper bound: at most these names, and whatever these variables hold. */
export type EffectLimit = {
    names: string[];
    vars: number[];
    /** Where the bound is written. */
    loc: number;
    /** It limits what a function is given, so an effect variable would accept more. */
    parameter?: true;
};
/** What a scheme says of one of its effect variables. */
export type EffectEntry = {
    id: number;
    names: string[];
    /** Other variables of the scheme whose effects this one includes. */
    includes: number[];
    limits: EffectLimit[];
};

let counter = 0;
export const freshEffect = (): number => ++counter;
/**
 * Sets `count` effect variables aside for schemes numbered elsewhere: `base + 1` to
 * `base + count` are theirs, and `freshEffect` gives none of them again.
 */
export function reserveEffects(count: number): number {
    const base = counter;
    counter += count;
    return base;
}

export type NodeId = string;
export type BindingId = string;
export type DefinitionId = string;
export type PlaceId = string;
const byName = (a: { name: string }, b: { name: string }) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
/**
 * The builtin effect of an operation that may wait. It says how a call behaves rather than what
 * the host allows, so no platform declares it (docs/done/async-plan.md).
 */
export const ASYNC = 'Async';
/**
 * The reserved case that a throws row lists where a call may be cancelled as it waits: every
 * function type that performs `Async` has it. No source can name it, no `catch` sees it, and it
 * is only shown in IR dumps. It is only ever in the row a function throws, never in that of a
 * union, so a row variable a union also holds lacks it.
 *
 * Its one argument says whether the case is there, so that a function can be generic in that
 * as it is in the rest of what a callback throws: `WAITS` if it is, and `()` if not, which is
 * also what a variable nothing decides becomes. A row whose case is not there does not list it.
 */
export const CANCELLED = '%cancelled';
/** Whether a case of a row is the reserved one, and is known not to be there. */
const absentCase = ({ name, type }: { name: string; type: Ty | SemanticType }): boolean => {
    if (name !== CANCELLED || type.tag !== 'tuple') return false;
    const presence = type.items[0];
    return (
        !presence ||
        (presence.tag === 'tuple' && !presence.items.length) ||
        // A row that is filled in as one of nothing.
        (presence.tag === 'record' && !presence.fields.length && !presence.rest)
    );
};
/** `fields` without a reserved case that is not there. */
const presentCases = <F extends { name: string; type: Ty | SemanticType }>(fields: F[]): F[] =>
    fields.some(absentCase) ? fields.filter((f) => !absentCase(f)) : fields;
/** The cases of a throws row that a source or a host can name. */
export const namedCases = <T>(fields: readonly { name: string; type: T }[]) =>
    fields.filter((f) => f.name !== CANCELLED);
/** A row of dependencies, absorbing a remainder that substitution has made known. */
export function semanticNeeds(
    entries: { name: string; type: SemanticType }[],
    rest?: SemanticType,
): SemanticType {
    if (rest?.tag === 'needs') return semanticNeeds([...entries, ...rest.entries], rest.rest);
    if (rest?.tag === 'tuple' && !rest.items.length) rest = undefined;
    if (rest && !entries.length) return rest;
    // Stable, so entries of one name keep their order.
    return { tag: 'needs', entries: [...entries].sort(byName), ...(rest ? { rest } : {}) };
}
/** A function type's `needs` property: omitted when it needs nothing. */
export const needsProperty = (row: SemanticType | undefined): { needs?: SemanticType } =>
    !row ||
    (row.tag === 'needs' && !row.entries.length && !row.rest) ||
    // An unconstrained row specializes to unit.
    (row.tag === 'tuple' && !row.items.length)
        ? {}
        : { needs: row };
/** A function type's `throws` property: omitted when it throws nothing. */
export const throwsProperty = (row: SemanticType | undefined): { throws?: SemanticType } =>
    !row ||
    (row.tag === 'record' && !row.fields.length && !row.rest) ||
    // An unconstrained row specializes to unit.
    (row.tag === 'tuple' && !row.items.length)
        ? {}
        : { throws: row };
/** A record type, absorbing a remainder that substitution has made known. */
export function semanticRecord(
    fields: { name: string; type: SemanticType }[],
    rest?: SemanticType,
): SemanticType {
    if (rest?.tag === 'record') return semanticRecord([...fields, ...rest.fields], rest.rest);
    // An unconstrained row defaults to the unit type, which stands for no more fields.
    if (rest?.tag === 'tuple' && !rest.items.length) rest = undefined;
    fields = presentCases(fields);
    if (rest && !fields.length) return rest;
    const sorted = [...fields].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { tag: 'record', fields: sorted, ...(rest ? { rest } : {}) };
}
/**
 * A record with unit for the type of each field: its names and row, which is all that says where
 * each field is. A type that is not a record is returned as it is.
 */
export const fieldsOnly = (
    type: SemanticType,
    unit: SemanticType = { tag: 'tuple', items: [] },
): SemanticType =>
    type.tag === 'record'
        ? semanticRecord(
              type.fields.map((f) => ({ name: f.name, type: unit })),
              type.rest,
          )
        : type;
/** The row of a union. One that nothing constrained has no cases. */
export const unionRow = (row: SemanticType): SemanticType =>
    row.tag === 'tuple' && !row.items.length ? semanticRecord([]) : row;
/** A structural union over `row`. */
export function semanticUnion(row: SemanticType): SemanticType {
    return { tag: 'union', row: unionRow(row) };
}
export type TypeVariableId = string;
/**
 * What calling a function, or ending a lens, may do (docs/plans/effects-tracking-plan.md),
 * as a scheme's effect table says it but written where it applies. `id` and the ids in
 * `includes` and `limits` are local: to one published signature or import, or to one
 * definition's body. A signature and its body name their sets separately. `names` and `includes` are
 * complete, so one set is known to be within another exactly when the other includes it.
 * Absent means nothing is ever performed. Not part of type identity (`typeKey`), and gone
 * before specialization.
 */
export type SemanticEffects = {
    id: string;
    names: string[];
    includes: string[];
    /** Upper bounds, each of which holds: these names and whatever these sets hold. */
    limits?: { names: string[]; vars: string[] }[];
};
/** Takes the places that have an effect variable. */
export type EffectMarker = {
    mark(owner: { effects?: SemanticEffects }, id: number): void;
};
/** Collects the places that have an effect variable, then writes what each holds. */
export function effectSealer() {
    const places: { owner: { effects?: SemanticEffects }; id: number }[] = [];
    return {
        mark(owner: { effects?: SemanticEffects }, id: number): void {
            places.push({ owner, id });
        },
        /** `table` says what the marked variables hold, under the names `renamed` gives. */
        seal(
            prefix: string,
            table: (ids: number[]) => {
                renamed: ReadonlyMap<number, number>;
                entries: readonly EffectEntry[];
            },
        ): void {
            if (!places.length) return;
            const { renamed, entries } = table(places.map((p) => p.id));
            const found = new Map(entries.map((e) => [e.id, e]));
            const referenced = new Set(
                entries.flatMap((e) => [...e.includes, ...e.limits.flatMap((l) => l.vars)]),
            );
            const names = new Map<number, string>();
            const name = (id: number) => {
                let known = names.get(id);
                if (!known) names.set(id, (known = `${prefix}/e${names.size}`));
                return known;
            };
            // Named in the order they are met, so that the same types are written the same.
            const used = places.map(({ owner, id }) => {
                const entry = found.get(renamed.get(id) ?? id);
                const kept =
                    entry &&
                    (entry.names.length ||
                        entry.includes.length ||
                        entry.limits.length ||
                        referenced.has(entry.id));
                if (kept) name(entry.id);
                return { owner, entry: kept ? entry : undefined };
            });
            for (const { owner, entry } of used) {
                if (!entry) continue;
                const limits = entry.limits
                    .map((l) => ({ names: [...l.names].sort(), vars: l.vars.map(name).sort() }))
                    .map((limit) => ({
                        limit,
                        key: key(
                            'effect-limit',
                            child(key('names', ...limit.names)),
                            child(key('vars', ...limit.vars)),
                        ),
                    }))
                    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
                    .map(({ limit }) => limit);
                owner.effects = {
                    id: name(entry.id),
                    names: [...entry.names].sort(),
                    includes: entry.includes.map(name).sort(),
                    ...(limits.length ? { limits } : {}),
                };
            }
        },
    };
}
/** A table for `effectSealer` that is a scheme's own. */
export const schemeEffects = (entries: readonly EffectEntry[] | undefined) => () => ({
    renamed: new Map<number, number>(),
    entries: entries ?? [],
});
export type SemanticType =
    | { tag: 'variable'; id: TypeVariableId; rigid: boolean }
    | { tag: 'con'; name: string; args: SemanticType[] }
    | { tag: 'tuple'; items: SemanticType[] }
    /**
     * Record, fields sorted by name. `rest` is the row variable of an open record; specialization
     * replaces it, after which the runtime shape is the tuple of the fields in name order.
     */
    | { tag: 'record'; fields: { name: string; type: SemanticType }[]; rest?: SemanticType }
    /**
     * A structural union. `row` is a record from constructor labels to the tuple of their
     * arguments, or the row variable standing for all of them.
     */
    | { tag: 'union'; row: SemanticType }
    /**
     * `capture`: a closure restricted by what it captured. Not part of type identity.
     * `needs`: the dependencies a call supplies; absent means none. Specialization turns them
     * into an ordinary first parameter.
     * `throws`: the row of errors a call may throw, as a union's row is; absent means none.
     */
    | {
          tag: 'fn';
          args: SemanticFlow[];
          result: SemanticFlow;
          capture?: Capture;
          needs?: SemanticType;
          throws?: SemanticType;
          effects?: SemanticEffects;
          /** See `Ty`; part of type identity. */
          released?: number[];
      }
    /** A row of dependencies. A name may repeat; the first entry hides the later ones. */
    | { tag: 'needs'; entries: { name: string; type: SemanticType }[]; rest?: SemanticType };
export type SemanticFlow =
    /** `mode: 'shared'` marks a plain (shared, immutable) position; absent means owned (`mut`). */
    | { tag: 'plain'; value: SemanticType; mode?: 'shared' }
    /** `replaceable: false` marks a constructor of lenses, whose whole value has no storage. */
    /**
     * `lensMode` marks a lens position in a function type, where the calling convention depends
     * on it: `'own'` is an owned lens, whose callee takes the lens and ends it; `'read'` is a
     * read-only lens, which cannot write; absent is a writable borrowed lens. Only `'own'` is part
     * of a function type's identity (`typeKey`); `ownershipFits` says where a function whose
     * lenses may do less or more can go. A lens value itself carries no mode.
     */
    | {
          tag: 'flow';
          read: SemanticType;
          write: SemanticType;
          replaceable?: false;
          /** A quantified lens permission, retained until instantiation chooses fixed/storage. */
          replaceability?: SemanticType;
          lensMode?: 'read' | 'own';
          /** Of ending the lens; only on an owned parameter and a result of a function type. */
          effects?: SemanticEffects;
      };
/**
 * One projection of a place: a tuple item by position, a record field by name, or `UNWRAP`.
 * Record erasure makes every step a position; what a wrapper holds is its position 0.
 */
export type Step = number | string;
/**
 * The step from a nominal type over a record to the record it holds. No field has this name.
 */
export const UNWRAP = '*';
/**
 * The type of a nominal type over a record while something under it is moved out: a name no
 * declaration can have, applied to the type itself and to the record as it is now. Once every
 * part is refilled the place has its own type again. No value of it is ever stored.
 */
export const OPENED = '%open';
export type PlaceState = {
    place: PlaceId;
    type: SemanticType;
    empty: Step[][];
    borrows: string[];
};

/** A parameter index is stable across solver renaming and serialized IR. */
export type Predicate =
    | 'Comparable'
    | 'Copyable'
    | 'Droppable'
    | 'Display'
    | 'Hashable'
    | NumberPredicate;
export type NumberPredicate = 'Numeric' | 'Ordered' | 'Integer' | 'Word';

/**
 * Why a closure is restricted. `linear`: it captured a linear value or an owned lens, so it must
 * be called, and cannot be copied. `state`: it captured a `mut` value it may change, so it cannot
 * be copied, though it may be dropped.
 */
export type Capture = 'linear' | 'state';
export type Bound = { predicate: Predicate; parameter: number };

/** Solver types are deliberately separate from parsed annotation syntax. */
export type Ty =
    | { tag: 'meta'; id: number }
    | { tag: 'rigid'; id: number }
    | { tag: 'con'; name: string; args: Ty[] }
    | { tag: 'tuple'; items: Ty[] }
    /**
     * Structural record. Fields are unique and sorted by name. `rest` is a row variable (a meta
     * or rigid) standing for the other fields; absent means closed. An open record always has a
     * field: a record that is only its remainder is written as the row variable itself.
     */
    | { tag: 'record'; fields: { name: string; type: Ty }[]; rest?: Ty }
    /**
     * A structural union (docs/done/polymorphic-unions-plan.md). `row` is a record whose fields are
     * the constructor labels, each holding the tuple of that constructor's arguments, or a row
     * variable standing for the whole row. The empty record is the union with no cases.
     */
    | { tag: 'union'; row: Ty }
    /**
     * `capture` restricts a closure because of what it captured (see `Capture`). It is decided
     * where the closure is written, never inferred.
     * `needs` is the row of dependencies a call supplies; absent means the function needs none.
     * `throws` is the row of errors a call may throw (docs/done/exceptions-plan.md): a union row, so
     * a record from labels to argument tuples, or a row variable. Absent means it throws none.
     */
    | {
          tag: 'fn';
          args: FlowTy[];
          result: FlowTy;
          capture?: Capture;
          needs?: Ty;
          throws?: Ty;
          /**
           * The effect variable of a call (docs/plans/effects-tracking-plan.md): what it
           * holds is in the solver's `effects` graph, or in the scheme that has this type.
           */
          effects: number;
          /**
           * The borrowed lens parameters that the lens result does not keep borrowed
           * (docs/done/return-borrow-annotations-plan.md), by sorted index; absent when it
           * keeps them all.
           */
          released?: number[];
          /** Worked out from a call, so nothing yet says what kind of function it is. */
          unstated?: true;
          /** Carried by a channel with no stated kind: the whole item decides: see `OpenKind`. */
          open?: OpenKind;
      }
    /**
     * A row of dependencies (docs/done/dependency-injection-plan.md). Unlike a record's fields, a
     * name may repeat: the first entry hides the later ones. Sorted by name, keeping the order
     * of equal names. `rest` is a row variable; a row that is only its remainder is written as
     * the variable.
     */
    | { tag: 'needs'; entries: Need[]; rest?: Ty };
/** The function types that must turn out to be of one kind, not yet chosen. */
export type OpenKind = {
    /** The most restricted kind of function sent where this one is expected. */
    floor: number;
    /** A path leaves one behind, which only a function that may be dropped allows. */
    abandoned?: true;
    members: (Ty & { tag: 'fn' })[];
};
/** A kind restricts its holder more than the ones ranked below it. */
export const kindRank = (capture: Capture | undefined): number =>
    capture === 'linear' ? 2 : capture === 'state' ? 1 : 0;
/** `from` is the offset of the `#name` that first required an entry, for diagnostics. */
export type Need = { name: string; type: Ty; from?: number };
/**
 * `replaceable` says whether the whole value of the lens can be replaced (`:=`, move-out,
 * a stored-lens argument). It is a `Ty` so that it unifies, generalizes and instantiates
 * with the existing machinery: `REPLACEABLE`, `FIXED` or a meta (see
 * docs/done/scattered-constructor-lenses.md). Every lens built before constructor lenses
 * exist is `REPLACEABLE`.
 *
 * `lensMode` says what a lens may do and who ends it (docs/done/readonly-lenses-plan.md):
 * `READ_LENS` cannot write, `WRITE_LENS` is a writable borrow that stays with the caller, and
 * `OWN_LENS` is owned, moving with its holder and ended by whoever has it. It only means
 * something on a function's parameters and result. Also a `Ty`, so that a call to a callee not
 * yet known can leave it open. `READ_LENS` is canonical: its write type is its read type and
 * it is not replaceable as a whole, so `flow` builds it that way.
 *
 * `mode` is the ownership of a plain position (docs/plans/mut-and-linear-plan.md, 5a): `OWNED` for a
 * `mut` value that nothing else can read, `SHARED` for a plain value. Like `replaceable` it is a
 * `Ty`, so it unifies, generalizes and instantiates with the existing machinery.
 */
export type FlowTy =
    | { tag: 'plain'; value: Ty; mode: Ty }
    | {
          tag: 'flow';
          read: Ty;
          write: Ty;
          replaceable: Ty;
          lensMode: Ty;
          /**
           * The effect variable of ending the lens. It only means something on an owned
           * parameter and a result: whoever is handed a borrowed lens cannot end it.
           */
          effects: number;
      };
/**
 * What a `where` clause asks of a type: a member `receiver.member` that fits `type`.
 *
 * `each` lists the rigid variables of `type` that every use of the method picks anew, as the `env`
 * and `view` of a walker are. The requirement binds them, so no scheme quantifies them and nothing
 * outside `type` may mention them: whoever supplies the member supplies one that is generic there.
 */
export type MethodRequirement = { receiver: Ty; member: string; type: Ty; each?: number[] };
/** The name in IR of variable `index` of `MethodRequirement.each`, of a definition's `method`th. */
export const eachParameter = (definition: string, method: number, index: number): string =>
    `${definition}/c${method}.${index}`;
export type Scheme = {
    /** The methods its `where` clause requires, in the order written. */
    constraints?: MethodRequirement[];
    quantified: number[];
    bounds?: Bound[];
    /** The parameters bounded because a value of one is held where a throw could drop it. */
    heldAcrossThrow?: number[];
    /**
     * Errors this may list only because a definition catches them around a call of itself,
     * each with that definition's name. A diagnostic about one says so.
     */
    loopedErrors?: Record<string, string>;
    /** Why a function this is given must throw nothing, where the body is what says so. */
    silenced?: string[];
    /** Callback parameters this callable invokes or forwards exactly once on every path. */
    callsOnce?: readonly number[];
    /** What the arrows and lenses of the body say of their effects; absent without any. */
    effects?: EffectEntry[];
    /** Quantified parameters that are row variables, with the labels each must lack. */
    rows?: RowConstraint[];
    body: Ty;
};
export type RowKind = 'record' | 'union';
/** `kind` absent means the row is a record's remainder. */
export type RowConstraint = {
    parameter: number;
    lacks: string[];
    kind?: 'union';
};
export const con = (name: string, ...args: Ty[]): Ty => ({
    tag: 'con',
    name,
    args,
});
export const tuple = (...items: Ty[]): Ty => ({ tag: 'tuple', items });
/** Build a record, absorbing a remainder that is already known. Use `Solver.row` to check lacks. */
export const record = (fields: { name: string; type: Ty }[], rest?: Ty): Ty => {
    if (rest?.tag === 'record') return record([...fields, ...rest.fields], rest.rest);
    fields = presentCases(fields);
    if (rest && !fields.length) return rest;
    return {
        tag: 'record',
        fields: [...fields].sort(byName),
        ...(rest ? { rest } : {}),
    };
};
export type RecordTy = Ty & { tag: 'record' };
export const union = (row: Ty): Ty => ({ tag: 'union', row });
/** A closed or open union of the listed constructors. Use `Solver.cases` to check lacks. */
export const unionOf = (cases: { name: string; args: Ty[] }[], rest?: Ty): Ty =>
    union(
        record(
            cases.map((c) => ({ name: c.name, type: tuple(...c.args) })),
            rest,
        ),
    );
export const plain = (value: Ty, mode: Ty = OWNED): FlowTy => ({
    tag: 'plain',
    value,
    mode,
});
/** A parameter that only reads its argument, so it accepts shared and owned values alike. */
export const reads = (value: Ty): FlowTy => plain(value, SHARED);
/** The builtin channel type, `Chan(a)`. */
export const CHANNEL = 'Chan';
/** The names start with `$` so they cannot collide with a user-declared type. */
export const REPLACEABLE_NAME = '$replaceable';
export const FIXED_NAME = '$fixed';
export const OWNED_NAME = '$owned';
export const SHARED_NAME = '$shared';
export const READ_LENS_NAME = '$read-lens';
export const WRITE_LENS_NAME = '$write-lens';
export const OWN_LENS_NAME = '$own-lens';
export const READ_LENS: Ty = con(READ_LENS_NAME);
export const WRITE_LENS: Ty = con(WRITE_LENS_NAME);
export const OWN_LENS: Ty = con(OWN_LENS_NAME);
export const REPLACEABLE: Ty = con(REPLACEABLE_NAME);
export const FIXED: Ty = con(FIXED_NAME);
export const OWNED: Ty = con(OWNED_NAME);
export const SHARED: Ty = con(SHARED_NAME);
/** What a lens may do and who ends it, as a word: see `FlowTy`. */
export type LensAccess = 'read' | 'write' | 'own';
/**
 * Whether a lens that is `from` may go where one that is `into` is expected. A writable lens
 * weakens to a read-only one, since whoever gets it only reads. Nothing makes a read-only lens
 * writable, and who ends a lens has to agree.
 */
export const lensFits = (from: LensAccess, into: LensAccess): boolean =>
    from === into || (from === 'write' && into === 'read');
/**
 * A lens mode as the serialized `SemanticFlow` says it: `own` and `read` are marked, and a
 * writable borrow, or a mode no constraint has decided, is absent.
 */
export const serializedLensMode = (mode: Ty): { lensMode?: 'read' | 'own' } =>
    mode.tag !== 'con'
        ? {}
        : mode.name === OWN_LENS_NAME
          ? { lensMode: 'own' }
          : mode.name === READ_LENS_NAME
            ? { lensMode: 'read' }
            : {};
/**
 * A lens of the given mode. A `READ_LENS` is canonical: its write type is its read type and it
 * is fixed. A mode still a meta is not canonicalized here; `resolve` does it once it is known.
 */
export const flow = (
    read: Ty,
    write: Ty,
    replaceable: Ty = REPLACEABLE,
    lensMode: Ty = WRITE_LENS,
    effects: number = freshEffect(),
): FlowTy => {
    const readOnly = lensMode.tag === 'con' && lensMode.name === READ_LENS_NAME;
    return {
        tag: 'flow',
        read,
        write: readOnly ? read : write,
        replaceable: readOnly ? FIXED : replaceable,
        lensMode,
        effects,
    };
};
/** Build a row of dependencies, absorbing a remainder that is already known. */
export const needs = (entries: Need[], rest?: Ty): Ty => {
    if (rest?.tag === 'needs') return needs([...entries, ...rest.entries], rest.rest);
    if (rest && !entries.length) return rest;
    // A stable sort: entries of one name keep their order.
    return {
        tag: 'needs',
        entries: [...entries].sort(byName),
        ...(rest ? { rest } : {}),
    };
};
export const NO_NEEDS: Ty = needs([]);
export const isNothing = (t: Ty | undefined): boolean =>
    !t || (t.tag === 'needs' && !t.entries.length && !t.rest);
/** The argument of the reserved case where it is there: see `CANCELLED`. */
export const WAITS: Ty = con('Bool');
/** The reserved case, whose argument says whether it is there. */
export const cancelledCase = (presence: Ty): { name: string; type: Ty } => ({
    name: CANCELLED,
    type: tuple(presence),
});
/** Whether the reserved case is in a resolved row, or undefined where it lists none. */
export const presenceOf = (row: Ty): Ty | undefined => {
    if (row.tag !== 'record') return undefined;
    const found = row.fields.find((f) => f.name === CANCELLED);
    return found && (found.type as Ty & { tag: 'tuple' }).items[0];
};
/** The row of a function that throws nothing. */
export const NO_THROWS: Ty = { tag: 'record', fields: [] };
export const throwsNothing = (t: Ty | undefined): boolean =>
    !t || (t.tag === 'record' && !t.fields.length && !t.rest);
/** `released` as a property of a function type, which it is absent from when empty. */
export const releasedProperty = (released: readonly number[] | undefined) =>
    released?.length ? { released: [...released] } : {};
export const fn = (
    args: FlowTy[],
    result: FlowTy,
    capture?: Capture,
    needed?: Ty,
    thrown?: Ty,
    effects: number = freshEffect(),
    released?: readonly number[],
): Ty => ({
    tag: 'fn',
    args,
    result,
    effects,
    ...releasedProperty(released),
    ...(capture ? { capture } : {}),
    ...(isNothing(needed) ? {} : { needs: needed }),
    ...(throwsNothing(thrown) ? {} : { throws: thrown }),
});
/**
 * A function type made again from `original` with some parts replaced. What the checker decides
 * later about a new type (`unstated`, `open`) is not carried; the rest of the contract is.
 */
export const rebuildFn = (
    original: Ty & { tag: 'fn' },
    changes: Partial<
        Pick<Ty & { tag: 'fn' }, 'args' | 'result' | 'capture' | 'needs' | 'throws' | 'effects'>
    >,
): Ty => {
    const t = { ...original, ...changes };
    return fn(t.args, t.result, t.capture, t.needs, t.throws, t.effects, t.released);
};
/**
 * A scheme's body and the types of its method requirements as one type. A use supplies the
 * methods as it does its arguments, so they stand where parameters do.
 */
export const withMethods = (body: Ty, methods: readonly MethodRequirement[] | undefined): Ty =>
    methods?.length
        ? tuple(
              body,
              fn(
                  methods.map((m) => plain(m.type)),
                  plain(tuple()),
              ),
          )
        : body;
/** Take `withMethods` apart again. The first parameter of a method is its receiver. */
export const splitMethods = (
    whole: Ty,
    methods: readonly MethodRequirement[] | undefined,
): { body: Ty; constraints?: MethodRequirement[] } => {
    if (!methods?.length) return { body: whole };
    const taken = whole.tag === 'tuple' ? whole.items[1] : undefined;
    if (whole.tag !== 'tuple' || taken?.tag !== 'fn')
        throw new Error('Expected a type with its method requirements');
    return {
        body: whole.items[0]!,
        constraints: methods.map(({ member, each }, i) => {
            const type = (taken.args[i] as FlowTy & { tag: 'plain' }).value;
            const receiver = type.tag === 'fn' ? type.args[0] : undefined;
            if (!receiver) throw new Error('A method requirement has no receiver');
            return { receiver: receiverType(receiver), member, type, ...(each ? { each } : {}) };
        }),
    };
};
/** The type of the receiver that a method takes as `position`: a lens on it borrows it. */
export function receiverType(position: FlowTy): Ty;
export function receiverType(position: SemanticFlow): SemanticType;
export function receiverType(position: FlowTy | SemanticFlow): Ty | SemanticType {
    return position.tag === 'plain' ? position.value : position.read;
}
export const mono = (body: Ty): Scheme => ({ quantified: [], body });
