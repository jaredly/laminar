// Stage 8 of docs/plans/platforms-plan-phase6.md: distribution. Bundles (a canonical archive),
// a lockfile, a caller-side fetch shim and resolver, verification, cache integration and
// diamond dependencies. Everything is served from a local HTTP server bound to loopback, so no
// external network is involved; only the adapter-build gate needs a foreign toolchain, and it
// skips per missing toolchain (`LAMINAR_REQUIRE_DISTRIBUTION=1` makes it fail instead).
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawn } from 'node:child_process';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import {
    DistributionError,
    BlobCache,
    HASH_PATTERN,
    applicationSourceId,
    bundleSourceId,
    createDistributionHost,
    describeSplit,
    distributionFingerprint,
    explainDiagnostics,
    hashBytes,
    installProject,
    loadResolution,
    lockProject,
    lockedRequest,
    packBundle,
    packDirectory,
    parseLockfile,
    readLock,
    serializeLockfile,
    unpackBundle,
    verifyInstalled,
    withDistribution,
    type Lockfile,
} from '@/cli/distribution/index.ts';
import {
    buildArtifact,
    emitArtifact,
    emitProject,
    prepareProject,
    runProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import { runArtifact } from '@/src/boundary/index.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { tsTarget } from '@/src/backend/target.ts';
import { CompileError } from '@/src/frontend.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const fixtures = join(import.meta.dir, 'phase6-distribution');
const required = process.env.LAMINAR_REQUIRE_DISTRIBUTION === '1';

const roots: string[] = [];
const servers: Server[] = [];
afterAll(async () => {
    for (const server of servers.splice(0)) {
        server.closeAllConnections?.();
        await new Promise<void>((done) => server.close(() => done()));
    }
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tmp = (prefix: string): string => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
};

// ---------------------------------------------------------------------------------------------
// Bundles under test. The platform is the author walkthrough's step 2 (Console, Random, Env; a C,
// a Go and a ts-node adapter) plus a package manifest; `restricted` is the platform a library can
// pin. The libraries are the fixtures under phase6-distribution/libs.

type Bundle = { readonly bytes: Uint8Array; readonly hash: string };
const bundleOf = (directory: string): Bundle => {
    const bytes = packDirectory(directory);
    return { bytes, hash: hashBytes(bytes) };
};
const platformBundle = (source: string, id: string, version: string): Bundle => {
    const copy = join(tmp('laminar-dist-platform-'), 'platform');
    cpSync(source, copy, { recursive: true });
    writeFileSync(
        join(copy, 'laminar-package.json'),
        JSON.stringify({ schemaVersion: 1, id, version, kind: 'platform' }),
    );
    return bundleOf(copy);
};

const WALKTHROUGH = { id: 'local:author-walkthrough', version: '2.0.0' } as const;
const bundles = {
    'platform.lmb': platformBundle(
        join(repoRoot, 'examples/platforms/author-walkthrough/step2'),
        WALKTHROUGH.id,
        WALKTHROUGH.version,
    ),
    'restricted.lmb': platformBundle(
        join(repoRoot, 'examples/platforms/restricted/platform'),
        'local:restricted',
        '1.0.0',
    ),
    'shared1.lmb': bundleOf(join(fixtures, 'libs/shared-1')),
    'shared2.lmb': bundleOf(join(fixtures, 'libs/shared-2')),
    'a.lmb': bundleOf(join(fixtures, 'libs/a')),
    'b.lmb': bundleOf(join(fixtures, 'libs/b')),
    'bsplit.lmb': bundleOf(join(fixtures, 'libs/b-split')),
    'fsreport.lmb': bundleOf(join(fixtures, 'libs/fsreport')),
} satisfies Record<string, Bundle>;
type BundleName = keyof typeof bundles;

/** A static server for the bundles. `files` may be edited to serve something else. */
type Served = {
    readonly url: (name: BundleName) => string;
    readonly files: Record<string, Uint8Array>;
    readonly hits: string[];
    stop(): Promise<void>;
};
async function serve(): Promise<Served> {
    const files: Record<string, Uint8Array> = Object.fromEntries(
        Object.entries(bundles).map(([name, bundle]) => [name, bundle.bytes]),
    );
    const hits: string[] = [];
    const server = createServer((request, response) => {
        hits.push(request.url ?? '');
        const body = files[(request.url ?? '').slice(1)];
        if (!body) {
            response.statusCode = 404;
            response.end('not found');
            return;
        }
        response.setHeader('content-type', 'application/octet-stream');
        response.end(Buffer.from(body));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    return {
        url: (name) => `http://127.0.0.1:${port}/${name}`,
        files,
        hits,
        stop: () =>
            new Promise<void>((done) => {
                server.closeAllConnections?.();
                server.close(() => done());
            }),
    };
}

type Dependency = readonly [alias: string, id: string, version: string, bundle: BundleName];
type Spec = {
    platform: readonly [id: string, version: string, bundle: BundleName];
    dependencies: readonly Dependency[];
    /** Extra `id@version` sources that are only reachable through other packages. */
    transitive: readonly (readonly [id: string, version: string, bundle: BundleName])[];
    app: 'hello' | 'diamond' | 'both';
};
const WALKTHROUGH_PLATFORM = [WALKTHROUGH.id, WALKTHROUGH.version, 'platform.lmb'] as const;
const HELLO: Spec = {
    platform: WALKTHROUGH_PLATFORM,
    dependencies: [],
    transitive: [],
    app: 'hello',
};
const DIAMOND: Spec = {
    platform: WALKTHROUGH_PLATFORM,
    dependencies: [
        ['a', 'acme/a', '1.0.0', 'a.lmb'],
        ['b', 'acme/b', '1.0.0', 'b.lmb'],
    ],
    transitive: [['acme/shared', '1.0.0', 'shared1.lmb']],
    app: 'diamond',
};
const SPLIT: Spec = {
    platform: WALKTHROUGH_PLATFORM,
    dependencies: [
        ['a', 'acme/a', '1.0.0', 'a.lmb'],
        ['b', 'acme/b', '1.1.0', 'bsplit.lmb'],
    ],
    transitive: [
        ['acme/shared', '1.0.0', 'shared1.lmb'],
        ['acme/shared', '1.1.0', 'shared2.lmb'],
    ],
    app: 'diamond',
};
// Both libraries loaded, no value crosses between them: this checks even when the hashes differ.
const SPLIT_BOTH: Spec = { ...SPLIT, app: 'both' };

/** Write `laminar.json` and the application into a fresh project directory. */
function writeProject(spec: Spec, served: Served, root = tmp('laminar-dist-project-')): string {
    const directory = join(root, 'project');
    mkdirSync(directory, { recursive: true });
    const sources: Record<string, string> = {
        [`${spec.platform[0]}@${spec.platform[1]}`]: served.url(spec.platform[2]),
    };
    for (const [, id, version, bundle] of spec.dependencies)
        sources[`${id}@${version}`] = served.url(bundle);
    for (const [id, version, bundle] of spec.transitive)
        sources[`${id}@${version}`] = served.url(bundle);
    writeFileSync(
        join(directory, 'laminar.json'),
        JSON.stringify({
            schemaVersion: 1,
            platform: { id: spec.platform[0], version: spec.platform[1] },
            dependencies: Object.fromEntries(
                spec.dependencies.map(([alias, id, version]) => [alias, { id, version }]),
            ),
            sources,
        }),
    );
    cpSync(join(fixtures, 'apps', `${spec.app}.lm`), join(directory, 'main.lm'));
    return directory;
}

const options = (cache: string, extra: { offline?: boolean } = {}) => ({
    cacheDirectory: cache,
    ...extra,
});

/** A locked and installed project. */
async function locked(spec: Spec, served: Served) {
    const cache = tmp('laminar-dist-cache-');
    const directory = writeProject(spec, served);
    const { lock } = await lockProject(directory, options(cache));
    await installProject(directory, options(cache));
    return { directory, cache, lock };
}

async function failure(run: () => unknown | Promise<unknown>): Promise<DistributionError> {
    try {
        await run();
    } catch (error) {
        expect(error).toBeInstanceOf(DistributionError);
        return error as DistributionError;
    }
    throw new Error('expected a DistributionError');
}

// ---------------------------------------------------------------------------------------------
// Preparing an application the way the CLI does for a locked project.

type Target = 'native' | 'go' | 'ts';
const fixedTarget = {
    native: () => cNativeTarget,
    go: () => goNativeTarget,
    ts: () => tsTarget('phase6-distribution'),
} as const;

function prepare(directory: string, target: Target, toolchainFree = true) {
    const resolution = loadResolution(directory);
    const file = join(directory, 'main.lm');
    const text = readFileSync(file, 'utf8');
    const request = lockedRequest(resolution, {
        file,
        text,
        target,
        typeErrors: 'strict',
        ...(toolchainFree || target === 'ts'
            ? { resolveTarget: fixedTarget[target] }
            : { resolveTarget: () => detectTarget(target) }),
    } as unknown as PlatformProjectRequest);
    return { resolution, project: withDistribution(prepareProject(request), resolution) };
}

function diagnostics(run: () => unknown, resolution?: ReturnType<typeof loadResolution>) {
    try {
        run();
    } catch (error) {
        expect(error).toBeInstanceOf(CompileError);
        return resolution
            ? explainDiagnostics(error as CompileError, resolution)
            : (error as CompileError);
    }
    throw new Error('expected a CompileError');
}

// =============================================================================================
// 1. The archive format

describe('bundle archive', () => {
    const files = [
        { path: 'b/two.txt', bytes: new TextEncoder().encode('two') },
        { path: 'a.txt', bytes: new TextEncoder().encode('one') },
        { path: 'b/Ünï.lm', bytes: new Uint8Array([0, 1, 2, 255]) },
        { path: 'empty', bytes: new Uint8Array() },
    ];

    it('is deterministic: the order of files does not matter and the hash identifies the content', () => {
        const forward = packBundle(files);
        const backward = packBundle([...files].reverse());
        expect(hashBytes(forward)).toBe(hashBytes(backward));
        expect(hashBytes(forward)).toMatch(HASH_PATTERN);
        const text = new TextDecoder().decode(forward.subarray(0, 40));
        expect(text.startsWith('laminar-bundle 1\nfile 3 a.txt\n')).toBe(true);
        const read = unpackBundle(forward);
        expect(read.map((f) => f.path)).toEqual(['a.txt', 'b/two.txt', 'b/Ünï.lm', 'empty']);
        expect([...read[2]!.bytes]).toEqual([0, 1, 2, 255]);
        // One byte of content changes the hash.
        const other = packBundle(
            files.map((f) =>
                f.path === 'a.txt' ? { ...f, bytes: new TextEncoder().encode('One') } : f,
            ),
        );
        expect(hashBytes(other)).not.toBe(hashBytes(forward));
    });

    it('packing the same directory twice gives identical bytes, and no metadata is recorded', () => {
        const directory = join(fixtures, 'libs/a');
        expect(hashBytes(packDirectory(directory))).toBe(hashBytes(packDirectory(directory)));
        expect(bundles['a.lmb'].hash).toBe(hashBytes(packDirectory(directory)));
        const text = new TextDecoder().decode(bundles['a.lmb'].bytes);
        expect(text).not.toMatch(/mtime|uid|mode|\d{10}/);
    });

    const bytesOf = (text: string) => new TextEncoder().encode(text);
    const refusals: [string, Uint8Array, RegExp][] = [
        ['a bad magic line', bytesOf('laminar-bundle 2\nend\n'), /bad magic/],
        ['a missing end marker', bytesOf('laminar-bundle 1\nfile 1 a\nx\n'), /truncated/],
        ['trailing bytes', bytesOf('laminar-bundle 1\nend\nx'), /trailing bytes/],
        [
            'a size with a leading zero',
            bytesOf('laminar-bundle 1\nfile 01 a\nx\nend\n'),
            /malformed entry/,
        ],
        ['a missing terminator', bytesOf('laminar-bundle 1\nfile 1 a\nxyend\n'), /terminator/],
        [
            'entries out of order',
            bytesOf('laminar-bundle 1\nfile 1 b\nx\nfile 1 a\nx\nend\n'),
            /not strictly sorted/,
        ],
        [
            'a duplicate entry',
            bytesOf('laminar-bundle 1\nfile 1 a\nx\nfile 1 a\nx\nend\n'),
            /not strictly sorted/,
        ],
        ['an absolute path', bytesOf('laminar-bundle 1\nfile 1 /etc/passwd\nx\nend\n'), /absolute/],
        ['a parent component', bytesOf('laminar-bundle 1\nfile 1 ../x\nx\nend\n'), /navigation/],
        ['a backslash', bytesOf('laminar-bundle 1\nfile 1 a\\b\nx\nend\n'), /backslash/],
        ['a colon', bytesOf('laminar-bundle 1\nfile 1 C:x\nx\nend\n'), /colon/],
        [
            'paths that differ only by case',
            bytesOf('laminar-bundle 1\nfile 1 A\nx\nfile 1 a\nx\nend\n'),
            /differ only by case/,
        ],
        [
            'a file that is also a directory',
            bytesOf('laminar-bundle 1\nfile 1 a\nx\nfile 1 a/b\nx\nend\n'),
            /both a file and a directory/,
        ],
        ['a size beyond the data', bytesOf('laminar-bundle 1\nfile 99 a\nx\nend\n'), /truncated/],
    ];
    for (const [name, input, pattern] of refusals)
        it(`refuses ${name}`, () => {
            let error: unknown;
            try {
                unpackBundle(input);
            } catch (e) {
                error = e;
            }
            expect(error).toBeInstanceOf(DistributionError);
            expect((error as DistributionError).code).toBe('distribution/bad-archive');
            expect((error as DistributionError).message).toMatch(pattern);
        });

    it('ignores laminar_generated directories at any depth', () => {
        const dirty = tmp('laminar-dist-generated-');
        const clean = tmp('laminar-dist-generated-clean-');
        for (const root of [dirty, clean]) {
            writeFileSync(join(root, 'a.txt'), 'one');
            mkdirSync(join(root, 'laminar_generated'));
            writeFileSync(join(root, 'laminar_generated/program.ts'), 'derived');
            mkdirSync(join(root, 'host/go/laminar_generated/bindings'), { recursive: true });
            writeFileSync(join(root, 'host/go/laminar_generated/bindings/bindings.go'), 'derived');
            // A sibling directory whose name merely starts the same way is still content.
            mkdirSync(join(root, 'host/go/laminar_generatedish'));
            writeFileSync(join(root, 'host/go/laminar_generatedish/note.txt'), 'note');
        }
        rmSync(join(clean, 'laminar_generated'), { recursive: true });
        rmSync(join(clean, 'host/go/laminar_generated'), { recursive: true });
        const dirtyFiles = unpackBundle(packDirectory(dirty)).map((file) => file.path);
        expect(dirtyFiles).not.toContain('laminar_generated/program.ts');
        expect(dirtyFiles.some((path) => path.startsWith('host/go/laminar_generated/'))).toBe(
            false,
        );
        expect(dirtyFiles).toContain('host/go/laminar_generatedish/note.txt');
        expect(hashBytes(packDirectory(dirty))).toBe(hashBytes(packDirectory(clean)));
    });

    it('refuses to pack unsafe paths, symlinks and archives over the limits', () => {
        expect(() => packBundle([{ path: '../escape', bytes: new Uint8Array() }])).toThrow(
            /navigation/,
        );
        expect(() =>
            packBundle([
                { path: 'a', bytes: new Uint8Array() },
                { path: 'a', bytes: new Uint8Array() },
            ]),
        ).toThrow(/duplicate/);
        const directory = tmp('laminar-dist-symlink-');
        writeFileSync(join(directory, 'real.txt'), 'x');
        symlinkSync(join(directory, 'real.txt'), join(directory, 'link.txt'));
        expect(() => packDirectory(directory)).toThrow(/not a regular file/);
        expect(() =>
            unpackBundle(packBundle(files), { maxEntries: 2, maxTotalBytes: 100 }),
        ).toThrow(/more than 2 entries/);
        expect(() => unpackBundle(packBundle(files), { maxEntries: 10, maxTotalBytes: 3 })).toThrow(
            /exceed 3 bytes/,
        );
    });
});

// =============================================================================================
// 2. The lockfile

describe('lockfile', () => {
    const h = (n: number) => `sha256:${String(n).repeat(64)}`;
    const entry = (n: number, extra: object = {}) => ({
        id: `acme/p${n}`,
        version: '1.0.0',
        kind: 'library',
        hash: h(n),
        source: `p${n}.lmb`,
        dependencies: {},
        ...extra,
    });
    const platform = {
        id: 'local:pf',
        version: '1.0.0',
        kind: 'platform',
        hash: h(9),
        source: 'pf.lmb',
        dependencies: {},
    };
    const text = (value: object) =>
        JSON.stringify({ lockfileVersion: 1, platform: h(9), dependencies: {}, ...value });
    const refused = (value: object, pattern: RegExp) => {
        let error: unknown;
        try {
            parseLockfile(text(value));
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(DistributionError);
        expect((error as DistributionError).message).toMatch(pattern);
        return (error as DistributionError).code;
    };

    it('serializes canonically and round-trips', () => {
        const lock = parseLockfile(
            text({
                dependencies: { z: h(2), a: h(1) },
                packages: [entry(2), platform, entry(1, { dependencies: { dep: h(2) } })],
            }),
        );
        const out = serializeLockfile(lock);
        expect(out.endsWith('}\n')).toBe(true);
        expect(Object.keys(lock.dependencies)).toEqual(['a', 'z']);
        expect(lock.packages.map((p) => p.id)).toEqual(['acme/p1', 'acme/p2', 'local:pf']);
        expect(serializeLockfile(parseLockfile(out))).toBe(out);
    });

    it('refuses a missing entry, a cycle, bad hashes, unknown fields and kind confusion', () => {
        // A hash that no entry carries.
        expect(refused({ dependencies: { x: h(7) }, packages: [platform] }, /no lock entry/)).toBe(
            'distribution/bad-lockfile',
        );
        expect(
            refused(
                { packages: [platform, entry(1, { dependencies: { d: h(7) } })] },
                /no lock entry/,
            ),
        ).toBe('distribution/bad-lockfile');
        expect(
            refused(
                {
                    packages: [
                        platform,
                        entry(1, { dependencies: { d: h(2) } }),
                        entry(2, { dependencies: { d: h(1) } }),
                    ],
                },
                /acme\/p1@1.0.0 -> acme\/p2@1.0.0 -> acme\/p1@1.0.0/,
            ),
        ).toBe('distribution/dependency-cycle');
        refused({ packages: [platform, entry(1, { hash: 'sha256:ABC' })] }, /sha256:/);
        refused({ packages: [platform, { ...entry(1), extra: true }] }, /unknown field "extra"/);
        refused({ packages: [platform, entry(1), entry(1, { id: 'acme/other' })] }, /listed twice/);
        refused({ platform: h(1), packages: [platform, entry(1)] }, /must refer to a platform/);
        refused({ dependencies: { d: h(9) }, packages: [platform] }, /must refer to a library/);
        refused({ packages: [platform, entry(1, { version: '^1' })] }, /exact semantic version/);
        expect(() => parseLockfile('{"lockfileVersion": 2}')).toThrow(/lockfileVersion/);
        expect(() => parseLockfile('not json')).toThrow(/invalid JSON/);
    });
});

// =============================================================================================
// 3. Locking and installing from a local static HTTP server

describe('lock and install', () => {
    it('writes a lockfile with id, version, hash and dependency edges, the same bytes every time', async () => {
        const served = await serve();
        const first = await locked(DIAMOND, served);
        const lock = first.lock;
        expect(lock.platform).toBe(bundles['platform.lmb'].hash);
        expect(lock.dependencies).toEqual({ a: bundles['a.lmb'].hash, b: bundles['b.lmb'].hash });
        const byId = (id: string) => lock.packages.find((p) => p.id === id)!;
        expect(byId('acme/a')).toMatchObject({
            version: '1.0.0',
            kind: 'library',
            hash: bundles['a.lmb'].hash,
            source: served.url('a.lmb'),
            dependencies: { shared: bundles['shared1.lmb'].hash },
        });
        expect(byId('acme/shared').dependencies).toEqual({});
        expect(byId('local:author-walkthrough').kind).toBe('platform');
        expect(lock.packages).toHaveLength(4);
        const onDisk = readFileSync(join(first.directory, 'laminar.lock.json'), 'utf8');
        expect(onDisk).toBe(serializeLockfile(parseLockfile(onDisk)));
        // The same inputs, a different project directory and cache: identical lockfile bytes.
        const second = await locked(DIAMOND, served);
        expect(readFileSync(join(second.directory, 'laminar.lock.json'), 'utf8')).toBe(onDisk);
    });

    it('fetches over HTTP once, installs verified trees and restores them from the cache offline', async () => {
        const served = await serve();
        const project = await locked(DIAMOND, served);
        const lockHits = served.hits.length;
        expect(lockHits).toBe(4);
        // Installed layout: the platform at a fixed path, libraries by content hash.
        const modules = join(project.directory, 'laminar_modules');
        expect(existsSync(join(modules, 'platform/platform.lm'))).toBe(true);
        for (const name of ['a.lmb', 'b.lmb', 'shared1.lmb'] as const)
            expect(existsSync(join(modules, 'store', bundles[name].hash.slice(7)))).toBe(true);
        expect(verifyInstalled(project.directory).packages).toHaveLength(4);

        // A fresh project from the lockfile alone, offline, with a copy of the cache.
        await served.stop();
        const copy = join(tmp('laminar-dist-offline-'), 'project');
        mkdirSync(copy);
        cpSync(join(project.directory, 'laminar.lock.json'), join(copy, 'laminar.lock.json'));
        cpSync(join(project.directory, 'main.lm'), join(copy, 'main.lm'));
        const cacheCopy = tmp('laminar-dist-cache-copy-');
        cpSync(project.cache, cacheCopy, { recursive: true });
        const result = await installProject(copy, options(cacheCopy, { offline: true }));
        expect(result.fetched).toEqual([]);
        expect(result.fromCache).toHaveLength(4);
        expect(served.hits).toHaveLength(lockHits);
        expect(hashBytes(packDirectory(join(copy, 'laminar_modules/platform')))).toBe(
            bundles['platform.lmb'].hash,
        );

        // Without the cache an offline install names what is missing.
        const empty = await failure(() =>
            installProject(copy, options(tmp('laminar-dist-empty-'), { offline: true })),
        );
        expect(empty.code).toBe('distribution/offline-miss');
        expect(empty.message).toMatch(/not in the cache/);
    });

    it('removes installed packages the lock no longer lists and replaces edited trees', async () => {
        const served = await serve();
        const project = await locked(DIAMOND, served);
        const stale = join(project.directory, 'laminar_modules/store', 'f'.repeat(64));
        mkdirSync(stale, { recursive: true });
        writeFileSync(join(stale, 'Junk.lm'), 'x');
        const edited = join(project.directory, 'laminar_modules/platform/Console.lm');
        writeFileSync(edited, readFileSync(edited, 'utf8') + '\n// edited\n');
        const bad = await failure(() => verifyInstalled(project.directory));
        expect(bad.code).toBe('distribution/installed-tampered');
        await installProject(project.directory, options(project.cache, { offline: true }));
        expect(existsSync(stale)).toBe(false);
        expect(readFileSync(edited, 'utf8')).not.toContain('// edited');
        expect(verifyInstalled(project.directory).packages).toHaveLength(4);
    });

    it('a library pinned to another platform identity is refused with both identities named', async () => {
        const served = await serve();
        const pinned: Spec = {
            platform: ['local:restricted', '1.0.0', 'restricted.lmb'],
            dependencies: [['report', 'acme/fsreport', '1.0.0', 'fsreport.lmb']],
            transitive: [],
            app: 'hello',
        };
        // Accepted under the platform it names.
        const ok = await locked(pinned, served);
        expect(ok.lock.packages.find((p) => p.id === 'acme/fsreport')!.platform).toBe(
            'local:restricted',
        );
        // Refused under another, at lock time and again when a lockfile is hand-edited.
        const wrong: Spec = { ...pinned, platform: WALKTHROUGH_PLATFORM };
        const directory = writeProject(wrong, served);
        const error = await failure(() =>
            lockProject(directory, options(tmp('laminar-dist-cache-'))),
        );
        expect(error.code).toBe('distribution/platform-mismatch');
        expect(error.message).toContain('local:restricted');
        expect(error.message).toContain('local:author-walkthrough');
        expect(error.message).toContain('acme/fsreport@1.0.0');
    });
});

// =============================================================================================
// 4. Verification: a changed byte fails before anything is checked

describe('verification', () => {
    const flip = (bytes: Uint8Array, at: number): Uint8Array => {
        const copy = bytes.slice();
        copy[at] = copy[at]! ^ 1;
        return copy;
    };

    it('one changed byte of a served bundle fails on the hash, wherever the byte is', async () => {
        const served = await serve();
        const cache = tmp('laminar-dist-cache-');
        const directory = writeProject(DIAMOND, served);
        await lockProject(directory, options(cache));
        const original = bundles['a.lmb'].bytes;
        const cacheDirectory = tmp('laminar-dist-cache-tamper-');
        // Header, a manifest byte and a source byte, and the last byte of the end marker: each is a
        // different failure if it were parsed (bad archive, bad manifest, a different program), and
        // each must be reported as the hash mismatch, because nothing is read before that check.
        const positions = [3, 40, Math.floor(original.length / 2), original.length - 2];
        for (const at of positions) {
            served.files['a.lmb'] = flip(original, at);
            const error = await failure(() => installProject(directory, options(cacheDirectory)));
            expect(error.code).toBe('distribution/hash-mismatch');
            expect(error.message).toContain(bundles['a.lmb'].hash);
            expect(error.message).toContain('refusing to unpack');
        }
        // Nothing was cached, extracted or parsed for the bad bundle.
        expect(
            existsSync(join(directory, 'laminar_modules/store', bundles['a.lmb'].hash.slice(7))),
        ).toBe(false);
        expect(new BlobCache(cacheDirectory).has(hashBytes(flip(original, 3)))).toBe(false);
        // The same bytes with a different but internally consistent bundle (a valid archive of other
        // content) are refused just as well: validity is not identity.
        served.files['a.lmb'] = bundles['b.lmb'].bytes;
        const swapped = await failure(() => installProject(directory, options(cacheDirectory)));
        expect(swapped.code).toBe('distribution/hash-mismatch');
        // Restored bytes install.
        served.files['a.lmb'] = original;
        await installProject(directory, options(cacheDirectory));
        expect(verifyInstalled(directory).packages).toHaveLength(4);
    });

    it('a tampered cache entry is an error naming the entry, not a silent miss', async () => {
        const served = await serve();
        const project = await locked(HELLO, served);
        const path = new BlobCache(project.cache).pathOf(bundles['platform.lmb'].hash);
        const bytes = readFileSync(path);
        writeFileSync(path, flip(bytes, 5));
        const error = await failure(() =>
            installProject(project.directory, options(project.cache, { offline: true })),
        );
        expect(error.code).toBe('distribution/hash-mismatch');
        expect(error.message).toContain(path);
    });

    it('a missing lock entry, a missing lockfile and an unlocked import are errors', async () => {
        const served = await serve();
        const project = await locked(DIAMOND, served);
        const path = join(project.directory, 'laminar.lock.json');
        const text = readFileSync(path, 'utf8');
        // Remove the entry of the shared dependency: A and B now point at a hash with no entry.
        const lock = JSON.parse(text);
        lock.packages = lock.packages.filter((p: { id: string }) => p.id !== 'acme/shared');
        writeFileSync(path, JSON.stringify(lock));
        const stale = await failure(() => readLock(project.directory));
        expect(stale.code).toBe('distribution/bad-lockfile');
        expect(stale.message).toMatch(/no lock entry/);
        writeFileSync(path, text);
        // No lockfile at all: an unlocked package cannot be used.
        rmSync(path);
        expect((await failure(() => loadResolution(project.directory))).code).toBe(
            'distribution/missing-lock',
        );
        writeFileSync(path, text);
        // A lock that names a package whose bundle contents disagree with it.
        const mismatch = JSON.parse(text);
        const a = mismatch.packages.find((p: { id: string }) => p.id === 'acme/a');
        const b = mismatch.packages.find((p: { id: string }) => p.id === 'acme/b');
        a.dependencies = { shared: b.hash };
        writeFileSync(path, JSON.stringify(mismatch));
        const crossed = await failure(() =>
            installProject(project.directory, options(project.cache, { offline: true })),
        );
        expect(crossed.code).toBe('distribution/lock-stale');
        expect(crossed.message).toMatch(
            /dependency shared wants acme\/shared@1\.0\.0, the lock has acme\/b@1\.0\.0/,
        );
        writeFileSync(path, text);
        // An application importing a package its lock does not declare.
        writeFileSync(
            join(project.directory, 'main.lm'),
            readFileSync(join(project.directory, 'main.lm'), 'utf8').replace(
                'deps/a/A',
                'deps/zzz/A',
            ),
        );
        const unlocked = diagnostics(() => prepare(project.directory, 'ts'));
        expect(unlocked.message).toContain('has no dependency "zzz"');
        expect(unlocked.message).toContain('declared: a, b');
    });

    it('an edited installed tree is refused before the application is checked', async () => {
        const served = await serve();
        const project = await locked(DIAMOND, served);
        const store = join(
            project.directory,
            'laminar_modules/store',
            bundles['shared1.lmb'].hash.slice(7),
            'Shared.lm',
        );
        writeFileSync(store, readFileSync(store, 'utf8').replace('Token(Int)', 'Token(Int, Int)'));
        const error = await failure(() => prepare(project.directory, 'ts'));
        expect(error.code).toBe('distribution/installed-tampered');
        // install restores it.
        await installProject(project.directory, options(project.cache, { offline: true }));
        expect(() => prepare(project.directory, 'ts')).not.toThrow();
    });

    it('a bundle whose manifest disagrees with what asked for it is refused', async () => {
        const served = await serve();
        const cache = tmp('laminar-dist-cache-');
        // The source for shared 1.0.0 serves the 1.1.0 bundle.
        const directory = writeProject(DIAMOND, served);
        const json = JSON.parse(readFileSync(join(directory, 'laminar.json'), 'utf8'));
        json.sources['acme/shared@1.0.0'] = served.url('shared2.lmb');
        writeFileSync(join(directory, 'laminar.json'), JSON.stringify(json));
        const error = await failure(() => lockProject(directory, options(cache)));
        expect(error.code).toBe('distribution/manifest-mismatch');
        // A platform bundle whose platform.json declares another id.
        const copy = join(tmp('laminar-dist-platform-'), 'platform');
        cpSync(join(repoRoot, 'examples/platforms/author-walkthrough/step2'), copy, {
            recursive: true,
        });
        writeFileSync(
            join(copy, 'laminar-package.json'),
            JSON.stringify({
                schemaVersion: 1,
                id: 'local:other',
                version: '2.0.0',
                kind: 'platform',
            }),
        );
        served.files['platform.lmb'] = packDirectory(copy);
        const mismatch = await failure(() =>
            lockProject(directory, options(tmp('laminar-dist-cache-'))),
        );
        expect(mismatch.code).toBe('distribution/id-mismatch');
    });
});

// =============================================================================================
// 5. Identity and cache keys

describe('identity and build keys', () => {
    it('the extraction, project and cache locations never reach identity or keys', async () => {
        const served = await serve();
        const one = await locked(DIAMOND, served);
        const two = await locked(DIAMOND, served);
        expect(one.directory).not.toBe(two.directory);
        const emitted = (project: { directory: string }, name: string, cache: string) => {
            const { project: prepared } = prepare(project.directory, 'ts');
            const boundary = emitProject(prepared);
            const artifact = emitArtifact(prepared, {
                destination: join(dirname(project.directory), name),
                cache: { mode: 'enabled', directory: cache },
            });
            return { prepared, boundary, artifact };
        };
        const sharedCache = tmp('laminar-dist-build-cache-');
        const a = emitted(one, 'out', sharedCache);
        const b = emitted(two, 'out', sharedCache);
        expect(a.boundary.abiFingerprint).toBe(b.boundary.abiFingerprint);
        expect(a.boundary.loweringFingerprint).toBe(b.boundary.loweringFingerprint);
        expect(a.prepared.fingerprints).toEqual(b.prepared.fingerprints);
        expect(a.artifact.assemblyFingerprint).toBe(b.artifact.assemblyFingerprint);
        expect(a.artifact.description.files.map((f) => [f.path, f.sha256])).toEqual(
            b.artifact.description.files.map((f) => [f.path, f.sha256]),
        );
        // The second project, at another path, restores the first one's build.
        expect(a.artifact.cacheStatus).toBe('miss');
        expect(b.artifact.cacheStatus).toBe('hit');
        // No location appears in any generated file.
        for (const [artifact, project] of [
            [a.artifact, one],
            [b.artifact, two],
        ] as const)
            for (const file of artifact.description.files) {
                const text = readFileSync(join(artifact.root, file.path), 'utf8');
                for (const place of [
                    project.directory,
                    dirname(project.directory),
                    basename(dirname(project.directory)),
                    project.cache,
                ])
                    expect(text).not.toContain(place);
            }
        // Application sources are identified by their path below the project, libraries and
        // the platform by content and declared id.
        const resolution = loadResolution(one.directory);
        expect(applicationSourceId(resolution, join(one.directory, 'main.lm'))).toBe('app:main.lm');
        expect(a.prepared.root.id).toBe('app:main.lm');
    });

    it('cache keys include the content hash of every package', async () => {
        const served = await serve();
        const diamond = await locked(DIAMOND, served);
        const split = await locked(SPLIT_BOTH, served);
        const base = prepare(diamond.directory, 'ts').project;
        const fingerprint = (project: typeof base) =>
            project.fingerprints.find((f) => f.id === 'distribution')!.fingerprint;
        expect(fingerprint(base)).toMatch(/^[0-9a-f]{64}$/);
        // The fingerprint moves when only a hash changes (the entries below are otherwise equal).
        const lock: Lockfile = diamond.lock;
        const bumped: Lockfile = {
            ...lock,
            packages: lock.packages.map((p) =>
                p.id === 'acme/shared' ? { ...p, hash: `sha256:${'0'.repeat(64)}` } : p,
            ),
        };
        expect(distributionFingerprint(bumped).fingerprint).not.toBe(
            distributionFingerprint(lock).fingerprint,
        );
        const platformBumped: Lockfile = {
            ...lock,
            platform: `sha256:${'1'.repeat(64)}`,
            packages: lock.packages.map((p) =>
                p.kind === 'platform' ? { ...p, hash: `sha256:${'1'.repeat(64)}` } : p,
            ),
        };
        expect(distributionFingerprint(platformBumped).fingerprint).not.toBe(
            distributionFingerprint(lock).fingerprint,
        );
        // A different library hash gives different build keys end to end.
        const other = prepare(split.directory, 'ts').project;
        expect(fingerprint(other)).not.toBe(fingerprint(base));
        expect(emitProject(other).loweringFingerprint).not.toBe(
            emitProject(base).loweringFingerprint,
        );
        // The platform-package fingerprint is a function of the platform's content alone, so the two
        // projects (same platform bundle, different libraries) agree on it.
        const platform = (directory: string) =>
            prepare(directory, 'ts').project.fingerprints.find((f) => f.id === 'platform-package')!
                .fingerprint;
        expect(platform(diamond.directory)).toBe(platform(split.directory));
    });

    it('the cause is the application source id: a path-named id still moves the keys (stage 0 V12)', () => {
        // The same sources in two roots. With the id the CLI uses without a lockfile (the real
        // path) the lowering key differs; with a root-relative id, as a locked project uses, it
        // does not. Platform sources never had the problem: their ids come from the declared id.
        const keys = (portable: boolean) =>
            [tmp('laminar-dist-root-'), tmp('laminar-dist-root-')].map((root) => {
                cpSync(
                    join(repoRoot, 'examples/platforms/author-walkthrough/step0'),
                    join(root, 'pf'),
                    { recursive: true },
                );
                mkdirSync(join(root, 'app'));
                const file = join(root, 'app/main.lm');
                const text =
                    'app { pf: platform "../pf" }\nimport pf.Console\nfn main() { Console.line("hi") }\n';
                writeFileSync(file, text);
                const project = prepareProject({
                    file,
                    text,
                    sourceId: portable ? 'app:main.lm' : file,
                    target: 'ts',
                    typeErrors: 'strict',
                    resolveTarget: fixedTarget.ts,
                });
                const emitted = emitProject(project);
                return [emitted.abiFingerprint, emitted.loweringFingerprint];
            });
        const [named1, named2] = keys(false);
        expect(named1![1]).not.toBe(named2![1]);
        const [portable1, portable2] = keys(true);
        expect(portable1).toEqual(portable2);
    });

    it('a locked project keeps the platform identity declared in the bundle', async () => {
        const served = await serve();
        const project = await locked(HELLO, served);
        const { project: prepared } = prepare(project.directory, 'ts');
        expect(prepared.platform.id).toBe('local:author-walkthrough');
        expect(prepared.packageRoot).toBe(
            realpathSync(join(project.directory, 'laminar_modules/platform')),
        );
    });
});

// =============================================================================================
// 6. Diamond dependencies

/** The source unit of `<Alias>.lm` inside a locked library, as the loader would hold it. */
function libraryFile(resolution: ReturnType<typeof loadResolution>, alias: string) {
    const pkg = resolution.byHash.get(resolution.lock.dependencies[alias]!)!;
    const root = resolution.roots.get(pkg.hash)!;
    const name = alias.toUpperCase();
    return { id: bundleSourceId(pkg, `${name}.lm`), path: join(root, `${name}.lm`), text: '' };
}

describe('diamond dependencies', () => {
    it('the same hash unifies nominal identity: one type, one source id', async () => {
        const served = await serve();
        const project = await locked(DIAMOND, served);
        const resolution = loadResolution(project.directory);
        expect(resolution.splits).toEqual([]);
        const host = createDistributionHost(resolution);
        const importer = (alias: string) => libraryFile(resolution, alias);
        const fromA = host.load({
            path: 'deps/shared/Shared',
            importer: importer('a')!,
            sourceRoot: project.directory,
        });
        const fromB = host.load({
            path: 'deps/shared/Shared',
            importer: importer('b')!,
            sourceRoot: project.directory,
        });
        expect(fromA.id).toBe(fromB.id);
        expect(fromA.id).toBe(`bundle/acme%2Fshared@${bundles['shared1.lmb'].hash}/Shared.lm`);
        // And the program built from it checks: A's token is B's argument.
        expect(() => prepare(project.directory, 'ts')).not.toThrow();
    });

    it('the same hash runs: a value made through one library is consumed through the other', async () => {
        const served = await serve();
        const project = await locked(DIAMOND, served);
        const { project: prepared } = prepare(project.directory, 'ts', false);
        const result = runProject(prepared, { cache: { mode: 'disabled' } });
        expect(result.stdout).toBe('value 8\n');
        expect(result.status).toBe(0);
    });

    it('different hashes stay distinct types, and the diagnostic says why', async () => {
        const served = await serve();
        const project = await locked(SPLIT, served);
        const resolution = loadResolution(project.directory);
        // The lock records both and says who needs which.
        expect(resolution.splits).toHaveLength(1);
        const split = resolution.splits[0]!;
        expect(split.id).toBe('acme/shared');
        expect(split.variants.map((v) => v.version)).toEqual(['1.0.0', '1.1.0']);
        expect(split.variants[0]!.requiredBy).toEqual(['acme/a@1.0.0 as "shared"']);
        expect(split.variants[1]!.requiredBy).toEqual(['acme/b@1.1.0 as "shared"']);
        // The libraries themselves are fine; the program that crosses their types is not.
        const host = createDistributionHost(resolution);
        const idFor = (alias: string) =>
            host.load({
                path: 'deps/shared/Shared',
                importer: libraryFile(resolution, alias),
                sourceRoot: project.directory,
            }).id;
        expect(idFor('a')).not.toBe(idFor('b'));
        const error = diagnostics(() => prepare(project.directory, 'ts'), resolution);
        expect(error.diagnostics[0]!.code).toBe('type-mismatch');
        const help = error.diagnostics[0]!.help.join('\n');
        expect(help).toContain('Package acme/shared is locked at 2 different hashes');
        expect(help).toContain('acme/shared@1.0.0');
        expect(help).toContain('acme/shared@1.1.0');
        expect(help).toContain('acme/a@1.0.0 as "shared"');
        expect(help).toContain('acme/b@1.1.0 as "shared"');
        expect(help).toBe(describeSplit(split));
        // Without the explanation the checker alone would say two same-named types differ.
        expect(
            diagnostics(() => prepare(project.directory, 'ts')).diagnostics[0]!.help.join('\n'),
        ).not.toContain('different hashes');
    });

    it('a library cannot reach into another package by path', async () => {
        const served = await serve();
        const project = await locked(DIAMOND, served);
        const resolution = loadResolution(project.directory);
        const host = createDistributionHost(resolution);
        const hashA = resolution.lock.dependencies.a!;
        const importer = libraryFile(resolution, 'a');
        const sharedRoot = resolution.roots.get(resolution.lock.dependencies.b!)!;
        // By relative path into a sibling package or the platform, and out of the package through deps.
        expect(() =>
            host.load({ path: '../../platform/Console', importer, sourceRoot: project.directory }),
        ).toThrow(/outside its package/);
        expect(() =>
            host.load({
                path: `../${basename(sharedRoot)}/B`,
                importer,
                sourceRoot: project.directory,
            }),
        ).toThrow(/outside its package|Invalid import path/);
        expect(() =>
            host.load({
                path: 'deps/shared/../../platform/Console',
                importer,
                sourceRoot: project.directory,
            }),
        ).toThrow(/escapes package/);
        // The application cannot import installed packages by path either.
        const app = { id: 'app:main.lm', path: join(project.directory, 'main.lm'), text: '' };
        expect(() =>
            host.load({
                path: `laminar_modules/store/${hashA.slice(7)}/A`,
                importer: app,
                sourceRoot: project.directory,
            }),
        ).toThrow(
            // A hash that starts with a digit is refused by its spelling first.
            /deps\/<alias>|Invalid import path/,
        );
    });
});

// =============================================================================================
// 7. Normal commands: the CLI mounts a locked project

describe('commands', () => {
    const bun = process.execPath;
    // Asynchronous: the bundle server lives in this process, so a blocking spawn would starve it.
    const run = (script: string, args: string[], env: Record<string, string> = {}) =>
        new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
            const child = spawn(bun, [join(repoRoot, script), ...args], {
                env: { ...process.env, ...env },
                // `laminar run` reads piped stdin to its end, so an open pipe would hang it.
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', (chunk) => (stdout += chunk));
            child.stderr.on('data', (chunk) => (stderr += chunk));
            child.on('close', (status) => done({ status, stdout, stderr }));
        });

    it('pack, hash, lock, install and verify through the dist command, then check and run', async () => {
        const served = await serve();
        const work = tmp('laminar-dist-cli-');
        const packed = join(work, 'a.lmb');
        const pack = await run('cli/dist.ts', ['pack', join(fixtures, 'libs/a'), '-o', packed]);
        expect(pack.status).toBe(0);
        expect(pack.stdout.split(' ')[0]).toBe(bundles['a.lmb'].hash);
        expect(readFileSync(packed).equals(Buffer.from(bundles['a.lmb'].bytes))).toBe(true);
        expect((await run('cli/dist.ts', ['hash', packed])).stdout.trim()).toBe(
            bundles['a.lmb'].hash,
        );

        const directory = writeProject(HELLO, served, work);
        const cache = join(work, 'cache');
        expect((await run('cli/dist.ts', ['lock', directory, '--cache-dir', cache])).status).toBe(
            0,
        );
        const install = await run('cli/dist.ts', ['install', directory, '--cache-dir', cache]);
        expect(install.stdout).toContain('1 packages (0 fetched, 1 from cache)');
        expect((await run('cli/dist.ts', ['verify', directory])).stdout).toContain(
            '1 packages verified',
        );

        const file = join(directory, 'main.lm');
        expect((await run('cli/laminar.ts', ['check', file])).stdout).toContain('main.lm: ok');
        const ran = await run('cli/laminar.ts', ['run', file, '--target', 'ts']);
        expect([ran.status, ran.stdout]).toEqual([0, 'hello from a locked platform\n']);

        // `laminar test` mounts the same host, with the same application id.
        const tested = join(directory, 'tested.lm');
        writeFileSync(
            tested,
            `${readFileSync(file, 'utf8')}\ntest "locked" {\n    assertEqual(1 + 1, 2)\n}\n`,
        );
        const testRun = await run('cli/laminar.ts', ['test', tested]);
        expect([testRun.status, testRun.stdout]).toEqual([0, expect.stringContaining('locked')]);

        // `check` refuses what a build would: the program's errors, and the adapter's.
        const wrong = join(directory, 'wrong.lm');
        writeFileSync(wrong, `${readFileSync(file, 'utf8')}\nfn extra() { 1 + "a" }\n`);
        expect((await run('cli/laminar.ts', ['check', wrong])).status).toBe(1);
        const manifest = join(directory, 'laminar_modules/platform/platform.json');
        const original = readFileSync(manifest, 'utf8');
        const edited = JSON.parse(original);
        edited.adapters['ts-node'].abiVersion = 99;
        writeFileSync(manifest, JSON.stringify(edited));
        const unsupported = lockedRequest(loadResolution(directory, { verify: false }), {
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target: 'ts',
            typeErrors: 'strict' as const,
        });
        expect(() => prepareProject(unsupported)).toThrow('Unsupported host ABI');
        writeFileSync(manifest, original);

        // An edited installed file stops every command before it checks the application.
        const console_ = join(directory, 'laminar_modules/platform/Console.lm');
        writeFileSync(console_, readFileSync(console_, 'utf8') + '\n');
        const tampered = await run('cli/laminar.ts', ['check', file]);
        expect(tampered.status).toBe(1);
        expect(tampered.stderr).toContain('distribution/installed-tampered');
        expect((await run('cli/dist.ts', ['verify', directory])).status).toBe(2);
    });

    it('install against a server that serves one changed byte fails on the hash and writes nothing', async () => {
        const served = await serve();
        const work = tmp('laminar-dist-cli-');
        const directory = writeProject(HELLO, served, work);
        const cache = join(work, 'cache');
        expect((await run('cli/dist.ts', ['lock', directory, '--cache-dir', cache])).status).toBe(
            0,
        );
        const bytes = bundles['platform.lmb'].bytes.slice();
        bytes[bytes.length >> 1] ^= 1;
        served.files['platform.lmb'] = bytes;
        const fresh = join(work, 'fresh-cache');
        const install = await run('cli/dist.ts', ['install', directory, '--cache-dir', fresh]);
        expect(install.status).toBe(2);
        expect(install.stderr).toContain('distribution/hash-mismatch');
        expect(existsSync(join(directory, 'laminar_modules'))).toBe(false);
        expect(existsSync(fresh) ? readdirSync(fresh) : []).toEqual([]);
    });

    it('a project that was never installed fails on its missing platform directory', async () => {
        const served = await serve();
        const directory = writeProject(DIAMOND, served);
        const result = await run('cli/laminar.ts', ['check', join(directory, 'main.lm')]);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(
            'Platform directory ./laminar_modules/platform does not exist',
        );
    });
});

// =============================================================================================
// 8. The gate: a pinned remote platform bundle builds reproducibly on every adapter

describe('pinned remote platform bundle', () => {
    const adapters: { target: Target; label: string }[] = [
        { target: 'ts', label: 'ts-node' },
        { target: 'native', label: 'c-native' },
        { target: 'go', label: 'go-native' },
    ];
    for (const { target, label } of adapters) {
        const available = target === 'ts' || backendAvailable(target);
        if (required && !available)
            throw new Error(`LAMINAR_REQUIRE_DISTRIBUTION=1 but ${label} has no toolchain`);
        it.skipIf(!available)(
            `builds reproducibly from the lockfile on ${label}, online and offline`,
            async () => {
                const served = await serve();
                // Machine one: lock and install over HTTP.
                const first = await locked(HELLO, served);
                const lockText = readFileSync(join(first.directory, 'laminar.lock.json'), 'utf8');
                // Machine two: only the lockfile and the application, a different location, offline,
                // from a copy of the cache.
                await served.stop();
                const second = join(tmp('laminar-dist-machine-two-'), 'work/project');
                mkdirSync(second, { recursive: true });
                writeFileSync(join(second, 'laminar.lock.json'), lockText);
                cpSync(join(first.directory, 'main.lm'), join(second, 'main.lm'));
                const cache = tmp('laminar-dist-machine-two-cache-');
                cpSync(first.cache, cache, { recursive: true });
                await installProject(second, options(cache, { offline: true }));

                const built = [first.directory, second].map((directory, i) => {
                    const { project } = prepare(directory, target, false);
                    const artifact = buildArtifact(project, {
                        destination: join(dirname(directory), `build-${i}`),
                        cache: { mode: 'disabled' },
                    });
                    const result = runArtifact(artifact, { args: [] });
                    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
                    return { artifact, result, project };
                });
                for (const { result } of built) {
                    expect(result.status).toBe(0);
                    expect(result.stdout).toBe('hello from a locked platform\n');
                }
                const [x, y] = built as [(typeof built)[number], (typeof built)[number]];
                expect(x.artifact.assemblyFingerprint).toBe(y.artifact.assemblyFingerprint);
                // Go and ts-node executables are byte-identical across the two machines. A C
                // executable is not byte-identical even when the same inputs are built twice in
                // one directory with the cache off (a linker property on this platform, found
                // while writing this test), so for C the staged sources, recipe and keys are
                // compared and the program's behavior above.
                const keepExecutables = target !== 'native';
                const staged = (b: typeof x) =>
                    b.artifact.description.files
                        .filter((f) => keepExecutables || f.role !== 'executable')
                        .map((f) => [f.path, f.sha256]);
                expect(staged(x)).toEqual(staged(y));
                expect(emitProject(x.project).loweringFingerprint).toBe(
                    emitProject(y.project).loweringFingerprint,
                );
            },
        );
    }
});

// =============================================================================================
// 9. The import boundary: no compiler-core module gains filesystem or network access

describe('compiler core stays free of filesystem and network access', () => {
    const src = join(repoRoot, 'src');
    const specifiers = (text: string) =>
        [...text.matchAll(/(?:\bfrom|\bimport\s*\(|\brequire\s*\()\s*['"]([^'"]+)['"]/g)].map(
            (m) => m[1]!,
        );
    const IO =
        /^(?:node:)?(?:fs|fs\/promises|http|https|http2|net|tls|dgram|dns|child_process|worker_threads|os|path|url|module|readline|stream|zlib|crypto)$|^bun$|^bun:/;

    function closure(entries: string[]): Map<string, string[]> {
        const seen = new Map<string, string[]>();
        const queue = entries.map((entry) => resolve(src, entry));
        while (queue.length) {
            const file = queue.pop()!;
            if (seen.has(file)) continue;
            const external: string[] = [];
            seen.set(file, external);
            for (const specifier of specifiers(readFileSync(file, 'utf8'))) {
                if (specifier.startsWith('.')) {
                    const target = resolve(dirname(file), specifier);
                    if (existsSync(target)) queue.push(target);
                } else external.push(specifier);
            }
        }
        return seen;
    }

    // What the compiler core is: the front end and checker, the module graph and package
    // authority, the boundary validation and the portable value/hash helpers. Emission,
    // assembly and the node-side project driver are separate (they already read and write files).
    const core = [
        'compiler-core.ts',
        'frontend.ts',
        'modules.ts',
        'platform/prepare.ts',
        'sources.ts',
        'module-path.ts',
        'stable-hash.ts',
        'boundary/validate.ts',
    ];

    it('no module reachable from the core imports a filesystem, network or process module', () => {
        const reachable = closure(core);
        expect(reachable.size).toBeGreaterThan(80);
        const offenders = [...reachable].flatMap(([file, external]) =>
            external.filter((s) => IO.test(s)).map((s) => `${relative(src, file)} imports ${s}`),
        );
        expect(offenders).toEqual([]);
        // Spot-check that the walk really follows imports through the checker and the loader.
        const names = [...reachable.keys()].map((f) => relative(src, f));
        for (const expected of [
            'modules.ts',
            'platform/prepare.ts',
            'module-check.ts',
            'frontend/identity.ts',
            'boundary/validate.ts',
        ])
            expect(names).toContain(expected);
        // The core is not allowed to know the node host or the distribution tooling either.
        for (const forbidden of [
            'module-filesystem.ts',
            'platform-project.ts',
            'node-host.ts',
            'build.ts',
        ])
            expect(names).not.toContain(forbidden);
    });

    it('nothing under src imports the distribution tooling or the cli, and only fetch.ts uses the network', () => {
        const files = (directory: string): string[] =>
            readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
                entry.isDirectory()
                    ? entry.name === 'node_modules'
                        ? []
                        : files(join(directory, entry.name))
                    : /\.(ts|tsx)$/.test(entry.name)
                      ? [join(directory, entry.name)]
                      : [],
            );
        for (const file of files(src))
            for (const specifier of specifiers(readFileSync(file, 'utf8')))
                expect([relative(src, file), /(?:^|\/)cli\/|distribution/.test(specifier)]).toEqual(
                    [relative(src, file), false],
                );
        // No source module under src performs a network operation at all.
        // A global `fetch(` call; private `#fetch(` methods and `x.fetch(` calls are not network use.
        const NETWORK =
            /(?<![.#\w])fetch\s*\(|node:(?:http|https|http2|net|tls|dgram|dns)\b|\bWebSocket\b|\bBun\.(?:serve|connect|listen)\b/;
        const networking = files(src).filter((file) => NETWORK.test(readFileSync(file, 'utf8')));
        expect(networking.map((f) => relative(src, f))).toEqual([]);
        // In the tooling the network belongs to one file.
        const tooling = join(repoRoot, 'cli/distribution');
        const users = readdirSync(tooling).filter((name) =>
            NETWORK.test(readFileSync(join(tooling, name), 'utf8')),
        );
        expect(users).toEqual(['fetch.ts']);
    });

    it('the loader hook is a ModuleHost, not a new capability', () => {
        // The only src change for distribution is the optional `moduleHost` request field, which
        // takes an object the caller built; the compiler never opens a path or a socket for it.
        const driver = readFileSync(join(src, 'platform-project.ts'), 'utf8');
        expect(driver).toContain('moduleHost?: ModuleHost');
        expect(driver).toContain('request.moduleHost ?? createFilesystemModuleHost()');
    });
});
