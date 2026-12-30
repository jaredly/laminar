import type { SourceUnit } from '../sources.ts';
import type { CompileSession } from '../cache-types.ts';
import type { BoundaryProfile } from '../boundary/types.ts';
import { parseSource, type Parse } from '../parse.ts';
import type { Requirement } from '../frontend/ast.ts';
import { moduleDirectory, normalizeModulePath } from '../module-path.ts';
import {
    defaultPlatformAlias,
    defaultPlatformId,
    defaultPlatformRoot,
    fail,
    failRequirement,
    type BundledDefault,
    type LocalPlatform,
} from './manifest.ts';
import { headerItems } from './link.ts';
import { resolvePackages, type LoadPackage, type PlatformPackages } from './packages.ts';

/** A platform contract that agrees with its config and with the application selecting it. */
export type ResolvedPlatformContract = {
    /** The alias the application root gives the platform package. */
    alias: string;
    /** The caller mounted the bundled package, possibly selected without a source header. */
    bundled: boolean;
    /** The canonical package root the application's `platform` header resolves to. */
    expectedRoot: string;
    platform: LocalPlatform;
    /** The selected package and every package it uses. */
    packages: PlatformPackages;
    /** The contract's own `requires` items, in source order (parallel to `platform.requirements`). */
    requirementItems: readonly Requirement[];
    /** The selected package's complete module inventory, including private and unused hosted modules. */
    modules: readonly string[];
    entryNames: readonly string[];
};

/**
 * Validate the application header, the contract source and the config against each other:
 * package path, identity, the packages it uses, module and entry inventories, and requirement
 * derivations. Failures name the offending source.
 */
export function resolvePlatformContract(input: {
    root: SourceUnit;
    contract: SourceUnit;
    config: SourceUnit;
    bundledDefault?: BundledDefault;
    modules?: readonly string[];
    exports?: readonly string[];
    /** The profile whose adapter, if any, selects the platform's entries. */
    profile?: BoundaryProfile;
    /** Reads the packages that `uses` names; see `LoadPackage`. */
    loadPackage?: LoadPackage;
    session?: CompileSession;
}): ResolvedPlatformContract {
    const parse: Parse = input.session?.parse ?? parseSource;
    const appHeaders = headerItems(input.root, parse);
    const app = appHeaders.find((h) => h.type === 'app-header');
    const bundled =
        input.bundledDefault !== undefined &&
        (app?.path === defaultPlatformId || !appHeaders.length);
    if (
        (!bundled && !app) ||
        (app && (appHeaders.length !== 1 || !/^[a-z][a-zA-Z0-9_]*$/.test(app.alias.text)))
    )
        fail(input.root, 'application-header', 'Application requires exactly one platform alias');
    const alias = app?.alias.text ?? defaultPlatformAlias;
    if (!bundled && !app!.path.startsWith('./') && !app!.path.startsWith('../'))
        fail(
            input.root,
            'package-path',
            'Only local platform paths and laminar:default are supported',
        );
    const expectedRoot = bundled
        ? defaultPlatformRoot
        : normalizeModulePath(`${moduleDirectory(input.root.path)}/${app!.path}`);
    if (expectedRoot !== moduleDirectory(input.contract.path))
        fail(
            input.root,
            'package-path',
            'Resolved contract does not match the selected local platform',
        );
    const { packages, headers } = resolvePackages({ ...input, parse });
    const { selected } = packages;
    const { requirements } = headers;
    const { modules } = selected;
    if (bundled && selected.id !== defaultPlatformId)
        fail(
            input.config,
            'contract-identity',
            'Manifest identity/root must match the source contract',
        );
    const profileEntries =
        input.profile === undefined
            ? undefined
            : selected.manifest.adapters.find((adapter) => adapter.profile === input.profile)
                  ?.entries;
    const entryNames = input.exports ?? profileEntries ?? selected.manifest.entries;
    if (!entryNames) fail(input.config, 'module-inventory', 'Manifest requires an entry inventory');
    for (const requirement of requirements.items) {
        if (requirement.kind !== 'type') continue;
        const seen = new Set<string>();
        for (const derivation of requirement.derives) {
            if (derivation.text !== 'schema')
                failRequirement(
                    input.contract,
                    requirement,
                    'unsupported-derivation',
                    `Unknown derivation \`${derivation.text}\`; the supported derivation is \`schema\``,
                );
            if (seen.has(derivation.text))
                failRequirement(
                    input.contract,
                    requirement,
                    'unsupported-derivation',
                    `Duplicate derivation \`${derivation.text}\``,
                );
            seen.add(derivation.text);
        }
    }
    const platform: LocalPlatform = {
        ...selected.manifest,
        exposes: [...selected.exposed.keys()],
        requirements: requirements.items.map((r) =>
            r.kind === 'type'
                ? { kind: 'type', name: r.name.text, derives: r.derives.map((d) => d.text) }
                : {
                      kind: 'value',
                      name: r.name.text,
                      signature: input.contract.text.slice(
                          (r.ann as { loc?: number }).loc ?? 0,
                          (r.ann as { end?: number }).end,
                      ),
                  },
        ),
    };
    if (new Set(platform.requirements.map((r) => r.name)).size !== platform.requirements.length)
        fail(input.contract, 'duplicate-binding', 'Duplicate contract binding');
    if (packages.all.some((p) => p.root === moduleDirectory(input.root.path)))
        fail(
            input.root,
            'package-path',
            'Application and platform must have separate package roots',
        );
    return {
        alias,
        bundled,
        expectedRoot,
        platform,
        packages,
        requirementItems: requirements.items,
        modules,
        entryNames,
    };
}
