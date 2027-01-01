// Backend-neutral boundary model (stage 1 of docs/done/host-bindings-and-artifacts-plan.md).
//
// Everything here is produced by `validateBoundary`; the fixture builder and, later, the parent
// supply the same inputs. Nothing in this module reads files, invokes tools, or selects an
// adapter: it only describes the boundary that later stages generate.
import type { Diagnostic, Span } from '../diagnostics.ts';
import type { SourceId, SourceRegistry, SourceUnit } from '../sources.ts';
import type { TargetConfig } from '../backend/target.ts';
import type { SemanticEffects, SemanticType } from '../frontend/elaborated.ts';
import type { IRScheme, TypedProgram } from '../typed-ir/typed-ir.ts';

import {
    isBrowserProfile,
    isCProfile,
    isReferenceAbi,
    type BoundaryProfile,
} from '../abi-profiles.ts';
import { pathKey } from '../keys.ts';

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

export {
    isBrowserProfile,
    isDirectWasmProfile,
    isTsProfile,
    isCAndroidProfile,
    isCNativeProfile,
    isCProfile,
    SUPPORTED_ABI_VERSIONS,
    REFERENCE_ABI_VERSION,
    isReferenceAbi,
    abiAvailableOnProfile,
} from '../abi-profiles.ts';
export type { BoundaryProfile, CProfile } from '../abi-profiles.ts';

/** Deferred-type-error policy is carried through; `check` remains strict elsewhere. */
export type BoundaryLanguagePolicy = {
    typeErrors: 'strict' | 'defer';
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

/** The C host fields shared by the c-native and c-android assembly declarations. */
export type AssemblyCCommonFields = {
    readonly sources: readonly string[];
    readonly sourceRoots: readonly string[];
    readonly includeRoots: readonly string[];
    /** Coordinator-assigned generated binding file, relative to the assembly root. */
    readonly bindings?: string;
    readonly assets: readonly AssemblyAsset[];
};

/** A validated c-native assembly declaration. Paths are relative to the assembly root. */
export type AssemblyCNativeSection = AssemblyCCommonFields & {
    /** pkg-config modules linked at build; absent when none are declared. */
    readonly pkgConfig?: readonly string[];
};

/** The Android native libraries the first cut prepares and links. */
export const ANDROID_LIBRARIES = ['sdl2'] as const;
export type AndroidLibrary = (typeof ANDROID_LIBRARIES)[number];

/** A validated c-android assembly declaration. Paths are relative to the assembly root. */
export type AssemblyCAndroidSection = AssemblyCCommonFields & {
    /** Prepared Android native libraries linked into the package; absent when none are declared. */
    readonly androidLibraries?: readonly AndroidLibrary[];
};

/** A validated go-native assembly declaration. Paths are relative to the assembly root. */
export type AssemblyGoNativeSection = {
    /** The module root (containing `go.mod`), relative to the assembly root. */
    readonly module: string;
    /** Coordinator-assigned generated binding file, relative to the assembly root. */
    readonly bindings?: string;
    readonly assets: readonly AssemblyAsset[];
};

/**
 * A validated ts-node or ts-browser assembly declaration. The host module is a directory of
 * TypeScript sources; `entry` names the host-owned driver inside it, and `operations` names the
 * module exporting foreign hosted-operation implementations. `operations` is required whenever
 * the platform declares foreign hosted operations, so the driver is never imported as a library.
 * The profile is the discriminant: a ts-browser entry is imported by the page, not launched.
 */
export type AssemblyTSSection = {
    readonly module: string;
    readonly entry: string;
    readonly operations?: string;
    /**
     * ts-browser only: an HTML page inside `module`. The build copies it to `dist/` beside the
     * compiled entry, so the product can be opened from any static server.
     */
    readonly page?: string;
    /** Coordinator-assigned generated binding file, relative to the assembly root. */
    readonly bindings?: string;
    readonly assets: readonly AssemblyAsset[];
};

/**
 * A validated wasm-direct-node or wasm-direct-browser assembly declaration. Like ts-node, the
 * host `module` is a directory of authored ESM sources staged into the artifact; `entry` names
 * the host-owned driver inside it and `operations` the module exporting foreign hosted-operation
 * implementations. No TypeScript compilation is involved: the files are authored `.mjs`. A
 * browser section is never made runnable.
 */
export type AssemblyWasmDirectSection = {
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

/** The validated section shape selected by each profile. */
type AssemblySectionFor<P extends BoundaryProfile> = P extends 'c-native'
    ? AssemblyCNativeSection
    : P extends 'c-android'
      ? AssemblyCAndroidSection
      : P extends 'go-native'
        ? AssemblyGoNativeSection
        : P extends 'ts-node' | 'ts-browser'
          ? AssemblyTSSection
          : AssemblyWasmDirectSection;

/**
 * The caller-selected profile's validated assembly section. Stage 1 never reads files: this is
 * structural/path validation only. Materialization and fingerprints belong to stage 3. `profile`
 * is the discriminant; the section carries no duplicate kind.
 */
export type ValidatedAssemblySection = {
    [P in BoundaryProfile]: {
        readonly schemaVersion: 1;
        readonly profile: P;
        readonly section: AssemblySectionFor<P>;
    };
}[BoundaryProfile];

/** The validated C declaration section, whichever C profile selected it. */
export type ValidatedCAssemblySection = Extract<
    ValidatedAssemblySection,
    { readonly profile: 'c-native' | 'c-android' }
>;

export const isCAssemblySection = (
    section: ValidatedAssemblySection,
): section is ValidatedCAssemblySection => isCProfile(section.profile);

/** One authorized hosted operation: the declaration is the typing authority. */
export type HostedOperationInput = {
    /** Stable operation ID. In IR a call carries this value as `Instance.definition`. */
    id: string;
    /** Opaque owner identity (fixture: module identity; production: package identity). */
    ownerId: string;
    /** The checked, concrete function type of the operation. */
    signature: SemanticType;
    loc?: SourceMark;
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
     * The adapter runs programs that perform `!Async`, whose tasks call its host at the same time.
     * Only a `go-native` adapter has to say so: the TypeScript profiles always do, one task at a
     * time, and the others cannot. The host still calls a native entry synchronously.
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
    /** Generated binding format version. Defaults to `DEFAULT_GENERATOR_VERSION`. */
    generatorVersion?: number;
    /**
     * Canonical identities of the selected platform package's resource types. Only these may
     * appear as top-level hosted-operation values, and only when the ABI is version 2 or later.
     */
    authorizedResources?: readonly string[];
    /**
     * Gate (platform unions 04, stages 1 and 2): accept declared nominal sums (`type Msg =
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
 * ownership modes become part of the convention); version 6 adds the `hot` export of an ABI 3 program
 * and its declaration `LmHot`; version 7 gives an `!Async` hosted operation a way to be interrupted
 * (an `AbortSignal` in TypeScript, a context and `StatusCancelled` in Go) and makes an `!Async`
 * TypeScript entry a promise. It is part of every ABI fingerprint and cache key.
 */
export const DEFAULT_GENERATOR_VERSION = 7;
export const RESOURCE_ABI_VERSION = 2;
export const SUPPORTED_ABI_VERSION = 1;
export const BINDING_SCHEMA_VERSION = 1;
/**
 * What one language's reference interface commits to. Each emitter has its own runtime layouts and
 * helpers, so each has its own versions. They are in every ABI 3 fingerprint, so a change in an
 * emitter invalidates the builds and hosts of its own profiles and no others.
 */
export type ReferenceVersions = {
    /** How the program's values are laid out for the host to read and build. */
    readonly layoutVersion: number;
    /** The generated helpers for those values. */
    readonly helperApiVersion: number;
};
/**
 * TypeScript. Layouts: record objects, nominal boxes, `{tag, items}` unions, cons-cell lists,
 * `Vector` storage, tuple arrays. Helpers: constructors, traversal, materializers; 2 adds the
 * call-scoped borrow helpers `borrow`, `finish`, `move` and `LmBorrow`; 3 moves the program and its
 * `values` into the `createProgram(hostOperations)` factory, one runtime per instance.
 */
export const TS_REFERENCE_VERSIONS: ReferenceVersions = { layoutVersion: 1, helperApiVersion: 3 };
/**
 * C and Go. Layouts and helpers are the declarations of the generated header or package, which are in
 * the fingerprint themselves (`publishedFingerprint`): these versions are for a change of meaning
 * that leaves the declarations as they were.
 */
export const C_REFERENCE_VERSIONS: ReferenceVersions = { layoutVersion: 1, helperApiVersion: 1 };
export const GO_REFERENCE_VERSIONS: ReferenceVersions = { layoutVersion: 1, helperApiVersion: 1 };

/** The versions of a profile's reference interface; none for a profile that cannot have one. */
const referenceVersions = (profile: BoundaryProfile): ReferenceVersions | undefined => {
    switch (profile) {
        case 'ts-node':
        case 'ts-browser':
            return TS_REFERENCE_VERSIONS;
        case 'c-native':
        case 'c-android':
            return C_REFERENCE_VERSIONS;
        case 'go-native':
            return GO_REFERENCE_VERSIONS;
        case 'wasm-direct-node':
        case 'wasm-direct-browser':
            return undefined;
    }
};

/** The conventions every validated boundary encodes, independent of profile. */
export type BoundaryConventions = {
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
    /** ABI 3 only: what the profile's own emitter publishes to the host. */
    reference?: ReferenceVersions;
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
 * What "by reference" means on every profile (ABI 3): values cross unchanged, nothing is copied
 * implicitly, and an owned argument is transferred to the callee. How a host keeps a value alive
 * is the language's own affair (counted in C, see docs/host-invariants.md). `conventionsFor` adds
 * the versions of what the profile publishes.
 */
export const REFERENCE_CONVENTIONS: Omit<BoundaryConventions, 'reference'> = {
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
    if (!isReferenceAbi(abiVersion)) return { ...BOUNDARY_CONVENTIONS, entryPolicy: policy };
    const reference = referenceVersions(profile);
    if (!reference) throw Error(`Profile ${profile} has no reference interface`);
    return { ...REFERENCE_CONVENTIONS, reference, entryPolicy: policy };
};

export const BOUNDARY_CONVENTIONS: BoundaryConventions = {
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
     * A platform-owned opaque handle; its owner is the package that declares it. The host sees
     * only a `uint64`-shaped scalar; Laminar source never names the representation.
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
           * Present for a declared nominal sum (`type Msg = [..]`): its canonical nominal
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
     * A non-empty tuple.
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
    | { tag: 'opaque'; nominalId: string }
    /**
     * A function, which crosses as itself (docs/done/ts-boundary-functions-plan.md). The shape is
     * its whole calling convention: it throws nothing, needs nothing and is never `linear`, because
     * validation refuses those before a node exists.
     */
    | WireFunctionShape;

export type WireFunctionShape = {
    tag: 'fn';
    /** `once`: the holder may call it at most once, or drop it. */
    kind: 'reusable' | 'once';
    /** Every effect a call may perform, as canonical identities in code point order. */
    effects: readonly string[];
    /** A `borrowed` parameter is a call-scoped `mut ~T`, whose `type` is `T`. */
    parameters: readonly WireFunctionPosition[];
    /** Never `borrowed`: a lens result is refused. */
    result: WireFunctionPosition;
};

export type WireFunctionPosition = { ownership: ParameterOwnership; type: WireTypeId };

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
     * recursive types), and a cyclic nominal's id is `key('nominal', typeKey)` (its name and
     * concrete type arguments), so it never depends on which signature reached it first.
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

/** Key of a signature position in `ListContainers`: its validation path segments. */
export const listContainerKey = (path: readonly string[]): string => pathKey(path);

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
    /**
     * It is declared `!Async`: it may wait, and is told if its task is cancelled. One that `keeps`
     * is given a value that must not be lost, and is never interrupted (`keepsArgument`).
     */
    waits?: 'interruptible' | 'keeps';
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
    /** It performs `!Async`, so where the host cannot be blocked it is given a promise. */
    waits?: true;
    loc?: SourceMark;
};

const VALIDATED_BOUNDARY_BRAND: unique symbol = Symbol('ValidatedBoundary');

/** A source declaration that names a wire type or a checked-error row. */
export type SourceName = {
    /** Qualified source name, `Module.Name`. */
    readonly name: string;
    /** The source that declares it (empty for the prelude). Only tells colliding names apart. */
    readonly sourceId: string;
    readonly declaration: 'nominal' | 'alias';
};

/**
 * The source names of the boundary's types. Every list is nonempty and its first entry is the
 * canonical name (a nominal declaration if there is one, else the first qualified name); the rest
 * are other source names of the same shape. Presentation only: no fingerprint depends on them.
 */
export type BoundarySourceNames = {
    /** By the wire fingerprint of a record or union. */
    readonly types: ReadonlyMap<string, readonly SourceName[]>;
    /** By the fingerprint of a checked-error row (`errorRowFingerprint`). */
    readonly errors: ReadonlyMap<string, readonly SourceName[]>;
};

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
    /** Empty for the reference interface, which names its declarations itself. */
    readonly sourceNames: BoundarySourceNames;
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
    /** Several tasks may call the host at the same time: see `BoundarySpec.scheduler`. */
    readonly scheduler?: true;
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
