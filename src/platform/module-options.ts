import { ModuleHostError, type ModuleHost } from '../modules.ts';
import type { GraphOptions, PlatformAuthority } from '../check-options.ts';
import { importFilename, normalizeModulePath } from '../module-path.ts';
import type { SourceUnit } from '../sources.ts';
import type { LocalPlatform } from './manifest.ts';

/** The graph and platform-authority parts a platform package contributes to checking. */
export type PlatformModuleOptions = {
    graph: GraphOptions;
    authority: PlatformAuthority;
};

/** Validate lexical paths and the host's canonical paths, so symlinks cannot grant access. */
export function platformModuleOptions(
    platform: LocalPlatform,
    alias: string,
    applicationRoot: string,
    host: ModuleHost,
    packageSources: readonly SourceUnit[] = [],
    /**
     * Package-relative modules the linker injects into the application root. They are named by
     * the trusted `link.imports` declaration, so that one injected import may name a private
     * module. Application submodules still use the ordinary `exposes` rule.
     */
    linkedModules: readonly string[] = [],
    /** The application root source that receives the injected link imports. */
    linkedImporter?: string,
    entry?: GraphOptions['entry'],
    applicationImports: 'package' | 'filesystem' = 'package',
): PlatformModuleOptions {
    const inside = (path: string, root: string) =>
        normalizeModulePath(path).startsWith(normalizeModulePath(root).replace(/\/$/, '') + '/');
    const root = normalizeModulePath(platform.root);
    const linked = new Set(linkedModules);
    const linkedFrom = (importerId: string, name: string) =>
        linked.has(name) && (linkedImporter === undefined || importerId === linkedImporter);
    const owners = new Map<string, boolean>(packageSources.map((s) => [s.id, true]));
    return {
        graph: {
            host,
            entry,
            authorizeHosted: (source) => owners.get(source.id) === true,
            resolveImport(request) {
                const owned = owners.get(request.importer.id) === true;
                const match = /^([a-z][a-zA-Z0-9_]*)\.([A-Z][a-zA-Z0-9_']*)$/.exec(request.path);
                let path = request.path;
                let sourceRoot = owned ? root : applicationRoot;
                if (match) {
                    if (match[1] !== alias)
                        throw new ModuleHostError('import-path', `Unknown package ${match[1]}`);
                    if (
                        !owned &&
                        !platform.exposes.includes(match[2]!) &&
                        !linkedFrom(request.importer.id, match[2]!)
                    )
                        throw new ModuleHostError(
                            'import-path',
                            `Private platform module ${match[2]}`,
                        );
                    path = match[2]!;
                    sourceRoot = root;
                }
                const owner = !!match || owned;
                const filename = importFilename(path, request.importer.path, sourceRoot);
                // Bundled applications keep ordinary filesystem imports (including ../). The
                // platform's own sources still require a qualified import and package authority.
                const allowed = (p: string) =>
                    owner
                        ? inside(p, root)
                        : !inside(p, root) &&
                          (applicationImports === 'filesystem' || inside(p, applicationRoot));
                if (!allowed(filename))
                    throw new ModuleHostError(
                        'import-path',
                        `Import escapes package: ${request.path}`,
                    );
                let loaded = host.load({ ...request, path, sourceRoot });
                if (!allowed(loaded.path))
                    throw new ModuleHostError(
                        'import-path',
                        `Canonical import escapes package: ${request.path}`,
                    );
                if (owner)
                    loaded = {
                        ...loaded,
                        id: `package/${encodeURIComponent(platform.id)}/${normalizeModulePath(loaded.path).slice(root.length + 1)}`,
                    };
                if (owners.has(loaded.id) && owners.get(loaded.id) !== owner)
                    throw new ModuleHostError(
                        'import-path',
                        'Canonical module belongs to another package',
                    );
                owners.set(loaded.id, owner);
                return loaded;
            },
        },
        authority: { selected: true },
    };
}
