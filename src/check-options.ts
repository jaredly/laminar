// The option types of checking, each declared once. Callers pass the flat `SourceOptions` bag;
// `splitOptions` divides it once, at the entry, into the three groups the checker reads. Nothing
// past the entry sees the bag. Imports here stay foundational so this module is free of checker
// code.
import type { Parse } from './parse.ts';
import { CompileError } from './core/errors.ts';
import type { SourceRegistry, SourceUnit } from './sources.ts';
import type { Diagnostic } from './diagnostics.ts';
import type { HeaderItem } from './frontend/ast.ts';
import type { TypeErrorMode } from './frontend/policy.ts';
import type { SynthesizeEntryOptions } from './document-cells.ts';
import type { ImportRequest, ModuleHost } from './module-graph.ts';
import type { ModuleInterface } from './module-interface.ts';
import { sessionMemos } from './item-cache.ts';
import type { CompileSession, GroupMemo, LoweringMemo, OptimizationMemo } from './cache-types.ts';
import type { CompilerServiceBindings, ResolvedPlatformSelection } from './runtime-services.ts';

/** A compiler-supplied library that the enclosing platform selection makes available. */
export type CompilerLibrary = 'Schema';

/**
 * What the module graph is loaded from, and which imports and declarations it admits. None of it
 * changes how a unit is checked once loaded, so it is not part of the check's fingerprint.
 */
export type GraphOptions = {
    /** Rewrite the single-file teaching syntax in the application root before checking. */
    pure?: boolean;
    host?: ModuleHost;
    /** Directory that slash-path imports resolve against. */
    sourceRoot?: string;
    /**
     * Package-aware resolver; called before ordinary slash-path resolution. `name` is what the
     * import binds when it has no `as`, if that is not the module's own name.
     */
    resolveImport?: (request: ImportRequest) => { source: SourceUnit; name?: string } | undefined;
    /**
     * Problems that only the complete graph shows. Sources they point at that are not modules
     * must be added to the registry.
     */
    validateGraph?: (sources: SourceRegistry) => readonly Diagnostic[];
    additionalSources?: readonly SourceUnit[];
    /**
     * Compiler-supplied libraries the enclosing selection makes available to every source in the
     * graph, even when no module syntactically triggers them (for example a platform contract's
     * `derives schema` requirement).
     */
    compilerLibraries?: readonly CompilerLibrary[];
    /** Compiler-injected imports: private contract names or shadowable platform defaults. */
    rootImports?: readonly {
        source: SourceUnit;
        alias: string;
        defaultImport?: true;
    }[];
    /** Compiler-selected package authority; source paths alone never grant hosted access. */
    validateHeaders?: (source: SourceUnit, headers: readonly HeaderItem[]) => void;
    authorizeHosted?: (source: SourceUnit) => boolean;
    /** Platform contract's main signature and the end of the authored application root. */
    entry?: SynthesizeEntryOptions;
    /**
     * Compiler-owned checked module interfaces. No source syntax can register these. They
     * substitute for loading and checking a unit, so they belong with the graph.
     */
    moduleInterfaces?: ReadonlyMap<string, ModuleInterface>;
};

/** How a checked program is read: its integer policy and error handling. */
export type CheckOptions = {
    ints?: 'default' | 'exact';
    /** Strict is the default; deferral only recovers regions with a declared executable interface. */
    typeErrors?: TypeErrorMode;
    /**
     * Check each type module as a published library: every export must state every part of
     * its type (`inferred-export`).
     */
    published?: boolean;
    /**
     * Called once, with every diagnostic, when checking succeeds only because errors were
     * deferred. Rendering it applies the usual limit on how many are shown.
     */
    onTypeErrors?: (errors: CompileError) => void;
};

/**
 * The selected platform's authority, immutable and explicit. Source paths never grant any of it.
 */
export type PlatformAuthority = {
    /** Instance-local resolved compiler input for an application that selects a platform. */
    readonly selection?: ResolvedPlatformSelection;
    readonly serviceBindings?: CompilerServiceBindings;
    /**
     * Short effect spellings supplied by an explicit selection. Production platform checking
     * supplies its declared effects through imports instead; test fixtures may pass aliases.
     */
    readonly effectAliases?: ReadonlyMap<string, string>;
    /** Checking a selected platform package: ungranted host services are platform gaps. */
    readonly selected?: boolean;
};

/**
 * The public option bag every source-compiling API takes. It is `GraphOptions` and
 * `CheckOptions` plus the platform fields under the names callers use, and two entry-only
 * fields. `splitOptions` reads the platform fields into a `PlatformAuthority`.
 */
export type SourceOptions = GraphOptions &
    CheckOptions & {
        /** Platform authority, under the name callers pass: see `PlatformAuthority.selection`. */
        platformSelection?: PlatformAuthority['selection'];
        /** See `PlatformAuthority.selected`. */
        platformSelected?: PlatformAuthority['selected'];
        serviceBindings?: PlatformAuthority['serviceBindings'];
        effectAliases?: PlatformAuthority['effectAliases'];
        /**
         * The host's cache for this compilation: checked items, lowered and optimized units,
         * and emitted programs.
         */
        session?: CompileSession;
        source?: Omit<SourceUnit, 'text'>;
        /**
         * The selected platform's compiler authority. Every source-compiling API takes one: the CLI
         * defaults it to the bundled platform and test helpers default it to the test platform.
         */
        platform?: ResolvedPlatformSelection;
    };

/** The three groups a `SourceOptions` bag is divided into, and the cache views that stay apart. */
export type SplitOptions = {
    graph: GraphOptions;
    check: CheckOptions;
    authority: PlatformAuthority;
    /** The host's memo of `parseSource`; absent when there is none. */
    parse?: Parse;
    /** What the check layer may use of the host's cache; absent when there is none. */
    groupMemo?: GroupMemo;
    /** What lowering may use of the host's cache; absent when there is none. */
    lowering?: LoweringMemo;
    /** What the optimizer and emitter may use of the host's cache; absent when there is none. */
    optimization?: OptimizationMemo;
};

/**
 * Divide a public option bag once, at the entry. Each group copies only its own fields. The
 * platform parameter is resolved here, once, with `platform` preferred over `platformSelection`.
 * Entries that require a selected platform pass `requiredFor` to name the operation in the
 * missing-platform error; others (platform package checking and prompt analysis) may have none.
 */
export function splitOptions(options: SourceOptions, requiredFor?: string): SplitOptions {
    const selection = options.platform ?? options.platformSelection;
    if (requiredFor !== undefined && !selection)
        throw new CompileError(
            'usage',
            'missing-platform',
            `${requiredFor} requires a selected platform; pass \`platform\``,
        );
    return {
        graph: {
            pure: options.pure,
            host: options.host,
            sourceRoot: options.sourceRoot,
            resolveImport: options.resolveImport,
            validateGraph: options.validateGraph,
            additionalSources: options.additionalSources,
            compilerLibraries: options.compilerLibraries,
            rootImports: options.rootImports,
            validateHeaders: options.validateHeaders,
            authorizeHosted: options.authorizeHosted,
            entry: options.entry,
            moduleInterfaces: options.moduleInterfaces,
        },
        check: {
            ints: options.ints,
            typeErrors: options.typeErrors,
            published: options.published,
            onTypeErrors: options.onTypeErrors,
        },
        authority: {
            selection,
            serviceBindings: options.serviceBindings,
            effectAliases: options.effectAliases,
            selected: options.platformSelected,
        },
        ...sessionMemos(options.session),
    };
}
