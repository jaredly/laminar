// The resolver: the lockfile and the installed tree, presented to the existing loader.
//
// The compiler's loader takes a `ModuleHost` (`src/modules.ts`) and a source id per file; it
// never learns where bytes came from. This module supplies both:
//
//   - a module host that serves `import deps/<alias>/Module` from the dependency edges of the
//     importing package (the application's own edges come from the lockfile's `dependencies`),
//     and keeps every package inside its own directory;
//   - source ids that name content, not places:
//         application file   app:<path relative to the application directory>
//         library file       bundle/<package id>@sha256:<hash>/<path inside the bundle>
//         platform file      package/<platform id>/<path>   (assigned by the platform loader)
//     so the extraction directory, the cache location and the checkout location are invisible to
//     nominal identity, generated code and build keys.
//
// Same hash means the same source ids, so a type declared in a shared dependency is one type no
// matter which library reached it. A different hash is a different id and therefore a different
// type; `explainDiagnostics` says so when a checker error follows from that.
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createFilesystemModuleHost } from '@/src/module-filesystem.ts';
import { ModuleHostError } from '@/src/module-path.ts';
import type { ImportRequest, ModuleHost } from '@/src/modules.ts';
import type { SourceUnit } from '@/src/sources.ts';
import { CompileError } from '@/src/frontend.ts';
import type { PlatformProjectRequest, PreparedPlatformProject } from '@/src/platform-project.ts';
import { DistributionError } from './archive.ts';
import {
    MODULES_DIRECTORY,
    canonicalDirectory,
    platformDirectory,
    readLock,
    storeDirectory,
    verifyInstalled,
} from './install.ts';
import { refKey, type LockedPackage, type Lockfile } from './manifest.ts';

export type SplitIdentity = {
    readonly id: string;
    readonly variants: readonly {
        readonly hash: string;
        readonly version: string;
        readonly requiredBy: readonly string[];
    }[];
};

export type Resolution = {
    /** Canonical application directory: where laminar.lock.json and laminar_modules live. */
    readonly projectDir: string;
    readonly lock: Lockfile;
    readonly platform: LockedPackage;
    readonly platformRoot: string;
    readonly roots: ReadonlyMap<string, string>;
    readonly byHash: ReadonlyMap<string, LockedPackage>;
    /** Library ids that appear under more than one hash. */
    readonly splits: readonly SplitIdentity[];
    /** One build-key input covering the platform and every library, by id, version and hash. */
    readonly fingerprint: { readonly id: 'distribution'; readonly fingerprint: string };
};

const short = (hash: string): string => hash.slice(0, 'sha256:'.length + 12);

function splitIdentities(lock: Lockfile): SplitIdentity[] {
    const users = new Map<string, string[]>();
    const note = (hash: string, who: string) => users.set(hash, [...(users.get(hash) ?? []), who]);
    for (const [alias, hash] of Object.entries(lock.dependencies))
        note(hash, `the application as "${alias}"`);
    for (const p of lock.packages)
        for (const [alias, hash] of Object.entries(p.dependencies))
            note(hash, `${refKey(p)} as "${alias}"`);
    const byId = new Map<string, LockedPackage[]>();
    for (const p of lock.packages)
        if (p.kind === 'library') byId.set(p.id, [...(byId.get(p.id) ?? []), p]);
    return [...byId.entries()]
        .filter(([, variants]) => variants.length > 1)
        .map(([id, variants]) => ({
            id,
            variants: variants.map((p) => ({
                hash: p.hash,
                version: p.version,
                requiredBy: users.get(p.hash) ?? [],
            })),
        }));
}

export function distributionFingerprint(lock: Lockfile): {
    id: 'distribution';
    fingerprint: string;
} {
    const entry = (p: LockedPackage) => ({ id: p.id, version: p.version, hash: p.hash });
    const platform = lock.packages.find((p) => p.hash === lock.platform)!;
    const libraries = lock.packages.filter((p) => p.kind === 'library').map(entry);
    return {
        id: 'distribution',
        fingerprint: createHash('sha256')
            .update(JSON.stringify({ version: 1, platform: entry(platform), libraries }))
            .digest('hex'),
    };
}

/**
 * Load the lockfile and, unless told otherwise, check that the installed tree is exactly what it
 * names (every directory is re-hashed). Does not fetch anything.
 */
export function loadResolution(projectDir: string, options: { verify?: boolean } = {}): Resolution {
    const lock = options.verify === false ? readLock(projectDir) : verifyInstalled(projectDir);
    const dir = canonicalDirectory(projectDir);
    const byHash = new Map(lock.packages.map((p) => [p.hash, p]));
    const platform = byHash.get(lock.platform)!;
    const roots = new Map<string, string>();
    for (const p of lock.packages) {
        const path = p.kind === 'platform' ? platformDirectory(dir) : storeDirectory(dir, p.hash);
        if (!existsSync(path))
            throw new DistributionError(
                'distribution/not-installed',
                `${refKey(p)} is not installed at ${path}`,
            );
        roots.set(p.hash, realpathSync(path));
    }
    return {
        projectDir: dir,
        lock,
        platform,
        platformRoot: roots.get(platform.hash)!,
        roots,
        byHash,
        splits: splitIdentities(lock),
        fingerprint: distributionFingerprint(lock),
    };
}

const underneath = (path: string, root: string): boolean => path.startsWith(root + sep);

const BUNDLE_ID = /^bundle\/[^@]*@(sha256:[0-9a-f]{64})\//;
const DEPS = /^deps\/([a-z][a-zA-Z0-9_']*)\/(.+)$/;

export const bundleSourceId = (pkg: LockedPackage, path: string): string =>
    `bundle/${encodeURIComponent(pkg.id)}@${pkg.hash}/${path}`;

/** The id of an application source: its path below the application directory, nothing else. */
export function applicationSourceId(resolution: Resolution, file: string): string {
    const real = realpathSync(resolve(file));
    if (!underneath(real, resolution.projectDir))
        throw new DistributionError(
            'distribution/outside-project',
            `${file} is not inside the locked project directory ${resolution.projectDir}`,
        );
    return `app:${relative(resolution.projectDir, real).split(sep).join('/')}`;
}

/** A module host for the existing loader that mounts the lockfile's packages. */
export function createDistributionHost(
    resolution: Resolution,
    inner: ModuleHost = createFilesystemModuleHost(),
): ModuleHost {
    const modules = join(resolution.projectDir, MODULES_DIRECTORY);
    const owner = (importer: SourceUnit): LockedPackage | 'application' | undefined => {
        if (importer.id.startsWith('app:')) return 'application';
        const match = BUNDLE_ID.exec(importer.id);
        return match ? resolution.byHash.get(match[1]!) : undefined;
    };
    /** Give a loaded file its path-independent id, and keep packages inside their directories. */
    const identify = (
        loaded: SourceUnit,
        from: LockedPackage | 'application' | undefined,
    ): SourceUnit => {
        if (from !== undefined && from !== 'application') {
            // A library sees its own directory and nothing else; everything else is a dependency.
            const own = resolution.roots.get(from.hash)!;
            if (!underneath(loaded.path, own))
                throw new ModuleHostError(
                    'import-path',
                    `Library ${refKey(from)} imports a file outside its package; declare a dependency and import deps/<alias>/<Module>`,
                );
            return {
                ...loaded,
                id: bundleSourceId(from, relative(own, loaded.path).split(sep).join('/')),
            };
        }
        if (underneath(loaded.path, resolution.platformRoot)) return loaded;
        if (underneath(loaded.path, modules))
            throw new ModuleHostError(
                'import-path',
                'Installed packages are imported as deps/<alias>/<Module>, not by path',
            );
        if (underneath(loaded.path, resolution.projectDir))
            return {
                ...loaded,
                id: `app:${relative(resolution.projectDir, loaded.path).split(sep).join('/')}`,
            };
        return loaded;
    };
    return {
        load(request: ImportRequest): SourceUnit {
            const from = owner(request.importer);
            const match = DEPS.exec(request.path);
            if (!match) return identify(inner.load(request), from);
            const [, alias, rest] = match as unknown as [string, string, string];
            if (from === undefined)
                throw new ModuleHostError(
                    'import-path',
                    'deps/<alias> imports are available to the application and to libraries only',
                );
            const edges = from === 'application' ? resolution.lock.dependencies : from.dependencies;
            const target = edges[alias];
            if (target === undefined) {
                const who = from === 'application' ? 'The application' : `Library ${refKey(from)}`;
                throw new ModuleHostError(
                    'import-not-found',
                    `${who} has no dependency "${alias}" (declared: ${Object.keys(edges).join(', ') || 'none'})`,
                );
            }
            const root = resolution.roots.get(target)!;
            const pkg = resolution.byHash.get(target)!;
            const loaded = inner.load({
                path: rest,
                importer: { id: bundleSourceId(pkg, '_'), path: join(root, '_.lm'), text: '' },
                sourceRoot: root,
            });
            if (!underneath(loaded.path, root))
                throw new ModuleHostError('import-path', `Import escapes package ${refKey(pkg)}`);
            return {
                ...loaded,
                id: bundleSourceId(pkg, relative(root, loaded.path).split(sep).join('/')),
            };
        },
    };
}

/**
 * The request fields a locked project fixes: path-independent ids and the mounting host, which
 * loads through the request's own host if it has one.
 */
export function lockedRequest<T extends Pick<PlatformProjectRequest, 'file' | 'moduleHost'>>(
    resolution: Resolution,
    request: T,
): T & Pick<PlatformProjectRequest, 'sourceId' | 'moduleHost' | 'writeGeneratedSources'> {
    return {
        ...request,
        sourceId: applicationSourceId(resolution, request.file),
        moduleHost: createDistributionHost(resolution, request.moduleHost),
        // Installed packages are content-addressed and immutable; never write derived files there.
        writeGeneratedSources: false,
    };
}

/**
 * Add the distribution fingerprint (platform and library ids, versions and content hashes) to a
 * prepared project's build-key inputs.
 */
export function withDistribution(
    project: PreparedPlatformProject,
    resolution: Resolution,
): PreparedPlatformProject {
    return { ...project, fingerprints: [...project.fingerprints, resolution.fingerprint] };
}

/** The diagnostic text for a project whose lock holds one library under several hashes. */
export function describeSplit(split: SplitIdentity): string {
    const lines = split.variants.map(
        (v) =>
            `  ${split.id}@${v.version} (${short(v.hash)}) required by ${v.requiredBy.join(', ') || 'no one'}`,
    );
    return [
        `Package ${split.id} is locked at ${split.variants.length} different hashes, so the types it declares exist once per hash and are not interchangeable:`,
        ...lines,
        'Lock one version of it (align the dependency versions) so every user shares the same hash.',
    ].join('\n');
}

/**
 * Attach the split-identity explanation to type-mismatch diagnostics. A checker error that
 * follows from two same-named, different-hash types otherwise reads "expected Token, found Token".
 */
export function explainDiagnostics(error: CompileError, resolution: Resolution): CompileError {
    if (!resolution.splits.length) return error;
    const notes = resolution.splits.map(describeSplit);
    const diagnostics = error.diagnostics.map((d) =>
        d.stage === 'type' && /mismatch/.test(d.code) ? { ...d, help: [...d.help, ...notes] } : d,
    );
    return new CompileError(error.stage, error.code, error.message, error.location, {
        diagnostics,
        source: error.source,
        sources: error.sources,
        omitted: error.omitted,
    });
}
