// Phase 5 of docs/plans/game-2d-android-c.md: automatic c-android assembly and debug APK
// packaging. Toolchain-free config/recipe/probe tests and fake-toolchain staging/build tests always
// run. The real APK/aapt2/zip integration cases skip visibly with UNAVAILABLE naming missing
// SDK/NDK/Gradle/Java/adb/SDL2 when the Android toolchain is not installed.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    chmodSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { androidTarget } from '@/src/backend/target.ts';
import { ToolchainError } from '@/src/boundary/assemble/toolchain.ts';
import {
    androidRecipeMetadata,
    ANDROID_ABI_TRIPLES,
    parseAndroidJson,
    resolveAndroidAppConfig,
} from '@/src/backends/c/android-config.ts';
import { ANDROID_SDL2_VERSION, androidSdl2CacheRoot } from '@/src/backends/c/android-baseline.ts';
import { resolveAndroidToolchain } from '@/src/backends/c/android-assembly.ts';
import { resolveAndroidAdb, selectAndroidDevice } from '@/src/backends/c/android-run.ts';
import { ANDROID_TEMPLATE_FILES, androidTemplateInfo } from '@/src/backends/c/android-template.ts';
import {
    buildArtifact,
    contractCheckTarget,
    emitProject,
    prepareProject,
} from '@/src/platform-project.ts';

setDefaultTimeout(600_000);

const fixture = join(import.meta.dir, 'c-android-fixture');
const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function temp(prefix: string): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
}

function workspace(withAndroidJson?: Record<string, unknown>) {
    const root = temp('laminar-android-package-');
    const platform = join(root, 'platform');
    cpSync(fixture, platform, { recursive: true });
    const app = join(platform, 'apps/main.lm');
    if (withAndroidJson)
        writeFileSync(
            join(platform, 'apps/android.json'),
            JSON.stringify(withAndroidJson, null, 2) + '\n',
        );
    return { root, platform, app };
}

function prepareAndroid(app: string) {
    return prepareProject({
        file: app,
        text: readFileSync(app, 'utf8'),
        sourceId: app,
        target: 'android',
        typeErrors: 'strict',
        writeGeneratedSources: false,
        resolveTarget: () => contractCheckTarget('c-android'),
    });
}

// ---- Android app metadata ---------------------------------------------------------------

describe('android.json metadata and defaults (toolchain-free)', () => {
    it('derives development defaults from the app filename', () => {
        const result = resolveAndroidAppConfig('pong', undefined);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value).toMatchObject({
            name: 'pong',
            applicationId: 'dev.laminar.pong',
            label: 'pong',
            versionName: '1.0',
            versionCode: 1,
            minSdk: 24,
            compileSdk: 35,
            targetSdk: 35,
            abi: 'arm64-v8a',
            triple: 'aarch64-linux-android',
            abis: ['arm64-v8a'],
            orientation: 'sensorLandscape',
            artifact: 'apk',
            explicitApplicationId: false,
        });
        expect(ANDROID_ABI_TRIPLES.x86_64).toBe('x86_64-linux-android');
        expect(androidRecipeMetadata(result.value)).toMatchObject({
            applicationId: 'dev.laminar.pong',
            abis: ['arm64-v8a'],
            artifact: 'apk',
        });
    });

    it('parses every documented field and validates invalid values', () => {
        const valid = resolveAndroidAppConfig('demo', {
            applicationId: 'dev.laminar.demo',
            label: 'Demo Game',
            versionName: '2.3',
            versionCode: 23,
            minSdk: 26,
            compileSdk: 35,
            targetSdk: 34,
            abis: ['x86_64'],
            orientation: 'sensorPortrait',
            icon: 'res/icon.png',
            artifact: 'apk',
        });
        expect(valid.ok).toBe(true);
        if (valid.ok) {
            expect(valid.value).toMatchObject({
                abi: 'x86_64',
                triple: 'x86_64-linux-android',
                label: 'Demo Game',
                versionCode: 23,
                orientation: 'sensorPortrait',
                icon: 'res/icon.png',
            });
        }
        const bad = (raw: unknown) => {
            const result = resolveAndroidAppConfig('demo', raw);
            expect(result.ok).toBe(false);
            return result.ok ? [] : result.problems.map((one) => one.message).join('\n');
        };
        expect(bad({ applicationId: 'not a package' })).toContain('applicationId');
        expect(bad({ versionCode: 0 })).toContain('versionCode');
        expect(bad({ minSdk: 40, compileSdk: 35 })).toContain('compileSdk');
        expect(bad({ targetSdk: 40, compileSdk: 35 })).toContain('targetSdk');
        expect(bad({ abis: ['armeabi-v7a'] })).toContain('unsupported ABI');
        expect(bad({ abis: ['arm64-v8a', 'x86_64'] })).toContain('exactly one ABI');
        expect(bad({ orientation: 'sideways' })).toContain('orientation');
        expect(bad({ icon: '../escape.png' })).toContain('icon');
        expect(bad({ artifact: 'zip' })).toContain('artifact');
        expect(bad({ artifact: 'aab' })).toContain('applicationId');
        expect(bad({ mystery: true })).toContain('Unknown field');
        expect(parseAndroidJson('app.lm', '{ not json').ok).toBe(false);
    });

    it('places resolved metadata in the recipe while leaving generated C unchanged', () => {
        const w = workspace();
        const first = emitProject(prepareAndroid(w.app));
        if (first.recipe.profile !== 'c-android') throw Error('expected c-android recipe');
        expect(first.recipe.appName).toBe('main');
        expect(first.recipe.executable).toBe('main.apk');
        expect(first.recipe.app).toMatchObject({
            applicationId: 'dev.laminar.main',
            abis: ['arm64-v8a'],
        });
        const generated = (emitted: typeof first) =>
            emitted.files
                .filter((file) => file.path.includes('laminar_generated/'))
                .map((file) => [file.path, file.sha256]);
        writeFileSync(
            join(w.platform, 'apps/android.json'),
            JSON.stringify({
                applicationId: 'dev.laminar.configured',
                label: 'Configured',
                versionName: '3.0',
                versionCode: 7,
            }),
        );
        const second = emitProject(prepareAndroid(w.app));
        if (second.recipe.profile !== 'c-android') throw Error('expected c-android recipe');
        expect(second.recipe.app).toMatchObject({
            applicationId: 'dev.laminar.configured',
            label: 'Configured',
            versionName: '3.0',
            versionCode: 7,
        });
        expect(second.recipe.executable).toBe('main.apk');
        expect(generated(second)).toEqual(generated(first));
        expect(second.recipe).not.toEqual(first.recipe);
        expect(readFileSync(join(w.platform, 'apps/android.json'), 'utf8')).toContain('Configured');
    });

    it('has a pinned template with stable fingerprint, AGP and wrapper versions', () => {
        const info = androidTemplateInfo();
        expect(info.agpVersion).toBe('8.7.3');
        expect(info.wrapperVersion).toBe('8.11.1');
        expect(info.fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
        expect(androidTemplateInfo().fingerprint).toBe(info.fingerprint);
        for (const path of ANDROID_TEMPLATE_FILES) expect(info.files.has(path)).toBe(true);
    });

    it('selects the android ABI triple from android.json on a toolchain-free check', () => {
        const w = workspace({ abis: ['x86_64'] });
        const project = prepareAndroid(w.app);
        expect(project.spec.target.triple).toBe('x86_64-linux-android');
        const emitted = emitProject(project);
        if (emitted.recipe.profile !== 'c-android') throw Error('expected c-android recipe');
        expect(emitted.recipe.abiTarget).toBe('x86_64-linux-android');
        expect(emitted.recipe.app?.abis).toEqual(['x86_64']);
    });
});

// ---- Fake Android toolchain -------------------------------------------------------------

type FakeToolchain = {
    root: string;
    sdkRoot: string;
    ndkRoot: string;
    sdlRoot: string;
    env: NodeJS.ProcessEnv;
    logs: { compile: string; gradle: string };
    tools: { clang: string; gradle: string; java: string; adb: string };
};

function writeToolScript(dir: string, name: string, source: string): string {
    mkdirSync(dir, { recursive: true });
    const script = join(dir, `${name}.mjs`);
    writeFileSync(script, source);
    if (process.platform === 'win32') {
        const wrapper = join(dir, `${name}.cmd`);
        writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
        return wrapper;
    }
    const wrapper = join(dir, name);
    writeFileSync(wrapper, `#!${process.execPath}\n${source}`);
    chmodSync(wrapper, 0o755);
    return wrapper;
}

function fakeToolchain(
    options: { devicesOutput?: string; sdlVersion?: string } = {},
): FakeToolchain {
    const root = temp('laminar-fake-android-');
    const sdkRoot = join(root, 'sdk');
    const ndkRoot = join(root, 'ndk');
    const sdlRoot = join(root, 'sdl2');
    const toolsDir = join(root, 'tools');
    const logs = { compile: join(root, 'compile.log'), gradle: join(root, 'gradle.log') };
    const adbLog = join(root, 'adb.log');
    const devicesFile = join(root, 'adb-devices.txt');
    writeFileSync(
        devicesFile,
        options.devicesOutput ?? 'List of devices attached\nFAKESERIAL\tdevice\n',
    );
    mkdirSync(join(sdkRoot, 'platforms', 'android-35'), { recursive: true });
    writeFileSync(
        join(sdkRoot, 'platforms', 'android-35', 'source.properties'),
        'Pkg.Revision=35\n',
    );
    mkdirSync(join(sdkRoot, 'build-tools', '35.0.0'), { recursive: true });
    mkdirSync(join(sdkRoot, 'platform-tools'), { recursive: true });
    mkdirSync(ndkRoot, { recursive: true });
    mkdirSync(join(sdlRoot, 'include', 'SDL2'), { recursive: true });
    writeFileSync(
        join(sdlRoot, 'include', 'SDL2', 'SDL.h'),
        '#pragma once\n#define SDL_MAIN_HANDLED 1\n',
    );
    mkdirSync(join(sdlRoot, 'lib', 'arm64-v8a'), { recursive: true });
    writeFileSync(join(sdlRoot, 'lib', 'arm64-v8a', 'libSDL2.so'), 'FAKE SDL2 LIB\n');
    mkdirSync(join(sdlRoot, 'lib', 'x86_64'), { recursive: true });
    writeFileSync(join(sdlRoot, 'lib', 'x86_64', 'libSDL2.so'), 'FAKE SDL2 LIB X86\n');
    mkdirSync(join(sdlRoot, 'java', 'org', 'libsdl', 'app'), { recursive: true });
    writeFileSync(
        join(sdlRoot, 'java', 'org', 'libsdl', 'app', 'SDLActivity.java'),
        'package org.libsdl.app;\npublic class SDLActivity {}\n',
    );
    writeFileSync(
        join(sdlRoot, 'java', 'org', 'libsdl', 'app', 'SDLInputConnection.java'),
        'package org.libsdl.app;\nclass SDLInputConnection {}\n',
    );
    writeFileSync(join(sdlRoot, 'version.txt'), `${options.sdlVersion ?? ANDROID_SDL2_VERSION}\n`);

    const clang = writeToolScript(
        toolsDir,
        'fake-clang',
        `import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('clang version 18.0.2 (fake NDK r27c)'); process.exit(0); }
appendFileSync(${JSON.stringify(logs.compile)}, args.join(' ') + '\\n');
const out = args[args.indexOf('-o') + 1];
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, 'FAKE ELF\\n' + args.join('\\n') + '\\n');
`,
    );
    const gradle = writeToolScript(
        toolsDir,
        'fake-gradle',
        `import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('Gradle 8.11.1\\n\\nKotlin: 2.0.21'); process.exit(0); }
const cwd = process.cwd();
appendFileSync(${JSON.stringify(logs.gradle)}, cwd + '\\n');
const gradleText = readFileSync(join(cwd, 'app/build.gradle.kts'), 'utf8');
const manifest = readFileSync(join(cwd, 'app/src/main/AndroidManifest.xml'), 'utf8');
const strings = readFileSync(join(cwd, 'app/src/main/res/values/strings.xml'), 'utf8');
const find = (pattern) => (pattern.exec(gradleText) || [])[1] || '';
const walk = (dir, base) => {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path, base));
    else out.push(path.slice(base.length + 1).replaceAll('\\\\', '/'));
  }
  return out;
};
const jniRoot = join(cwd, 'app/src/main/jniLibs');
const jni = walk(jniRoot, jniRoot);
const target = join(cwd, 'app/build/outputs/apk/debug/app-debug.apk');
mkdirSync(join(cwd, 'app/build/outputs/apk/debug'), { recursive: true });
writeFileSync(target, JSON.stringify({
  appId: find(/applicationId\\s*=\\s*"([^"]+)"/),
  versionName: find(/versionName\\s*=\\s*"([^"]+)"/),
  label: (strings.match(/<string name="app_name">([^<]+)<\\/string>/) || [])[1] || '',
  manifestActivity: manifest.includes('android:name=".MainActivity"'),
  orientation: (manifest.match(/screenOrientation="([^"]+)"/) || [])[1] || '',
  abi: find(/abiFilters \\+= listOf\\("([^"]+)"\\)/),
  jni,
}, null, 2) + '\\n');
`,
    );
    const java = writeToolScript(
        toolsDir,
        'fake-java',
        `console.error('openjdk version "17.0.9" 2024-01-16');\n`,
    );
    const adb = writeToolScript(
        toolsDir,
        'fake-adb',
        `import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'version') { console.log('Android Debug Bridge version 1.0.41'); process.exit(0); }
appendFileSync(${JSON.stringify(adbLog)}, args.join(' ') + '\\n');
if (args[0] === 'devices') { process.stdout.write(readFileSync(${JSON.stringify(devicesFile)}, 'utf8')); process.exit(0); }
console.log('Success');
`,
    );
    const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? process.env.USERPROFILE ?? '',
        ANDROID_SDK_ROOT: sdkRoot,
        ANDROID_NDK_HOME: ndkRoot,
        ANDROID_NDK_CLANG: clang,
        ANDROID_SDL2_ROOT: sdlRoot,
        ANDROID_GRADLE: gradle,
        ANDROID_JAVA: java,
        ANDROID_ADB: adb,
    };
    if (process.platform === 'win32') {
        Object.assign(env, {
            USERPROFILE: process.env.USERPROFILE,
            SystemRoot: process.env.SystemRoot,
            COMSPEC: process.env.ComSpec ?? process.env.COMSPEC,
            PATHEXT: process.env.PATHEXT,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
        });
    }
    return { root, sdkRoot, ndkRoot, sdlRoot, env, logs, tools: { clang, gradle, java, adb } };
}

describe('android toolchain resolution and fingerprinting (fake tools)', () => {
    it('resolves SDK/NDK/Gradle/Java/adb/SDL2 and fingerprints every identity', () => {
        const fake = fakeToolchain();
        const w = workspace();
        const emitted = emitProject(prepareAndroid(w.app));
        if (emitted.recipe.profile !== 'c-android') throw Error('expected c-android recipe');
        const target = androidTarget('fake', { triple: 'aarch64-linux-android' });
        const resolve = (env = fake.env) =>
            resolveAndroidToolchain({
                profile: 'c-android',
                target,
                environment: env,
                recipe: emitted.recipe,
            });
        const resolved = resolve();
        expect(resolved.cacheable).toBe(true);
        expect(resolved.id).toBe('android-clang');
        expect(resolved.fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
        expect(resolved.android).toMatchObject({
            abi: 'arm64-v8a',
            triple: 'aarch64-linux-android',
            sdkPlatform: 'android-35',
            buildToolsVersion: '35.0.0',
            agpVersion: '8.7.3',
            gradleWrapperVersion: '8.11.1',
            gradleVersion: '8.11.1',
            sdl2Version: ANDROID_SDL2_VERSION,
        });
        expect(resolved.android?.javaVersion).toContain('17.0.9');
        expect(resolved.android?.adbVersion).toContain('1.0.41');
        expect(resolved.android?.sdl2Fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
        expect(resolve().fingerprint).toBe(resolved.fingerprint);

        const sdlChanged = fakeToolchain({ sdlVersion: '2.30.11' });
        expect(resolve(sdlChanged.env).fingerprint).not.toBe(resolved.fingerprint);
        const gradleChanged = {
            ...fake.env,
            ANDROID_GRADLE: writeToolScript(
                fake.root,
                'fake-gradle-other',
                `const args = process.argv.slice(2); if (args.includes('--version')) console.log('Gradle 8.12.0');`,
            ),
        };
        expect(resolve(gradleChanged).fingerprint).not.toBe(resolved.fingerprint);
    });

    it('reports missing SDK/NDK/Gradle/Java/adb and missing SDL2 with documented diagnostics', () => {
        const fake = fakeToolchain();
        const w = workspace();
        const emitted = emitProject(prepareAndroid(w.app));
        if (emitted.recipe.profile !== 'c-android') throw Error('expected c-android recipe');
        const target = androidTarget('fake', { triple: 'aarch64-linux-android' });
        const resolve = (env: NodeJS.ProcessEnv) =>
            resolveAndroidToolchain({
                profile: 'c-android',
                target,
                environment: env,
                recipe: emitted.recipe,
            });
        const expectError = (env: NodeJS.ProcessEnv, code: string, text: string): void => {
            try {
                resolve(env);
                throw Error('expected a toolchain error');
            } catch (error) {
                expect(error).toBeInstanceOf(ToolchainError);
                if (!(error instanceof ToolchainError)) return;
                expect(error.code).toBe(code);
                expect(error.message).toContain(text);
            }
        };
        const without = (name: string) => {
            const env = { ...fake.env };
            delete env[name];
            return env;
        };
        expectError(without('ANDROID_SDK_ROOT'), 'assembly/tool-missing', 'ANDROID_SDK_ROOT');
        expectError(
            { ...without('ANDROID_NDK_HOME'), ANDROID_NDK_CLANG: '' },
            'assembly/tool-missing',
            'ANDROID_NDK_HOME',
        );
        expectError(without('ANDROID_GRADLE'), 'assembly/tool-missing', 'Gradle');
        expectError(without('ANDROID_JAVA'), 'assembly/tool-missing', 'Java');
        expectError(without('ANDROID_ADB'), 'assembly/tool-missing', 'adb');
        expectError(
            without('ANDROID_SDL2_ROOT'),
            'assembly/library-missing',
            'bun run android:prepare-sdl2',
        );
        const missingAbi = { ...fake.env, ANDROID_SDL2_ROOT: join(fake.root, 'does-not-exist') };
        expectError(missingAbi, 'assembly/library-missing', 'ANDROID_SDL2_ROOT');
        expect(androidSdl2CacheRoot({ LAMINAR_CACHE: join(fake.root, 'cache') })).toBe(
            join(fake.root, 'cache', 'android-sdl2'),
        );
    });
});

// ---- Fake staging/build/cache ------------------------------------------------------------

describe('c-android assembly driver with fake tools (toolchain-free)', () => {
    it('stages the template, compiles libmain.so, runs Gradle, and publishes android-apk', () => {
        const fake = fakeToolchain();
        const w = workspace();
        const project = prepareAndroid(w.app);
        const destination = join(w.root, 'artifact');
        const cache = { mode: 'enabled' as const, directory: join(w.root, 'cache') };
        const artifact = buildArtifact(project, {
            destination,
            cache,
            environment: fake.env,
        });
        expect(artifact.description.state).toBe('built');
        expect(artifact.description.kind).toBe('android-apk');
        expect(artifact.description.execution).toBeUndefined();
        expect(artifact.description.android).toMatchObject({
            applicationId: 'dev.laminar.main',
            label: 'main',
            versionName: '1.0',
            versionCode: 1,
            abi: 'arm64-v8a',
            abis: ['arm64-v8a'],
            minSdk: 24,
            compileSdk: 35,
            targetSdk: 35,
            orientation: 'sensorLandscape',
            templateVersion: 1,
            sdl2Version: ANDROID_SDL2_VERSION,
        });
        expect(artifact.cacheStatus).toBe('miss');
        const paths = artifact.files.map((file) => file.path);
        expect(paths).toContain('main.apk');
        expect(paths).toContain('android/settings.gradle.kts');
        expect(paths).toContain('android/app/build.gradle.kts');
        expect(paths).toContain('android/app/src/main/AndroidManifest.xml');
        expect(paths).toContain('android/app/src/main/java/dev/laminar/android/MainActivity.java');
        expect(paths).toContain('android/app/src/main/java/org/libsdl/app/SDLActivity.java');
        expect(paths).toContain('android/app/src/main/java/org/libsdl/app/SDLInputConnection.java');
        expect(paths).toContain('android/app/src/main/jniLibs/arm64-v8a/libmain.so');
        expect(paths).toContain('android/app/src/main/jniLibs/arm64-v8a/libSDL2.so');
        expect(paths).not.toContain('android/local.properties');
        expect(paths.some((path) => path.includes('app/build/'))).toBe(false);
        const apk = JSON.parse(readFileSync(join(destination, 'main.apk'), 'utf8'));
        expect(apk).toMatchObject({
            appId: 'dev.laminar.main',
            versionName: '1.0',
            label: 'main',
            manifestActivity: true,
            orientation: 'sensorLandscape',
            abi: 'arm64-v8a',
        });
        expect(apk.jni).toEqual(['arm64-v8a/libSDL2.so', 'arm64-v8a/libmain.so']);
        const manifest = readFileSync(
            join(destination, 'android/app/src/main/AndroidManifest.xml'),
            'utf8',
        );
        expect(manifest).not.toContain('{{');
        expect(manifest).toContain('android:screenOrientation="sensorLandscape"');
        const libmain = readFileSync(
            join(destination, 'android/app/src/main/jniLibs/arm64-v8a/libmain.so'),
            'utf8',
        );
        expect(libmain).toContain('--target=aarch64-linux-android24');
        expect(libmain).toContain('-std=c11');
        expect(libmain).toContain('-fPIC');
        expect(libmain).toContain('-shared');
        expect(libmain).toContain('-Wl,-z,max-page-size=16384');
        expect(libmain).toContain('-lSDL2');
        expect(readFileSync(fake.logs.compile, 'utf8').trim().split(/\r?\n/)).toHaveLength(1);
        expect(readFileSync(fake.logs.gradle, 'utf8').trim().split(/\r?\n/)).toHaveLength(1);
    });

    it('reuses the artifact cache unchanged and repackages metadata-only changes without recompiling C', () => {
        const fake = fakeToolchain();
        const w = workspace();
        const project = prepareAndroid(w.app);
        const cache = { mode: 'enabled' as const, directory: join(w.root, 'cache') };
        const first = buildArtifact(project, {
            destination: join(w.root, 'first'),
            cache,
            environment: fake.env,
        });
        expect(first.cacheStatus).toBe('miss');
        const unchanged = buildArtifact(prepareAndroid(w.app), {
            destination: join(w.root, 'second'),
            cache,
            environment: fake.env,
        });
        expect(unchanged.cacheStatus).toBe('hit');
        expect(unchanged.description).toEqual(first.description);
        expect(existsSync(join(unchanged.root, 'main.apk'))).toBe(true);
        expect(readFileSync(fake.logs.compile, 'utf8').trim().split(/\r?\n/)).toHaveLength(1);
        expect(readFileSync(fake.logs.gradle, 'utf8').trim().split(/\r?\n/)).toHaveLength(1);

        const emittedBefore = emitProject(prepareAndroid(w.app));
        const beforeC = new Map(
            emittedBefore.files
                .filter((file) => file.path.includes('laminar_generated/'))
                .map((file) => [file.path, file.sha256]),
        );
        writeFileSync(
            join(w.platform, 'apps/android.json'),
            JSON.stringify({
                applicationId: 'dev.laminar.repackaged',
                label: 'Repackaged',
                versionName: '2.0',
                versionCode: 2,
            }),
        );
        const emittedAfter = emitProject(prepareAndroid(w.app));
        const afterC = new Map(
            emittedAfter.files
                .filter((file) => file.path.includes('laminar_generated/'))
                .map((file) => [file.path, file.sha256]),
        );
        expect(afterC).toEqual(beforeC);
        const repackaged = buildArtifact(prepareAndroid(w.app), {
            destination: join(w.root, 'third'),
            cache,
            environment: fake.env,
        });
        expect(repackaged.cacheStatus).toBe('miss');
        // C compilation was reused from the inner native cache; only Gradle ran again.
        expect(readFileSync(fake.logs.compile, 'utf8').trim().split(/\r?\n/)).toHaveLength(1);
        expect(readFileSync(fake.logs.gradle, 'utf8').trim().split(/\r?\n/)).toHaveLength(2);
        const apk = JSON.parse(readFileSync(join(repackaged.root, 'main.apk'), 'utf8'));
        expect(apk).toMatchObject({
            appId: 'dev.laminar.repackaged',
            versionName: '2.0',
            label: 'Repackaged',
        });
        expect(repackaged.description.android).toMatchObject({
            applicationId: 'dev.laminar.repackaged',
            versionCode: 2,
        });
    });

    it('rejects release AAB packaging in the debug phase and surfaces missing-tool diagnostics', () => {
        const fake = fakeToolchain();
        const w = workspace({
            applicationId: 'dev.laminar.release',
            artifact: 'aab',
        });
        expect(() =>
            buildArtifact(prepareAndroid(w.app), {
                destination: join(w.root, 'aab'),
                cache: { mode: 'disabled' },
                environment: fake.env,
            }),
        ).toThrow(/unsupported-artifact/);
        const plain = workspace();
        const missingSdk = { ...fake.env };
        delete missingSdk.ANDROID_SDK_ROOT;
        expect(() =>
            buildArtifact(prepareAndroid(plain.app), {
                destination: join(plain.root, 'missing-sdk'),
                cache: { mode: 'disabled' },
                environment: missingSdk,
            }),
        ).toThrow(/ANDROID_SDK_ROOT/);
        const missingSdl = { ...fake.env };
        delete missingSdl.ANDROID_SDL2_ROOT;
        expect(() =>
            buildArtifact(prepareAndroid(plain.app), {
                destination: join(plain.root, 'missing-sdl'),
                cache: { mode: 'disabled' },
                environment: missingSdl,
            }),
        ).toThrow(/bun run android:prepare-sdl2/);
    });
});

// ---- Fake adb run selection --------------------------------------------------------------

describe('laminar run --target android device selection (fake adb)', () => {
    it('fails clearly with no device, multiple devices, or a missing serial, and selects one', () => {
        const none = fakeToolchain({ devicesOutput: 'List of devices attached\n' });
        const adb = resolveAndroidAdb(none.env);
        expect(() => selectAndroidDevice(adb, none.env)).toThrow(/No Android device or emulator/);
        expect(() => selectAndroidDevice(adb, none.env, 'MISSING')).toThrow(/not attached/);
        const many = fakeToolchain({
            devicesOutput: 'List of devices attached\nA\tdevice\nB\tdevice\n',
        });
        expect(() => selectAndroidDevice(resolveAndroidAdb(many.env), many.env)).toThrow(
            /Multiple Android devices.*--serial/,
        );
        expect(selectAndroidDevice(resolveAndroidAdb(many.env), many.env, 'B')).toBe('B');
        expect(resolveAndroidAdb(many.env)).toContain('fake-adb');
        expect(() =>
            resolveAndroidAdb({ ...many.env, ANDROID_ADB: join(many.root, 'missing-adb') }),
        ).toThrow(/ANDROID_ADB/);
    });
});

// ---- Real APK integration (skipped visibly without the Android toolchain) ----------------

const HOST_TAG =
    process.platform === 'win32'
        ? 'windows-x86_64'
        : process.platform === 'darwin'
          ? 'darwin-x86_64'
          : 'linux-x86_64';

function which(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
    for (const dir of (env.PATH ?? '').split(delimiter)) {
        if (!dir) continue;
        const candidates = [join(dir, command)];
        if (process.platform === 'win32' && !/\.[a-z]+$/i.test(command))
            candidates.push(join(dir, `${command}.exe`), join(dir, `${command}.bat`));
        for (const candidate of candidates) {
            try {
                if (statSync(candidate).isFile()) return candidate;
            } catch {
                /* keep searching */
            }
        }
    }
    return undefined;
}

const realSdk = process.env.ANDROID_SDK_ROOT ?? process.env.ANDROID_HOME ?? '';
const realNdk = process.env.ANDROID_NDK_HOME ?? process.env.ANDROID_NDK_ROOT ?? '';
const realClangExplicit =
    process.env.ANDROID_NDK_CLANG && existsSync(process.env.ANDROID_NDK_CLANG)
        ? process.env.ANDROID_NDK_CLANG
        : undefined;
const realNdkClang =
    realClangExplicit ??
    (realNdk
        ? join(
              realNdk,
              'toolchains',
              'llvm',
              'prebuilt',
              HOST_TAG,
              'bin',
              process.platform === 'win32' ? 'clang.exe' : 'clang',
          )
        : undefined);
const realGradle =
    (process.env.ANDROID_GRADLE ??
        process.env.GRADLE ??
        which(process.platform === 'win32' ? 'gradle.bat' : 'gradle') ??
        which('gradle')) ||
    '';
const realJava =
    process.env.ANDROID_JAVA ??
    (process.env.JAVA_HOME
        ? join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
        : which('java'));
const realAdb =
    process.env.ANDROID_ADB ??
    (realSdk
        ? join(realSdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb')
        : which('adb'));
const realSdlRoot = process.env.ANDROID_SDL2_ROOT ?? '';
const realMissing: string[] = [];
if (!(realSdk && existsSync(realSdk))) realMissing.push('ANDROID_SDK_ROOT/ANDROID_HOME');
if (!(realNdkClang && existsSync(realNdkClang))) realMissing.push('NDK clang');
if (!(realGradle && existsSync(realGradle))) realMissing.push('gradle');
if (!(realJava && existsSync(realJava))) realMissing.push('Java');
if (!(realAdb && existsSync(realAdb))) realMissing.push('adb');
if (!(realSdlRoot && existsSync(realSdlRoot))) realMissing.push('ANDROID_SDL2_ROOT');
else {
    if (!existsSync(join(realSdlRoot, 'include', 'SDL2', 'SDL.h')))
        realMissing.push('SDL2 headers');
    if (!existsSync(join(realSdlRoot, 'lib', 'arm64-v8a', 'libSDL2.so')))
        realMissing.push('SDL2 libSDL2.so arm64-v8a');
    if (!existsSync(join(realSdlRoot, 'java', 'org', 'libsdl', 'app', 'SDLActivity.java')))
        realMissing.push('SDL2 Java sources');
}
const realAvailable = realMissing.length === 0;
if (!realAvailable)
    console.warn(
        `[c-android-package] UNAVAILABLE tools: missing ${realMissing.join(', ')}. The real APK/aapt2/zip cases did not run.`,
    );
const realSuite = realAvailable ? describe : describe.skip;
const realSuiteName = realAvailable
    ? 'c-android real debug APK packaging (opt-in)'
    : `c-android real debug APK packaging (opt-in) [UNAVAILABLE: missing ${realMissing.join(', ')}]`;

function inspectZipEntries(apkPath: string): { name: string; method: number; offset: number }[] {
    const bytes = readFileSync(apkPath);
    const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw Error('APK has no zip end-of-central-directory');
    const count = bytes.readUInt16LE(eocd + 10);
    const centralOffset = bytes.readUInt32LE(eocd + 16);
    const entries: { name: string; method: number; offset: number }[] = [];
    let offset = centralOffset;
    for (let index = 0; index < count; index++) {
        if (bytes.readUInt32LE(offset) !== 0x02014b50) throw Error('invalid zip central directory');
        const method = bytes.readUInt16LE(offset + 10);
        const nameLength = bytes.readUInt16LE(offset + 28);
        const extraLength = bytes.readUInt16LE(offset + 30);
        const commentLength = bytes.readUInt16LE(offset + 32);
        const localOffset = bytes.readUInt32LE(offset + 42);
        const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
        entries.push({ name, method, offset: localOffset });
        offset += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

realSuite(realSuiteName, () => {
    it('builds a debug APK with expected manifest/activity/ABI libs and 16 KB alignment', () => {
        const env: NodeJS.ProcessEnv = {
            ...process.env,
            ANDROID_SDK_ROOT: realSdk,
            ANDROID_HOME: realSdk,
            ANDROID_NDK_HOME: realNdk,
            ANDROID_GRADLE: realGradle,
            ANDROID_JAVA: realJava,
            ANDROID_ADB: realAdb,
            ANDROID_SDL2_ROOT: realSdlRoot,
        };
        const metadata = {
            applicationId: 'dev.laminar.realcheck',
            label: 'Real Check',
            versionName: '1.0',
            versionCode: 1,
            minSdk: 24,
            compileSdk: 35,
            targetSdk: 35,
            abis: ['arm64-v8a'],
        };
        const w = workspace(metadata);
        const prepare = () =>
            prepareProject({
                file: w.app,
                text: readFileSync(w.app, 'utf8'),
                sourceId: w.app,
                target: 'android',
                typeErrors: 'strict',
                writeGeneratedSources: false,
                resolveTarget: () => androidTarget('real', { triple: 'aarch64-linux-android' }),
            });
        const cache = { mode: 'enabled' as const, directory: join(w.root, 'cache') };
        const artifact = buildArtifact(prepare(), {
            destination: join(w.root, 'artifact'),
            cache,
            environment: env,
        });
        expect(artifact.description.kind).toBe('android-apk');
        expect(artifact.cacheStatus).toBe('miss');
        const apkPath = (artifactRoot: string) => join(artifactRoot, 'main.apk');
        const apk = apkPath(artifact.root);
        expect(statSync(apk).isFile()).toBe(true);
        const entries = inspectZipEntries(apk);
        const names = entries.map((entry) => entry.name);
        expect(names).toContain('AndroidManifest.xml');
        expect(names).toContain('classes.dex');
        expect(names).toContain('lib/arm64-v8a/libmain.so');
        expect(names).toContain('lib/arm64-v8a/libSDL2.so');
        const bytes = readFileSync(apk);
        for (const name of ['lib/arm64-v8a/libmain.so', 'lib/arm64-v8a/libSDL2.so']) {
            const entry = entries.find((one) => one.name === name)!;
            const localOffset = entry.offset;
            const nameLength = bytes.readUInt16LE(localOffset + 26);
            const extraLength = bytes.readUInt16LE(localOffset + 28);
            const dataOffset = localOffset + 30 + nameLength + extraLength;
            expect(entry.method).toBe(0);
            expect(dataOffset % 16384).toBe(0);
        }
        const aapt2 = join(
            realSdk,
            'build-tools',
            '35.0.0',
            process.platform === 'win32' ? 'aapt2.exe' : 'aapt2',
        );
        if (existsSync(aapt2)) {
            const badging = spawnSync(aapt2, ['dump', 'badging', apk], { encoding: 'utf8' });
            expect(badging.status).toBe(0);
            expect(badging.stdout).toContain("package: name='dev.laminar.realcheck'");
            expect(badging.stdout).toContain('Real Check');
            expect(badging.stdout).toMatch(/(?:sdkVersion|minSdkVersion):'24'/);
            expect(badging.stdout).toContain("targetSdkVersion:'35'");
            expect(badging.stdout).toContain('dev.laminar.android.MainActivity');
            expect(badging.stdout).toContain("native-code: 'arm64-v8a'");
            // Rebuilding unchanged reuses the artifact cache.
            const unchanged = buildArtifact(prepare(), {
                destination: join(w.root, 'artifact-unchanged'),
                cache,
                environment: env,
            });
            expect(unchanged.cacheStatus).toBe('hit');
            // Changing only android.json repackages; aapt2 sees the new label and version.
            writeFileSync(
                join(dirname(w.app), 'android.json'),
                JSON.stringify({ ...metadata, label: 'Real Repackaged', versionName: '2.0' }),
            );
            const repackaged = buildArtifact(prepare(), {
                destination: join(w.root, 'artifact-repackaged'),
                cache,
                environment: env,
            });
            expect(repackaged.cacheStatus).toBe('miss');
            const badgingAgain = spawnSync(aapt2, ['dump', 'badging', apkPath(repackaged.root)], {
                encoding: 'utf8',
            });
            expect(badgingAgain.status).toBe(0);
            expect(badgingAgain.stdout).toContain('Real Repackaged');
            expect(badgingAgain.stdout).toContain("versionName='2.0'");
        }
    });
});
