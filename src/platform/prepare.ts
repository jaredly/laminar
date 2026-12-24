// Source-level package coordinator. Contract semantics live in platform.lm; JSON only selects
// the local source inventory and adapters. Foreign bindings remain the boundary API's concern.
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { lowerCheckedProgram } from '../modules.ts';
import {
    freezePlatformSelection,
    installRuntimeWrappers,
    type RuntimeAuthority,
} from '../runtime-services.ts';
import type { CheckOptions, GraphOptions, SplitOptions } from '../check-options.ts';
import type { SourceUnit } from '../sources.ts';
import type { BoundaryProfile, BindingFileInput, AssemblyInput } from '../boundary/types.ts';
import type { TargetConfig } from '../backend/target.ts';
import { validateBoundary } from '../boundary/validate.ts';
import { sessionMemos } from '../item-cache.ts';
import type { CompileSession } from '../cache-types.ts';
import { failAt, selectPlatformAdapter } from './manifest.ts';
import { resolvePlatformContract } from './contract.ts';
import { platformGraph } from './inventory.ts';
import type { LoadPackage } from './packages.ts';
import { checkWithSlots, resolveRuntimeServices } from './check.ts';
import { resolveSchemaRequirements } from './schemas.ts';
import {
    authorizedResources,
    deriveBindings,
    hostedOperations,
    runtimeAuthorityFor,
} from './bindings.ts';
import { boundarySpec } from './boundary-spec.ts';

export type PlatformProjectInput = Pick<GraphOptions, 'sourceRoot' | 'pure'> &
    Required<Pick<GraphOptions, 'host'>> &
    Pick<CheckOptions, 'ints' | 'typeErrors' | 'onTypeErrors'> & {
        root: SourceUnit;
        /** The caller mounted the bundled package, possibly selected without a source header. */
        bundledDefault?: { linkImports: ReadonlyMap<string, string> };
        /** Host-resolved platform.lm, whose directory is the canonical package root. */
        contract: SourceUnit;
        config: SourceUnit;
        /** Complete module inventory, including private and unused hosted modules. */
        modules?: readonly string[];
        profile?: BoundaryProfile;
        adapterId?: string;
        /** Source-level entry wrapper names; resolved only in the application root. */
        exports?: readonly string[];
        target: TargetConfig;
        bindings?: BindingFileInput;
        assembly?: AssemblyInput;
        /** Reads the packages that a contract's `uses` names; see `LoadPackage`. */
        loadPackage?: LoadPackage;
        /** Trusted `link.imports` names the linker injects into the application root. */
        linkedModules?: readonly string[];
        /** End of the application text (including injected imports), before appended link source. */
        linkStart?: number;
        /** Where compiler-appended driver code starts, when that is not `linkStart`. */
        generatedStart?: number;
        /** The host's cache for this project; see `CompileSession`. */
        session?: CompileSession;
    };

export type PlatformCheckInput = Omit<PlatformProjectInput, 'target' | 'bindings' | 'assembly'>;

/** Resolve the platform and check its application and modules before lowering or assembly. */
export function analyzePlatformProject(input: PlatformCheckInput) {
    const resolved = resolvePlatformContract(input);
    const { platform, modules } = resolved;
    const { parts, graph, extras, contractAliases } = platformGraph(input, resolved);
    const adapter = selectPlatformAdapter(platform, input.config, input.profile, input.adapterId);
    const { resolvedServices, slots, compilerBindings } = resolveRuntimeServices(
        input.config,
        adapter.runtimeServices,
        modules,
        extras,
        input.session?.parse,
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
    const { checked, split } = checkWithSlots({
        root: input.root,
        contract: input.contract,
        config: input.config,
        platform,
        split: initial,
        generatedStart: input.generatedStart ?? input.linkStart,
        contractAliases,
        compilerBindings,
    });
    return { checked, split, resolved, extras, adapter, resolvedServices, slots };
}

export function preparePlatformProject(input: PlatformProjectInput) {
    const { checked, split, resolved, extras, adapter, resolvedServices, slots } =
        analyzePlatformProject(input);
    const { platform, entryNames } = resolved;
    // Operation names, owners and fingerprints below know one package only.
    const [used] = resolved.packages.selected.uses.values();
    if (used)
        failAt(
            input.contract,
            { start: used.entry.loc, end: used.entry.loc + used.entry.alias.text.length },
            'unsupported-composite',
            'A platform that uses other platforms can only be checked; building, running and testing its applications is not supported yet',
        );
    const { operations, hostedNames } = hostedOperations(checked, platform);
    const runtimeAuthority: RuntimeAuthority = runtimeAuthorityFor({
        config: input.config,
        platform,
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
    // Only the containers `installRuntimeWrappers` rewrites (`units`, `imports`) are copied.
    const lowered = lowerCheckedProgram(checked);
    const program = { ...lowered, units: [...lowered.units], imports: [...lowered.imports] };
    program.runtimeAuthority = runtimeAuthority;
    installRuntimeWrappers(program);
    // Assembly relies on a valid program, so this is not only an assertion for tests.
    verifyTypedProgram(program, { verified: input.session?.verified });
    const foreignOperations = operations.filter((op) => !resolvedServices.has(op.id));
    const { exports, bindings } = deriveBindings({
        root: input.root,
        config: input.config,
        checked,
        adapter,
        entryNames,
        foreignOperations,
        hostedNames,
        bindings: input.bindings,
    });
    const resources = authorizedResources(checked, extras);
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
        adapter,
        program,
        operations,
        exports,
        /** Schemas required by `derives schema`, with canonical identities and fingerprints. */
        resolvedSchemas: schemaArtifacts,
        /** Canonical identities of resources the package authorizes for the foreign boundary. */
        authorizedResources: resources,
        spec,
        runtimeAuthority,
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
