// Phase 3 of docs/plans/game-2d-android-c.md: the Android host rendering slice and its generic
// Gradle template fixture. The template and emit/recipe checks are toolchain-free. The opt-in
// fixture build skips visibly when Android SDK/NDK/Gradle/SDL2 are unavailable; device install
// steps stay in src/backends/c/android-template/README.md because they need an attached device.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    accessSync,
    constants,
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
import { detectAndroidTarget } from '@/src/backend/host.ts';
import { contractCheckTarget, emitProject, prepareProject } from '@/src/platform-project.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const gameApps = join(repoRoot, 'examples/platforms/game-2d/apps');
const templateDir = join(repoRoot, 'src/backends/c/android-template');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function tmp(prefix: string): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    roots.push(root);
    return root;
}

function which(command: string): string | undefined {
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
        if (!dir) continue;
        const candidates = [join(dir, command)];
        if (process.platform === 'win32' && !/\.[a-z]+$/i.test(command))
            candidates.push(join(dir, `${command}.exe`), join(dir, `${command}.bat`));
        for (const candidate of candidates) {
            try {
                accessSync(candidate, constants.X_OK);
                return candidate;
            } catch {
                /* keep searching */
            }
        }
    }
    return undefined;
}

const HOST_TAG =
    process.platform === 'win32'
        ? 'windows-x86_64'
        : process.platform === 'darwin'
          ? 'darwin-x86_64'
          : 'linux-x86_64';

function ndkClangPath(): string | undefined {
    const explicit = process.env.ANDROID_NDK_CLANG;
    if (explicit && existsSync(explicit)) return explicit;
    const executable = process.platform === 'win32' ? 'clang.exe' : 'clang';
    for (const root of [process.env.ANDROID_NDK_HOME, process.env.ANDROID_NDK_ROOT]) {
        if (!root) continue;
        const candidate = join(root, 'toolchains', 'llvm', 'prebuilt', HOST_TAG, 'bin', executable);
        if (existsSync(candidate)) return candidate;
    }
    return undefined;
}

function sdlJavaRoot(sdlRoot: string): string | undefined {
    const candidates = [
        join(sdlRoot, 'java', 'org', 'libsdl', 'app'),
        join(sdlRoot, 'android-project', 'app', 'src', 'main', 'java', 'org', 'libsdl', 'app'),
    ];
    return candidates.find((dir) => existsSync(join(dir, 'SDLActivity.java')));
}

function sdlIncludePath(sdlRoot: string): string | undefined {
    const candidates = [join(sdlRoot, 'include', 'SDL2'), join(sdlRoot, 'include')];
    return candidates.find((dir) => existsSync(join(dir, 'SDL.h')));
}

function sdlAbi(sdlRoot: string): string | undefined {
    const requested = process.env.ANDROID_ABI;
    const choices = requested ? [requested] : ['arm64-v8a', 'x86_64'];
    return choices.find((abi) => existsSync(join(sdlRoot, 'lib', abi, 'libSDL2.so')));
}

const sdlRoot = process.env.ANDROID_SDL2_ROOT ?? '';
const clang = ndkClangPath();
const sdkRoot = process.env.ANDROID_SDK_ROOT ?? process.env.ANDROID_HOME ?? '';
const gradle = which(process.platform === 'win32' ? 'gradle.bat' : 'gradle') ?? which('gradle');
const sdlHeader = sdlRoot ? sdlIncludePath(sdlRoot) : undefined;
const sdlJava = sdlRoot ? sdlJavaRoot(sdlRoot) : undefined;
const abi = sdlRoot ? sdlAbi(sdlRoot) : undefined;

const missing: string[] = [];
if (!(sdkRoot && existsSync(sdkRoot))) missing.push('ANDROID_SDK_ROOT/ANDROID_HOME');
if (!clang) missing.push('NDK clang (ANDROID_NDK_HOME or ANDROID_NDK_CLANG)');
if (!gradle) missing.push('gradle');
if (!sdlRoot || !existsSync(sdlRoot)) missing.push('ANDROID_SDL2_ROOT');
else {
    if (!sdlHeader) missing.push('SDL2 headers');
    if (!sdlJava) missing.push('SDL2 Java SDLActivity sources');
    if (!abi) missing.push('SDL2 libSDL2.so');
}
const available = missing.length === 0;
if (!available)
    console.warn(
        `[c-android-slice] UNAVAILABLE tools: missing ${missing.join(', ')}. The fixture build case did not run.`,
    );
const suite = available ? describe : describe.skip;
const suiteName = available
    ? 'c-android Gradle fixture build (opt-in)'
    : `c-android Gradle fixture build (opt-in) [UNAVAILABLE: missing ${missing.join(', ')}]`;

const templateFiles = [
    'settings.gradle.kts',
    'build.gradle.kts',
    'gradle.properties',
    'gradle/wrapper/gradle-wrapper.properties',
    'app/build.gradle.kts',
    'app/src/main/AndroidManifest.xml',
    'app/src/main/java/dev/laminar/android/MainActivity.java',
    'app/src/main/res/values/strings.xml',
    'app/src/main/res/values/themes.xml',
    'app/src/main/res/drawable/ic_launcher.xml',
];

function renderTemplate(source: string, values: Record<string, string>): string {
    const rendered = source.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_match, name: string) => {
        const value = values[name];
        if (value === undefined) throw Error(`unresolved Android template token ${name}`);
        return value;
    });
    const leftover = /\{\{[A-Z0-9_]+\}\}/.exec(rendered);
    if (leftover) throw Error(`unresolved Android template token ${leftover[0]}`);
    return rendered;
}

function stageTemplate(destination: string, values: Record<string, string>): void {
    for (const path of templateFiles) {
        const target = join(destination, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(
            target,
            renderTemplate(readFileSync(join(templateDir, path), 'utf8'), values),
        );
    }
}

function writeStaged(root: string, path: string, bytes: Uint8Array): void {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
}

describe('c-android Gradle template fixture (toolchain-free)', () => {
    it('has a complete generic Android project template with the SDLActivity entry', () => {
        for (const path of templateFiles) {
            const file = join(templateDir, path);
            expect(existsSync(file)).toBe(true);
        }
        const read = (path: string) => readFileSync(join(templateDir, path), 'utf8');
        const appGradle = read('app/build.gradle.kts');
        expect(appGradle).toContain('id("com.android.application")');
        expect(appGradle).toContain('compileSdk = {{COMPILE_SDK}}');
        expect(appGradle).toContain('applicationId = "{{APPLICATION_ID}}"');
        expect(appGradle).toContain('abiFilters += listOf("{{ABI}}")');
        expect(appGradle).toContain('signingConfigs.getByName("debug")');
        expect(appGradle).not.toContain('externalNativeBuild');
        expect(appGradle).not.toContain('cmake');

        const manifest = read('app/src/main/AndroidManifest.xml');
        expect(manifest).toContain('android:name=".MainActivity"');
        expect(manifest).toContain('android:exported="true"');
        expect(manifest).toContain('android:screenOrientation="{{ORIENTATION}}"');
        expect(manifest).toContain('orientation|screenSize');
        expect(manifest).toContain('android:icon="@drawable/ic_launcher"');
        expect(manifest).toContain('android:theme="@style/AppTheme"');

        const activity = read('app/src/main/java/dev/laminar/android/MainActivity.java');
        expect(activity).toContain('extends SDLActivity');
        expect(activity).toContain('return "libmain.so";');
        expect(activity).toContain('return "SDL_main";');

        expect(read('settings.gradle.kts')).toContain('rootProject.name = "{{PROJECT_NAME}}"');
        expect(read('build.gradle.kts')).toContain('version "8.7.3"');
        expect(read('gradle/wrapper/gradle-wrapper.properties')).toContain('gradle-8.11.1-bin.zip');
        expect(read('app/src/main/res/values/strings.xml')).toContain('{{APP_LABEL}}');
        expect(read('app/src/main/res/values/themes.xml')).toContain('windowFullscreen');
        expect(read('app/src/main/res/drawable/ic_launcher.xml')).toContain('<vector');
        expect(read('README.md')).toContain('ANDROID_SDL2_ROOT');

        const staged = tmp('laminar-c-android-template-');
        stageTemplate(staged, {
            PROJECT_NAME: 'slice',
            APPLICATION_ID: 'dev.laminar.slice',
            APP_LABEL: 'Slice',
            VERSION_NAME: '1.0',
            VERSION_CODE: '1',
            MIN_SDK: '24',
            COMPILE_SDK: '35',
            TARGET_SDK: '35',
            ABI: 'arm64-v8a',
            ORIENTATION: 'sensorLandscape',
        });
        const builtManifest = readFileSync(
            join(staged, 'app/src/main/AndroidManifest.xml'),
            'utf8',
        );
        expect(builtManifest).not.toContain('{{');
        expect(builtManifest).toContain('android:screenOrientation="sensorLandscape"');
        expect(readFileSync(join(staged, 'app/build.gradle.kts'), 'utf8')).toContain(
            'abiFilters += listOf("arm64-v8a")',
        );
    });

    it('stages the Android host, shared core and template metadata for empty and pong', () => {
        for (const name of ['empty', 'pong']) {
            const project = prepareProject({
                file: join(gameApps, `${name}.lm`),
                text: readFileSync(join(gameApps, `${name}.lm`), 'utf8'),
                sourceId: join(gameApps, `${name}.lm`),
                target: 'android',
                typeErrors: 'strict',
                writeGeneratedSources: false,
                resolveTarget: () => contractCheckTarget('c-android'),
            });
            const emitted = emitProject(project);
            expect(emitted.profile).toBe('c-android');
            expect(emitted.recipe).toMatchObject({
                profile: 'c-android',
                module: 'host',
                androidLibraries: ['sdl2'],
                abiTarget: 'aarch64-linux-android',
                templateVersion: 2,
            });
            if (emitted.recipe.profile === 'c-android') {
                expect(emitted.recipe.sources).toContain('host/android/main.c');
                expect(emitted.recipe.sources).toContain('host/common/game_host.c');
                expect(emitted.recipe.sourceRoots).toEqual([
                    'host/laminar_generated',
                    'host/android',
                    'host/common',
                ]);
                expect(emitted.recipe.inputs?.sources).toEqual([
                    'host/android/main.c',
                    'host/common/game_host.c',
                ]);
            }
            const files = project.files.map((file) => file.path);
            expect(files).toContain('host/android/main.c');
            expect(files).toContain('host/common/game_host.c');
            expect(files).toContain('host/common/game_host.h');
        }
    });

    it('wires Android Back, finger events and shared virtual controls', () => {
        const host = readFileSync(
            join(repoRoot, 'examples/platforms/game-2d/platform/host/android/main.c'),
            'utf8',
        );
        expect(host).toContain('SDL_HINT_TOUCH_MOUSE_EVENTS');
        expect(host).toContain('SDL_TOUCH_MOUSEID');
        expect(host).toContain('SDL_FINGERDOWN');
        expect(host).toContain('SDL_FINGERMOTION');
        expect(host).toContain('SDL_FINGERUP');
        // SDL reports finger positions as fractions of the logical area.
        expect(host).toContain('event.tfinger.x * logical_w');
        expect(host).toContain('event.tfinger.y * logical_h');
        expect(host).toContain('SDL_HINT_ANDROID_TRAP_BACK_BUTTON');
        expect(host).toContain('SDLK_AC_BACK');
        expect(host).toContain('game_input_configure_touch');
        expect(host).toContain('game_input_pointer_down');
        expect(host).toContain('game_input_pointer_move');
        expect(host).toContain('game_input_pointer_up');
        expect(host).toContain('game_input_set_touch_capable');
        expect(host).toContain('game_host_draw_virtual_bar');
        expect(host).toContain('android.hardware.touchscreen');

        const core = readFileSync(
            join(repoRoot, 'examples/platforms/game-2d/platform/host/common/game_host.c'),
            'utf8',
        );
        for (const symbol of [
            'game_input_configure_touch',
            'game_input_virtual_key_down',
            'game_input_pointer_down',
            'game_input_virtual_bar_visible',
            'game_host_virtual_key_rect',
            'game_host_draw_virtual_bar',
            'game_input_clear_held',
        ]) {
            expect(core).toContain(symbol);
        }

        const desktop = readFileSync(
            join(repoRoot, 'examples/platforms/game-2d/platform/host/c/main.c'),
            'utf8',
        );
        for (const token of [
            'pointerdown:',
            'pointermove:',
            'pointerup:',
            'pointercancel:',
            'vkeydown:',
            'vkeyup:',
            'vkeycancel:',
            'blur',
            'pause',
            'touchcapable',
        ]) {
            expect(desktop).toContain(token);
        }
    });
});

suite(suiteName, () => {
    it('compiles libmain.so and packages a debug APK with SDL2', () => {
        const root = tmp('laminar-c-android-slice-');
        const stage = join(root, 'android');
        const chosenAbi = abi!;
        const triple = chosenAbi === 'x86_64' ? 'x86_64-linux-android' : 'aarch64-linux-android';
        const minSdk = 24;
        const appName = process.env.LAMINAR_ANDROID_APP ?? 'empty';
        const appFile = join(gameApps, `${appName}.lm`);
        const project = prepareProject({
            file: appFile,
            text: readFileSync(appFile, 'utf8'),
            sourceId: appFile,
            target: 'android',
            typeErrors: 'strict',
            writeGeneratedSources: false,
            resolveTarget: () => detectAndroidTarget(triple),
        });
        const emitted = emitProject(project);
        if (emitted.recipe.profile !== 'c-android')
            throw Error(`expected c-android recipe, got ${emitted.recipe.profile}`);

        stageTemplate(stage, {
            PROJECT_NAME: appName,
            APPLICATION_ID: `dev.laminar.${appName}`,
            APP_LABEL: appName,
            VERSION_NAME: '1.0',
            VERSION_CODE: '1',
            MIN_SDK: String(minSdk),
            COMPILE_SDK: '35',
            TARGET_SDK: '35',
            ABI: chosenAbi,
            ORIENTATION: 'sensorLandscape',
        });
        for (const file of project.files) {
            if (file.bytes === undefined) throw Error(`missing bytes for ${file.path}`);
            writeStaged(stage, file.path, file.bytes);
        }
        for (const file of emitted.files) writeStaged(stage, file.path, file.bytes);

        const includeDirs = [
            ...new Set([...emitted.recipe.includeRoots, ...emitted.recipe.sourceRoots]),
        ].map((path) => join(stage, path));
        const libDir = join(sdlRoot, 'lib', chosenAbi);
        const jniDir = join(stage, 'app', 'src', 'main', 'jniLibs', chosenAbi);
        mkdirSync(jniDir, { recursive: true });
        cpSync(join(libDir, 'libSDL2.so'), join(jniDir, 'libSDL2.so'));
        const javaTarget = join(stage, 'app', 'src', 'main', 'java', 'org', 'libsdl', 'app');
        cpSync(sdlJava!, javaTarget, { recursive: true });

        const libmain = join(jniDir, 'libmain.so');
        const clangArgs = [
            `--target=${triple}${minSdk}`,
            '-std=c11',
            '-Wall',
            '-Wextra',
            '-Werror',
            '-pedantic',
            '-O0',
            '-fPIC',
            '-shared',
            ...includeDirs.map((dir) => `-I${dir}`),
            `-I${sdlHeader!}`,
            ...emitted.recipe.sources.map((source) => join(stage, source)),
            `-L${libDir}`,
            '-lSDL2',
            '-llog',
            '-lm',
            '-Wl,--no-undefined',
            '-Wl,-z,max-page-size=16384',
            '-o',
            libmain,
        ];
        const compiled = spawnSync(clang!, clangArgs, { cwd: stage, encoding: 'utf8' });
        expect({ status: compiled.status, stderr: compiled.stderr }).toEqual({
            status: 0,
            stderr: '',
        });
        expect(existsSync(libmain)).toBe(true);

        const nmName = process.platform === 'win32' ? 'llvm-nm.exe' : 'llvm-nm';
        const llvmNm = join(dirname(clang!), nmName);
        if (existsSync(llvmNm)) {
            const symbols = spawnSync(llvmNm, ['-D', '--defined-only', libmain], {
                encoding: 'utf8',
            });
            expect(symbols.status).toBe(0);
            expect(symbols.stdout).toContain('SDL_main');
        }

        writeFileSync(
            join(stage, 'local.properties'),
            `sdk.dir=${sdkRoot.replaceAll('\\', '\\\\')}\n`,
        );
        const environment: NodeJS.ProcessEnv = {
            ...process.env,
            ANDROID_HOME: sdkRoot,
            ANDROID_SDK_ROOT: sdkRoot,
        };
        const built = spawnSync(gradle!, ['--no-daemon', 'assembleDebug'], {
            cwd: stage,
            encoding: 'utf8',
            env: environment,
        });
        if (built.status !== 0)
            throw Error(
                `gradle assembleDebug failed (${built.status}):\n${built.stdout}\n${built.stderr}`,
            );
        const apk = join(stage, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
        expect(statSync(apk).isFile()).toBe(true);
        const entries = readFileSync(apk);
        expect(entries.includes(`lib/${chosenAbi}/libmain.so`)).toBe(true);
        expect(entries.includes(`lib/${chosenAbi}/libSDL2.so`)).toBe(true);
        expect(entries.includes('AndroidManifest.xml')).toBe(true);
        expect(entries.includes('classes.dex')).toBe(true);
    });
});
