// Source-level package coordinator. Contract semantics live in platform.lm; JSON only selects
// the local source inventory and adapters. Foreign bindings remain the boundary API's concern.
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { verifyIR } from '../verification.ts';
import { dischargeEntries } from '../typed-ir/cancellation.ts';
import { lowerCheckedProgram } from '../modules.ts';
import { analyzeEditorProgram } from '../module-check.ts';
import { freezePlatformSelection, type RuntimeAuthority } from '../runtime-services.ts';
import type { CheckOptions, GraphOptions, SplitOptions } from '../check-options.ts';
import { CompileError } from '../core/errors.ts';
import { withSourceOrigins, type SourceOriginMap } from '../source-origin.ts';
import type { SourceUnit } from '../sources.ts';
import type { BoundaryProfile, BindingFileInput, AssemblyInput } from '../boundary/types.ts';
import type { TargetConfig } from '../backend/target.ts';
import { validateBoundary } from '../boundary/validate.ts';
import { sessionMemos } from '../item-cache.ts';
import type { CompileSession } from '../cache-types.ts';
import { fail, selectPlatformAdapter, type BundledDefault } from './manifest.ts';
import { resolvePlatformContract } from './contract.ts';
import { platformGraph } from './inventory.ts';
import type { LoadPackage } from './packages.ts';
import { checkWithSlots, resolveRuntimeServices } from './check.ts';
import { platformRequirementChecker } from './requirements.ts';
import { resolveSchemaRequirements } from './schemas.ts';
import { structureKey } from '../keys.ts';
import {
    authorizedResources,
    deriveBindings,
    hostedOperations,
    runtimeAuthorityFor,
    selectReusedOperations,
} from './bindings.ts';
import { boundarySpec } from './boundary-spec.ts';

export type PlatformProjectInput = Pick<GraphOptions, 'sourceRoot' | 'pure'> &
    Required<Pick<GraphOptions, 'host'>> &
    Pick<CheckOptions, 'ints' | 'typeErrors' | 'onTypeErrors'> & {
        root: SourceUnit;
        /** The caller mounted the bundled package, possibly selected without a source header. */
        bundledDefault?: BundledDefault;
        /** Host-resolved platform.lm, whose directory is the canonical package root. */
        contract: SourceUnit;
        config: SourceUnit;
        /** Complete module inventory, including private and unused hosted modules. */
        modules?: readonly string[];
        /** Selects the platform's adapter. */
        profile: BoundaryProfile;
        /** Source-level entry wrapper names; resolved only in the application root. */
        exports?: readonly string[];
        target: TargetConfig;
        bindings?: BindingFileInput;
        assembly?: AssemblyInput;
        /** Reads the packages that a contract's `uses` names; see `LoadPackage`. */
        loadPackage?: LoadPackage;
        /** Trusted `linkImports` names the linker injects into the application root. */
        linkedModules?: readonly string[];
        /** End of the application text (including injected imports), before appended link source. */
        linkStart?: number;
        /** Where compiler-appended driver code starts, when that is not `linkStart`. */
        generatedStart?: number;
        /** Origins of linked entry text and compiler-injected imports in `root`. */
        sourceOrigins?: SourceOriginMap;
        /** The host's cache for this project; see `CompileSession`. */
        session?: CompileSession;
    };

export type PlatformCheckInput = Omit<PlatformProjectInput, 'target' | 'bindings' | 'assembly'>;

/** Resolve the platform and check its application and modules before lowering or assembly. */
function resolvePlatformCheck(input: PlatformCheckInput) {
    const resolved = resolvePlatformContract(input);
    const { platform } = resolved;
    const { parts, graph, declared, contractAliases } = platformGraph(input, resolved);
    const adapter = selectPlatformAdapter(platform, input.config, input.profile);
    const reuseSelections = selectReusedOperations({
        config: input.config,
        contract: input.contract,
        adapter,
        selected: resolved.packages.selected,
        declared,
        loadModule: parts.loadModule,
        parse: input.session?.parse,
    });
    const { resolvedServices, slots, compilerBindings } = resolveRuntimeServices(
        input.config,
        platform,
        adapter.runtimeServices,
        declared,
        input.session?.parse,
    );
    for (const { alias, ownerId, operations } of reuseSelections)
        for (const { id, name } of operations)
            if (resolvedServices.has(id))
                fail(
                    input.config,
                    'reuse-operations',
                    `Hosted operation \`${ownerId}/${name}\` is both reused through \`${alias}\` and bound to a runtime service`,
                );
    const initial: SplitOptions = {
        graph: { ...graph, pure: input.pure },
        check: {
            ints: input.ints,
            typeErrors: input.typeErrors ?? 'strict',
            onTypeErrors: input.onTypeErrors,
        },
        authority: { ...parts.authority, serviceBindings: compilerBindings },
        ...sessionMemos(input.session),
    };
    return {
        resolved,
        declared,
        adapter,
        resolvedServices,
        slots,
        split: initial,
        contractAliases,
        compilerBindings,
        reuseSelections,
    };
}

/**
 * Everything the check of a project is determined by, given a host whose files do not change.
 * `host` and `loadPackage` are that host. The type-error mode is left out, since only a result
 * that is the same in both modes is kept, and `sourceOrigins` only places diagnostics.
 */
function projectKey(input: PlatformCheckInput): string {
    const keyed: Record<
        Exclude<
            keyof PlatformCheckInput,
            'host' | 'loadPackage' | 'session' | 'typeErrors' | 'onTypeErrors' | 'sourceOrigins'
        >,
        unknown
    > = {
        root: input.root,
        contract: input.contract,
        config: input.config,
        profile: input.profile,
        modules: input.modules,
        exports: input.exports,
        bundledDefault: input.bundledDefault && {
            entryName: input.bundledDefault.entryName,
            linkImports: [...input.bundledDefault.linkImports],
        },
        linkedModules: input.linkedModules,
        linkStart: input.linkStart,
        generatedStart: input.generatedStart,
        sourceRoot: input.sourceRoot,
        ints: input.ints,
        pure: input.pure === true,
    };
    return structureKey(keyed);
}

/**
 * Check a platform project. A session with `projects` hands a second consumer of the same project
 * (the playground's editor, inspection and Run) the program the first one checked.
 */
export function analyzePlatformProject(input: PlatformCheckInput) {
    const memo = input.session?.projects;
    if (!memo) return checkPlatformProject(input);
    const result = memo.reuse(
        projectKey(input),
        () => checkPlatformProject(input),
        (checked) => checked.strictlyValid(),
    );
    return {
        ...result,
        // What the caller asked for, not what the first consumer did.
        split: {
            ...result.split,
            check: {
                ints: input.ints,
                typeErrors: input.typeErrors ?? 'strict',
                onTypeErrors: input.onTypeErrors,
            },
        },
        sourceOrigins: input.sourceOrigins,
    };
}

type ResolvedPlatformCheck = ReturnType<typeof resolvePlatformCheck>;

function checkPlatformProject(input: PlatformCheckInput, resolved = resolvePlatformCheck(input)) {
    const { split: initial, contractAliases, compilerBindings, ...context } = resolved;
    const { platform } = context.resolved;
    let result;
    try {
        result = checkWithSlots({
            root: input.root,
            contract: input.contract,
            config: input.config,
            platform,
            split: initial,
            generatedStart: input.generatedStart ?? input.linkStart,
            contractAliases,
            compilerBindings,
        });
    } catch (error) {
        if (error instanceof CompileError && input.sourceOrigins)
            throw withSourceOrigins(error, input.sourceOrigins);
        throw error;
    }
    const { checked } = result;
    /** Whether a strict check would give this same result; deferring accepts more. */
    const strictlyValid = () =>
        checked.diagnostics.length === 0 &&
        ![...checked.analyses.values()].some((analysis) => analysis.lenient) &&
        (input.typeErrors !== 'defer' ||
            platformRequirementChecker({ root: input.root, contractAliases }).check(
                checked,
                platform,
            ).length === 0);
    return { ...result, sourceOrigins: input.sourceOrigins, ...context, strictlyValid };
}

export function analyzePlatformProjectForEditor(input: PlatformCheckInput) {
    const { split } = resolvePlatformCheck(input);
    const program = analyzeEditorProgram(input.root, split);
    return input.sourceOrigins ? { ...program, sourceOrigins: input.sourceOrigins } : program;
}

/** Check a platform project, lower it and bind it to the adapter of its profile. */
export function preparePlatformProject(input: PlatformProjectInput) {
    const project = analyzePlatformProject(input);
    return bindPlatformProject(input, project, project.split, () =>
        lowerCheckedProgram(project.checked),
    );
}

export type PlatformProject = ReturnType<typeof preparePlatformProject>;

/** What `run` gives, or what it throws. */
export type Outcome<T> = { value: T } | { error: unknown };
export function attempt<T>(run: () => T): Outcome<T> {
    try {
        return { value: run() };
    } catch (error) {
        return { error };
    }
}
export function outcomeValue<T>(outcome: Outcome<T>): T {
    if ('error' in outcome) throw outcome.error;
    return outcome.value;
}

/**
 * What an adapter decides about the check of its application, where `inputs` are otherwise the
 * same project: the entries linked into the root, and the runtime services that are bound.
 */
function adapterCheckKey(input: PlatformCheckInput, check: ResolvedPlatformCheck): string {
    return structureKey({
        root: input.root,
        linkStart: input.linkStart,
        generatedStart: input.generatedStart,
        services: [...check.compilerBindings].map(([name, { definition, service }]) => ({
            name,
            definition,
            service,
            effects: check.resolvedServices.get(definition)?.effects,
        })),
    });
}

/**
 * `preparePlatformProject` for several adapters of one application, whose `inputs` differ only in
 * what follows from the adapter: `root` with its link, `profile`, `target`, `bindings` and
 * `assembly`. The program is checked and lowered once for all the adapters that give the check the
 * same input. The outcomes are in the order of `inputs`; an error in the program is each one's.
 */
export function preparePlatformAdapters(
    inputs: readonly PlatformProjectInput[],
): Outcome<PlatformProject>[] {
    const resolved = inputs.map((input) => ({
        input,
        check: attempt(() => resolvePlatformCheck(input)),
    }));
    const programs = new Map<string, ReturnType<typeof checkAdapterProgram>>();
    return resolved.map(({ input, check }) =>
        attempt(() => {
            const adapter = outcomeValue(check);
            const key = adapterCheckKey(input, adapter);
            let program = programs.get(key);
            if (!program) programs.set(key, (program = checkAdapterProgram(input, adapter)));
            const { checked, split } = outcomeValue(program.project);
            const { lowered } = program;
            return bindPlatformProject(input, { ...adapter, checked }, split, lowered);
        }),
    );
}

/** The check of a project, and its lowering for the adapters that get as far as needing it. */
function checkAdapterProgram(input: PlatformCheckInput, resolved: ResolvedPlatformCheck) {
    const project = attempt(() => checkPlatformProject(input, resolved));
    let program: Outcome<ReturnType<typeof lowerCheckedProgram>> | undefined;
    const lowered = () =>
        outcomeValue(
            (program ??= attempt(() => lowerCheckedProgram(outcomeValue(project).checked))),
        );
    return { project, lowered };
}

/** Validate a checked program against one adapter, and derive what its boundary is made from. */
function bindPlatformProject(
    input: PlatformProjectInput,
    project: Pick<
        ReturnType<typeof checkPlatformProject>,
        | 'checked'
        | 'resolved'
        | 'declared'
        | 'adapter'
        | 'resolvedServices'
        | 'slots'
        | 'reuseSelections'
    >,
    split: SplitOptions,
    lower: () => ReturnType<typeof lowerCheckedProgram>,
) {
    const { checked, resolved, declared, adapter, resolvedServices, slots, reuseSelections } =
        project;
    const { platform, packages, entryNames } = resolved;
    const { operations, hostedNames } = hostedOperations(checked, packages);
    const runtimeAuthority: RuntimeAuthority = runtimeAuthorityFor({
        config: input.config,
        packages,
        adapter,
        target: input.target,
        checked,
        operations,
        resolvedServices,
        slots,
    });
    const schemaArtifacts = resolveSchemaRequirements(
        checked,
        platform,
        resolved.requirementItems,
        input.contract,
    );
    // The lowered units are frozen and share no checker-owned mutable state, so they are not cloned.
    // Only the containers that preparing it rewrites (`units`, `imports`) are copied.
    const lowered = lower();
    const program = { ...lowered, units: [...lowered.units], imports: [...lowered.imports] };
    program.runtimeAuthority = runtimeAuthority;
    const foreignOperations = operations.filter((op) => !resolvedServices.has(op.id));
    const { exports, bindings, reusedOperations } = deriveBindings({
        root: input.root,
        contract: input.contract,
        config: input.config,
        checked,
        adapter,
        entryNames,
        publicEntryNames: resolved.bundled ? [input.bundledDefault!.entryName] : entryNames,
        foreignOperations,
        hostedNames,
        bindings: input.bindings,
        reuseSelections,
    });
    dischargeEntries(
        program,
        exports.map((e) => e.definition),
    );
    if (verifyIR) verifyTypedProgram(program);
    const resources = authorizedResources(checked, declared);
    const spec = boundarySpec({
        config: input.config,
        platform,
        adapter,
        target: input.target,
        checked,
        foreignOperations,
        exports,
        authorizedResources: resources,
        bindings,
        assembly: input.assembly,
        typeErrors: input.typeErrors,
    });
    return {
        checked,
        platform,
        packages,
        adapter,
        program,
        operations,
        exports,
        reusedOperations,
        /** Schemas required by `derives schema`, with canonical identities and fingerprints. */
        resolvedSchemas: schemaArtifacts,
        /** Canonical identities of resources the platform authorizes for the foreign boundary. */
        authorizedResources: resources,
        spec,
        runtimeAuthority,
        /** Origins of linked entry text and compiler-injected imports in the application root. */
        sourceOrigins: input.sourceOrigins,
        /** Split check options of this selection, for callers that check more source with it. */
        moduleOptions: split,
        selection: freezePlatformSelection({
            ownerId: platform.id,
            authority: structuredClone(runtimeAuthority),
            bindings: new Map(
                [...(split.authority.serviceBindings ?? [])]
                    .filter(([name]) => !name.startsWith('#runtime/'))
                    .map(([name, binding]) => [name, { ...binding, validated: true as const }]),
            ),
        }),
        validate: () => validateBoundary(program, spec),
    };
}
