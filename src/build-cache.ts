/** Successful external builds only. Every caller owns its source and execution directory. */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
    chmodSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { arch, endianness, platform, release, tmpdir, version } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import type { TargetConfig } from './backend/target.ts';

import { EFFECT_INTERFACE_VERSION } from './effects.ts';
import { COMPILER_VERSION } from './compiler-version.ts';
const schema = 3;
const cHeaders = new Set([
    'assert.h',
    'ctype.h',
    'errno.h',
    'float.h',
    'inttypes.h',
    'limits.h',
    'math.h',
    'setjmp.h',
    'signal.h',
    'stdalign.h',
    'stdarg.h',
    'stdatomic.h',
    'stdbool.h',
    'poll.h',
    'termios.h',
    'unistd.h',
    'stddef.h',
    'stdint.h',
    'stdio.h',
    'stdlib.h',
    'string.h',
    'threads.h',
    'time.h',
    'uchar.h',
    'wchar.h',
    'wctype.h',
]);
const goImports = new Set(
    'bufio bytes context errors fmt io math net os os/exec runtime strconv strings sync time unsafe'.split(
        ' ',
    ),
);
function extraInputs(input: BuildCacheInput) {
    if (input.language === 'c') {
        if (
            /\b__(?:FILE|BASE_FILE|DATE|TIME|TIMESTAMP)__\b|\\\r?\n|%:|\?\?=/.test(input.source) ||
            input.flags.some((f) =>
                /^-(?:include|imacros|I|isystem|iquote|idirafter|B|fplugin|specs|Xclang)/.test(f),
            )
        )
            return true;
        // Accept only a complete literal include directive; macro/continued/commented forms bypass.
        return input.source
            .split('\n')
            .filter((line) => line.includes('#'))
            .some((line) => {
                const match = line.match(/^\s*#\s*include\s*<([^>]+)>\s*$/);
                return (
                    line.trim() !== '#define _POSIX_C_SOURCE 200809L' &&
                    (!match || !cHeaders.has(match[1]))
                );
            });
    }
    if (
        /"C"|\/\/go:embed|\/\/go:linkname/.test(input.source) ||
        /-(overlay|modfile|pkgdir|toolexec)(=|\s)/.test(input.env.GOFLAGS ?? '')
    )
        return true;
    const declarations =
        input.source.match(/\bimport\s*(?:\([^)]*\)|(?:(?:[\w.]+)\s+)?(?:"[^"\n]*"|`[^`]*`))/g) ??
        [];
    if ((input.source.match(/\bimport\b/g) ?? []).length !== declarations.length) return true;
    return declarations.some((d) =>
        [...d.matchAll(/["`]([^"`]+)["`]/g)].some((m) => !goImports.has(m[1])),
    );
}
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const stable = (value: unknown): string =>
    JSON.stringify(value, (_, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(
                  Object.keys(v)
                      .sort()
                      .map((k) => [k, v[k]]),
              )
            : v,
    );
export type BuildCacheInput = {
    source: string;
    language: 'c' | 'go';
    target?: TargetConfig;
    compiler: string;
    /** Exact compiler arguments, with ONLY harness-created paths replaced by fixed tokens. */
    flags: string[];
    env: NodeJS.ProcessEnv;
    output: string;
    /** Explicit per-build environment overrides are all fingerprinted, including wrapper variables. */
    environmentOverrides?: NodeJS.ProcessEnv;
    /** Wasm companions and builds with extra inputs are deliberately not cached. */
    bypass?: boolean;
    /**
     * The compiler that emitted `source`, which is in the key beside it: the source says what to
     * build, but not what else a compiler change alters (the runtime a build links, the flags
     * chosen for it). Defaults to this compiler's `COMPILER_VERSION`.
     */
    compilerVersion?: string;
};
export type CacheEvent = { outcome: 'hit' | 'miss' | 'bypass'; key?: string; buildMs: number };
function report(event: CacheEvent) {
    if (process.env.LAMINAR_BUILD_CACHE_STATS === '1')
        process.stderr.write(`laminar-build-cache ${JSON.stringify(event)}\n`);
    return event;
}
function stamp(path: string) {
    const s = statSync(path);
    return [realpathSync(path), s.size, s.mtimeMs, s.ctimeMs, s.ino];
}
const fileDigests = new Map<string, string>();
function fileIdentity(path: string) {
    // Stat fields detect local replacement, but never enter the persistent key: identical
    // toolchain installations on fresh CI runners have different inodes and timestamps.
    const metadata = stable(stamp(path));
    let content = fileDigests.get(metadata);
    if (!content) {
        content = digest(readFileSync(path));
        fileDigests.set(metadata, content);
    }
    return [realpathSync(path), content];
}
function resolveCompiler(command: string, env: NodeJS.ProcessEnv) {
    const candidates = command.includes('/')
        ? [resolve(command)]
        : (env.PATH ?? '').split(delimiter).map((p) => resolve(p, command));
    for (const path of candidates) {
        try {
            if (statSync(path).isFile() && statSync(path).mode & 0o111) return realpathSync(path);
        } catch {
            /* Try next PATH directory. */
        }
    }
    throw Error('compiler unavailable');
}
// Build-affecting variables, never their raw values in persistent metadata. Runtime and harness
// variables intentionally do not enter the key. Salt covers tool wrappers with other inputs.
function buildEnvironment(env: NodeJS.ProcessEnv) {
    return Object.fromEntries(
        Object.entries({
            ...env,
            PATH: (env.PATH ?? '')
                .split(delimiter)
                .flatMap((p) => {
                    try {
                        return [realpathSync(resolve(p))];
                    } catch {
                        return [];
                    }
                })
                .join(delimiter),
        }).filter(([k]) =>
            /^(GO|CGO|CC$|CXX$|CFLAGS$|CPPFLAGS$|CXXFLAGS$|LDFLAGS$|LIBRARY_PATH$|COMPILER_PATH$|GCC_EXEC_PREFIX$|CPATH$|C_INCLUDE_PATH$|CPLUS_INCLUDE_PATH$|SDKROOT$|DEVELOPER_DIR$|MACOSX_DEPLOYMENT_TARGET$|IPHONEOS_DEPLOYMENT_TARGET$|PATH$|HOME$|LANG$|LC_|SOURCE_DATE_EPOCH$)/.test(
                k,
            ),
        ),
    );
}
const identities = new Map<string, string>();
const goProbes = new Map<string, Record<string, string>>();
function identity(input: BuildCacheInput, environment: string) {
    const compiler = resolveCompiler(input.compiler, input.env);
    const sdk = input.env.SDKROOT;
    const goenv =
        input.env.GOENV ||
        (input.env.HOME &&
            join(
                input.env.HOME,
                platform() === 'darwin' ? 'Library/Application Support/go/env' : '.config/go/env',
            ));
    const files = [
        sdk && join(sdk, 'SDKSettings.json'),
        goenv,
        ...(platform() === 'darwin'
            ? [
                  '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk/SDKSettings.json',
                  '/var/db/xcode_select_link',
              ]
            : []),
    ]
        .filter((p): p is string => !!p)
        .map((p) => {
            try {
                return [p, statSync(p).isFile() ? fileIdentity(p) : realpathSync(p)];
            } catch {
                return [p, 'absent'];
            }
        });
    let fingerprint = stable([
        input.language,
        fileIdentity(compiler),
        environment,
        files,
        platform(),
        arch(),
        release(),
        version(),
    ]);
    const probe = (args: string[]) => {
        const r = spawnSync(compiler, args, {
            env: input.env,
            cwd: tmpdir(),
            encoding: 'utf8',
            timeout: 10000,
        });
        if (r.status !== 0) throw Error('toolchain identity unavailable');
        return r.stdout.trim();
    };
    let goEnvironment: Record<string, string> | undefined;
    if (input.language === 'go') {
        goEnvironment = goProbes.get(fingerprint);
        if (!goEnvironment) {
            goEnvironment = JSON.parse(probe(['env', '-json'])) as Record<string, string>;
            // This derived Go flag contains a fresh compiler-generated temporary directory on
            // every probe. Normalize just that path, retaining all actual compiler flags.
            if (goEnvironment.GOGCCFLAGS)
                goEnvironment.GOGCCFLAGS = goEnvironment.GOGCCFLAGS.replace(
                    /-f(?:file|debug)-prefix-map=\S*go-build\d+=\/tmp\/go-build/g,
                    '-ffile-prefix-map=<go-build>=/tmp/go-build',
                );
            goProbes.set(fingerprint, goEnvironment);
        }
        const tools =
            goEnvironment.CGO_ENABLED === '1'
                ? ['CC', 'CXX'].map((k) => {
                      const command = goEnvironment![k];
                      if (!command || /\s/.test(command))
                          throw Error('compound cgo toolchain requires bypass');
                      return fileIdentity(resolveCompiler(command, input.env));
                  })
                : [];
        fingerprint = stable([fingerprint, tools]);
    }
    const cached = identities.get(fingerprint);
    if (cached) return cached;
    const details =
        input.language === 'go'
            ? [probe(['version']), stable(goEnvironment)]
            : [
                  probe(['--version']),
                  probe(['-dumpmachine']),
                  probe(['-print-search-dirs']),
                  probe(['-print-file-name=libc.so']),
              ];
    // macOS SDK selection is implicit when SDKROOT is absent.
    if (platform() === 'darwin') {
        const sdkInfo = spawnSync('/usr/bin/xcrun', ['--show-sdk-path', '--show-sdk-version'], {
            env: input.env,
            encoding: 'utf8',
            timeout: 10000,
        });
        if (sdkInfo.status !== 0) throw Error('SDK identity unavailable');
        details.push(sdkInfo.stdout);
    }
    const result = digest(stable([fingerprint, details]));
    identities.set(fingerprint, result);
    return result;
}
/** The directory the builds are kept in: `LAMINAR_BUILD_CACHE_DIR`, or one under the temp dir. */
export function buildCacheRoot(): string {
    return resolve(
        process.env.LAMINAR_BUILD_CACHE_DIR ?? join(tmpdir(), 'laminar-backend-cache-v1'),
    );
}

/** An entry is a directory named by its key (a hash), holding `program` and `manifest.json`. */
const entryName = /^[a-f0-9]{64}$/;

export type BuildCacheStats = {
    root: string;
    /** Builds kept. */
    entries: number;
    /** What they take, in bytes. */
    bytes: number;
    /** When the least and the most recently written was (ms since the epoch), if any. */
    oldest?: number;
    newest?: number;
    /** Builds in progress, or left behind by one that died, and half-published ones. */
    inFlight: number;
};

/** What the build cache holds. A cache that does not exist yet holds nothing. */
export function buildCacheStats(): BuildCacheStats {
    const root = buildCacheRoot();
    const stats: BuildCacheStats = { root, entries: 0, bytes: 0, inFlight: 0 };
    let names: string[];
    try {
        names = readdirSync(root);
    } catch {
        return stats;
    }
    for (const name of names) {
        if (name.endsWith('.lock') || name.startsWith('.publish-')) {
            stats.inFlight++;
            continue;
        }
        if (!entryName.test(name)) continue;
        try {
            const path = join(root, name);
            const time = statSync(path).mtimeMs;
            stats.bytes +=
                statSync(join(path, 'program')).size + statSync(join(path, 'manifest.json')).size;
            stats.entries++;
            stats.oldest = Math.min(stats.oldest ?? time, time);
            stats.newest = Math.max(stats.newest ?? time, time);
        } catch {
            // Not an entry that can be read: `restore` treats it as a miss too.
        }
    }
    return stats;
}

export type BuildCacheClear = {
    root: string;
    /** Builds removed, and what they took. */
    removed: number;
    bytes: number;
    /** Builds left alone, because a process is building them now. */
    skipped: number;
};

/**
 * Remove every build, and the remnants of crashed publishers. An entry its builder holds the lock
 * of is left, as the pruning that runs after a build leaves it.
 */
export function clearBuildCache(): BuildCacheClear {
    const root = buildCacheRoot();
    const result: BuildCacheClear = { root, removed: 0, bytes: 0, skipped: 0 };
    let names: string[];
    try {
        names = readdirSync(root);
    } catch {
        return result;
    }
    for (const name of names) {
        const path = join(root, name);
        if (name.startsWith('.publish-')) {
            // A publisher still copying into it would lose its stage; give it time to finish.
            try {
                if (Date.now() - statSync(path).mtimeMs > 60000)
                    rmSync(path, { recursive: true, force: true });
            } catch {}
            continue;
        }
        if (!entryName.test(name)) continue;
        if (existsSync(path + '.lock')) {
            result.skipped++;
            continue;
        }
        try {
            const bytes = statSync(join(path, 'program')).size;
            rmSync(path, { recursive: true, force: true });
            result.removed++;
            result.bytes += bytes;
        } catch {
            rmSync(path, { recursive: true, force: true });
            result.removed++;
        }
    }
    return result;
}

function settings(input: BuildCacheInput) {
    if (process.env.LAMINAR_BUILD_CACHE === '0' || input.bypass || extraInputs(input)) return;
    try {
        const environment = digest(
            stable([buildEnvironment(input.env), input.environmentOverrides]),
        );
        const toolchain = identity(input, environment);
        const source = digest(input.source);
        const compilerVersion = input.compilerVersion ?? COMPILER_VERSION;
        const key = digest(
            stable({
                schema,
                effectInterfaceVersion: EFFECT_INTERFACE_VERSION,
                compilerVersion,
                source,
                language: input.language,
                target: input.target ?? { host: [platform(), arch(), endianness()], toolchain },
                flags: input.flags,
                toolchain,
                environment,
                salt: process.env.LAMINAR_BUILD_CACHE_SALT ?? '',
            }),
        );
        const root = buildCacheRoot();
        mkdirSync(root, { recursive: true, mode: 0o700 });
        return { key, root, entry: join(root, key), source, compilerVersion };
    } catch {
        return;
    } // Cache availability must not change ordinary build behavior.
}
type Settings = NonNullable<ReturnType<typeof settings>>;
function restore(s: Settings, output: string) {
    try {
        const m = JSON.parse(readFileSync(join(s.entry, 'manifest.json'), 'utf8'));
        const binary = join(s.entry, 'program');
        if (
            m.schema !== schema ||
            m.key !== s.key ||
            m.source !== s.source ||
            m.compilerVersion !== s.compilerVersion ||
            !statSync(binary).isFile() ||
            !(statSync(binary).mode & 0o111) ||
            m.sha256 !== digest(readFileSync(binary))
        )
            return false;
        copyFileSync(binary, output); // Never hard-link: tests may modify/delete their own binary.
        chmodSync(output, 0o700);
        return true;
    } catch {
        return false;
    }
}
const owned = new Set<string>();
function acquire(s: Settings): string | undefined {
    const lock = s.entry + '.lock';
    try {
        mkdirSync(lock, { mode: 0o700 });
        try {
            writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid }));
        } catch (e) {
            rmSync(lock, { recursive: true, force: true });
            throw e;
        }
        owned.add(lock);
        return lock;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        try {
            const owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'));
            if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0)
                throw Error('invalid lock owner');
            try {
                process.kill(owner.pid, 0);
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code === 'ESRCH')
                    rmSync(lock, { recursive: true, force: true });
            }
        } catch {
            // A builder can die between mkdir and writing its owner. Do not race fresh locks.
            try {
                if (Date.now() - statSync(lock).mtimeMs > 1000)
                    rmSync(lock, { recursive: true, force: true });
            } catch {}
        }
        return;
    }
}
function unlock(lock: string) {
    owned.delete(lock);
    try {
        rmSync(lock, { recursive: true, force: true });
    } catch {}
}
function positive(name: string, fallback: number) {
    const n = Number(process.env[name]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}
const pruning = new Map<string, { at: number; builds: number }>();
function prune(s: Settings) {
    const previous = pruning.get(s.root);
    if (
        !process.env.LAMINAR_BUILD_CACHE_MAX_MB &&
        !process.env.LAMINAR_BUILD_CACHE_MAX_DAYS &&
        previous &&
        Date.now() - previous.at < 10000 &&
        ++previous.builds < 16
    )
        return;
    pruning.set(s.root, { at: Date.now(), builds: 0 });
    // Crash remnants are never cache entries. Give any active publisher ample time to finish.
    for (const name of readdirSync(s.root).filter((n) => n.startsWith('.publish-'))) {
        const path = join(s.root, name);
        try {
            if (Date.now() - statSync(path).mtimeMs > 3600000)
                rmSync(path, { recursive: true, force: true });
        } catch {}
    }
    const maxBytes = positive('LAMINAR_BUILD_CACHE_MAX_MB', 4096) * 1024 * 1024;
    const maxAge = positive('LAMINAR_BUILD_CACHE_MAX_DAYS', 7) * 86400000;
    const entries = readdirSync(s.root)
        .filter((n) => /^[a-f0-9]{64}$/.test(n))
        .flatMap((n) => {
            try {
                const path = join(s.root, n);
                return [
                    {
                        path,
                        time: statSync(path).mtimeMs,
                        bytes: statSync(join(path, 'program')).size,
                    },
                ];
            } catch {
                return [];
            }
        })
        .sort((a, b) => b.time - a.time);
    let bytes = 0;
    for (const e of entries) {
        bytes += e.bytes;
        if ((bytes > maxBytes || Date.now() - e.time > maxAge) && !existsSync(e.path + '.lock'))
            rmSync(e.path, { recursive: true, force: true });
    }
}
function publish(s: Settings, output: string) {
    let stage: string | undefined;
    try {
        stage = mkdtempSync(join(s.root, '.publish-'));
        copyFileSync(output, join(stage, 'program'));
        chmodSync(join(stage, 'program'), 0o500);
        writeFileSync(
            join(stage, 'manifest.json'),
            JSON.stringify({
                schema,
                key: s.key,
                source: s.source,
                compilerVersion: s.compilerVersion,
                sha256: digest(readFileSync(output)),
            }),
        );
        // A corrupt existing entry is removed only while holding its key lock.
        rmSync(s.entry, { recursive: true, force: true });
        renameSync(stage, s.entry);
        stage = undefined;
        prune(s);
    } catch {
        /* A successful compiler remains successful when persistence fails. */
    } finally {
        if (stage) rmSync(stage, { recursive: true, force: true });
    }
}
/** Call only after emission (and optional formatting) with the final source bytes. */
export async function cachedBuild(
    input: BuildCacheInput,
    build: () => Promise<unknown>,
): Promise<CacheEvent> {
    const s = settings(input);
    if (!s) {
        const at = performance.now();
        await build();
        return report({ outcome: 'bypass', buildMs: performance.now() - at });
    }
    const until = Date.now() + 65000;
    let lock: string | undefined;
    while (!lock) {
        if (restore(s, input.output)) return report({ outcome: 'hit', key: s.key, buildMs: 0 });
        try {
            lock = acquire(s);
        } catch {
            const at = performance.now();
            await build();
            return report({ outcome: 'bypass', key: s.key, buildMs: performance.now() - at });
        }
        if (!lock) {
            if (Date.now() > until) {
                const at = performance.now();
                await build();
                return report({ outcome: 'bypass', key: s.key, buildMs: performance.now() - at });
            }
            await new Promise((r) => setTimeout(r, 20));
        }
    }
    try {
        if (restore(s, input.output)) return report({ outcome: 'hit', key: s.key, buildMs: 0 });
        const at = performance.now();
        await build();
        const buildMs = performance.now() - at;
        publish(s, input.output);
        return report({ outcome: 'miss', key: s.key, buildMs });
    } finally {
        unlock(lock);
    }
}
export function cachedBuildSync(input: BuildCacheInput, build: () => unknown): CacheEvent {
    const s = settings(input);
    const bypass = () => {
        const at = performance.now();
        build();
        return report({ outcome: 'bypass' as const, buildMs: performance.now() - at });
    };
    if (!s) return bypass();
    const until = Date.now() + 65000;
    let lock: string | undefined;
    while (!lock) {
        if (restore(s, input.output)) return report({ outcome: 'hit', key: s.key, buildMs: 0 });
        // Blocking here would prevent our own async child completion callback from releasing it.
        if (owned.has(s.entry + '.lock')) return bypass();
        try {
            lock = acquire(s);
        } catch {
            return bypass();
        }
        if (!lock) {
            if (Date.now() > until) return bypass();
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
    }
    try {
        if (restore(s, input.output)) return report({ outcome: 'hit', key: s.key, buildMs: 0 });
        const at = performance.now();
        build();
        const buildMs = performance.now() - at;
        publish(s, input.output);
        return report({ outcome: 'miss', key: s.key, buildMs });
    } finally {
        unlock(lock);
    }
}
