// The two hand-written JSON files of distribution, and the lockfile that is generated from them.
//
//   laminar-package.json   at the root of every bundle: id, version, kind, platform pin, edges
//   laminar.json           beside an application: what it uses and where each package can be fetched
//   laminar.lock.json      generated: the hash of every package and the edges between them
//
// All three are data only (no scripts) and strict: an unknown field is an error, so a typo or a
// field a newer tool understands cannot be silently ignored.
import { DistributionError, HASH_PATTERN } from './archive.ts';

export const PACKAGE_MANIFEST = 'laminar-package.json';
export const PROJECT_MANIFEST = 'laminar.json';
export const LOCKFILE = 'laminar.lock.json';

export type PackageKind = 'platform' | 'library';
export type PackageRef = { readonly id: string; readonly version: string };

export type PackageManifest = {
    readonly schemaVersion: 1;
    readonly id: string;
    /** An exact version. There is no range resolution in this phase. */
    readonly version: string;
    readonly kind: PackageKind;
    /** A library may pin the platform identity it was written for (plan finding R6). */
    readonly platform?: string;
    /** Import alias (`import deps/<alias>/Module`) to exact package. Libraries only. */
    readonly dependencies: Readonly<Record<string, PackageRef>>;
};

export type ProjectManifest = {
    readonly schemaVersion: 1;
    readonly platform: PackageRef;
    readonly dependencies: Readonly<Record<string, PackageRef>>;
    /** `id@version` to a URL (http or https) or a path relative to this file. */
    readonly sources: Readonly<Record<string, string>>;
};

export const ID_PATTERN = /^[a-z0-9][a-z0-9._:/-]{0,127}$/;
export const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
export const ALIAS_PATTERN = /^[a-z][a-zA-Z0-9_']*$/;

export const refKey = (ref: PackageRef): string => `${ref.id}@${ref.version}`;

const bad = (code: string, what: string, message: string): never => {
    throw new DistributionError(`distribution/${code}`, `${what}: ${message}`);
};

function object(value: unknown, what: string, allowed: readonly string[]): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return bad('bad-manifest', what, 'expected a JSON object');
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record))
        if (!allowed.includes(key))
            bad('bad-manifest', what, `unknown field ${JSON.stringify(key)}`);
    return record;
}

function parseJson(text: string, what: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return bad('bad-manifest', what, 'invalid JSON');
    }
}

function ref(value: unknown, what: string): PackageRef {
    const record = object(value, what, ['id', 'version']);
    if (typeof record.id !== 'string' || !ID_PATTERN.test(record.id))
        bad('bad-manifest', what, 'id must match ' + ID_PATTERN);
    if (typeof record.version !== 'string' || !VERSION_PATTERN.test(record.version))
        bad('bad-manifest', what, 'version must be an exact semantic version (major.minor.patch)');
    return { id: record.id as string, version: record.version as string };
}

function edges(value: unknown, what: string): Record<string, PackageRef> {
    if (value === undefined) return {};
    const record = object(value, what, Object.keys((value ?? {}) as object));
    const out: Record<string, PackageRef> = {};
    for (const [alias, target] of Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (!ALIAS_PATTERN.test(alias))
            bad('bad-manifest', what, `alias ${JSON.stringify(alias)} must match ${ALIAS_PATTERN}`);
        out[alias] = ref(target, `${what}.${alias}`);
    }
    return out;
}

export function parsePackageManifest(text: string, what = PACKAGE_MANIFEST): PackageManifest {
    const record = object(parseJson(text, what), what, [
        'schemaVersion',
        'id',
        'version',
        'kind',
        'platform',
        'dependencies',
    ]);
    if (record.schemaVersion !== 1) bad('bad-manifest', what, 'schemaVersion must be 1');
    const { id, version } = ref({ id: record.id, version: record.version }, what);
    if (record.kind !== 'platform' && record.kind !== 'library')
        bad('bad-manifest', what, 'kind must be "platform" or "library"');
    const kind = record.kind as PackageKind;
    const dependencies = edges(record.dependencies, `${what} dependencies`);
    if (record.platform !== undefined) {
        if (typeof record.platform !== 'string' || !record.platform)
            bad('bad-manifest', what, 'platform must be a platform id');
        if (kind !== 'library') bad('bad-manifest', what, 'only a library may pin a platform');
    }
    if (kind === 'platform' && Object.keys(dependencies).length)
        bad('bad-manifest', what, 'a platform bundle is self-contained and has no dependencies');
    return {
        schemaVersion: 1,
        id,
        version,
        kind,
        ...(record.platform === undefined ? {} : { platform: record.platform as string }),
        dependencies,
    };
}

export function parseProjectManifest(text: string, what = PROJECT_MANIFEST): ProjectManifest {
    const record = object(parseJson(text, what), what, [
        'schemaVersion',
        'platform',
        'dependencies',
        'sources',
    ]);
    if (record.schemaVersion !== 1) bad('bad-manifest', what, 'schemaVersion must be 1');
    const platform = ref(record.platform, `${what} platform`);
    const dependencies = edges(record.dependencies, `${what} dependencies`);
    const sourcesRecord = object(
        record.sources ?? {},
        `${what} sources`,
        Object.keys((record.sources ?? {}) as object),
    );
    const sources: Record<string, string> = {};
    for (const [key, value] of Object.entries(sourcesRecord).sort(([a], [b]) => (a < b ? -1 : 1))) {
        const at = key.lastIndexOf('@');
        if (
            at < 1 ||
            !ID_PATTERN.test(key.slice(0, at)) ||
            !VERSION_PATTERN.test(key.slice(at + 1))
        )
            bad('bad-manifest', what, `source key ${JSON.stringify(key)} must be id@version`);
        if (typeof value !== 'string' || !value)
            bad('bad-manifest', what, `source for ${key} must be a URL or path`);
        sources[key] = value as string;
    }
    return { schemaVersion: 1, platform, dependencies, sources };
}

// ---- lockfile ----

export type LockedPackage = {
    readonly id: string;
    readonly version: string;
    readonly kind: PackageKind;
    /** Hash of the bundle archive bytes. */
    readonly hash: string;
    /** Where it was fetched from when the lock was written; informational for `install`. */
    readonly source: string;
    /** The platform id a library pins, copied from its manifest so a lock check needs no bundle. */
    readonly platform?: string;
    /** Alias to the hash of the exact package the alias resolves to. */
    readonly dependencies: Readonly<Record<string, string>>;
};

export type Lockfile = {
    readonly lockfileVersion: 1;
    /** Hash of the platform bundle. */
    readonly platform: string;
    /** The application's own aliases, to hashes. */
    readonly dependencies: Readonly<Record<string, string>>;
    /** Sorted by id, then version, then hash. */
    readonly packages: readonly LockedPackage[];
};

const sortedRecord = <T>(record: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

const comparePackages = (a: LockedPackage, b: LockedPackage): number =>
    a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : a.version < b.version
            ? -1
            : a.version > b.version
              ? 1
              : a.hash < b.hash
                ? -1
                : a.hash > b.hash
                  ? 1
                  : 0;

/** Canonical text: sorted keys, two-space indent, a trailing newline. Equal locks are equal bytes. */
export function serializeLockfile(lock: Lockfile): string {
    const packages = [...lock.packages].sort(comparePackages).map((p) => ({
        id: p.id,
        version: p.version,
        kind: p.kind,
        hash: p.hash,
        source: p.source,
        ...(p.platform === undefined ? {} : { platform: p.platform }),
        dependencies: sortedRecord(p.dependencies),
    }));
    return (
        JSON.stringify(
            {
                lockfileVersion: 1,
                platform: lock.platform,
                dependencies: sortedRecord(lock.dependencies),
                packages,
            },
            null,
            2,
        ) + '\n'
    );
}

/** Parse and validate every edge: a lock that does not describe a closed graph is refused. */
export function parseLockfile(text: string, what = LOCKFILE): Lockfile {
    const record = object(parseJson(text, what), what, [
        'lockfileVersion',
        'platform',
        'dependencies',
        'packages',
    ]);
    if (record.lockfileVersion !== 1) bad('bad-lockfile', what, 'lockfileVersion must be 1');
    const hash = (value: unknown, where: string): string => {
        if (typeof value !== 'string' || !HASH_PATTERN.test(value))
            return bad(
                'bad-lockfile',
                what,
                `${where} must be sha256: and 64 lowercase hex digits`,
            );
        return value;
    };
    const hashes = (value: unknown, where: string): Record<string, string> => {
        const entries = object(
            value ?? {},
            `${what} ${where}`,
            Object.keys((value ?? {}) as object),
        );
        const out: Record<string, string> = {};
        for (const [alias, target] of Object.entries(entries)) {
            if (!ALIAS_PATTERN.test(alias))
                bad('bad-lockfile', what, `bad alias ${JSON.stringify(alias)}`);
            out[alias] = hash(target, `${where}.${alias}`);
        }
        return sortedRecord(out);
    };
    if (!Array.isArray(record.packages)) bad('bad-lockfile', what, 'packages must be an array');
    const packages: LockedPackage[] = (record.packages as unknown[]).map((raw, i) => {
        const p = object(raw, `${what} packages[${i}]`, [
            'id',
            'version',
            'kind',
            'hash',
            'source',
            'platform',
            'dependencies',
        ]);
        const { id, version } = ref({ id: p.id, version: p.version }, `${what} packages[${i}]`);
        if (p.kind !== 'platform' && p.kind !== 'library')
            bad('bad-lockfile', what, `packages[${i}].kind must be "platform" or "library"`);
        if (typeof p.source !== 'string')
            bad('bad-lockfile', what, `packages[${i}].source must be a string`);
        return {
            id,
            version,
            kind: p.kind as PackageKind,
            hash: hash(p.hash, `packages[${i}].hash`),
            source: p.source as string,
            ...(p.platform === undefined ? {} : { platform: String(p.platform) }),
            dependencies: hashes(p.dependencies, `packages[${i}].dependencies`),
        };
    });
    const byHash = new Map<string, LockedPackage>();
    for (const p of packages) {
        if (byHash.has(p.hash)) bad('bad-lockfile', what, `hash ${p.hash} is listed twice`);
        byHash.set(p.hash, p);
    }
    const lock: Lockfile = {
        lockfileVersion: 1,
        platform: hash(record.platform, 'platform'),
        dependencies: hashes(record.dependencies, 'dependencies'),
        packages: [...packages].sort(comparePackages),
    };
    const known = (target: string, from: string): LockedPackage => {
        const found = byHash.get(target);
        if (!found)
            return bad(
                'bad-lockfile',
                what,
                `${from} refers to ${target}, which has no lock entry`,
            );
        return found;
    };
    if (known(lock.platform, 'platform').kind !== 'platform')
        bad('bad-lockfile', what, 'platform must refer to a platform package');
    for (const [alias, target] of Object.entries(lock.dependencies))
        if (known(target, `dependency ${alias}`).kind !== 'library')
            bad('bad-lockfile', what, `dependency ${alias} must refer to a library`);
    for (const p of packages)
        for (const [alias, target] of Object.entries(p.dependencies))
            if (known(target, `${refKey(p)} dependency ${alias}`).kind !== 'library')
                bad(
                    'bad-lockfile',
                    what,
                    `${refKey(p)} dependency ${alias} must refer to a library`,
                );
    // The graph must be acyclic: a package's identity includes its own hash, which a cycle
    // would make impossible.
    const state = new Map<string, 'open' | 'done'>();
    const visit = (p: LockedPackage, path: string[]) => {
        if (state.get(p.hash) === 'done') return;
        if (state.get(p.hash) === 'open')
            bad('dependency-cycle', what, [...path, refKey(p)].join(' -> '));
        state.set(p.hash, 'open');
        for (const target of Object.values(p.dependencies))
            visit(byHash.get(target)!, [...path, refKey(p)]);
        state.set(p.hash, 'done');
    };
    for (const p of packages) visit(p, []);
    return lock;
}
