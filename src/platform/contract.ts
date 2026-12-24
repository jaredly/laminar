import type { SourceUnit } from '../sources.ts';
import type { CompileSession } from '../cache-types.ts';
import { parseSource, type Parse } from '../parse.ts';
import {
    isHeader,
    type Exposure,
    type Id,
    type Requirement,
    type UsesEntry,
} from '../frontend/ast.ts';
import { moduleDirectory, normalizeModulePath, typeIdentifier } from '../module-path.ts';
import {
    defaultPlatformAlias,
    defaultPlatformId,
    defaultPlatformRoot,
    fail,
    failAt,
    failRequirement,
    loadPlatformConfig,
    type LocalPlatform,
} from './manifest.ts';
import { headerItems } from './link.ts';

/** A platform contract that agrees with its config and with the application selecting it. */
export type ResolvedPlatformContract = {
    /** The alias the application root gives the platform package. */
    alias: string;
    /** The caller mounted the bundled package, possibly selected without a source header. */
    bundled: boolean;
    /** The canonical package root the application's `platform` header resolves to. */
    expectedRoot: string;
    platform: LocalPlatform;
    /** The contract's own `requires` items, in source order (parallel to `platform.requirements`). */
    requirementItems: readonly Requirement[];
    /** Complete module inventory, including private and unused hosted modules. */
    modules: readonly string[];
    entryNames: readonly string[];
};

const idSpan = (id: Id) => ({ start: id.loc, end: id.loc + Math.max(id.text.length, 1) });

function checkAliasName(contract: SourceUnit, alias: Id): void {
    if (!/^[a-z][a-zA-Z0-9_]*$/.test(alias.text))
        failAt(
            contract,
            idSpan(alias),
            'uses-alias',
            `Platform alias \`${alias.text}\` must start with a lowercase letter`,
        );
}
function checkModuleName(contract: SourceUnit, name: Id): void {
    if (!typeIdentifier.test(name.text))
        failAt(
            contract,
            idSpan(name),
            'module-name',
            `Module name \`${name.text}\` must start with an uppercase letter`,
        );
}
/** The names of `uses` entries, without loading the platforms they point at. */
function checkUses(contract: SourceUnit, entries: readonly UsesEntry[]): void {
    const aliases = new Map<string, Id>();
    for (const { alias, modules } of entries) {
        checkAliasName(contract, alias);
        const earlier = aliases.get(alias.text);
        if (earlier)
            failAt(
                contract,
                idSpan(alias),
                'duplicate-alias',
                `Duplicate platform alias \`${alias.text}\``,
                [{ span: idSpan(earlier), label: 'first used here', sourceId: contract.id }],
            );
        aliases.set(alias.text, alias);
        if (!modules.length)
            failAt(
                contract,
                idSpan(alias),
                'uses-modules',
                `\`${alias.text}\` must list at least one module to bring in`,
            );
        const listed = new Map<string, Id>();
        for (const name of modules) {
            checkModuleName(contract, name);
            const first = listed.get(name.text);
            if (first)
                failAt(
                    contract,
                    idSpan(name),
                    'uses-modules',
                    `\`${alias.text}\` lists \`${name.text}\` more than once`,
                    [{ span: idSpan(first), label: 'first listed here', sourceId: contract.id }],
                );
            listed.set(name.text, name);
        }
    }
}
function checkUsedExposure(contract: SourceUnit, { alias, name, as }: Exposure): void {
    if (alias) checkAliasName(contract, alias);
    checkModuleName(contract, name);
    if (as) checkModuleName(contract, as);
}

/**
 * Validate the application header, the contract source and the config against each other:
 * package path, header shape, identity, module and entry inventories, and requirement
 * derivations. Failures name the offending source.
 */
export function resolvePlatformContract(input: {
    root: SourceUnit;
    contract: SourceUnit;
    config: SourceUnit;
    bundledDefault?: { linkImports: ReadonlyMap<string, string> };
    modules?: readonly string[];
    exports?: readonly string[];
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
    const contractReport = parse(input.contract.text);
    if (contractReport.items.some((item) => item.kind === 'valid' && !isHeader(item.value)))
        fail(
            input.contract,
            'contract-body',
            'The contract file contains headers only; put implementations in package type modules',
        );
    const headers = headerItems(input.contract, parse);
    const declaration = headers.find((h) => h.type === 'platform-header');
    const requirements = headers.find((h) => h.type === 'requires-header');
    const exposes = headers.find((h) => h.type === 'exposes-header');
    const uses = headers.find((h) => h.type === 'uses-header');
    if (!declaration || !requirements || !exposes || headers.length !== (uses ? 4 : 3))
        fail(
            input.contract,
            'contract-header',
            'Contract requires platform, requires and exposes headers',
        );
    if (uses) {
        const keyword = { start: uses.loc, end: uses.loc + 'uses'.length };
        if (!uses.entries.length)
            failAt(
                input.contract,
                keyword,
                'uses-entry',
                'A `uses` header needs at least one entry',
            );
        checkUses(input.contract, uses.entries);
        failAt(input.contract, keyword, 'unsupported-uses', '`uses` headers are not supported yet');
    }
    for (const item of exposes.items) {
        if (!item.alias) continue;
        checkUsedExposure(input.contract, item);
        failAt(
            input.contract,
            { start: item.loc, end: idSpan(item.as ?? item.name).end },
            'unsupported-exposure',
            'Exposing a module of another platform is not supported yet',
        );
    }
    const configured = loadPlatformConfig(input.config);
    if (
        configured.id !== declaration.name ||
        configured.root !== expectedRoot ||
        (bundled && configured.id !== defaultPlatformId)
    )
        fail(
            input.config,
            'contract-identity',
            'Manifest identity/root must match the source contract',
        );
    const modules = input.modules ?? configured.modules;
    const entryNames = input.exports ?? configured.entries;
    if (!modules || !entryNames)
        fail(input.config, 'module-inventory', 'Manifest requires module and entry inventories');
    if (new Set(modules).size !== modules.length || modules.some((m) => !typeIdentifier.test(m)))
        fail(
            input.config,
            'module-inventory',
            'Module inventory must contain unique type module names',
        );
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
        ...configured,
        exposes: exposes.items.map((item) => item.name.text),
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
    if (
        new Set(platform.exposes).size !== platform.exposes.length ||
        new Set(platform.requirements.map((r) => r.name)).size !== platform.requirements.length
    )
        fail(input.contract, 'duplicate-binding', 'Duplicate contract binding');
    if (platform.exposes.some((n) => !modules.includes(n)))
        fail(
            input.contract,
            'module-inventory',
            'Every exposed module must belong to the package inventory',
        );
    if (expectedRoot === moduleDirectory(input.root.path))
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
        requirementItems: requirements.items,
        modules,
        entryNames,
    };
}
