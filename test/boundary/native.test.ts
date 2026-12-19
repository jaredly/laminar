// End-to-end stage-2 gate: the same fixture program is emitted, compiled and run through
// ordinary foreign startup on both real backends. Toolchains are optional; `backendAvailable`
// skips an unavailable backend, matching the rest of the test suite. The direct Wasm profile
// (`wasm-direct-node`) runs the same fixture with a Node host and needs no toolchain.
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { backendAvailable } from '../backend/backends.ts';
import { goNativeTarget } from './helpers.ts';
import { buildRich } from './rich.ts';
import { C_HOST } from './rich-c-host.ts';
import { GO_MAIN } from './rich-go-host.ts';
import { runWasmRich } from './rich-wasm-host.ts';

const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function materialize(emitted: EmittedBoundary): string {
    const root = mkdtempSync(join(tmpdir(), 'laminar-boundary-'));
    roots.push(root);
    for (const file of emitted.files) {
        const path = join(root, file.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.bytes);
    }
    return root;
}

function emit(
    profile: 'c-native' | 'go-native' | 'wasm-direct-node',
    mode: 'pure' | 'dual',
    optimize: boolean,
): EmittedBoundary {
    const fixture = buildRich(
        profile,
        profile === 'c-native' ? undefined : profile === 'go-native' ? goNativeTarget : undefined,
        mode,
    );
    const result = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return emitBoundary(result.value, defaultBoundaryTargets, { optimization: { optimize } });
}

function run(command: string, args: string[], options: Parameters<typeof spawnSync>[2] = {}) {
    const result = spawnSync(command, args, { encoding: 'utf8', ...options });
    if (result.status !== 0)
        throw Error(
            `${command} ${args.join(' ')} failed (${String(result.status)})\n${result.stdout}\n${result.stderr}`,
        );
    return result;
}

describe('stage 2 native boundary gate', () => {
    for (const mode of ['pure', 'dual'] as const)
        for (const optimize of [false, true]) {
            it(`runs C ${mode} optimized=${optimize} with exact values, errors, cleanup and guards`, () => {
                if (!backendAvailable('native')) return;
                const root = materialize(emit('c-native', mode, optimize));
                writeFileSync(join(root, 'host.c'), C_HOST);
                run('clang', [
                    '-std=c11',
                    optimize ? '-O2' : '-O0',
                    '-Wall',
                    '-Wextra',
                    '-Werror',
                    '-pedantic',
                    ...(process.platform === 'darwin'
                        ? ['-Wno-nullability-extension', '-Wno-nullability-completeness']
                        : []),
                    '-fsanitize=address,undefined',
                    '-fno-omit-frame-pointer',
                    '-fno-sanitize-recover=all',
                    `-I${join(root, 'generated')}`,
                    join(root, 'generated/program.c'),
                    join(root, 'generated/bindings.c'),
                    join(root, 'host.c'),
                    '-o',
                    join(root, 'program'),
                    '-lm',
                ]);
                const result = run(join(root, 'program'), [], {
                    env: { ...process.env, ASAN_OPTIONS: 'detect_stack_use_after_return=1' },
                });
                expect(result.stdout).toBe('OK\n');
            });

            it(`runs Go ${mode} optimized=${optimize} with no cgo`, () => {
                if (!backendAvailable('go')) return;
                const root = materialize(emit('go-native', mode, optimize));
                writeFileSync(join(root, 'go.mod'), 'module host\n\ngo 1.24\n');
                writeFileSync(join(root, 'main.go'), GO_MAIN);
                const cache = join(root, 'gocache');
                mkdirSync(cache);
                const env = {
                    ...process.env,
                    GOCACHE: cache,
                    GOWORK: 'off',
                    GOFLAGS: '',
                    GOPROXY: 'off',
                    GOSUMDB: 'off',
                    CGO_ENABLED: '0',
                    GOTOOLCHAIN: 'local',
                };
                run('go', ['build', '-o', join(root, 'program'), '.'], { cwd: root, env });
                const result = run(join(root, 'program'), [], { env });
                expect(result.stdout).toBe('OK\n');
            });
        }

    for (const mode of ['pure', 'dual'] as const)
        for (const optimize of [false, true])
            it(`runs direct Wasm ${mode} optimized=${optimize} with exact values, errors and guards`, async () => {
                const root = materialize(emit('wasm-direct-node', mode, optimize));
                const { createProgram } = await import(join(root, 'laminar_generated/loader.mjs'));
                const wasm = readFileSync(join(root, 'laminar_generated/program.wasm'));
                await runWasmRich(createProgram, wasm);
            });
});
