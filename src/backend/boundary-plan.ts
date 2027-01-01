// Backend-neutral marshalling plans for the stage-2 synchronous host boundary. The boundary
// emitter derives these from the validated wire graph; the C and Go lowerers consume them to
// generate conversions. They carry only plain data and generated type spellings, never file or
// process state.

import type { ClaimedTypeNames } from './boundary-wire.ts';
import type {
    EntryPolicy,
    ErrorRow,
    SourceName,
    WireSignature,
    WireTypeGraph,
    WireTypeId,
} from '@/src/boundary/types.ts';

export type WireValueKind =
    | 'unit'
    | 'bool'
    | 'u8'
    | 'u32'
    | 'int'
    | 'u64'
    | 'float'
    | 'string'
    | 'bytes'
    | 'resource'
    | 'record'
    | 'union'
    | 'list'
    | 'ref';

/**
 * Which Laminar container sits behind a wire list in one signature position. The wire identity
 * (and so every fingerprint and generated declaration) is the same for both; only the
 * conversions differ. `Vector(U8)` is `bytes`, never a list.
 */
export type WireListContainer = 'list' | 'vector';

export type WireFieldPlan = {
    /** Source field name, preserved in comments and metadata. */
    readonly name: string;
    /** Lowercase UTF-8 hex of the source name, appended to `f_`/`F_`. */
    readonly hex: string;
    /** Position in the concrete name-sorted tuple the compiler erases records to. */
    readonly concreteIndex: number;
    readonly plan: WireValuePlan;
};

/** One case of a wire union, in canonical (code point) case-name order. */
export type WireCasePlan = {
    /** Source case name, preserved verbatim in metadata, comments and the TypeScript tag. */
    readonly name: string;
    /** One-based public discriminator in canonical case-name order; zero is invalid. */
    readonly discriminator: number;
    /** Name encoded as a safe identifier fragment (`encodeCaseIdentifier`). */
    readonly ident: string;
    /** Positional payload plans; empty for a nullary case. */
    readonly payload: readonly WireValuePlan[];
};

export type WireRecordPlan = {
    readonly kind: 'record';
    readonly fingerprint: string;
    /** True when the record lies on a type cycle: forward-declared, and a possible `ref` target. */
    readonly recursive?: true;
    /**
     * The checked nominal name when the record is a declared nominal record (`type Model = {...}`).
     * A backend that boxes a nominal record under a case named like the type (the TypeScript program
     * holds `{tag: <name>, items: [record]}`) converts through that box.
     */
    readonly nominal?: string;
    /** The source names of this type, canonical first (`BoundarySourceNames`). */
    readonly sourceNames?: readonly SourceName[];
    /** Ordered exactly as the generated wire struct declares them. */
    readonly fields: readonly WireFieldPlan[];
};

export type WireUnionPlan = {
    readonly kind: 'union';
    /** Full SHA-256 of the canonical wire union (shape kind, cases, discriminators, payload ids). */
    readonly fingerprint: string;
    /** True when the union lies on a type cycle: forward-declared, and a possible `ref` target. */
    readonly recursive?: true;
    /** The source names of this type, canonical first (`BoundarySourceNames`). */
    readonly sourceNames?: readonly SourceName[];
    /**
     * Ordered by discriminator. Map a case to concrete storage by NAME (`mapConcreteCase`); the
     * public discriminator and the compiler's internal tag numbering are unrelated.
     */
    readonly cases: readonly WireCasePlan[];
};

export type WireListPlan = {
    readonly kind: 'list';
    /** Full SHA-256 of the canonical wire list (shape kind plus the element's wire id). */
    readonly fingerprint: string;
    /**
     * The Laminar container behind this occurrence. It is a per-signature fact and not part of
     * the fingerprint: two plans with one fingerprint may differ here. Declarations must use
     * only the fingerprint and the element's declaration, never this field.
     */
    readonly container: WireListContainer;
    readonly element: WireValuePlan;
};

/**
 * A back-reference to a recursive nominal record or union whose body is declared elsewhere (its
 * aggregate in the aggregate table, which for recursive nominals carries the list containers of
 * its first expansion in a signature).
 *
 * The rule is uniform and independent of where a plan is entered: an edge from a node on a type
 * cycle to a nominal record or union of the same strongly connected component is a `ref`, and a
 * plan walk never descends through one (there is nothing below it, so every walk terminates).
 * A nominal reached from outside its component, or as a signature position's own type, is
 * expanded once. Hence a `ref` appears only as a record field, a union payload item or a list
 * element, never as a signature position itself. In C and Go a `ref` that is a field or payload
 * is a pointer; as a list element it is not (the list already points at its elements), and in
 * TypeScript it is just the named type.
 *
 * Mutually recursive nominals are all `ref`s of each other. Consumers look the target up by
 * `fingerprint` in the aggregate table.
 */
export type WireRefPlan = {
    readonly kind: 'ref';
    /** Fingerprint of the referenced aggregate (the same value its own plan carries). */
    readonly fingerprint: string;
    /** What the target is, so a spelling needs no table lookup. */
    readonly target: 'record' | 'union';
};

/**
 * A generated wire declaration: a record, a union or a list, each after the aggregates it
 * contains (a recursive component is ordered by its by-value edges, and its members are
 * forward-declared; see `WireRefPlan`). Only C declares lists (`lm_l_<fingerprint>`); Go and
 * TypeScript spell them inline but still walk the entry for dependency order. A list's `container`
 * values are placeholders, except inside the entry of a recursive nominal, which is its first
 * expansion at a signature position and so carries that position's containers.
 */
export type WireAggregatePlan = WireRecordPlan | WireUnionPlan | WireListPlan;

export type WireValuePlan =
    | {
          readonly kind: Exclude<WireValueKind, 'record' | 'union' | 'list' | 'ref'>;
          /** Full SHA-256 of the canonical wire type. */
          readonly fingerprint: string;
      }
    | WireRecordPlan
    | WireUnionPlan
    | WireListPlan
    | WireRefPlan;

/**
 * A readable, signature-local name for a union that is directly a parameter or the result of one
 * hosted operation or exported wrapper. The alias exposes the fingerprint-based union API
 * (type, constructors, inspection helpers) under a stable, human-chosen name.
 */
export type WireUnionAlias = {
    /** The operation or wrapper foreign symbol this alias belongs to. */
    readonly symbol: string;
    readonly role: 'parameter' | 'result';
    /** Parameter position; absent for the result. */
    readonly index?: number;
    readonly fingerprint: string;
    /** Alias type name; every derived name is built from it by the `boundary-wire` helpers. */
    readonly name: string;
};

export type BoundaryErrorCasePlan = {
    readonly name: string;
    /** One-based canonical case-name discriminator. */
    readonly discriminator: number;
    readonly payload: readonly WireValuePlan[];
};

export type BoundaryErrorPlan = {
    readonly fingerprint: string;
    readonly cases: readonly BoundaryErrorCasePlan[];
    /** The source aliases of this row, canonical first. */
    readonly sourceNames?: readonly SourceName[];
};

export type BoundarySignaturePlan = {
    readonly parameters: readonly WireValuePlan[];
    readonly result: WireValuePlan;
    readonly errors: BoundaryErrorPlan;
};

/** A generated C operation or export outcome/argument type, with its readable alias. */
export type CBoundaryCallPlan = {
    readonly symbol: string;
    readonly signature: BoundarySignaturePlan;
    /** Generated wire argument struct name, or null when the entry takes no parameters. */
    readonly argsType: string | null;
    /** Generated wire outcome struct name (`lm_<name>_outcome`). */
    readonly outcomeType: string;
    /** Generated wire error struct name, or null for an empty error row. */
    readonly errorType: string | null;
};

export type CBoundaryExportPlan = CBoundaryCallPlan & {
    /** Index into `ConcreteProgram.entries` for this wrapper. */
    readonly entry: number;
};

export type WireOwnership = 'owned' | 'shared' | 'borrowed';

export type CBoundaryHostPlan = CBoundaryCallPlan & {
    /** Stable hosted-operation identity carried by the concrete wrapper. */
    readonly definition: string;
    /** Per-parameter ownership, so generated hosts can label resource handles. */
    readonly ownership?: readonly WireOwnership[];
};

export type CBoundaryOptions = {
    /** Extra includes (the public and internal binding headers). */
    readonly headers: readonly string[];
    readonly exports: readonly CBoundaryExportPlan[];
    readonly hosts: readonly CBoundaryHostPlan[];
    /** Wire record, union and list declarations in one dependency order: each follows its contents. */
    readonly aggregates: readonly WireAggregatePlan[];
    /** Distinct error declarations, sorted by fingerprint; declared after all aggregates. */
    readonly errors: readonly BoundaryErrorPlan[];
    /** Readable names of the records, unions and error rows that have a source name. */
    readonly typeNames: ClaimedTypeNames;
    /** Readable per-signature union aliases, in export-then-host signature order. */
    readonly unionAliases: readonly WireUnionAlias[];
    /** Concrete layout id of `Vector(U8)` when any signature uses bytes. */
    readonly bytesLayout?: string;
};

export type GoBoundaryCallPlan = {
    readonly symbol: string;
    readonly signature: BoundarySignaturePlan;
    /** Go spelling of the wire result type (`struct{}` for unit). */
    readonly resultType: string;
    /** Go spelling of the wire error type (`struct{}` for an empty row). */
    readonly errorType: string;
    /** Generated `Outcome[T,E]` alias. */
    readonly outcomeAlias: string;
};

export type GoBoundaryExportPlan = GoBoundaryCallPlan & {
    readonly entry: number;
    /** Name of the lowerer-generated conversion function the host method calls. */
    readonly runFunction: string;
    /** Generated entry argument struct, or null when the entry takes no parameters. */
    readonly argsType: string | null;
};

export type GoBoundaryHostPlan = GoBoundaryCallPlan & {
    readonly definition: string;
    /** It is declared `!Async`, and so takes a context: see `ValidatedOperation.waits`. */
    readonly waits?: 'interruptible' | 'keeps';
    /** Per-parameter ownership, so generated hosts can label resource handles. */
    readonly ownership?: readonly WireOwnership[];
};

export type GoBoundaryOptions = {
    readonly packageName: string;
    /** Readable names of the records, unions and error rows that have a source name. */
    readonly typeNames: ClaimedTypeNames;
    /** Every package name the bindings take, which the program's own must avoid. */
    readonly takenNames: readonly string[];
    /** Whether a successful entry leaves the instance ready for another or finished. */
    readonly entryPolicy: EntryPolicy;
    readonly exports: readonly GoBoundaryExportPlan[];
    readonly hosts: readonly GoBoundaryHostPlan[];
    /** Wire record, union and list declarations in one dependency order: each follows its contents. */
    readonly aggregates: readonly WireAggregatePlan[];
    readonly errors: readonly BoundaryErrorPlan[];
    /** Readable per-signature union aliases, in export-then-host signature order. */
    readonly unionAliases: readonly WireUnionAlias[];
    /** Concrete layout id of `Vector(U8)` when any signature uses bytes. */
    readonly bytesLayout?: string;
};

/** One generated TypeScript union API: type + constructor namespace + predicate/tag exports. */
export type TsUnionPlan = {
    readonly fingerprint: string;
    readonly plan: WireUnionPlan;
    /** Exported type alias and constructor namespace constant (`LmU_<fingerprint>`). */
    readonly name: string;
    /** Exported predicate namespace constant (`<name>__is`). */
    readonly is: string;
    /** Exported case-name list constant (`<name>__tags`). */
    readonly tags: string;
    /** TS type text of the discriminated union. */
    readonly typeText: string;
    /** Further source names of the union: plain type aliases of `name`, with no helpers. */
    readonly aliases: readonly string[];
    readonly cases: readonly {
        readonly name: string;
        readonly discriminator: number;
        /** Property key text (`Found` or a quoted string) of the constructor and predicate. */
        readonly key: string;
        readonly objectType: string;
    }[];
};

/** One generated TypeScript alias for a recursive record. */
export type TsRecordPlan = {
    readonly fingerprint: string;
    readonly plan: WireRecordPlan;
    /** Exported type alias: its readable name, or `LmT_<fingerprint>` for an unnamed recursive one. */
    readonly name: string;
    /** Further source names of the record: plain type aliases of `name`. */
    readonly aliases: readonly string[];
};

/** A readable TS alias (type and constant) for a signature-local union. */
export type TsUnionAlias = WireUnionAlias & {
    /** The aliased `TsUnionPlan.name`. */
    readonly target: string;
};

/** Boundary-only metadata for the TypeScript profile's generated public API. */
export type TsBoundaryOptions = {
    /** Every wire aggregate in dependency order (records included, for type text). */
    readonly aggregates: readonly WireAggregatePlan[];
    /** One entry per wire union, in the same dependency order as `aggregates`. */
    readonly unions: readonly TsUnionPlan[];
    /**
     * Records declared by name: every record with a source name, and every recursive record
     * (which needs a named alias because a structural object type cannot name itself). Other
     * records stay inline.
     */
    readonly records: readonly TsRecordPlan[];
    /** Readable names of the records and unions that have a source name. */
    readonly typeNames: ClaimedTypeNames;
    readonly unionAliases: readonly TsUnionAlias[];
    readonly hosts: readonly {
        readonly definition: string;
        readonly symbol: string;
        readonly signature: BoundarySignaturePlan;
    }[];
    readonly exports: readonly {
        readonly symbol: string;
        readonly signature: BoundarySignaturePlan;
    }[];
};

// ---------------------------------------------------------------------------------------------
// Reference interface (ABI 3, TypeScript profiles). The structural plans above describe a copy:
// every position is validated and rebuilt, so a plan depends on its signature position (a list's
// container) and recursion is expanded once with `ref` back-edges. A reference interface passes
// the program's own runtime values, so none of that applies. A plan names a type and the runtime
// layout the host will see; it is position independent, and every declared nominal (record, sum
// or opaque) is a named declaration that uses refer to by fingerprint. Recursion can only pass
// through a nominal, so a plan walk always terminates and a recursive type is never expanded.
// ---------------------------------------------------------------------------------------------

export type ReferenceScalarKind =
    | 'unit'
    | 'bool'
    | 'u8'
    | 'u32'
    | 'int'
    | 'u64'
    | 'float'
    | 'string';

export type ReferenceFieldPlan = {
    /** Source field name; also the property key of the program's record object. */
    readonly name: string;
    readonly plan: ReferenceTypePlan;
};

/** One case of a union. The program's value is `{tag, items: [...payload]}`. */
export type ReferenceCasePlan = {
    /** Source case name. */
    readonly name: string;
    /**
     * The tag in the program's runtime value. It is the case name itself and never a numbered
     * public discriminator: nothing is renumbered, so a value is read exactly as it was built.
     */
    readonly tag: string;
    /** Positional payload plans; empty for a nullary case (whose `items` array is empty). */
    readonly payload: readonly ReferenceTypePlan[];
};

/**
 * A use of a type. Scalars and structural aggregates are described in place; a declared nominal
 * is a `named` use whose body lives in the plan's declaration table.
 */
export type ReferenceTypePlan =
    | {
          readonly kind: ReferenceScalarKind;
          /** Full SHA-256 of the canonical wire type (the same value the wire plan carries). */
          readonly fingerprint: string;
      }
    | {
          /**
           * `Vector(U8)`. Unlike the wire plan's `bytes` (a `Uint8Array` copy), the host sees the
           * runtime `Vector` of numbers; byte transport is an explicit conversion.
           */
          readonly kind: 'bytes';
          readonly fingerprint: string;
      }
    | {
          /**
           * A platform resource handle, carried exactly as ABI 2 carries it (an opaque `bigint`,
           * authorized and call-scoped). It is never reinterpreted as shareable data.
           */
          readonly kind: 'resource';
          readonly fingerprint: string;
          readonly ownerId: string;
          readonly identity: string;
      }
    | {
          /** A non-empty tuple: a JavaScript array of its items. */
          readonly kind: 'tuple';
          readonly fingerprint: string;
          readonly items: readonly ReferenceTypePlan[];
      }
    | {
          /** A structural closed record: a plain object keyed by field name. */
          readonly kind: 'record';
          readonly fingerprint: string;
          readonly fields: readonly ReferenceFieldPlan[];
      }
    | {
          /** A structural union. Cases are in canonical (code point) case-name order. */
          readonly kind: 'union';
          readonly fingerprint: string;
          readonly cases: readonly ReferenceCasePlan[];
      }
    | {
          /** `List(t)`: the program's `{tag: 'cons', items: [head, tail]}` / `{tag: 'nil'}` chain. */
          readonly kind: 'list';
          readonly fingerprint: string;
          readonly element: ReferenceTypePlan;
      }
    | {
          /** `Vector(t)` other than bytes: the runtime `Vector`. A distinct type from `List(t)`. */
          readonly kind: 'vector';
          readonly fingerprint: string;
          readonly element: ReferenceTypePlan;
      }
    | {
          /** A declared nominal; look the body up by `fingerprint` in the declaration table. */
          readonly kind: 'named';
          readonly fingerprint: string;
          readonly declaration: 'record' | 'union' | 'opaque';
          /** The checked nominal identity (a type name, with arguments for an opaque). */
          readonly nominal: string;
      }
    | {
          /**
           * A function, which crosses as itself: a plain JavaScript function with the runtime
           * types of its parameters and result. `once` is spelled `LmOnce<F>`, an alias of `F`
           * that documents the rule; `linear` functions are refused by validation.
           */
          readonly kind: 'fn';
          readonly fingerprint: string;
          /** `reusable`, or `once` (at most one call; the holder may drop it). */
          readonly call: 'reusable' | 'once';
          /** A `borrowed` position is a call-scoped `mut ~T`, passed as `LmBorrow<T>`. */
          readonly parameters: readonly ReferenceValuePlan[];
          /** Never `borrowed`: a lens result is refused. */
          readonly result: ReferenceValuePlan;
      };

/**
 * The body of a declared nominal. Declarations are listed sorted by nominal name and then
 * fingerprint, so the table does not depend on the order signatures were validated in; a use is a
 * `named` reference, so declaration order carries no meaning.
 */
export type ReferenceDeclarationPlan =
    | {
          /**
           * A declared nominal record (`type Model = {...}`). The program boxes it under a case
           * named like the type: `{tag: <nominal>, items: [{...fields}]}`.
           */
          readonly kind: 'record';
          readonly fingerprint: string;
          readonly nominal: string;
          /** The box's tag in the program's runtime value. */
          readonly tag: string;
          /** True when the record lies on a type cycle. */
          readonly recursive?: true;
          readonly fields: readonly ReferenceFieldPlan[];
      }
    | {
          /** A declared nominal sum, including the prelude `Option`: `{tag, items}` cases. */
          readonly kind: 'union';
          readonly fingerprint: string;
          readonly nominal: string;
          readonly recursive?: true;
          readonly cases: readonly ReferenceCasePlan[];
      }
    | {
          /**
           * A declared opaque nominal. The value is carried but no layout is published, so the
           * host's declaration cannot name its fields or cases (the language's own visibility).
           */
          readonly kind: 'opaque';
          readonly fingerprint: string;
          readonly nominal: string;
      };

/** One argument or the result: its semantic mode (see `WireOwnership`) and its type. */
export type ReferenceValuePlan = {
    /**
     * `shared`: a reusable reference, no duplication either way. `owned`: the callee takes
     * ownership and the other side must stop using that owner (nothing enforces it); a result is
     * `owned` when the producer gives its owner away. `borrowed`: a call-scoped `~Resource` (a
     * bare handle) or, for any other `plan`, a call-scoped place `~T` the lender restores.
     */
    readonly mode: WireOwnership;
    readonly plan: ReferenceTypePlan;
};

export type ReferenceErrorCasePlan = {
    readonly name: string;
    /** Payloads pass by reference through the existing hosted error protocol. */
    readonly payload: readonly ReferenceTypePlan[];
};

export type ReferenceErrorPlan = {
    /** Full SHA-256 of the canonical error row; empty rows have no cases. */
    readonly fingerprint: string;
    readonly cases: readonly ReferenceErrorCasePlan[];
};

export type ReferenceSignaturePlan = {
    readonly parameters: readonly ReferenceValuePlan[];
    readonly result: ReferenceValuePlan;
    readonly errors: ReferenceErrorPlan;
};

export type ReferenceCallPlan = {
    /** Hosted operation identity, or exported definition identity. */
    readonly definition: string;
    /** The adapter's foreign symbol. */
    readonly symbol: string;
    readonly signature: ReferenceSignaturePlan;
    /** It performs `!Async`: an export gives a promise, and an operation may, and gets a signal. */
    readonly waits?: true;
};

/** The whole TypeScript reference interface of a validated ABI 3 boundary. */
export type ReferenceBoundaryPlan = {
    readonly abiVersion: number;
    /** Runtime layout contract version the declarations commit to (`TS_REFERENCE_VERSIONS`). */
    readonly layoutVersion: number;
    /** Optional generated helper API version (`TS_REFERENCE_VERSIONS`). */
    readonly helperApiVersion: number;
    readonly declarations: readonly ReferenceDeclarationPlan[];
    /** In validated wrapper order. */
    readonly exports: readonly ReferenceCallPlan[];
    /** In validated operation order. */
    readonly hosts: readonly ReferenceCallPlan[];
};

/**
 * How an argument crosses by reference (ABI 3), to an entry or to a hosted operation: given for
 * good, lent as a value that only its holder counts, as a lens on the caller's variable, or as the
 * handle of a resource.
 */
export type ReferenceArgument = 'given' | 'lent' | 'lens' | 'handle';

/** An entry whose values cross by reference (ABI 3). Its code says which layouts they have. */
export type ReferenceEntry = {
    /** The public symbol of the entry. */
    readonly symbol: string;
    readonly parameters: readonly ReferenceArgument[];
    /** What its parameters and its result are, for the names that a host has for functions. */
    readonly types: WireSignature;
    /** The result is `mut`: nothing else holds any of it. */
    readonly alone: boolean;
};

/**
 * A hosted operation whose values cross by reference (ABI 3). The program may never call it, so its
 * layouts are here, those of whole variables where it is lent one. A resource has none: only its
 * handle crosses.
 */
export type ReferenceOperation = {
    /** The identity that the program's wrappers of it have. */
    readonly definition: string;
    /** Its member of the host table. */
    readonly symbol: string;
    readonly parameters: readonly { readonly how: ReferenceArgument; readonly layout?: string }[];
    /** See `ReferenceEntry.types`. */
    readonly types: WireSignature;
    /** `alone`: the result is `mut`, so nothing else may hold any of it. */
    readonly result: { readonly layout?: string; readonly alone: boolean };
    /** The union of what it throws, if it throws. */
    readonly error?: string;
    /** It is declared `!Async`: see `ValidatedOperation.waits`. */
    readonly waits?: 'interruptible' | 'keeps';
};

/**
 * What crosses a boundary by reference (ABI 3): each type of its signatures with the layout that
 * the program gives it, once each. It names every declared operation and entry, so it does not
 * depend on which operations the program calls. Resources are not here: they cross as handles.
 */
export type CrossingTypes = {
    /** What the types are, with the field and case names that layouts do not have. */
    readonly types: WireTypeGraph;
    readonly values: readonly { readonly type: WireTypeId; readonly layout: string }[];
    /** What entries and operations throw. A row's cases are those of a union. */
    readonly errors: readonly { readonly row: ErrorRow; readonly layout: string }[];
};
