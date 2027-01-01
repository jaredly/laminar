// Phase 1 of docs/plans/game-2d-android-c.md: the `c-android` profile and target plumbing.
// These cases are toolchain-free: contract checks use the fixed check target and emission is pure.
import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackendDiagnostic, androidTarget, targetConfig, targetKey } from '@/src/backend/target.ts';
import {
    conventionsFor,
    isCAndroidProfile,
    isCNativeProfile,
    isCProfile,
    validateAssemblyDeclaration,
} from '@/src/boundary/index.ts';
import { CompileError } from '@/src/core/errors.ts';
import {
    contractCheckTarget,
    defaultAssemblyDeclaration,
    defaultProduct,
    emitProject,
    prepareProject,
    profileForTarget,
    targetForProfile,
    validateProject,
} from '@/src/platform-project.ts';

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const fixture = join(import.meta.dir, 'c-android-fixture');
const cliPath = join(repoRoot, 'cli/laminar.ts');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(): { root: string; platform: string; app: string; manifest: string } {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-c-android-')));
    roots.push(root);
    const platform = join(root, 'platform');
    cpSync(fixture, platform, { recursive: true });
    return {
        root,
        platform,
        app: join(platform, 'apps/main.lm'),
        manifest: join(platform, 'platform.json'),
    };
}

function editManifest(path: string, edit: (json: any) => void): void {
    const json = JSON.parse(readFileSync(path, 'utf8'));
    edit(json);
    writeFileSync(path, JSON.stringify(json));
}

function prepare(app: string, target: string, resolveTarget = contractCheckTarget) {
    return prepareProject({
        file: app,
        text: readFileSync(app, 'utf8'),
        sourceId: app,
        target,
        typeErrors: 'strict',
        writeGeneratedSources: false,
        resolveTarget,
    });
}

describe('c-android profile and target identity', () => {
    it('routes the android CLI target and exposes C-profile predicates', () => {
        expect(profileForTarget('android')).toBe('c-android');
        expect(targetForProfile('c-android')).toBe('android');
        expect(isCProfile('c-native')).toBe(true);
        expect(isCProfile('c-android')).toBe(true);
        expect(isCAndroidProfile('c-android')).toBe(true);
        expect(isCNativeProfile('c-native')).toBe(true);
        for (const profile of ['go-native', 'ts-node', 'ts-browser', 'wasm-direct-node'] as const)
            expect(isCProfile(profile)).toBe(false);
        expect(defaultProduct('c-android')).toBe('executable');
        expect(conventionsFor('c-android', 'repeatable', 3).entryPolicy).toBe('repeatable');
        expect(
            defaultAssemblyDeclaration({
                profile: 'c-android',
                abiVersion: 3,
                foreignOperations: false,
            }),
        ).toEqual({ sources: ['host/android/main.c'] });
    });

    it('has a toolchain-free Android check target distinct from c-native', () => {
        const android = contractCheckTarget('c-android');
        expect(android).toEqual({
            schemaVersion: 1,
            triple: 'aarch64-linux-android',
            pointerBits: 64,
            byteOrder: 'little',
            abi: 'c11',
            toolchain: { compiler: 'clang', version: 'check-only' },
            runtime: 'android',
            features: [],
        });
        expect(targetKey(android)).toBe(targetKey(contractCheckTarget('c-android')));
        expect(targetKey(android)).not.toBe(targetKey(contractCheckTarget('c-native')));
        expect(androidTarget('test', { triple: 'x86_64-linux-android' }).pointerBits).toBe(64);
        expect(targetKey(androidTarget('test', { triple: 'x86_64-linux-android' }))).not.toBe(
            targetKey(androidTarget('test')),
        );
    });

    it('validates Android target layout and ABI constraints', () => {
        const base = contractCheckTarget('c-android');
        const invalid = (overrides: Partial<typeof base>) =>
            expect(() => targetConfig({ ...base, ...overrides })).toThrow(BackendDiagnostic);
        invalid({ byteOrder: 'big' });
        invalid({ pointerBits: 32 });
        invalid({ abi: 'go' });
        invalid({ triple: 'armv7a-linux-androideabi' });
        invalid({ triple: 'x86_64-unknown-linux-gnu' });
        invalid({ runtime: 'native' });
        expect(() =>
            targetConfig({
                ...base,
                runtime: 'native',
                triple: 'x86_64-linux-android',
            }),
        ).toThrow(BackendDiagnostic);
        expect(() =>
            targetConfig({
                ...base,
                triple: 'x86_64-linux-android',
                pointerBits: 64,
            }),
        ).not.toThrow();
    });
});

describe('c-android plan assembly declaration', () => {
    it('accepts the C host fields plus androidLibraries and rejects pkgConfig', () => {
        const valid = validateAssemblyDeclaration(
            {
                root: '/assembly',
                profile: 'c-android',
                declaration: {
                    sources: ['host/android/main.c'],
                    sourceRoots: ['host/android'],
                    includeRoots: ['host/common'],
                    androidLibraries: ['sdl2'],
                    assets: [{ source: 'data/a.txt', destination: 'assets/a.txt' }],
                },
                bindings: 'host/android/bindings.json',
            },
            'c-android',
        );
        expect(valid.ok).toBe(true);
        if (valid.ok && valid.value.profile === 'c-android') {
            expect(valid.value.section.androidLibraries).toEqual(['sdl2']);
            expect(valid.value.section.sourceRoots).toEqual(['host/android']);
            expect(valid.value.section.includeRoots).toEqual(['host/common']);
            expect(valid.value.section.bindings).toBe('host/android/bindings.json');
        }

        const pkgOnAndroid = validateAssemblyDeclaration(
            {
                root: '/assembly',
                profile: 'c-android',
                declaration: { sources: ['host/android/main.c'], pkgConfig: ['sdl2'] },
            },
            'c-android',
        );
        expect(pkgOnAndroid.ok).toBe(false);
        if (!pkgOnAndroid.ok)
            expect(pkgOnAndroid.diagnostics).toContainEqual(
                expect.objectContaining({
                    code: 'assembly/profile-fields',
                    message: expect.stringContaining(
                        'Field "pkgConfig" belongs to c-native and cannot appear in the c-android assembly',
                    ),
                }),
            );

        const androidOnNative = validateAssemblyDeclaration(
            {
                root: '/assembly',
                profile: 'c-native',
                declaration: { sources: ['host/c/main.c'], androidLibraries: ['sdl2'] },
            },
            'c-native',
        );
        expect(androidOnNative.ok).toBe(false);
        if (!androidOnNative.ok)
            expect(androidOnNative.diagnostics).toContainEqual(
                expect.objectContaining({
                    code: 'assembly/profile-fields',
                    message: expect.stringContaining(
                        'Field "androidLibraries" belongs to c-android and cannot appear in the c-native assembly',
                    ),
                }),
            );

        const androidOnGo = validateAssemblyDeclaration(
            {
                root: '/assembly',
                profile: 'go-native',
                declaration: { module: 'host/go', androidLibraries: ['sdl2'] },
            },
            'go-native',
        );
        expect(androidOnGo.ok).toBe(false);
        if (!androidOnGo.ok)
            expect(androidOnGo.diagnostics.some((d) => d.code === 'assembly/profile-fields')).toBe(
                true,
            );

        const unsupportedLibrary = validateAssemblyDeclaration(
            {
                root: '/assembly',
                profile: 'c-android',
                declaration: {
                    sources: ['host/android/main.c'],
                    androidLibraries: ['openal'],
                },
            },
            'c-android',
        );
        expect(unsupportedLibrary.ok).toBe(false);
    });
});

describe('c-android project check and emission', () => {
    it('checks the contract with no Android toolchain', () => {
        const w = workspace();
        const project = prepare(w.app, 'android');
        expect(project.profile).toBe('c-android');
        expect(project.product).toBe('executable');
        expect(project.spec.target.runtime).toBe('android');
        const result = project.validate();
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
        expect(result.value.profile).toBe('c-android');
        expect(result.value.target.runtime).toBe('android');

        const checked = spawnSync(process.execPath, [cliPath, 'check', w.app, '--no-cache'], {
            encoding: 'utf8',
            cwd: repoRoot,
            // Removing PATH-independent NDK variables proves the check takes the toolchain-free path.
            env: {
                ...process.env,
                PATH: '',
                ANDROID_NDK_HOME: '',
                ANDROID_NDK_ROOT: '',
                ANDROID_NDK_CLANG: '',
            },
        });
        expect({ status: checked.status, stderr: checked.stderr }).toEqual({
            status: 0,
            stderr: '',
        });
    });

    it('emits the C sources, bindings and Android recipe', () => {
        const w = workspace();
        const project = prepare(w.app, 'android');
        const emitted = emitProject(project);
        const paths = emitted.files.map((file) => file.path);
        expect(paths).toContain('host/android/laminar_generated/bindings.h');
        expect(paths).toContain('host/android/laminar_generated/bindings_internal.h');
        expect(paths).toContain('host/android/laminar_generated/bindings.c');
        expect(paths).toContain('host/android/laminar_generated/program.c');
        expect(paths).toContain('host/android/laminar_generated/bindings.json');
        expect(paths).toContain('build/recipe.json');
        expect(emitted.profile).toBe('c-android');
        expect(emitted.target.runtime).toBe('android');
        expect(emitted.recipe).toMatchObject({
            schemaVersion: 1,
            profile: 'c-android',
            output: 'executable',
            module: 'host/android',
            bindings: 'host/android/laminar_generated/bindings.json',
            sourceRoots: ['host/android/laminar_generated', 'host/android'],
            includeRoots: ['host/android/laminar_generated'],
            androidLibraries: ['sdl2'],
            abiTarget: 'aarch64-linux-android',
            templateVersion: 2,
        });
        if (emitted.recipe.profile === 'c-android') {
            expect(emitted.recipe.sources).toContain('host/android/laminar_generated/program.c');
            expect(emitted.recipe.sources).toContain('host/android/laminar_generated/bindings.c');
            expect(emitted.recipe.sources).toContain('host/android/main.c');
            expect(emitted.recipe.inputs?.sources).toEqual(['host/android/main.c']);
        }
        const text = (path: string) => emitted.files.find((file) => file.path === path)!.text;
        expect(text('host/android/laminar_generated/bindings.h')).toContain('lm_status lm_create(');
        expect(text('host/android/laminar_generated/bindings.h')).toContain('platform_run');
        expect(text('host/android/laminar_generated/program.c')).toContain('platform_run');
    });

    it('keys c-android apart from c-native with stable keys and fingerprints', () => {
        const w = workspace();
        editManifest(w.manifest, (json) => {
            json.adapters['c-native'] = {
                abiVersion: 3,
                entryPolicy: 'repeatable',
                assembly: { sources: ['host/android/main.c'] },
            };
        });
        const android = prepare(w.app, 'android');
        const androidAgain = prepare(w.app, 'android');
        const native = prepare(w.app, 'native');
        const a = validateProject(android);
        const b = validateProject(androidAgain);
        const c = validateProject(native);
        expect(a.targetKey).toBe(b.targetKey);
        expect(a.abiFingerprint).toBe(b.abiFingerprint);
        expect(a.targetKey).not.toBe(c.targetKey);
        expect(a.abiFingerprint).not.toBe(c.abiFingerprint);
        expect(a.profile).toBe('c-android');
        expect(c.profile).toBe('c-native');
        const first = emitProject(android);
        const second = emitProject(androidAgain);
        expect(first.targetKey).toBe(second.targetKey);
        expect(first.abiFingerprint).toBe(second.abiFingerprint);
    });

    it('diagnoses a missing adapter at the manifest and a wrong field in the declaration', () => {
        const missing = workspace();
        editManifest(missing.manifest, (json) => {
            delete json.adapters['c-android'];
        });
        expect(() => prepare(missing.app, 'android')).toThrow(CompileError);
        try {
            prepare(missing.app, 'android');
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            expect(error.diagnostics[0]?.code).toBe('platform/unsupported-adapter');
            expect(error.diagnostics[0]?.message).toContain('c-android');
            expect(
                error.sources
                    ?.get(error.diagnostics[0]!.primary!.sourceId!)
                    ?.path.replaceAll('\\', '/'),
            ).toBe(missing.manifest.replaceAll('\\', '/'));
        }

        const wrong = workspace();
        editManifest(wrong.manifest, (json) => {
            json.adapters['c-android'].assembly = {
                sources: ['host/android/main.c'],
                pkgConfig: ['sdl2'],
            };
        });
        expect(() => prepare(wrong.app, 'android')).toThrow(
            /assembly\/profile-fields: Field "pkgConfig" belongs to c-native and cannot appear in the c-android assembly/,
        );
    });
});

it('declares game-2d c-android and the shared C host core without removing existing adapters', () => {
    const manifest = JSON.parse(
        readFileSync(join(repoRoot, 'examples/platforms/game-2d/platform/platform.json'), 'utf8'),
    );
    expect(manifest.adapters['c-android']).toEqual({
        abiVersion: 3,
        entryPolicy: 'repeatable',
        assembly: {
            sources: ['host/android/main.c', 'host/common/game_host.c'],
            sourceRoots: ['host/android', 'host/common'],
            androidLibraries: ['sdl2'],
        },
    });
    expect(manifest.adapters['c-native']).toEqual({
        abiVersion: 3,
        entryPolicy: 'repeatable',
        assembly: {
            sources: ['host/c/main.c', 'host/common/game_host.c'],
            sourceRoots: ['host/c', 'host/common'],
            pkgConfig: ['sdl2'],
        },
    });
    expect(manifest.adapters['wasm-direct-browser']).toBeDefined();
});

it('stages the shared game-2d host core in c-native assembly', () => {
    const app = join(repoRoot, 'examples/platforms/game-2d/apps/empty.lm');
    const project = prepareProject({
        file: app,
        text: readFileSync(app, 'utf8'),
        sourceId: app,
        target: 'native',
        typeErrors: 'strict',
        writeGeneratedSources: false,
        resolveTarget: () => contractCheckTarget('c-native'),
    });
    const paths = project.files.map((file) => file.path);
    expect(paths).toContain('host/c/main.c');
    expect(paths).toContain('host/common/game_host.c');
    expect(paths).toContain('host/common/game_host.h');
    const emitted = emitProject(project);
    expect(emitted.recipe.profile).toBe('c-native');
    if (emitted.recipe.profile === 'c-native') {
        expect(emitted.recipe.module).toBe('host');
        expect(emitted.recipe.sources).toContain('host/common/game_host.c');
        expect(emitted.recipe.sourceRoots).toEqual([
            'host/laminar_generated',
            'host/c',
            'host/common',
        ]);
        expect(emitted.recipe.includeRoots).toEqual(['host/laminar_generated']);
    }
});

it('stages the Android host and shared core with Android recipe metadata', () => {
    for (const name of ['empty', 'pong']) {
        const app = join(repoRoot, `examples/platforms/game-2d/apps/${name}.lm`);
        const project = prepareProject({
            file: app,
            text: readFileSync(app, 'utf8'),
            sourceId: app,
            target: 'android',
            typeErrors: 'strict',
            writeGeneratedSources: false,
            resolveTarget: () => contractCheckTarget('c-android'),
        });
        const paths = project.files.map((file) => file.path);
        expect(paths).toContain('host/android/main.c');
        expect(paths).toContain('host/common/game_host.c');
        expect(paths).toContain('host/common/game_host.h');
        const hostSource = project.files.find((file) => file.path === 'host/android/main.c');
        expect(hostSource).toBeDefined();
        const source = new TextDecoder().decode(hostSource!.bytes);
        expect(source).toContain('#include <SDL_main.h>');
        expect(source).toContain('SDL_RenderSetLogicalSize');
        expect(source).toContain('SDL_APP_WILLENTERBACKGROUND');
        expect(source).toContain('SDL_APP_WILLENTERFOREGROUND');
        expect(source).toContain('__android_log_print');
        expect(source).toContain('SDL_RenderClear');

        const emitted = emitProject(project);
        const emittedPaths = emitted.files.map((file) => file.path);
        expect(emittedPaths).toContain('host/laminar_generated/bindings.h');
        expect(emittedPaths).toContain('host/laminar_generated/bindings.c');
        expect(emittedPaths).toContain('host/laminar_generated/program.c');
        expect(emittedPaths).toContain('build/recipe.json');
        expect(emitted.profile).toBe('c-android');
        expect(emitted.target.runtime).toBe('android');
        expect(emitted.recipe).toMatchObject({
            schemaVersion: 1,
            profile: 'c-android',
            output: 'executable',
            module: 'host',
            sourceRoots: ['host/laminar_generated', 'host/android', 'host/common'],
            includeRoots: ['host/laminar_generated'],
            androidLibraries: ['sdl2'],
            abiTarget: 'aarch64-linux-android',
            templateVersion: 2,
        });
        if (emitted.recipe.profile === 'c-android') {
            expect(emitted.recipe.sources).toEqual([
                'host/laminar_generated/program.c',
                'host/laminar_generated/bindings.c',
                'host/android/main.c',
                'host/common/game_host.c',
            ]);
            expect(emitted.recipe.inputs?.sources).toEqual([
                'host/android/main.c',
                'host/common/game_host.c',
            ]);
            expect(emitted.recipe.inputs?.sourceRoots).toEqual(['host/android', 'host/common']);
            expect(emitted.recipe.inputs?.module).toBe('host');
        }
    }
});
