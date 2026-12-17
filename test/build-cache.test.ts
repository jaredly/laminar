import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
    appendFileSync,
    chmodSync,
    existsSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    writeFileSync,
    utimesSync,
    mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cachedBuild, cachedBuildSync, type BuildCacheInput } from '../src/build-cache.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { buildAndRunGo } from '../src/backends/go/build.ts';
import { buildCompiled } from '../src/build.ts';
import { goTarget, targetConfig } from '../src/backend/target.ts';
import { COMPILER_VERSION } from '../src/compiler-version.ts';
import { EMIT_VERSION } from '../src/emit-cache.ts';
import { LOWERING_VERSION, OPTIMIZER_VERSION } from '../src/unit-cache.ts';

let root: string;
let compiler: string;
let original: NodeJS.ProcessEnv;
const savedFailures = new Set<string>();
beforeEach(() => {
    original = { ...process.env };
    root = mkdtempSync(join(tmpdir(), 'laminar-cache-test-'));
    process.env.LAMINAR_BUILD_CACHE_DIR = join(root, 'cache');
    delete process.env.LAMINAR_BUILD_CACHE;
    delete process.env.LAMINAR_BUILD_CACHE_STATS;
    delete process.env.LAMINAR_BUILD_CACHE_SALT;
    compiler = join(root, 'compiler');
    writeFileSync(
        compiler,
        `#!${process.execPath}\n` +
            `
const fs = require('fs');
const args = process.argv.slice(2);
if(args[0] === 'env') { console.log('{}'); process.exit(0); }
if (['--version', 'version', '-dumpmachine', '-print-search-dirs', '-print-file-name=libc.so', 'env'].includes(args[0])) { console.log('fake toolchain v1'); process.exit(0); }
const out = args[args.indexOf('-o') + 1];
fs.appendFileSync(${JSON.stringify(join(root, 'builds'))}, 'build\\n');
fs.writeFileSync(out, ${JSON.stringify(`#!${process.execPath}\nconst fs = require('fs'); const input = fs.readFileSync(0, 'utf8'); if(input) { const info = JSON.parse(input); fs.appendFileSync(info.path, (process.env.ASAN_OPTIONS || 'run') + '\\n'); } console.log('7');`)});
fs.chmodSync(out, 0o700);
`,
    );
    chmodSync(compiler, 0o700);
});
afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
    rmSync(root, { recursive: true, force: true });
    for (const path of savedFailures) rmSync(path, { recursive: true, force: true });
    savedFailures.clear();
});
function input(overrides: Partial<BuildCacheInput> = {}): BuildCacheInput {
    return {
        source: 'int main(void) { return 0; }',
        language: 'c',
        compiler,
        flags: ['-O0', '<input>', '-o', '<output>'],
        env: process.env,
        output: join(root, 'out'),
        ...overrides,
    };
}
function builder(output: string, counter: { n: number }) {
    return () => {
        counter.n++;
        writeFileSync(output, 'binary');
        chmodSync(output, 0o700);
    };
}
function rememberFailure(error: unknown) {
    const path = String(error).match(/Artifacts: ([^\n]+)/)?.[1];
    if (path) savedFailures.add(path);
    return String(error);
}

describe('external build artifact cache', () => {
    it('reuses source across execution directories; deleting/modifying a copy cannot alter the entry', async () => {
        const count = { n: 0 };
        const first = input();
        expect((await cachedBuild(first, async () => builder(first.output, count)())).outcome).toBe(
            'miss',
        );
        writeFileSync(first.output, 'changed');
        rmSync(first.output);
        const second = input({ output: join(root, 'other-output') });
        expect(cachedBuildSync(second, builder(second.output, count)).outcome).toBe('hit');
        expect(readFileSync(second.output, 'utf8')).toBe('binary');
        expect(count.n).toBe(1);
    });
    it('invalidates source, optimization/sanitizers, target, environment, compiler and salt', () => {
        const count = { n: 0 };
        const run = (changes: Partial<BuildCacheInput> = {}) => {
            const i = input(changes);
            return cachedBuildSync(i, builder(i.output, count)).outcome;
        };
        expect(run()).toBe('miss');
        expect(run()).toBe('hit');
        const compilerBytes = readFileSync(compiler);
        rmSync(compiler);
        writeFileSync(compiler, compilerBytes);
        chmodSync(compiler, 0o700);
        expect(run()).toBe('hit'); // Fresh inode/ctime with identical toolchain bytes.
        expect(run({ source: 'int main(void) { return 1; }' })).toBe('miss');
        expect(run({ flags: ['-O2', '<input>', '-o', '<output>'] })).toBe('miss');
        expect(
            run({ flags: ['-O0', '-fsanitize=address,undefined', '<input>', '-o', '<output>'] }),
        ).toBe('miss');
        expect(run({ target: goTarget('custom', { triple: 'other' }) })).toBe('miss');
        expect(run({ env: { ...process.env, CFLAGS: '-DNEW' } })).toBe('miss');
        expect(run({ environmentOverrides: { WRAPPER_SECRET: 'secret' } })).toBe('miss');
        appendFileSync(compiler, '\n// toolchain changed\n');
        expect(run()).toBe('miss');
        process.env.LAMINAR_BUILD_CACHE_SALT = 'new SDK';
        expect(run()).toBe('miss');
        expect(count.n).toBe(9);
        for (const entry of readdirSync(process.env.LAMINAR_BUILD_CACHE_DIR!)) {
            if (/^[a-f0-9]{64}$/.test(entry))
                expect(
                    readFileSync(
                        join(process.env.LAMINAR_BUILD_CACHE_DIR!, entry, 'manifest.json'),
                        'utf8',
                    ),
                ).not.toContain('secret');
        }
    });
    it('invalidates when the compiler that emitted the source changes', () => {
        const count = { n: 0 };
        const run = (changes: Partial<BuildCacheInput> = {}) => {
            const i = input(changes);
            return cachedBuildSync(i, builder(i.output, count)).outcome;
        };
        // The same source, flags and toolchain, from another compiler: not that compiler's build.
        expect(run()).toBe('miss');
        expect(run({ compilerVersion: COMPILER_VERSION })).toBe('hit');
        expect(run({ compilerVersion: `${COMPILER_VERSION}.next` })).toBe('miss');
        expect(run({ compilerVersion: `${COMPILER_VERSION}.next` })).toBe('hit');
        expect(run()).toBe('hit');
        expect(count.n).toBe(2);
        const versions = new Set<string>();
        for (const entry of readdirSync(process.env.LAMINAR_BUILD_CACHE_DIR!))
            if (/^[a-f0-9]{64}$/.test(entry))
                versions.add(
                    JSON.parse(
                        readFileSync(
                            join(process.env.LAMINAR_BUILD_CACHE_DIR!, entry, 'manifest.json'),
                            'utf8',
                        ),
                    ).compilerVersion,
                );
        expect(versions).toEqual(new Set([COMPILER_VERSION, `${COMPILER_VERSION}.next`]));
    });
    it('does not restore an entry another compiler published under the same key', () => {
        const count = { n: 0 };
        const run = () => {
            const i = input();
            return cachedBuildSync(i, builder(i.output, count)).outcome;
        };
        expect(run()).toBe('miss');
        const [entry] = readdirSync(process.env.LAMINAR_BUILD_CACHE_DIR!).filter((n) =>
            /^[a-f0-9]{64}$/.test(n),
        );
        const manifest = join(process.env.LAMINAR_BUILD_CACHE_DIR!, entry!, 'manifest.json');
        writeFileSync(
            manifest,
            JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), compilerVersion: '?' }),
        );
        expect(run()).toBe('miss');
        expect(run()).toBe('hit');
    });
    it('names a compiler version by every stage whose output a cache holds', () => {
        expect(COMPILER_VERSION).toContain(`lower${LOWERING_VERSION}`);
        expect(COMPILER_VERSION).toContain(`opt${OPTIMIZER_VERSION}`);
        expect(COMPILER_VERSION).toContain(`emit${EMIT_VERSION}`);
    });
    it('coalesces concurrent builders and recovers when the builder fails', async () => {
        const i = input();
        let builds = 0;
        let release!: () => void;
        const ready = new Promise<void>((r) => {
            release = r;
        });
        const first = cachedBuild(i, async () => {
            builds++;
            await ready;
            throw Error('compiler failed');
        });
        const rejected = first.catch((e) => e.message);
        const second = cachedBuild(input({ output: join(root, 'out2') }), async () => {
            builds++;
            writeFileSync(join(root, 'out2'), 'good');
            chmodSync(join(root, 'out2'), 0o700);
        });
        release();
        expect(await rejected).toBe('compiler failed');
        expect((await second).outcome).toBe('miss');
        expect(builds).toBe(2);
        expect(
            readdirSync(process.env.LAMINAR_BUILD_CACHE_DIR!).some((p) => p.endsWith('.lock')),
        ).toBe(false);
        let complete!: () => void;
        const gate = new Promise<void>((r) => {
            complete = r;
        });
        const changed = input({ source: 'different' });
        const a = cachedBuild(changed, async () => {
            builds++;
            await gate;
            builder(changed.output, { n: 0 })();
        });
        const b = cachedBuild({ ...changed, output: join(root, 'out3') }, async () => {
            throw Error('duplicate build');
        });
        complete();
        expect((await a).outcome).toBe('miss');
        expect((await b).outcome).toBe('hit');
        expect(builds).toBe(3);
    });
    it('synchronous calls bypass their own pending async lock without blocking the event loop', async () => {
        let release!: () => void;
        const ready = new Promise<void>((r) => {
            release = r;
        });
        const i = input();
        const asyncBuild = cachedBuild(i, async () => {
            await ready;
            builder(i.output, { n: 0 })();
        });
        const second = input({ output: join(root, 'sync-out') });
        expect(cachedBuildSync(second, builder(second.output, { n: 0 })).outcome).toBe('bypass');
        release();
        expect((await asyncBuild).outcome).toBe('miss');
    });
    it('rejects corrupt/incomplete entries and never caches failed compiler results', () => {
        const i = input();
        const count = { n: 0 };
        const first = cachedBuildSync(i, builder(i.output, count));
        const entry = join(process.env.LAMINAR_BUILD_CACHE_DIR!, first.key!);
        chmodSync(join(entry, 'program'), 0o700);
        writeFileSync(join(entry, 'program'), 'corrupt');
        expect(cachedBuildSync(i, builder(i.output, count)).outcome).toBe('miss');
        rmSync(join(entry, 'manifest.json'));
        expect(cachedBuildSync(i, builder(i.output, count)).outcome).toBe('miss');
        const bad = input({ source: 'bad' });
        expect(() =>
            cachedBuildSync(bad, () => {
                throw Error('compile failure');
            }),
        ).toThrow('compile failure');
        expect(cachedBuildSync(bad, builder(i.output, count)).outcome).toBe('miss');
        expect(count.n).toBe(4);
    });
    it('bypasses unsupported inputs and explicit cold validation', () => {
        const count = { n: 0 };
        for (const i of [
            input({ bypass: true }),
            input({ source: '#include "host.h"' }),
            input({ source: '__BASE_FILE__ __TIMESTAMP__' }),
            input({ source: '#define H \"local.h\"\n#include H' }),
            input({ language: 'go', source: 'package main\nimport \"fmt/custom\"' }),
            input({ language: 'go', source: 'package main\nimport "example.com/pkg"' }),
            input({ language: 'go', source: 'package main\n//go:embed data.txt' }),
            input({ language: 'go', env: { ...process.env, GOFLAGS: '-overlay=overlay.json' } }),
        ])
            expect(cachedBuildSync(i, builder(i.output, count)).outcome).toBe('bypass');
        process.env.LAMINAR_BUILD_CACHE = '0';
        const i = input();
        expect(cachedBuildSync(i, builder(i.output, count)).outcome).toBe('bypass');
        expect(count.n).toBe(9);
    });
    it('enforces size retention without deleting unrelated paths', () => {
        process.env.LAMINAR_BUILD_CACHE_MAX_MB = '0.000001';
        const i = input();
        const count = { n: 0 };
        cachedBuildSync(i, builder(i.output, count));
        // Current entry is protected by its publication lock; next publication prunes it.
        const stale = join(process.env.LAMINAR_BUILD_CACHE_DIR!, '.publish-orphan');
        mkdirSync(stale);
        writeFileSync(join(stale, 'program'), 'orphan');
        utimesSync(stale, 1, 1);
        const active = join(process.env.LAMINAR_BUILD_CACHE_DIR!, '.publish-active');
        mkdirSync(active);
        writeFileSync(join(active, 'program'), 'active');
        const keep = join(process.env.LAMINAR_BUILD_CACHE_DIR!, 'unrelated');
        writeFileSync(keep, 'keep');
        const next = input({ source: 'next' });
        cachedBuildSync(next, builder(next.output, count));
        expect(existsSync(keep)).toBe(true);
        expect(existsSync(stale)).toBe(false);
        expect(existsSync(active)).toBe(true);
        expect(cachedBuildSync(i, builder(i.output, count)).outcome).toBe('miss');
    });
    it('publishes once across processes and worktrees, and recovers a dead builder lock', async () => {
        const worker = join(root, 'worker.ts');
        const module = resolve(import.meta.dir, '../src/build-cache.ts');
        // Each process supplies its own output; compiler and cache directory remain shared.
        writeFileSync(
            worker,
            `import { cachedBuild } from ${JSON.stringify(module)};
import { appendFileSync, chmodSync, writeFileSync } from 'node:fs';
const i = ${JSON.stringify(input())}; i.output += process.pid;
const result = await cachedBuild(i, async () => {
appendFileSync(${JSON.stringify(join(root, 'publication-count'))}, 'build\\n');
await new Promise(r => setTimeout(r, 50)); writeFileSync(i.output, 'same'); chmodSync(i.output, 0o700);
}); console.log(JSON.stringify(result));`,
        );
        const other = join(root, 'worktree');
        const { mkdirSync } = await import('node:fs');
        mkdirSync(other);
        const children = [root, other, other].map((cwd) =>
            Bun.spawn([process.execPath, worker], {
                cwd,
                stdout: 'pipe',
                stderr: 'pipe',
                env: process.env,
            }),
        );
        const results = await Promise.all(
            children.map(async (child) => {
                const [out, err, status] = await Promise.all([
                    new Response(child.stdout).text(),
                    new Response(child.stderr).text(),
                    child.exited,
                ]);
                expect(err).toBe('');
                expect(status).toBe(0);
                return JSON.parse(out).outcome;
            }),
        );
        expect(results.sort()).toEqual(['hit', 'hit', 'miss']);
        expect(readFileSync(join(root, 'publication-count'), 'utf8')).toBe('build\n');
        const i = input();
        const hit = cachedBuildSync(i, () => {
            throw Error('must hit');
        });
        rmSync(join(process.env.LAMINAR_BUILD_CACHE_DIR!, hit.key!), { recursive: true });
        const lock = join(process.env.LAMINAR_BUILD_CACHE_DIR!, hit.key! + '.lock');
        mkdirSync(lock);
        writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: 2147483647 }));
        expect(cachedBuildSync(i, builder(i.output, { n: 0 })).outcome).toBe('miss');
        rmSync(join(process.env.LAMINAR_BUILD_CACHE_DIR!, hit.key!), { recursive: true });
        mkdirSync(lock); // Killed between mkdir and owner-file publication.
        writeFileSync(join(lock, 'owner.json'), 'incomplete');
        expect((await cachedBuild(i, async () => builder(i.output, { n: 0 })())).outcome).toBe(
            'miss',
        );
    });
});

describe('cached execution still checks current behavior', () => {
    it('C reruns stdin, file effects, sanitizer environment and changed result/output assertions', async () => {
        const sideEffect = join(root, 'side-effect');
        const options = {
            compiler,
            sanitize: true,
            stdin: JSON.stringify({ path: sideEffect }),
            expected: [7],
            output: '',
        };
        await buildAndRun('int main(void) { return 0; }', options);
        await buildAndRun('int main(void) { return 0; }', options);
        expect(
            readFileSync(sideEffect, 'utf8').match(/detect_stack_use_after_return=1/g)?.length,
        ).toBe(2);
        try {
            await buildAndRun('int main(void) { return 0; }', { ...options, expected: [8] });
            throw Error('expected failure');
        } catch (e) {
            expect(rememberFailure(e)).toContain('Expected [8]');
        }
        try {
            await buildAndRun('int main(void) { return 0; }', { ...options, output: 'changed' });
            throw Error('expected failure');
        } catch (e) {
            expect(rememberFailure(e)).toContain('Expected output');
        }
        expect(readFileSync(join(root, 'builds'), 'utf8')).toBe('build\n');
        expect(readFileSync(sideEffect, 'utf8').trim().split('\n')).toHaveLength(4);
    });
    it('Go checks changed expectations on hits and compiler failures remain failures', async () => {
        const options = { compiler, format: false, expected: [7] };
        await buildAndRunGo('package main\nfunc main() {}', options);
        await buildAndRunGo('package main\nfunc main() {}', options);
        try {
            await buildAndRunGo('package main\nfunc main() {}', { ...options, expected: [99] });
            throw Error('expected failure');
        } catch (e) {
            expect(rememberFailure(e)).toContain('Expected [99]');
        }
        expect(readFileSync(join(root, 'builds'), 'utf8')).toBe('build\n');
        writeFileSync(
            compiler,
            `#!${process.execPath}\nconsole.error('compiler broken'); process.exit(1);`,
        );
        chmodSync(compiler, 0o700);
        for (let n = 0; n < 2; n++) {
            try {
                await buildAndRunGo('package main\nfunc main() {}', options);
                throw Error('expected build failure');
            } catch (e) {
                expect(rememberFailure(e)).toContain('compiler broken');
            }
        }
    });
    it('synchronous buildCompiled shares storage but returns disposable directories', () => {
        // Native uses its explicit compiler name. A private PATH supplies the fake clang.
        const { copyFileSync } = require('node:fs');
        copyFileSync(compiler, join(root, 'clang'));
        chmodSync(join(root, 'clang'), 0o700);
        process.env.PATH = root + ':' + process.env.PATH;
        const target = targetConfig({
            schemaVersion: 1,
            triple: 'fake-native',
            pointerBits: 64,
            byteOrder: 'little',
            abi: 'c11',
            toolchain: { compiler: 'clang', version: 'test' },
            runtime: 'native',
            features: [],
        });
        const source = 'int main(void) { return 0; }';
        const a = buildCompiled({ code: source, language: 'c' }, target);
        rmSync(a.directory, { recursive: true });
        const b = buildCompiled({ code: source, language: 'c' }, target);
        expect(existsSync(b.command)).toBe(true);
        expect(b.directory).not.toBe(process.env.LAMINAR_BUILD_CACHE_DIR);
        rmSync(b.directory, { recursive: true });
        expect(readFileSync(join(root, 'builds'), 'utf8')).toBe('build\n');
    });
});
