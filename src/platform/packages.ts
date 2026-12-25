// The platform packages of one build: the selected package and, through each contract's `uses`
// header, every package it is built from. Files come from the caller, so this stays free of
// filesystem access. Modules are named here but not loaded; `module-options.ts` does that.
import type { SourceUnit } from '../sources.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { parseSource, type Parse } from '../parse.ts';
import {
    isHeader,
    type Exposure,
    type HeaderItem,
    type Id,
    type UsesEntry,
} from '../frontend/ast.ts';
import { moduleDirectory, normalizeModulePath, typeIdentifier } from '../module-path.ts';
import { fail, failAt, loadPlatformConfig, type LocalPlatform } from './manifest.ts';
import { headerItems } from './link.ts';

/** The two files that make a directory a platform package, under their canonical paths. */
export type PackageSource = { contract: SourceUnit; config: SourceUnit };
/** Reads the package at a directory; `undefined` if there is none. */
export type LoadPackage = (root: string) => PackageSource | undefined;

/** A module, by the package that declares it. */
export type ModuleRef = { owner: PlatformPackage; name: string };
export type LoadedModule = ModuleRef & { source: SourceUnit };
/** One `uses` entry, resolved. */
export type UsedPackage = {
    entry: UsesEntry;
    platform: PlatformPackage;
    /** The listed modules, by the names the entry lists them under. */
    listed: ReadonlyMap<string, ModuleRef & { written: Id }>;
};
export type PlatformPackage = {
    id: string;
    /** The canonical directory of the package. */
    root: string;
    /** The package's `platform.json`. Only the selected package's adapters and entries are used. */
    manifest: LocalPlatform;
    /** `platform.lm`; absent only for a package made from a manifest alone. */
    contract?: SourceUnit;
    config?: SourceUnit;
    /** Every module the package declares, private ones included. */
    modules: readonly string[];
    /** What each alias means in this package's own files. */
    uses: ReadonlyMap<string, UsedPackage>;
    /** What importers of this package may name. */
    exposed: ReadonlyMap<string, ModuleRef>;
};
export type PlatformPackages = {
    selected: PlatformPackage;
    /** Every package, each after the packages it uses, so the selected one is last. */
    all: readonly PlatformPackage[];
};

type Header<T extends HeaderItem['type']> = Extract<HeaderItem, { type: T }>;
export type ContractHeaders = {
    declaration: Header<'platform-header'>;
    requirements: Header<'requires-header'>;
    exposes: Header<'exposes-header'>;
    uses?: Header<'uses-header'>;
};

export const idSpan = (id: Id) => ({ start: id.loc, end: id.loc + Math.max(id.text.length, 1) });

/**
 * How the files of package `from` name what package `owner` declares: `Db.exec` for its own, and
 * `local:sqlite/Db.exec` for another's. Ids are unique in a build and never change with an alias,
 * so this is the spelling of an adapter's `runtimeServices` table and of messages. A host's names for
 * a dependency's operations follow the alias instead; see `hostedOperations`.
 */
export const qualifiedName = (owner: string, name: string, from: string): string =>
    owner === from ? name : `${owner}/${name}`;
export const moduleLabel = (ref: ModuleRef, from: PlatformPackage): string =>
    `\`${qualifiedName(ref.owner.id, ref.name, from.id)}\``;

/** A package that uses no other, from its manifest alone. */
export function standalonePackage(manifest: LocalPlatform): PlatformPackages {
    const exposed = new Map<string, ModuleRef>();
    const selected: PlatformPackage = {
        id: manifest.id,
        root: normalizeModulePath(manifest.root),
        manifest,
        modules: manifest.modules ?? manifest.exposes,
        uses: new Map(),
        exposed,
    };
    for (const name of manifest.exposes) exposed.set(name, { owner: selected, name });
    return { selected, all: [selected] };
}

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

/** The headers of a `platform.lm`, whose names are well-formed but not yet resolved. */
export function contractHeaders(contract: SourceUnit, parse: Parse = parseSource): ContractHeaders {
    if (parse(contract.text).items.some((item) => item.kind === 'valid' && !isHeader(item.value)))
        fail(
            contract,
            'contract-body',
            'The contract file contains headers only; put implementations in package type modules',
        );
    const headers = headerItems(contract, parse);
    const declaration = headers.find((h) => h.type === 'platform-header');
    const requirements = headers.find((h) => h.type === 'requires-header');
    const exposes = headers.find((h) => h.type === 'exposes-header');
    const uses = headers.find((h) => h.type === 'uses-header');
    if (!declaration || !requirements || !exposes || headers.length !== (uses ? 4 : 3))
        fail(
            contract,
            'contract-header',
            'Contract requires platform, requires and exposes headers',
        );
    if (uses) {
        if (!uses.entries.length)
            failAt(
                contract,
                usesKeyword(uses),
                'uses-entry',
                'A `uses` header needs at least one entry',
            );
        checkUses(contract, uses.entries);
    }
    for (const { alias, name, as } of exposes.items) {
        if (!alias) continue;
        checkAliasName(contract, alias);
        checkModuleName(contract, name);
        if (as) checkModuleName(contract, as);
    }
    return { declaration, requirements, exposes, uses };
}
const usesKeyword = ({ loc }: { loc: number }) => ({ start: loc, end: loc + 'uses'.length });

/** The names one contract gives to importers, each the module it stands for. */
function resolveExposures(
    platform: Omit<PlatformPackage, 'exposed'> & { contract: SourceUnit },
    items: readonly Exposure[],
    exposed: Map<string, ModuleRef>,
): void {
    const { contract, uses, modules } = platform;
    const owner = platform as PlatformPackage;
    const written = new Map<string, Id>();
    for (const { alias, name, as } of items) {
        let ref: ModuleRef = { owner, name: name.text };
        const used = alias && uses.get(alias.text);
        if (alias && !used)
            failAt(
                contract,
                idSpan(alias),
                'unknown-alias',
                `No \`uses\` entry is called \`${alias.text}\``,
            );
        if (used) {
            const target = used.platform.exposed.get(name.text);
            if (!target) {
                const known = used.platform.modules.includes(name.text);
                failAt(
                    contract,
                    idSpan(name),
                    known ? 'private-module' : 'unknown-module',
                    known
                        ? `\`${name.text}\` is private to \`${used.platform.id}\` and cannot be exposed`
                        : `\`${used.platform.id}\` exposes no module \`${name.text}\``,
                );
            }
            if (!used.listed.has(name.text))
                failAt(
                    contract,
                    idSpan(name),
                    'unlisted-module',
                    `\`exposes\` names \`${alias!.text}.${name.text}\`, which \`uses\` does not list; add \`${name.text}\` to \`${alias!.text}\``,
                    [
                        {
                            span: idSpan(used.entry.alias),
                            label: 'the modules of this platform are listed here',
                            sourceId: contract.id,
                        },
                    ],
                );
            ref = target;
        } else if (!modules.includes(name.text))
            failAt(
                contract,
                idSpan(name),
                'module-inventory',
                'Every exposed module must belong to the package inventory',
            );
        const bound = as ?? name;
        const first = written.get(bound.text);
        if (first)
            failAt(
                contract,
                idSpan(bound),
                'duplicate-binding',
                `\`${bound.text}\` is exposed more than once`,
                [{ span: idSpan(first), label: 'first exposed here', sourceId: contract.id }],
            );
        // Contract signatures see both kinds of name, so one name cannot mean two modules.
        if (used && modules.includes(bound.text))
            failAt(
                contract,
                idSpan(bound),
                'duplicate-binding',
                `This platform has its own module \`${bound.text}\`; expose the other one under a different name, as in \`${alias!.text}.${name.text} as Other\``,
            );
        written.set(bound.text, bound);
        exposed.set(bound.text, ref);
    }
}

const contains = (outer: string, inner: string): boolean =>
    inner.startsWith(`${outer.replace(/\/$/, '')}/`);

/**
 * Resolve the selected package and everything it uses. An error in how one package uses another
 * is reported at the entry that says so, in the contract that says it.
 */
export function resolvePackages(input: {
    contract: SourceUnit;
    config: SourceUnit;
    /** The selected package's inventory, when it is not the manifest's. */
    modules?: readonly string[];
    loadPackage?: LoadPackage;
    parse?: Parse;
}): { packages: PlatformPackages; headers: ContractHeaders } {
    const { loadPackage, parse } = input;
    type User = { contract: SourceUnit; path: Id };
    const byRoot = new Map<string, PlatformPackage>();
    const byId = new Map<string, { root: string; user?: User }>();
    /** The packages being resolved, from the selected one to the current one. */
    const open: { id: string; root: string }[] = [];

    const use = (user: PlatformPackage & { contract: SourceUnit }, entry: UsesEntry) => {
        const { contract } = user;
        const at = idSpan(entry.path);
        const path = entry.path.text;
        if (!path.startsWith('./') && !path.startsWith('../'))
            failAt(
                contract,
                at,
                'package-path',
                'A `uses` path must start with `./` or `../`; only local platforms can be used',
            );
        const source = loadPackage!(normalizeModulePath(`${user.root}/${path}`));
        if (!source)
            failAt(
                contract,
                at,
                'package-path',
                `There is no platform at \`${path}\`: it needs a readable platform.lm and platform.json`,
            );
        const root = moduleDirectory(source.contract.path);
        const cycle = open.findIndex((p) => p.root === root);
        if (cycle >= 0)
            failAt(
                contract,
                at,
                'package-cycle',
                `Platforms cannot use each other in a cycle: ${[...open.slice(cycle), open[cycle]!].map((p) => p.id).join(' -> ')}`,
            );
        const done = byRoot.get(root);
        if (done) return done;
        for (const other of [...open, ...byRoot.values()])
            if (contains(other.root, root) || contains(root, other.root))
                failAt(
                    contract,
                    at,
                    'nested-package',
                    `The directories of \`${path}\` and \`${other.id}\` must be separate, but one is inside the other`,
                );
        return visit(source, { contract, path: entry.path });
    };

    const visit = (
        { contract, config }: PackageSource,
        user?: User,
        headers = contractHeaders(contract, parse),
    ): PlatformPackage => {
        const root = moduleDirectory(contract.path);
        const manifest = loadPlatformConfig(config);
        const { id } = manifest;
        if (id !== headers.declaration.name || manifest.root !== root) {
            if (!user)
                fail(
                    config,
                    'contract-identity',
                    'Manifest identity/root must match the source contract',
                );
            failAt(
                user.contract,
                idSpan(user.path),
                'contract-identity',
                id !== headers.declaration.name
                    ? `The platform at \`${user.path.text}\` is \`${headers.declaration.name}\` in platform.lm but \`${id}\` in platform.json`
                    : `The platform.json at \`${user.path.text}\` gives another directory as its root`,
            );
        }
        const same = byId.get(id);
        if (same)
            failAt(
                user!.contract,
                idSpan(user!.path),
                'duplicate-package',
                `\`${id}\` is at two directories, ${same.root} and ${root}; a build can have only one`,
                same.user && [
                    {
                        span: idSpan(same.user.path),
                        label: 'the first is used here',
                        sourceId: same.user.contract.id,
                    },
                ],
                same.user && [same.user.contract],
            );
        byId.set(id, { root, user });
        const modules = (user ? undefined : input.modules) ?? manifest.modules;
        if (!modules) fail(config, 'module-inventory', 'Manifest requires a module inventory');
        if (
            new Set(modules).size !== modules.length ||
            modules.some((name) => !typeIdentifier.test(name))
        )
            fail(
                config,
                'module-inventory',
                'Module inventory must contain unique type module names',
            );
        const uses = new Map<string, UsedPackage>();
        const exposed = new Map<string, ModuleRef>();
        const platform = { id, root, manifest, contract, config, modules, uses, exposed };
        if (headers.uses && !loadPackage)
            failAt(
                contract,
                usesKeyword(headers.uses),
                'package-loader-required',
                'This platform uses other platforms, which cannot be loaded here',
            );
        open.push({ id, root });
        for (const entry of headers.uses?.entries ?? []) {
            const used = use(platform, entry);
            const listed = new Map<string, ModuleRef & { written: Id }>();
            for (const written of entry.modules) {
                const name = written.text;
                // Exposed names and own names never clash, so the order does not matter.
                const ref =
                    used.exposed.get(name) ??
                    (used.modules.includes(name) ? { owner: used, name } : undefined);
                if (!ref)
                    failAt(
                        contract,
                        idSpan(written),
                        'unknown-module',
                        `\`${used.id}\` has no module \`${name}\``,
                    );
                listed.set(name, { ...ref, written });
            }
            uses.set(entry.alias.text, { entry, platform: used, listed });
        }
        open.pop();
        resolveExposures(platform, headers.exposes.items, exposed);
        byRoot.set(root, platform);
        return platform;
    };

    const headers = contractHeaders(input.contract, parse);
    const selected = visit(input, undefined, headers);
    return { packages: { selected, all: [...byRoot.values()] }, headers };
}

/** An unlisted module, reported in the contract whose `uses` should have listed it. */
export function unlistedModule(input: {
    /** The package whose `uses` is incomplete. */
    platform: PlatformPackage & { contract: SourceUnit };
    /** The entry that should list the module, or the one that led to it. */
    used: UsedPackage;
    target: ModuleRef;
    importer: { ref: ModuleRef; source: SourceUnit; loc: number };
}): Diagnostic {
    const { platform, used, target, importer } = input;
    const { alias } = used.entry;
    const listedAs =
        used.platform === target.owner
            ? target.name
            : [...used.platform.exposed].find(
                  ([, ref]) => ref.owner === target.owner && ref.name === target.name,
              )?.[0];
    const advice = !target.owner.modules.includes(target.name)
        ? `it is not in the module list of \`${target.owner.id}\`, so no platform can use it`
        : listedAs !== undefined
          ? `add \`${listedAs}\` to \`${alias.text}\``
          : `add an entry for \`${target.owner.id}\` that lists \`${target.name}\``;
    return {
        stage: 'usage',
        code: 'platform/unlisted-module',
        message: `${moduleLabel(importer.ref, platform)} imports ${moduleLabel(target, platform)}, which \`uses\` does not list; ${advice}`,
        primary: { sourceId: platform.contract.id, span: idSpan(alias) },
        related: [
            {
                sourceId: importer.source.id,
                span: { start: importer.loc, end: importer.loc + 'import'.length },
                label: 'imported here',
            },
        ],
        help: [],
    };
}
