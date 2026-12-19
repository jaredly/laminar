import type { CheckedProgram } from '../modules.ts';
import type { SourceUnit } from '../sources.ts';
import type { TargetConfig } from '../backend/target.ts';
import type { CheckOptions } from '../check-options.ts';
import { isBrowserProfile } from '../boundary/types.ts';
import type { AssemblyInput, BindingFileInput, BoundarySpec } from '../boundary/types.ts';
import { fail, type LocalPlatform, type PlatformAdapter } from './manifest.ts';
import type { HostedOperation } from './bindings.ts';

/**
 * The entry policy is the adapter's declaration, checked against what the product is: an
 * executable's own startup makes one entry, so only an embedded product may repeat. The Go
 * lifecycle does not implement the policy yet.
 */
function checkEntryPolicy(config: SourceUnit, adapter: PlatformAdapter): void {
    if (adapter.entryPolicy !== 'repeatable') return;
    const embedded =
        adapter.product === 'embedded' ||
        (adapter.product === undefined && isBrowserProfile(adapter.profile));
    if (!embedded)
        fail(
            config,
            'entry-policy',
            `Adapter ${adapter.id} declares entryPolicy "repeatable" but is an executable product; only an "embedded" product is entered more than once`,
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
