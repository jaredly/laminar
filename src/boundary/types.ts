// Backend-neutral boundary model (stage 1 of docs/done/host-bindings-and-artifacts-plan.md).
//
// Everything here is produced by `validateBoundary`; the fixture builder and, later, the parent
// supply the same inputs. Nothing in this module reads files, invokes tools, or selects an
// adapter: it only describes the synchronous C/Go boundary that later stages generate.
import type { Diagnostic, Span } from '../diagnostics.ts';
import type { SourceId, SourceRegistry, SourceUnit } from '../sources.ts';
import type { TargetConfig } from '../backend/target.ts';
import type { SemanticEffects, SemanticType } from '../frontend/elaborated.ts';
import type { IRScheme, TypedProgram } from '../typed-ir/typed-ir.ts';

/**
 * A checked and lowered program plus its complete hosted declaration table. `TypedProgram`
 * already carries the optional `ints` and `typeAliases` fields that lowering adds; aliasing it
 * here keeps one semantic model instead of duplicating it.
 */
export type CheckedProgram = TypedProgram & {
    /** Complete checked hosted declarations, including unused operations. Not binding metadata. */
    hostedDeclarations: readonly IRScheme[];
};

/** A source position in whichever file an input came from (checked program or binding file). */
export type SourceMark = { sourceId?: SourceId; span: Span };

export type BoundaryDiagnostic = Diagnostic & {
    /** Field/position path, when the problem is nested, e.g. `parameter 0.field "items"`. */
    path?: readonly string[];
};

/** Tagged success/failure result. Validation never throws for a diagnosable input. */
export type Validation<T> =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly diagnostics: readonly BoundaryDiagnostic[] };

export const valid = <T>(value: T): Validation<T> => ({ ok: true, value });
export const invalid = <T>(...diagnostics: BoundaryDiagnostic[]): Validation<T> => ({
    ok: false,
    diagnostics,
});

/** The compiler-defined profiles this project implements (stage 2 renders their bindings). */
export type BoundaryProfile =
    | 'c-native'
    | 'emscripten-node'
    | 'go-native'
    | 'ts-node'
    | 'ts-browser'
    | 'wasm-browser'
    /**
     * The direct (non-Emscripten) Wasm backend driven by an authored Node host module. Its host
     * side is JavaScript, but its ABI is the private binary bridge, not the TypeScript reference
     * interface: it supports only boundary ABI 1.
     */
    | 'wasm-direct-node'
    /**
     * The direct Wasm backend as an embedded product a page imports: the same ABI-1 bridge and
     * generated loader as `wasm-direct-node`, with a browser-safe loader (no stdin, no Node
     * features) and no launcher. The page passes the `.wasm` bytes or a compiled module.
     */
    | 'wasm-direct-browser';

/** Browser profiles produce embedded modules a page imports; they are never run directly. */
export const isBrowserProfile = (profile: BoundaryProfile): boolean =>
    profile === 'ts-browser' || profile === 'wasm-browser' || profile === 'wasm-direct-browser';

/** The direct (non-Emscripten) Wasm profiles: one backend, one bridge, two host environments. */
export const isDirectWasmProfile = (profile: BoundaryProfile): boolean =>
    profile === 'wasm-direct-node' || profile === 'wasm-direct-browser';

/** The TypeScript profiles; the only ones that can pass runtime values by reference (ABI 3). */
export const isTsProfile = (profile: BoundaryProfile): boolean =>
    profile === 'ts-node' || profile === 'ts-browser';

/** Profiles whose foreign side is C (native executables and both Emscripten flavors). */
export const isCProfile = (profile: BoundaryProfile): boolean =>
    profile === 'c-native' || profile === 'emscripten-node' || profile === 'wasm-browser';

/** Deferred-type-error policy is carried through; `check` remains strict elsewhere. */
export type BoundaryLanguagePolicy = {
    typeErrors: 'strict' | 'defer';
    mode?: 'pure' | 'dual';
};

/**
 * Host input bytes the assembly reads. Stage 3 reads these files; validation never touches the
 * filesystem, so that assembly is not a redesign.
 */
export type AssemblyFile = {
    /** Relative to `AssemblyInput.root`, with `/` separators. */
    path: string;
    /** In-memory bytes, or a reference the assembler materializes later. */
    bytes?: Uint8Array;
    contentRef?: string;
};

export type AssemblyAsset = { source: string; destination: string };

export type AssemblyInput = {
    /** Assembly root all input paths are relative to. */
    root: string;
    profile: BoundaryProfile;
    /** The selected adapter's `assembly` declaration, as unvalidated JSON data. */
    declaration?: unknown;
    /**
     * Coordinator-assigned path of the generated binding file, relative to the assembly root.
     * Internal: platform coordinators set it; authored declarations can never name it.
     */
    bindings?: string;
    files?: readonly AssemblyFile[];
    assets?: readonly AssemblyAsset[];
};

/** A validated c-native assembly declaration. Paths are relative to the assembly root. */
export type AssemblyCNativeSection = {
    readonly kind: 'c-native';
    readonly sources: readonly string[];
    readonly sourceRoots: readonly string[];
    readonly includeRoots: readonly string[];
    /** Coordinator-assigned generated binding file, relative to the assembly root. */
    readonly bindings?: string;
    readonly assets: readonly AssemblyAsset[];
};

/** A validated go-native assembly declaration. Paths are relative to the assembly root. */
export type AssemblyGoNativeSection = {
    readonly kind: 'go-native';
    /** The module root (containing `go.mod`), relative to the assembly root. */
    readonly module: string;
    /** Coordinator-assigned generated binding file, relative to the assembly root. */
    readonly bindings?: string;
    readonly assets: readonly AssemblyAsset[];
};

/**
 * A validated ts-node assembly declaration. The host module is a directory of TypeScript
 * sources; `entry` names the host-owned driver inside it, and `operations` names the module
 * exporting foreign hosted-operation implementations. `operations` is required whenever the
 * platform declares foreign hosted operations, so the driver is never imported as a library.
 */
export type AssemblyTSNodeSection = {
    readonly kind: 'ts-node';
    readonly module: string;
    readonly entry: string;
    readonly operations?: string;
    /** Coordinator-assigned generated binding file, relative to the assembly root. */
    readonly bindings?: string;
    readonly assets: readonly AssemblyAsset[];
};

/**
 * A validated ts-browser assembly declaration: the same fields as ts-node. `entry` names the
 * host-owned browser module (the page imports it), and `operations` the hosted-operation module.
 */
export type AssemblyTSBrowserSection = Omit<AssemblyTSNodeSection, 'kind'> & {
    readonly kind: 'ts-browser';
};

/**
 * A validated wasm-browser assembly declaration: C sources/roots like c-native plus the host
 * JavaScript `module` directory and its `entry` wrapper, which are copied beside the Wasm.
 */
export type AssemblyWasmBrowserSection = Omit<AssemblyCNativeSection, 'kind'> & {
    readonly kind: 'wasm-browser';
    /** Host JavaScript directory staged into the artifact, relative to the assembly root. */
    readonly module: string;
    /** The JavaScript entry wrapper inside `module`. */
    readonly entry: string;
};

/**
 * A validated wasm-direct-node or wasm-direct-browser assembly declaration. Like ts-node, the
 * host `module` is a directory of authored ESM sources staged into the artifact; `entry` names
 * the host-owned driver inside it and `operations` the module exporting foreign hosted-operation
 * implementations. No TypeScript compilation is involved: the files are authored `.mjs`. The
 * `kind` is the profile name; a browser section is never made runnable.
 */
export type AssemblyWasmDirectNodeSection = {
    readonly kind: 'wasm-direct-node' | 'wasm-direct-browser';
    /** Host `.mjs` directory staged into the artifact, relative to the assembly root. */
    readonly module: string;
    /** The authored `.mjs` driver inside `module`. */
    readonly entry: string;
    /** Authored `.mjs` exporting foreign hosted-operation implementations. */
    readonly operations?: string;
    /** Arena bound in 64 KiB pages, `[1, 32767]`; the emitter default is 256 (16 MiB). */
    readonly maxMemoryPages?: number;
    /** Coordinator-assigned generated binding file, relative to the assembly root. */
    readonly bindings?: string;
    readonly assets: readonly AssemblyAsset[];
};

/**
 * The caller-selected profile's validated assembly section. Stage 1 never reads files: this is
 * structural/path validation only. Materialization and fingerprints belong to stage 3.
 */
export type ValidatedAssemblySection = {
    readonly schemaVersion: 1;
    readonly profile: BoundaryProfile;
    readonly section:
        | AssemblyCNativeSection
        | AssemblyGoNativeSection
        | AssemblyTSNodeSection
        | AssemblyTSBrowserSection
        | AssemblyWasmBrowserSection
        | AssemblyWasmDirectNodeSection;
};

/** One authorized hosted operation: the declaration is the typing authority. */
export type HostedOperationInput = {
    /** Stable operation ID. In IR a call carries this value as `Instance.definition`. */
    id: string;
    /** Opaque owner identity (fixture: module identity; production: package identity). */
    ownerId: string;
    /** The checked, concrete function type of the operation. */
    signature: SemanticType;
    loc?: SourceMark;
    /** Explicit completion convention. Only `sync` is supported in this version. */
    convention?: 'sync' | 'suspending';
};

/** One explicitly exported wrapper, resolved to a checked definition identity. */
export type WrapperExportInput = {
    definition: string;
    loc?: SourceMark;
};

export type BindingLocation = SourceMark;

export type HostedBindingV1 = {
    operation: string;
    symbol: string;
    loc?: BindingLocation;
};

export type ExportBindingV1 = {
    definition: string;
    symbol: string;
    loc?: BindingLocation;
};

/** The exact version-1 binding file shape. `hosted` and `exports` are always present. */
export type BindingFileV1 = {
    schemaVersion: 1;
    abiVersion: number;
    hosted: readonly HostedBindingV1[];
    exports: readonly ExportBindingV1[];
};

/**
 * Binding inputs accepted by `validateBoundary`. Production resolves identities before calling
 * the API; fixtures may pass text so that the version-1 parser and symbol rules are exercised.
 */
export type BindingFileInput =
    | { readonly kind: 'text'; readonly text: string; readonly source: SourceUnit }
    | { readonly kind: 'value'; readonly value: unknown; readonly source?: SourceUnit }
    | { readonly kind: 'parsed'; readonly file: BindingFileV1; readonly source?: SourceUnit };

/** A resolved binding after identity and symbol validation. File order is preserved. */
export type ResolvedBinding = {
    identity: string;
    symbol: string;
    loc?: BindingLocation;
};

export type ResolvedBindings = {
    schemaVersion: 1;
    abiVersion: number;
    hosted: readonly ResolvedBinding[];
    exports: readonly ResolvedBinding[];
};

export type BoundarySpec = {
    /** The complete operation table, including operations the program never calls. */
    operations: readonly HostedOperationInput[];
    /** Explicitly exported wrappers. */
    exports: readonly WrapperExportInput[];
    /** Resolved or parsed bindings. Omitted means both maps are empty. */
    bindings?: BindingFileInput;
    profile: BoundaryProfile;
    /** An adapter's declared entry policy; absent means the profile's default. */
    entryPolicy?: EntryPolicy;
    /**
     * The adapter's runtime implements the task services (spawn, sleep, channels) itself, so an
     * exported entry may reach them even on a native profile. The host still calls the entry
     * synchronously; only the compiler-internal scheduler services are admitted.
     */
    scheduler?: boolean;
    /** The resolved target, required and checked against the profile. */
    target: TargetConfig;
    abiVersion: number;
    assembly?: AssemblyInput;
    languagePolicy?: BoundaryLanguagePolicy;
    /** Source registry for rendering diagnostics that point into the checked program. */
    sources?: SourceRegistry;
    /** Optional adapter/owner identities carried to later artifact stages. */
    adapterId?: string;
    ownerId?: string;
    /**
     * Deprecated compatibility input. Opaque values always require checked conversion wrappers;
     * this list never grants a wire representation.
     */
    authorizedOpaqueTypes?: readonly string[];
    /** Effect names treated as suspending in this version. */
    suspendingEffects?: readonly string[];
    /** Generated binding format version. Defaults to `DEFAULT_GENERATOR_VERSION`. */
    generatorVersion?: number;
    /**
     * Canonical identities of the selected platform package's resource types. Only these may
     * appear as top-level hosted-operation values, and only when the ABI is version 2 or later.
     */
    authorizedResources?: readonly string[];
    /**
     * Gate (platform unions 04, stages 1 and 2): accept declared nominal sums (`type Msg :=
     * [Add(String), Done]`) as unions on the wire, and recursive nominal types (a cycle through a
     * union or a list). On by default: every profile converts them (TypeScript, stage 4; C and the
     * profiles that convert through C, stage 7; Go, stage 8). An explicit `false` forces the old
     * rejection on any profile (tests of the gate).
     */
    allowNominalSums?: boolean;
};

/** Fixed outcome status values from the plan. */
export const OUTCOME_STATUS = {
    Ok: 0,
    DeclaredError: 1,
    Fatal: 2,
    LifecycleError: 3,
} as const;
export type OutcomeStatus = (typeof OUTCOME_STATUS)[keyof typeof OUTCOME_STATUS];

/** Fixed ASCII fatal failure codes, in generated order. */
export const FATAL_CODES = [
    'invalid-value',
    'host-fault',
    'allocation',
    'panic',
    'deferred-type-error',
    'lifecycle',
] as const;
export type FatalCode = (typeof FATAL_CODES)[number];

/** Instance lifecycle states. Entry transitions are `Ready -> Running -> Finished|Failed`. */
export const LIFECYCLE_STATES = ['Ready', 'Running', 'Finished', 'Failed', 'Destroyed'] as const;
export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

/** Declared error case discriminators are one-based in canonical case-name order. */
export const ERROR_CASE_DISCRIMINATOR_BASE = 1;
/**
 * Generated binding format version. Version 2 publishes structural union types, constructors and
 * inspection helpers (C, Go and TypeScript); version 3 adds list and vector values (a C array
 * view, a Go slice, a JavaScript array); version 4 adds declared nominal sums and recursive types
 * (a recursive reference is a pointer in C and Go, a named recursive alias in TypeScript, and every
 * adapter carries the shared nesting cap); version 5 adds the TypeScript reference interface (ABI 3:
 * runtime values cross unchanged, so tuples, vectors, opaque nominals and the runtime layouts and
 * ownership modes become part of the convention). It is part of every ABI fingerprint and cache key.
 */
export const DEFAULT_GENERATOR_VERSION = 5;
/**
 * ABI 1 is the data-only boundary; ABI 2 adds top-level resource handles and call borrows; ABI 3
 * (TypeScript profiles only) passes the program's runtime values by reference instead of
 * converting them to and from a structural public form.
 */
export const SUPPORTED_ABI_VERSIONS = [1, 2, 3] as const;
export const RESOURCE_ABI_VERSION = 2;
export const REFERENCE_ABI_VERSION = 3;
export const SUPPORTED_ABI_VERSION = 1;
export const BINDING_SCHEMA_VERSION = 1;
/**
 * Version of the exposed runtime layouts a reference interface commits to (record objects,
 * nominal boxes, `{tag, items}` unions, cons-cell lists, `Vector` storage, tuple arrays). It is
 * in every ABI 3 fingerprint, so a layout change in the emitter invalidates builds and hosts.
 */
export const REFERENCE_LAYOUT_VERSION = 1;
/**
 * Version of the optional generated helper API (constructors, traversal, materializers; 2 adds the
 * call-scoped borrow helpers `borrow`, `finish`, `move` and `LmBorrow`; 3 moves the program and its
 * `values` into the `createProgram(hostOperations)` factory, one runtime per instance).
 */
export const REFERENCE_HELPER_API_VERSION = 3;

/** True for the ABI that passes runtime values by reference. */
export const isReferenceAbi = (abiVersion: number): boolean => abiVersion >= REFERENCE_ABI_VERSION;

/** Which profiles an ABI version exists on. ABI 1 and 2 serve every profile; ABI 3 only TypeScript. */
export const abiAvailableOnProfile = (abiVersion: number, profile: BoundaryProfile): boolean =>
    !isReferenceAbi(abiVersion) || isTsProfile(profile);

/** The conventions every validated boundary encodes, independent of profile. */
export type BoundaryConventions = {
    synchronous: true;
    outcomeStatus: typeof OUTCOME_STATUS;
    fatalCodes: readonly FatalCode[];
    lifecycleStates: readonly LifecycleState[];
    errorDiscriminatorBase: typeof ERROR_CASE_DISCRIMINATOR_BASE;
    errorDiscriminatorOrder: 'canonical-case-name';
    /** ABI 1/2: inputs are borrowed for the call and copied. ABI 3: the runtime value itself. */
    inputs: 'borrowed-for-synchronous-call' | 'runtime-reference';
    outputs: 'producer-owned' | 'runtime-reference';
    /** ABI 1/2 deep-copy every compound value at the boundary; ABI 3 copies nothing implicitly. */
    copies: 'deep-copy-at-boundary' | 'none';
    /** How a compound value is represented to the host. */
    representation: 'wire-copy' | 'runtime-reference';
    /**
     * What an owned (`mut`) argument means to the host. ABI 1/2 convert (and so copy) it, leaving
     * the host's value intact. ABI 3 transfers ownership: the host must stop using it.
     */
    ownedArguments: 'defensive-copy' | 'transfer';
    /** ABI 3 only: the runtime layout and helper API versions the host interface commits to. */
    reference?: {
        readonly layoutVersion: number;
        readonly helperApiVersion: number;
    };
    fatalPoisonsInstance: true;
    lifecycleErrorsDoNotExecute: true;
    /**
     * `single`: one entry per instance (native and Node products). `repeatable`: a successful
     * entry resets the instance to Ready so an embedding host can call again; a fatal outcome
     * still poisons it. The profile sets the default (browser products repeat); an `embedded`
     * adapter may declare `repeatable` itself (stage 4 of platforms phase 6).
     */
    entryPolicy: EntryPolicy;
    /** ABI 2: resources cross only as top-level handles; a `~Resource` is a call-scoped borrow. */
    resources: 'top-level-handle';
    borrows: 'call-scoped';
};

export type EntryPolicy = 'single' | 'repeatable';

/**
 * The reference interface's conventions (ABI 3): values cross unchanged, nothing is copied
 * implicitly, and an owned argument is transferred to the callee.
 */
export const REFERENCE_CONVENTIONS: BoundaryConventions = {
    synchronous: true,
    outcomeStatus: OUTCOME_STATUS,
    fatalCodes: FATAL_CODES,
    lifecycleStates: LIFECYCLE_STATES,
    errorDiscriminatorBase: ERROR_CASE_DISCRIMINATOR_BASE,
    errorDiscriminatorOrder: 'canonical-case-name',
    inputs: 'runtime-reference',
    outputs: 'runtime-reference',
    copies: 'none',
    representation: 'runtime-reference',
    ownedArguments: 'transfer',
    reference: {
        layoutVersion: REFERENCE_LAYOUT_VERSION,
        helperApiVersion: REFERENCE_HELPER_API_VERSION,
    },
    fatalPoisonsInstance: true,
    lifecycleErrorsDoNotExecute: true,
    entryPolicy: 'single',
    resources: 'top-level-handle',
    borrows: 'call-scoped',
};

/**
 * Browser products are embedded in a page that calls the same instance repeatedly. Any other
 * profile is `single` unless its adapter declared an entry policy (an embedded native or node
 * product whose host enters the wrapper more than once). The ABI version selects between the
 * copying wire conventions (1, 2) and the reference conventions (3).
 */
export const conventionsFor = (
    profile: BoundaryProfile,
    entryPolicy?: EntryPolicy,
    abiVersion: number = SUPPORTED_ABI_VERSION,
): BoundaryConventions => {
    const policy = entryPolicy ?? (isBrowserProfile(profile) ? 'repeatable' : 'single');
    const base = isReferenceAbi(abiVersion) ? REFERENCE_CONVENTIONS : BOUNDARY_CONVENTIONS;
    return policy === base.entryPolicy ? base : { ...base, entryPolicy: policy };
};

export const BOUNDARY_CONVENTIONS: BoundaryConventions = {
    synchronous: true,
    outcomeStatus: OUTCOME_STATUS,
    fatalCodes: FATAL_CODES,
    lifecycleStates: LIFECYCLE_STATES,
    errorDiscriminatorBase: ERROR_CASE_DISCRIMINATOR_BASE,
    errorDiscriminatorOrder: 'canonical-case-name',
    inputs: 'borrowed-for-synchronous-call',
    outputs: 'producer-owned',
    copies: 'deep-copy-at-boundary',
    representation: 'wire-copy',
    ownedArguments: 'defensive-copy',
    fatalPoisonsInstance: true,
    lifecycleErrorsDoNotExecute: true,
    entryPolicy: 'single',
    resources: 'top-level-handle',
    borrows: 'call-scoped',
};

/** A stable wire-type identifier. Two values share a generated foreign type iff their ids match. */
export type WireTypeId = string;

export type WireShape =
    | { tag: 'unit' }
    | { tag: 'bool' }
    | { tag: 'u8' }
    | { tag: 'u32' }
    | { tag: 'int' }
    | { tag: 'u64' }
    | { tag: 'float' }
    | { tag: 'string' }
    | { tag: 'bytes' }
    /**
     * A platform-owned opaque handle. The host sees only a `uint64`-shaped scalar; Laminar
     * source never names the representation.
     */
    | { tag: 'resource'; ownerId: string; identity: string }
    | {
          tag: 'record';
          /** Present for a transparent nominal record: canonical nominal identity. */
          nominalId?: string;
          /** Ordered exactly as the checked record's fields are. */
          fields: readonly { name: string; type: WireTypeId }[];
      }
    /**
     * A closed, nonempty structural union with positional payloads. Cases are in canonical
     * (code point) case-name order and numbered from `ERROR_CASE_DISCRIMINATOR_BASE`, the same
     * rule checked-error rows use. This is a value shape, never the checked-error channel.
     */
    | {
          tag: 'union';
          /**
           * Present for a declared nominal sum (`type Msg := [..]`): its canonical nominal
           * identity. Absent for a structural union. The two are different types even when their
           * cases coincide.
           */
          nominalId?: string;
          cases: readonly WireCase[];
      }
    /**
     * An ordered, finite sequence of one element type. Both `List(t)` and `Vector(t)` (other than
     * `Vector(U8)`, which is `bytes`) map here: which Laminar container sits behind the wire is a
     * per-signature marshalling fact, not part of the ABI identity.
     */
    | { tag: 'list'; element: WireTypeId }
    /**
     * Reference interface (ABI 3) shapes. The structural wire ABIs never produce them: they either
     * refuse the type (a tuple, an opaque nominal) or fold it into `list` (a vector).
     *
     * A non-empty tuple, a JavaScript array of its items in the program.
     */
    | { tag: 'tuple'; items: readonly WireTypeId[] }
    /**
     * A `Vector(t)` other than `Vector(U8)`. Unlike `list`, which folds `List` and `Vector` into
     * one shape because the wire copy makes them identical, a reference keeps the program's
     * runtime container, so the container is part of the type's identity.
     */
    | { tag: 'vector'; element: WireTypeId }
    /**
     * A declared opaque nominal. Its representation stays hidden: the reference interface carries
     * the value but publishes no layout, exactly as a Laminar program cannot see inside it. The
     * identity is the nominal name with its concrete type arguments.
     */
    | { tag: 'opaque'; nominalId: string };

export type WireTypeNode = { id: WireTypeId; shape: WireShape };

export type WireTypeGraph = {
    readonly nodes: ReadonlyMap<WireTypeId, WireTypeNode>;
    /**
     * Dependencies first (a record or union follows every type it contains); deterministic. A
     * recursive group has no such order inside itself: its members are listed together, sorted
     * by id, after everything outside the group they contain.
     */
    readonly order: readonly WireTypeId[];
    /**
     * Strongly connected components in dependency order (each follows every component it
     * depends on); `order` is their concatenation. A component is a single node unless it is
     * recursive.
     */
    readonly components: readonly (readonly WireTypeId[])[];
    /**
     * The nodes on a cycle: members of a component of two or more nodes, and nodes that contain
     * themselves. Every cycle passes through a nominal record or sum (Laminar has no structural
     * recursive types), and a cyclic nominal's id is `["nominal", typeKey]` (its name and concrete
     * type arguments), so it never depends on which signature reached it first.
     */
    readonly cyclic: ReadonlySet<WireTypeId>;
};

/**
 * One case of a tagged row: a name, its one-based discriminator in canonical case-name order,
 * and positional payload types. Shared by value unions and checked-error rows, whose meanings
 * stay distinct even though the numbering rule is the same.
 */
export type WireCase = {
    name: string;
    /** One-based in canonical case-name order. */
    discriminator: number;
    payload: readonly WireTypeId[];
};

export type ErrorCase = WireCase;

export type ErrorRow = { cases: readonly ErrorCase[] };

export type ParameterOwnership = 'owned' | 'shared' | 'borrowed';

/** Ownership of every parameter and the result; lenses are rejected, so this is total. */
export type OwnershipModel = {
    parameters: readonly ParameterOwnership[];
    result: ParameterOwnership;
};

/**
 * The Laminar container behind each wire list of one signature, keyed by `listContainerKey` of
 * the position's validation path. The wire graph shares one list shape between `List(t)` and
 * `Vector(t)`, so this is the only record of which one a position used.
 */
export type ListContainers = ReadonlyMap<string, 'list' | 'vector'>;

/** Key of a signature position in `ListContainers` (a JSON array of validation path segments). */
export const listContainerKey = (path: readonly string[]): string => JSON.stringify(path);

export type WireSignature = {
    parameters: readonly WireTypeId[];
    result: WireTypeId;
};

/** A validated hosted operation, with the metadata later stages marshal by. */
export type ValidatedOperation = {
    id: string;
    containers?: ListContainers;
    ownerId: string;
    signature: SemanticType;
    effects?: SemanticEffects;
    ownership: OwnershipModel;
    errors: ErrorRow;
    wire: WireSignature;
    binding: ResolvedBinding;
    loc?: SourceMark;
};

/** A validated exported wrapper. */
export type ValidatedWrapper = {
    definition: string;
    containers?: ListContainers;
    unitId: string;
    signature: SemanticType;
    effects?: SemanticEffects;
    ownership: OwnershipModel;
    errors: ErrorRow;
    wire: WireSignature;
    binding: ResolvedBinding;
    loc?: SourceMark;
};

const VALIDATED_BOUNDARY_BRAND: unique symbol = Symbol('ValidatedBoundary');

/**
 * The opaque result of validation. The private brand means only `validateBoundary` can create
 * one; consumers cannot assemble a boundary that skipped the checks.
 */
export type ValidatedBoundary = {
    readonly [VALIDATED_BOUNDARY_BRAND]: true;
    readonly program: CheckedProgram;
    readonly roots: readonly ValidatedWrapper[];
    readonly operations: readonly ValidatedOperation[];
    readonly wireTypes: WireTypeGraph;
    readonly bindings: ResolvedBindings;
    readonly profile: BoundaryProfile;
    readonly target: TargetConfig;
    readonly targetKey: string;
    readonly abiVersion: number;
    readonly generatorVersion: number;
    readonly abiFingerprint: string;
    readonly conventions: BoundaryConventions;
    /** Effects by operation/wrapper identity, so callers need not re-walk signatures. */
    readonly effects: ReadonlyMap<string, SemanticEffects>;
    readonly ownership: ReadonlyMap<string, OwnershipModel>;
    readonly errors: ReadonlyMap<string, ErrorRow>;
    readonly assembly?: AssemblyInput;
    /** The selected profile's validated assembly declaration section, when one was supplied. */
    readonly assemblySection?: ValidatedAssemblySection;
    readonly languagePolicy: BoundaryLanguagePolicy;
    readonly sources?: SourceRegistry;
    readonly adapterId?: string;
    readonly ownerId?: string;
};

/** Internal helper: construct the branded value exactly once, from validation. */
export function sealValidatedBoundary(
    value: Omit<ValidatedBoundary, typeof VALIDATED_BOUNDARY_BRAND>,
): ValidatedBoundary {
    return { [VALIDATED_BOUNDARY_BRAND]: true, ...value } as ValidatedBoundary;
}

/** True for a failure result, narrowing to its diagnostics. */
export const failed = <T>(
    result: Validation<T>,
): result is { ok: false; diagnostics: readonly BoundaryDiagnostic[] } => !result.ok;
