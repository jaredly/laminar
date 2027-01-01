// Checking a platform package without an application: validate its contract and manifest, then
// check one package module in the package namespace with package ownership as its authority.
import {
    analyzeEditorProgram,
    analyzeProgram,
    type CheckedProgram,
    type EditorProgram,
} from '../module-check.ts';
import type { BoundaryProfile } from '../boundary/types.ts';
import type { CheckOptions, GraphOptions, SplitOptions } from '../check-options.ts';
import type { CompileSession } from '../cache-types.ts';
import type { ModuleHost } from '../module-graph.ts';
import { ModuleHostError } from '../module-path.ts';
import { sessionMemos } from '../item-cache.ts';
import type { SourceUnit } from '../sources.ts';
import { resolvePlatformPackage, type ResolvedPlatformPackage } from './contract.ts';
import {
    defaultPlatformAlias,
    fail,
    failAt,
    selectPlatformAdapter,
    type LocalPlatform,
    type PlatformAdapter,
} from './manifest.ts';
import { platformModuleOptions, type PlatformModuleOptions } from './module-options.ts';
import {
    idSpan,
    type LoadedModule,
    type LoadPackage,
    type ModuleRef,
    type PlatformPackages,
} from './packages.ts';
import { selectReusedOperations } from './bindings.ts';
import { resolveRuntimeServices, type CompilerServiceBindings } from './check.ts';

/** What validating a platform package needs: explicit sources and injected package loading. */
export type PlatformPackageValidationInput = {
    contract: SourceUnit;
    config: SourceUnit;
    /** The selected package's inventory, when it is not the manifest's. */
    modules?: readonly string[];
    /** Reads the packages that the contract's `uses` names. */
    loadPackage?: LoadPackage;
    /** Enables validation of adapter runtime services and reused operations. */
    host?: ModuleHost;
    session?: CompileSession;
};

/** Checking a module of a platform package needs a module host for its imports. */
export type PlatformPackageCheckInput = PlatformPackageValidationInput &
    Required<Pick<PlatformPackageValidationInput, 'host'>> & {
        /** Selects an adapter for runtime service bindings; defaults to one that declares them. */
        profile?: BoundaryProfile;
        sourceRoot?: string;
        pure?: boolean;
        ints?: CheckOptions['ints'];
        typeErrors?: CheckOptions['typeErrors'];
        onTypeErrors?: CheckOptions['onTypeErrors'];
    };

/** The package-relative module to check (for example `Draw` or `sub/Foo`), without `.lm`. */
export type PlatformPackageModuleInput = PlatformPackageCheckInput & { module: string };

export type PlatformPackageAnalysis = {
    checked: CheckedProgram;
    split: SplitOptions;
    resolved: ResolvedPlatformPackage;
    platform: LocalPlatform;
    packages: PlatformPackages;
    /** The target module, loaded under its canonical package source id. */
    module: LoadedModule;
};

const refKey = ({ owner, name }: ModuleRef): string => `${owner.id}\0${name}`;

function packageParts(
    input: {
        host: ModuleHost;
        session?: CompileSession;
    },
    resolved: ResolvedPlatformPackage,
): PlatformModuleOptions {
    return platformModuleOptions(
        resolved.platform,
        defaultPlatformAlias,
        resolved.packages.selected.root,
        input.host,
        { packages: resolved.packages, applicationImports: 'package' },
    );
}

/** Load the selected package's complete inventory and every module its `uses` lists. */
function declaredModules(
    parts: PlatformModuleOptions,
    resolved: ResolvedPlatformPackage,
    contract: SourceUnit,
    config: SourceUnit,
): LoadedModule[] {
    const { selected } = resolved.packages;
    const loadOr = <T>(load: () => T, failed: (error: ModuleHostError) => never): T => {
        try {
            return load();
        } catch (error) {
            if (error instanceof ModuleHostError) failed(error);
            throw error;
        }
    };
    const own = resolved.modules.map((name): LoadedModule => ({
        owner: selected,
        name,
        source: loadOr(
            () => parts.loadModule({ owner: selected, name }, contract),
            (error) => fail(config, error.code, error.message),
        ),
    }));
    const listed = new Map<string, LoadedModule>();
    for (const used of selected.uses.values())
        for (const { written, ...ref } of used.listed.values())
            listed.set(refKey(ref), {
                ...ref,
                source: loadOr(
                    () => parts.loadModule(ref, contract, used),
                    (error) => failAt(contract, idSpan(written), error.code, error.message),
                ),
            });
    return [...own, ...listed.values()];
}

/**
 * Validate a platform package contract and manifest without an application: identity, module
 * inventory, `uses`, `exposes`, entries, duplicate bindings and adapter metadata. When a module
 * host is supplied, adapter runtime services and reused operations are validated against the
 * package's declared modules too.
 */
export function validatePlatformPackage(
    input: PlatformPackageValidationInput,
): ResolvedPlatformPackage {
    const resolved = resolvePlatformPackage(input);
    const { platform, packages } = resolved;
    for (const adapter of platform.adapters)
        selectPlatformAdapter(platform, input.config, adapter.profile);
    if (input.host) {
        const parts = packageParts({ ...input, host: input.host }, resolved);
        const needsDeclared = platform.adapters.some(
            (adapter) =>
                adapter.runtimeServices !== undefined || (adapter.reuseOperations?.length ?? 0) > 0,
        );
        const declared = needsDeclared
            ? declaredModules(parts, resolved, input.contract, input.config)
            : [];
        for (const adapter of platform.adapters) {
            if (adapter.runtimeServices)
                resolveRuntimeServices(
                    input.config,
                    platform,
                    adapter.runtimeServices,
                    declared,
                    input.session?.parse,
                );
            if (adapter.reuseOperations?.length)
                selectReusedOperations({
                    config: input.config,
                    contract: input.contract,
                    adapter,
                    selected: packages.selected,
                    declared,
                    loadModule: parts.loadModule,
                    parse: input.session?.parse,
                });
        }
    }
    return resolved;
}

/** The adapter whose runtime services supply package-module bindings when none is named. */
function packageAdapter(
    platform: LocalPlatform,
    config: SourceUnit,
    profile: BoundaryProfile | undefined,
): PlatformAdapter | undefined {
    if (profile !== undefined) return selectPlatformAdapter(platform, config, profile);
    return (
        platform.adapters.find((adapter) => adapter.runtimeServices !== undefined) ??
        platform.adapters[0]
    );
}

function packageSplit(
    input: PlatformPackageModuleInput,
    parts: PlatformModuleOptions,
    resolved: ResolvedPlatformPackage,
    serviceBindings: CompilerServiceBindings | undefined,
): SplitOptions {
    const graph: GraphOptions = {
        ...parts.graph,
        pure: input.pure,
        compilerLibraries: resolved.compilerLibraries,
        sourceRoot: input.sourceRoot ?? resolved.packages.selected.root,
    };
    return {
        graph,
        check: {
            ints: input.ints,
            typeErrors: input.typeErrors ?? 'strict',
            onTypeErrors: input.onTypeErrors,
        },
        authority: {
            ...parts.authority,
            ...(serviceBindings?.size ? { serviceBindings } : {}),
        },
        ...sessionMemos(input.session),
    };
}

function moduleNameOf(module: string): string {
    return module.replace(/^\.\//, '').replace(/\.lm$/, '');
}

/**
 * Record the listed modules of used packages as belonging to their `uses` entry, without
 * analyzing them. Importing one of them must not look like an unlisted module.
 */
function primeListedModules(
    parts: PlatformModuleOptions,
    resolved: ResolvedPlatformPackage,
    contract: SourceUnit,
): void {
    for (const used of resolved.packages.selected.uses.values())
        for (const { written, ...ref } of used.listed.values()) {
            try {
                parts.loadModule(ref, contract, used);
            } catch (error) {
                if (error instanceof ModuleHostError)
                    failAt(contract, idSpan(written), error.code, error.message);
                throw error;
            }
        }
}

function serviceBindingsFor(
    input: PlatformPackageModuleInput,
    parts: PlatformModuleOptions,
    resolved: ResolvedPlatformPackage,
    adapter: PlatformAdapter | undefined,
): CompilerServiceBindings | undefined {
    if (!adapter?.runtimeServices) return undefined;
    const declared = declaredModules(parts, resolved, input.contract, input.config);
    return resolveRuntimeServices(
        input.config,
        resolved.platform,
        adapter.runtimeServices,
        declared,
        input.session?.parse,
    ).compilerBindings;
}

/**
 * Rebind runtime slots to the schemes their checked declarations publish. A package module
 * analysis only includes the target module's transitive imports, so declarations of slots the
 * module does not reach are simply absent rather than an error.
 */
function settleServiceBindings(
    checked: CheckedProgram | EditorProgram,
    split: SplitOptions,
    bindings: CompilerServiceBindings,
): SplitOptions {
    const values = [...checked.analyses.values()].flatMap((analysis) =>
        [...analysis.interface.values]
            .filter(([name]) => name.startsWith('@'))
            .map(([, value]) => value),
    );
    const settled = new Map(
        [...bindings].flatMap(([name, binding]) => {
            const value = values.find((candidate) => candidate.definition === binding.definition);
            if (!value) return [];
            return [
                [
                    name,
                    {
                        definition: binding.definition,
                        scheme: value.scheme,
                        service: (binding as { service?: string }).service,
                        validated: true as const,
                    },
                ] as const,
            ];
        }),
    );
    const { serviceBindings: _previous, ...authority } = split.authority;
    return {
        ...split,
        authority: settled.size ? { ...authority, serviceBindings: settled } : authority,
    };
}

/** Check one module of a platform package, applying only package selection authority. */
export function analyzePlatformPackage(input: PlatformPackageModuleInput): PlatformPackageAnalysis {
    const resolved = validatePlatformPackage(input);
    const parts = packageParts(input, resolved);
    const adapter = packageAdapter(resolved.platform, input.config, input.profile);
    const bindings = serviceBindingsFor(input, parts, resolved, adapter);
    primeListedModules(parts, resolved, input.contract);
    const name = moduleNameOf(input.module);
    const target = parts.loadModule({ owner: resolved.packages.selected, name }, input.contract);
    let split = packageSplit(input, parts, resolved, bindings);
    let checked = analyzeProgram(target, split);
    if (bindings?.size) {
        split = settleServiceBindings(checked, split, bindings);
        checked = analyzeProgram(target, split);
    }
    return {
        checked,
        split,
        resolved,
        platform: resolved.platform,
        packages: resolved.packages,
        module: { owner: resolved.packages.selected, name, source: target },
    };
}

/** Check one platform package module for editor queries, without lowering. */
export function analyzePlatformPackageForEditor(input: PlatformPackageModuleInput): EditorProgram {
    const resolved = validatePlatformPackage(input);
    const parts = packageParts(input, resolved);
    const adapter = packageAdapter(resolved.platform, input.config, input.profile);
    const bindings = serviceBindingsFor(input, parts, resolved, adapter);
    primeListedModules(parts, resolved, input.contract);
    const name = moduleNameOf(input.module);
    const target = parts.loadModule({ owner: resolved.packages.selected, name }, input.contract);
    return analyzeEditorProgram(target, packageSplit(input, parts, resolved, bindings));
}
