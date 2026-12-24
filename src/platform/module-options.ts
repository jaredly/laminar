import { ModuleHostError, type ModuleHost } from '../modules.ts';
import type { GraphOptions, PlatformAuthority } from '../check-options.ts';
import type { Diagnostic } from '../diagnostics.ts';
import { packageSourceId } from '../frontend/identity.ts';
import { importFilename, normalizeModulePath } from '../module-path.ts';
import type { SourceUnit } from '../sources.ts';
import type { LocalPlatform } from './manifest.ts';
import {
    standalonePackage,
    unlistedModule,
    type ModuleRef,
    type PlatformPackage,
    type PlatformPackages,
    type UsedPackage,
} from './packages.ts';

/** The graph and platform-authority parts a platform package contributes to checking. */
export type PlatformModuleOptions = {
    graph: GraphOptions;
    authority: PlatformAuthority;
    /**
     * Load one module by the package that declares it, whatever importers may name. `listedBy` is
     * the selected contract's entry that brings the module in, if it is another package's.
     */
    loadModule(ref: ModuleRef, importer: SourceUnit, listedBy?: UsedPackage): SourceUnit;
};

/**
 * Module resolution for one platform selection. Everything follows from which package owns the
 * importing source: the application sees the selected package's exposed names, and a package sees
 * its own files and, through the aliases of its own `uses`, what other packages expose. Both
 * lexical paths and the host's canonical paths are checked, so symlinks cannot grant access.
 */
export function platformModuleOptions(
    platform: LocalPlatform,
    alias: string,
    applicationRoot: string,
    host: ModuleHost,
    options: {
        /** The selected package with those it uses, when it is not `platform` alone. */
        packages?: PlatformPackages;
        /**
         * Package-relative modules the linker injects into the application root. They are named by
         * the trusted `link.imports` declaration, so that one injected import may name a private
         * module. Application submodules still use the ordinary `exposes` rule.
         */
        linkedModules?: readonly string[];
        /** The application root source that receives the injected link imports. */
        linkedImporter?: string;
        entry?: GraphOptions['entry'];
        applicationImports?: 'package' | 'filesystem';
    } = {},
): PlatformModuleOptions {
    const { selected, all } = options.packages ?? standalonePackage(platform);
    const { linkedModules = [], linkedImporter, applicationImports = 'package' } = options;
    const inside = (path: string, root: string) =>
        normalizeModulePath(path).startsWith(normalizeModulePath(root).replace(/\/$/, '') + '/');
    /** The package that declares each loaded source, or the application. */
    const owners = new Map<string, PlatformPackage | 'application'>();
    for (const one of all) if (one.contract) owners.set(one.contract.id, one);
    const packageOf = (source: SourceUnit): PlatformPackage | undefined => {
        const owner = owners.get(source.id);
        return owner === 'application' ? undefined : owner;
    };
    /** For each module of another package in the build, the selected contract's entry behind it. */
    const broughtBy = new Map<string, UsedPackage>();
    const unlisted = new Map<string, Diagnostic>();

    const load = (
        request: Parameters<ModuleHost['load']>[0],
        written: string,
        owner: PlatformPackage | undefined,
    ): SourceUnit => {
        // Package roots are disjoint, so no module can belong to two. Bundled applications keep
        // ordinary filesystem imports (including ../).
        const allowed = (path: string) =>
            owner
                ? inside(path, owner.root)
                : !all.some((one) => inside(path, one.root)) &&
                  (applicationImports === 'filesystem' || inside(path, applicationRoot));
        if (!allowed(importFilename(request.path, request.importer.path, request.sourceRoot)))
            throw new ModuleHostError('import-path', `Import escapes package: ${written}`);
        const found = host.load(request);
        if (!allowed(found.path))
            throw new ModuleHostError(
                'import-path',
                `Canonical import escapes package: ${written}`,
            );
        const loaded = owner
            ? { ...found, id: packageSourceId(owner.id, within(owner, found)) }
            : found;
        const known = owners.get(loaded.id);
        if (known !== undefined && known !== (owner ?? 'application'))
            throw new ModuleHostError('import-path', 'Canonical module belongs to another package');
        owners.set(loaded.id, owner ?? 'application');
        return loaded;
    };
    const within = (owner: PlatformPackage, source: SourceUnit) =>
        normalizeModulePath(source.path).slice(owner.root.length + 1);
    const refOf = (owner: PlatformPackage, source: SourceUnit): ModuleRef => ({
        owner,
        name: within(owner, source).replace(/\.lm$/, ''),
    });

    /** Record a module that a contract's `uses` should list. `used` is the entry to complain at. */
    const report = (
        user: PlatformPackage,
        used: UsedPackage,
        target: ModuleRef,
        request: { importer: SourceUnit; loc?: number },
    ) => {
        const key = `${user.id}\0${used.entry.alias.text}\0${target.owner.id}\0${target.name}`;
        if (unlisted.has(key)) return;
        unlisted.set(
            key,
            unlistedModule({
                platform: user as PlatformPackage & { contract: SourceUnit },
                used,
                target,
                importer: {
                    ref: refOf(packageOf(request.importer)!, request.importer),
                    source: request.importer,
                    loc: request.loc ?? 0,
                },
            }),
        );
    };

    return {
        graph: {
            host,
            entry: options.entry,
            authorizeHosted: (source) => packageOf(source) !== undefined,
            resolveImport(request) {
                const importer = packageOf(request.importer);
                const match = /^([a-z][a-zA-Z0-9_]*)\.([A-Z][a-zA-Z0-9_']*)$/.exec(request.path);
                let owner = importer;
                let path = request.path;
                /** The entry of the importer's own contract that the import goes through. */
                let through: UsedPackage | undefined;
                if (match) {
                    const [, qualifier, name] = match as unknown as [string, string, string];
                    through = importer?.uses.get(qualifier);
                    if (importer ? !through : qualifier !== alias)
                        throw new ModuleHostError('import-path', `Unknown package ${qualifier}`);
                    const linked =
                        !importer &&
                        linkedModules.includes(name) &&
                        (linkedImporter === undefined || request.importer.id === linkedImporter);
                    const target =
                        (through?.platform ?? selected).exposed.get(name) ??
                        (linked ? { owner: selected, name } : undefined);
                    if (!target)
                        throw new ModuleHostError('import-path', `Private platform module ${name}`);
                    owner = target.owner;
                    path = target.name;
                }
                const sourceRoot = owner?.root ?? applicationRoot;
                const source = load({ ...request, path, sourceRoot }, request.path, owner);
                if (importer && owner) {
                    const listed = !through || through.listed.has(match![2]!);
                    if (!listed) report(importer, through!, { owner, name: path }, request);
                    if (owner !== selected && !broughtBy.has(source.id)) {
                        const used =
                            [...selected.uses.values()].find((one) => one.platform === owner) ??
                            broughtBy.get(request.importer.id) ??
                            through!;
                        // What this module imports in turn is behind the same entry.
                        broughtBy.set(source.id, used);
                        // One mistake is one error, in the contract closest to it.
                        if (listed) report(selected, used, refOf(owner, source), request);
                    }
                }
                return { source, name: match?.[2] };
            },
            validateGraph(sources) {
                if (unlisted.size)
                    for (const one of all) if (one.contract) sources.add(one.contract);
                return [...unlisted.values()];
            },
        },
        authority: { selected: true },
        loadModule({ owner, name }, importer, listedBy) {
            const source = load({ path: name, importer, sourceRoot: owner.root }, name, owner);
            if (listedBy) broughtBy.set(source.id, listedBy);
            return source;
        },
    };
}
