import type { CheckedProgram } from '../modules.ts';
import type { SourceUnit } from '../sources.ts';
import type { TargetConfig } from '../backend/target.ts';
import type { CheckOptions } from '../check-options.ts';
import { isBrowserProfile } from '../boundary/types.ts';
import type { AssemblyInput, BindingFileInput, BoundarySpec } from '../boundary/types.ts';
import { fail, type LocalPlatform, type PlatformAdapter } from './manifest.ts';
import type { HostedOperation } from './bindings.ts';

function checkEntryPolicy(config: SourceUnit, adapter: PlatformAdapter): void {
    if (adapter.entryPolicy !== 'repeatable') return;
    // A C executable links the adapter's own main, which can drive multiple entries just
    // like an embedding host. Other executable profiles retain their single-entry policy.
    if (adapter.profile === 'c-native') return;
    const embedded =
        adapter.product === 'embedded' ||
        (adapter.product === undefined && isBrowserProfile(adapter.profile));
    if (!embedded)
        fail(
            config,
            'entry-policy',
            `Adapter ${adapter.id} declares entryPolicy "repeatable", which the ${adapter.profile} profile does not support for an executable product`,
        );
    if (adapter.profile === 'go-native')
        fail(
            config,
            'entry-policy',
            `Adapter ${adapter.id} declares entryPolicy "repeatable", which the go-native profile does not implement`,
        );
}

/** The boundary specification of a prepared selection: what the foreign boundary must honor. */
export function boundarySpec(input: {
    config: SourceUnit;
    platform: LocalPlatform;
    adapter: PlatformAdapter;
    target: TargetConfig;
    checked: CheckedProgram;
    foreignOperations: readonly HostedOperation[];
    exports: BoundarySpec['exports'];
    authorizedResources: readonly string[];
    bindings: BindingFileInput | undefined;
    assembly: AssemblyInput | undefined;
    mode: CheckOptions['mode'];
    typeErrors: CheckOptions['typeErrors'];
}): BoundarySpec {
    const { adapter, platform } = input;
    checkEntryPolicy(input.config, adapter);
    return {
        profile: adapter.profile,
        target: input.target,
        ...(adapter.entryPolicy ? { entryPolicy: adapter.entryPolicy } : {}),
        ...(adapter.scheduler ? { scheduler: true } : {}),
        abiVersion: adapter.abiVersion,
        ownerId: platform.id,
        adapterId: adapter.id,
        operations: input.foreignOperations,
        exports: input.exports,
        authorizedResources: [...input.authorizedResources],
        sources: input.checked.graph.sources,
        languagePolicy: { mode: input.mode ?? 'pure', typeErrors: input.typeErrors ?? 'strict' },
        ...(input.bindings ? { bindings: input.bindings } : {}),
        ...(input.assembly ? { assembly: input.assembly } : {}),
    };
}
