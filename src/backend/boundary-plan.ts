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
    | 'record';

export type WireFieldPlan = {
    /** Source field name, preserved in comments and metadata. */
    readonly name: string;
    /** Lowercase UTF-8 hex of the source name, appended to `f_`/`F_`. */
    readonly hex: string;
    /** Position in the concrete name-sorted tuple the compiler erases records to. */
    readonly concreteIndex: number;
    readonly plan: WireValuePlan;
};

export type WireValuePlan =
    | {
          readonly kind: Exclude<WireValueKind, 'record'>;
          /** Full SHA-256 of the canonical wire type. */
          readonly fingerprint: string;
      }
    | {
          readonly kind: 'record';
          readonly fingerprint: string;
          /** Ordered exactly as the generated wire struct declares them. */
          readonly fields: readonly WireFieldPlan[];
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
    /** Wire record declarations, dependency-first. */
    readonly records: readonly Extract<WireValuePlan, { kind: 'record' }>[];
    /** Distinct error declarations, sorted by fingerprint. */
    readonly errors: readonly BoundaryErrorPlan[];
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
    readonly records: readonly Extract<WireValuePlan, { kind: 'record' }>[];
    readonly errors: readonly BoundaryErrorPlan[];
    /** Concrete layout id of `Vector(U8)` when any signature uses bytes. */
    readonly bytesLayout?: string;
};
