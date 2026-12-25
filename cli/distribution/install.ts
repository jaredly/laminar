// Locking, installing and verifying. The order of checks is the point of this module:
//
//   1. bytes arrive (cache or fetch)           untrusted
//   2. the hash of the raw bytes is compared   a mismatch stops here: nothing is parsed,
//      with the lockfile                        extracted or checked
//   3. the archive is unpacked strictly        canonical encoding, safe paths
//   4. the package manifest is compared        id, version, kind and edges must be what the
//      with the lock entry                      lock says
//   5. files are written under laminar_modules a fresh directory, never merged with an old one
//
// Only after all of that does the compiler see a source file.
import {
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    realpathSync,
    renameSync,
    writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
    DistributionError,
    HASH_PATTERN,
    extractFiles,
    hashBytes,
    packDirectory,
    removeTree,
    unpackBundle,
    type BundleFile,
} from './archive.ts';
import { BlobCache, fetchBytes, normalizeSource, type FetchOptions } from './fetch.ts';
import { headerItems } from '../../src/platform/link.ts';
import {
    LOCKFILE,
    PACKAGE_MANIFEST,
    PROJECT_MANIFEST,
    parseLockfile,
    parsePackageManifest,
    parseProjectManifest,
    refKey,
    serializeLockfile,
    type LockedPackage,
    type Lockfile,
    type PackageKind,
    type PackageManifest,
    type PackageRef,
} from './manifest.ts';

export const MODULES_DIRECTORY = 'laminar_modules';

export type DistributionOptions = {
    /** Content-addressed bundle cache. */
    readonly cacheDirectory: string;
    /** Never touch the network; every bundle must already be in the cache. */
    readonly offline?: boolean;
    readonly fetch?: FetchOptions;
};

/** The platform lives at a fixed, readable path so the application header never changes. */
export const platformDirectory = (projectDir: string): string =>
    join(projectDir, MODULES_DIRECTORY, 'platform');
export const storeDirectory = (projectDir: string, hash: string): string =>
    join(projectDir, MODULES_DIRECTORY, 'store', hash.slice('sha256:'.length));

export type OpenedBundle = {
    readonly hash: string;
    readonly files: readonly BundleFile[];
    readonly manifest: PackageManifest;
};

const bad = (code: string, message: string): never => {
    throw new DistributionError(`distribution/${code}`, message);
};

/**
 * A platform bundle is self-contained, so one whose contract has a `uses` header cannot be packed or
 * opened: the packages it names are not in the bundle. A contract that does not parse is reported
 * where the application is checked, so it is not refused here.
 */
export function refuseCompositeBundle(files: readonly BundleFile[], label: string): void {
    const contract = files.find((file) => file.path === 'platform.lm');
    if (!contract) return;
    const text = new TextDecoder().decode(contract.bytes);
    let composite: boolean;
    try {
        composite = headerItems({ id: label, path: label, text }).some(
            (item) => item.type === 'uses-header',
        );
    } catch {
        return;
    }
    if (composite)
        bad(
            'composite-platform',
            `${label} is a composite platform: its contract has a \`uses\` header, and a platform bundle must be self-contained`,
        );
}

/** Steps 2 to 3: hash first, then the archive. `expected` undefined is only for `lock`. */
export function openBundle(
    bytes: Uint8Array,
    expected: string | undefined,
    label: string,
): OpenedBundle {
    const hash = hashBytes(bytes);
    if (expected !== undefined && hash !== expected)
        bad(
            'hash-mismatch',
            `${label} has hash ${hash} but the lockfile pins ${expected}; refusing to unpack it`,
        );
    const files = unpackBundle(bytes);
    const manifestFile = files.find((file) => file.path === PACKAGE_MANIFEST);
    if (!manifestFile) return bad('bad-archive', `${label} has no ${PACKAGE_MANIFEST}`);
    const manifest = parsePackageManifest(
        new TextDecoder().decode(manifestFile.bytes),
        `${label} ${PACKAGE_MANIFEST}`,
    );
    if (manifest.kind === 'platform') {
        refuseCompositeBundle(files, label);
        const config = files.find((file) => file.path === 'platform.json');
        if (!config)
            return bad('bad-archive', `${label} is a platform bundle without platform.json`);
        let declared: unknown;
        try {
            declared = JSON.parse(new TextDecoder().decode(config.bytes)).id;
        } catch {
            return bad('bad-archive', `${label} platform.json is not valid JSON`);
        }
        if (declared !== manifest.id)
            bad(
                'id-mismatch',
                `${label} ${PACKAGE_MANIFEST} says ${manifest.id} but platform.json declares ${String(declared)}`,
            );
    }
    return { hash, files, manifest };
}

const locked = (
    manifest: PackageManifest,
    hash: string,
    source: string,
    edges: Record<string, string>,
): LockedPackage => ({
    id: manifest.id,
    version: manifest.version,
    kind: manifest.kind,
    hash,
    source,
    ...(manifest.platform === undefined ? {} : { platform: manifest.platform }),
    dependencies: edges,
});

/** A library may pin a platform identity; refuse a graph where the pin and the platform differ. */
export function checkPlatformPins(packages: readonly LockedPackage[], platformId: string): void {
    for (const p of packages)
        if (p.kind === 'library' && p.platform !== undefined && p.platform !== platformId)
            bad(
                'platform-mismatch',
                `library ${refKey(p)} is pinned to platform ${p.platform}, but this project selects platform ${platformId}`,
            );
}

export type LockResult = { lock: Lockfile; text: string };

/**
 * Resolve `laminar.json` into `laminar.lock.json`: fetch every package, record its hash and the
 * hashes its aliases resolve to. Two packages that need different versions of one library get
 * different entries, which is how a diamond with different hashes is represented.
 */
export async function lockProject(
    projectDir: string,
    options: DistributionOptions,
): Promise<LockResult> {
    const dir = resolve(projectDir);
    const manifestPath = join(dir, PROJECT_MANIFEST);
    if (!existsSync(manifestPath)) bad('no-project', `${manifestPath} does not exist`);
    const project = parseProjectManifest(readFileSync(manifestPath, 'utf8'));
    const cache = new BlobCache(options.cacheDirectory);
    const done = new Map<string, LockedPackage>();
    const sourceOf = (ref: PackageRef): string => {
        const source = project.sources[refKey(ref)];
        if (source === undefined)
            return bad('no-source', `${PROJECT_MANIFEST} lists no source for ${refKey(ref)}`);
        return source;
    };
    const resolveRef = async (
        ref: PackageRef,
        kind: PackageKind,
        from: string,
    ): Promise<LockedPackage> => {
        const key = refKey(ref);
        const previous = done.get(key);
        if (previous) {
            if (previous.kind !== kind)
                bad(
                    'kind-mismatch',
                    `${key} is a ${previous.kind}, but ${from} uses it as a ${kind}`,
                );
            return previous;
        }
        const written = sourceOf(ref);
        const source = normalizeSource(written, dir);
        if (options.offline)
            bad(
                'offline-lock',
                `cannot lock ${key} offline; run install with an existing lockfile`,
            );
        const bytes = await fetchBytes(source, options.fetch);
        const opened = openBundle(bytes, undefined, `${key} (${written})`);
        if (opened.manifest.id !== ref.id || opened.manifest.version !== ref.version)
            bad(
                'manifest-mismatch',
                `${written} is ${opened.manifest.id}@${opened.manifest.version}, but ${from} asked for ${key}`,
            );
        if (opened.manifest.kind !== kind)
            bad(
                'kind-mismatch',
                `${key} is a ${opened.manifest.kind}, but ${from} uses it as a ${kind}`,
            );
        cache.put(bytes);
        const edges: Record<string, string> = {};
        for (const [alias, target] of Object.entries(opened.manifest.dependencies))
            edges[alias] = (await resolveRef(target, 'library', key)).hash;
        const entry = locked(
            opened.manifest,
            opened.hash,
            /^[a-z][a-z0-9+.-]*:\/\//i.test(written) ? written : relative(dir, source),
            edges,
        );
        done.set(key, entry);
        return entry;
    };
    const platform = await resolveRef(project.platform, 'platform', PROJECT_MANIFEST);
    const roots: Record<string, string> = {};
    for (const [alias, ref] of Object.entries(project.dependencies))
        roots[alias] = (await resolveRef(ref, 'library', PROJECT_MANIFEST)).hash;
    const packages = [...done.values()];
    checkPlatformPins(packages, platform.id);
    const lock: Lockfile = {
        lockfileVersion: 1,
        platform: platform.hash,
        dependencies: roots,
        packages,
    };
    const text = serializeLockfile(lock);
    parseLockfile(text);
    writeFileSync(join(dir, LOCKFILE), text);
    return { lock, text };
}

export type InstallResult = { lock: Lockfile; fetched: string[]; fromCache: string[] };

/** Read and validate the lockfile next to the application. */
export function readLock(projectDir: string): Lockfile {
    const path = join(resolve(projectDir), LOCKFILE);
    if (!existsSync(path))
        bad(
            'missing-lock',
            `${path} does not exist; run lock first (an unlocked package cannot be used)`,
        );
    return parseLockfile(readFileSync(path, 'utf8'));
}

/**
 * Make `laminar_modules` match the lockfile exactly: fetch what the cache lacks, verify every
 * hash before unpacking, replace each directory with a fresh extraction and delete the rest.
 */
export async function installProject(
    projectDir: string,
    options: DistributionOptions,
): Promise<InstallResult> {
    const dir = resolve(projectDir);
    const lock = readLock(dir);
    const cache = new BlobCache(options.cacheDirectory);
    const fetched: string[] = [];
    const fromCache: string[] = [];
    const platform = lock.packages.find((p) => p.hash === lock.platform)!;
    checkPlatformPins(lock.packages, platform.id);
    const byHash = new Map(lock.packages.map((p) => [p.hash, p]));
    const wanted = new Set<string>();
    for (const pkg of lock.packages) {
        const label = `${refKey(pkg)} (${pkg.source})`;
        let bytes = cache.get(pkg.hash);
        if (bytes) fromCache.push(pkg.hash);
        else {
            if (options.offline)
                bad(
                    'offline-miss',
                    `${refKey(pkg)} (${pkg.hash}) is not in the cache at ${cache.directory} and --offline forbids fetching it`,
                );
            bytes = await fetchBytes(normalizeSource(pkg.source, dir), options.fetch);
            // Verify before the bytes enter the cache or anything reads them.
            const actual = hashBytes(bytes);
            if (actual !== pkg.hash)
                bad(
                    'hash-mismatch',
                    `${label} has hash ${actual} but the lockfile pins ${pkg.hash}; refusing to unpack it`,
                );
            cache.put(bytes);
            fetched.push(pkg.hash);
        }
        const opened = openBundle(bytes, pkg.hash, label);
        const m = opened.manifest;
        if (m.id !== pkg.id || m.version !== pkg.version || m.kind !== pkg.kind)
            bad(
                'lock-stale',
                `${label} contains ${m.id}@${m.version} (${m.kind}), not ${refKey(pkg)} (${pkg.kind})`,
            );
        const aliases = Object.keys(m.dependencies).sort();
        const locked = Object.keys(pkg.dependencies).sort();
        if (aliases.join('\n') !== locked.join('\n'))
            bad(
                'lock-stale',
                `${refKey(pkg)} declares dependencies [${aliases}] but the lockfile has [${locked}]`,
            );
        for (const alias of aliases) {
            const target = byHash.get(pkg.dependencies[alias]!)!;
            if (
                target.id !== m.dependencies[alias]!.id ||
                target.version !== m.dependencies[alias]!.version
            )
                bad(
                    'lock-stale',
                    `${refKey(pkg)} dependency ${alias} wants ${refKey(m.dependencies[alias]!)}, the lock has ${refKey(target)}`,
                );
        }
        if (m.platform !== pkg.platform)
            bad(
                'lock-stale',
                `${refKey(pkg)} platform pin ${String(m.platform)} differs from the lockfile's ${String(pkg.platform)}`,
            );
        const destination =
            pkg.kind === 'platform' ? platformDirectory(dir) : storeDirectory(dir, pkg.hash);
        wanted.add(destination);
        if (!matchesTree(destination, pkg.hash)) replaceTree(destination, opened.files);
    }
    // Anything else under laminar_modules is stale: a package the lock no longer lists.
    const store = join(dir, MODULES_DIRECTORY, 'store');
    if (existsSync(store))
        for (const name of readdirSync(store)) {
            const path = join(store, name);
            if (!wanted.has(path)) removeTree(path);
        }
    return { lock, fetched, fromCache };
}

function matchesTree(directory: string, hash: string): boolean {
    if (!existsSync(directory)) return false;
    try {
        return hashBytes(packDirectory(directory)) === hash;
    } catch {
        return false;
    }
}

function replaceTree(destination: string, files: readonly BundleFile[]): void {
    const temporary = `${destination}.tmp-${process.pid}`;
    removeTree(temporary);
    mkdirSync(dirname(destination), { recursive: true });
    extractFiles(files, temporary);
    removeTree(destination);
    renameSync(temporary, destination);
}

/**
 * Every installed directory must still be byte-for-byte the bundle the lock names. Run before a
 * build so an edited, truncated or half-installed tree is an error, not a different build.
 */
export function verifyInstalled(projectDir: string): Lockfile {
    const dir = resolve(projectDir);
    const lock = readLock(dir);
    for (const pkg of lock.packages) {
        const destination =
            pkg.kind === 'platform' ? platformDirectory(dir) : storeDirectory(dir, pkg.hash);
        if (!existsSync(destination))
            bad('not-installed', `${refKey(pkg)} is not installed at ${destination}; run install`);
        let actual: string;
        try {
            actual = hashBytes(packDirectory(destination));
        } catch (error) {
            return bad(
                'installed-tampered',
                `${destination} cannot be read as a bundle: ${(error as Error).message}`,
            );
        }
        if (actual !== pkg.hash)
            bad(
                'installed-tampered',
                `${destination} hashes to ${actual}, not the locked ${pkg.hash}; run install to restore it`,
            );
    }
    return lock;
}

/** The real path of the application directory, as the filesystem module host reports it. */
export const canonicalDirectory = (dir: string): string => realpathSync(resolve(dir));

export { HASH_PATTERN };
