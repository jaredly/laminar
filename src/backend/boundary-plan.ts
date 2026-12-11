// Backend-neutral marshalling plans for the stage-2 synchronous host boundary. The boundary
// emitter derives these from the validated wire graph; the C and Go lowerers consume them to
// generate conversions. They carry only plain data and generated type spellings, never file or
// process state.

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
     * The checked nominal name when the record is a declared nominal record (`type Model := {...}`).
     * A backend that boxes a nominal record under a case named like the type (the TypeScript program
     * holds `{tag: <name>, items: [record]}`) converts through that box.
     */
    readonly nominal?: string;
    /** Ordered exactly as the generated wire struct declares them. */
    readonly fields: readonly WireFieldPlan[];
};

export type WireUnionPlan = {
    readonly kind: 'union';
    /** Full SHA-256 of the canonical wire union (shape kind, cases, discriminators, payload ids). */
    readonly fingerprint: string;
    /** True when the union lies on a type cycle: forward-declared, and a possible `ref` target. */
    readonly recursive?: true;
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
    /** Per-parameter ownership, so generated hosts can label resource handles. */
    readonly ownership?: readonly WireOwnership[];
};

export type GoBoundaryOptions = {
    readonly packageName: string;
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
    /** Exported type alias (`LmT_<fingerprint>`). */
    readonly name: string;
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
     * Recursive records, which need a named alias (`LmT_<fingerprint>`) because a structural
     * object type cannot name itself. Non-recursive records stay inline.
     */
    readonly records: readonly TsRecordPlan[];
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
