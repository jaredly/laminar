// The `c-android` assembly driver: probe the Android SDK/NDK/Gradle/Java/adb/SDL2 toolchain,
// stage the generic Gradle project template, compile `libmain.so` with NDK clang, invoke
// Gradle's debug APK task, and publish the APK at the artifact root.
//
// The C compile is cached separately from packaging metadata, so changing only `android.json`
// repackages through Gradle without recompiling the native host.
import { createHash } from 'node:crypto';
import {
    chmodSync,
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import {
    diag,
    invocationDiagnostic,
    recordTree,
    type AssemblyBuildContext,
    type AssemblyDiagnostic,
    type AssemblyDriver,
    type ToolchainDriverContext,
} from '@/src/backend/boundary-assemble.ts';
import type { AssemblyRecipe, EmittedBoundary } from '@/src/boundary/emit/types.ts';
import { targetKey } from '@/src/backend/target.ts';
import {
    fingerprintParts,
    probe,
    runTool,
    ToolchainError,
    type ResolvedAndroidToolchain,
    type ResolvedToolchain,
} from '@/src/boundary/assemble/toolchain.ts';
import {
    ANDROID_BUILD_TOOLS_BASELINE,
    ANDROID_NDK_BASELINE,
    ANDROID_PREPARE_COMMAND,
    ANDROID_SDL2_CACHE_SUBDIR,
    ANDROID_SDL2_VERSION,
    ANDROID_TOOL_ENV_DEFAULTS,
    androidSdl2CacheRoot,
} from './android-baseline.ts';
import {
    ANDROID_ABI_TRIPLES,
    resolveRecipeAndroidApp,
    type AndroidAbi,
    type ResolvedAndroidApp,
} from './android-config.ts';
import {
    androidTemplateInfo,
    copyDirectoryFiles,
    stageAndroidProjectTemplate,
} from './android-template.ts';
import { cCompilerFlags, stageCInputs } from './assembly.ts';

type EnvLookup = (name: string) => string | undefined;

function envLookup(env: NodeJS.ProcessEnv): EnvLookup {
    const entries = Object.entries(env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
    );
    return (name) => {
        const exact = env[name];
        if (exact !== undefined && exact !== '') return exact;
        if (process.platform !== 'win32') return undefined;
        const upper = name.toUpperCase();
        const found = entries.find(([key]) => key.toUpperCase() === upper);
        return found && found[1] !== '' ? found[1] : undefined;
    };
}

function androidEnvironmentDefaults(environment: NodeJS.ProcessEnv): Record<string, string> {
    const lookup = envLookup(environment);
    const defaults: Record<string, string> = {};
    for (const name of ANDROID_TOOL_ENV_DEFAULTS) {
        const value = lookup(name);
        if (value !== undefined) defaults[name] = value;
    }
    return defaults;
}

function findOnPath(command: string, env: NodeJS.ProcessEnv): string | undefined {
    const path = envLookup(env)('PATH') ?? envLookup(env)('Path');
    if (!path) return undefined;
    const names =
        process.platform === 'win32'
            ? [command, `${command}.exe`, `${command}.cmd`, `${command}.bat`]
            : [command];
    for (const dir of path.split(delimiter)) {
        if (!dir) continue;
        for (const name of names) {
            const candidate = join(dir, name);
            try {
                const stat = statSync(candidate);
                if (stat.isFile()) return candidate;
            } catch {
                /* keep searching */
            }
        }
    }
    return undefined;
}

function requireFileEnv(variable: string, value: string, what: string): string {
    const path = isAbsolute(value) ? value : resolve(value);
    try {
        if (!statSync(path).isFile())
            throw new ToolchainError(
                `${what} selected by ${variable} is not a file: ${value}`,
                'assembly/tool-missing',
            );
    } catch (error) {
        if (error instanceof ToolchainError) throw error;
        throw new ToolchainError(
            `${what} selected by ${variable} is missing: ${value}`,
            'assembly/tool-missing',
        );
    }
    return path;
}

function probeRequired(
    command: string,
    args: readonly string[],
    environment: NodeJS.ProcessEnv,
    what: string,
    help: string,
    code = 'assembly/tool-missing',
): string {
    const result = probe(command, args, environment);
    if (result.status !== 0 || !result.text)
        throw new ToolchainError(
            `${what} is unavailable or failed to report its version (${command} ${args.join(
                ' ',
            )}): ${result.text || 'no output'}${help ? `; ${help}` : ''}`,
            code,
        );
    return result.text;
}

const HOST_TAG =
    process.platform === 'win32'
        ? 'windows-x86_64'
        : process.platform === 'darwin'
          ? 'darwin-x86_64'
          : 'linux-x86_64';

function resolveNdkClang(lookup: EnvLookup): { clang: string; ndkRoot: string } {
    const explicitClang = lookup('ANDROID_NDK_CLANG');
    const ndkRoot = lookup('ANDROID_NDK_HOME') ?? lookup('ANDROID_NDK_ROOT');
    if (explicitClang) {
        const clang = requireFileEnv('ANDROID_NDK_CLANG', explicitClang, 'NDK clang');
        return { clang, ndkRoot: ndkRoot ?? '' };
    }
    if (!ndkRoot)
        throw new ToolchainError(
            `c-android assembly needs the Android NDK (baseline ${ANDROID_NDK_BASELINE}): set ANDROID_NDK_HOME or ANDROID_NDK_ROOT, or ANDROID_NDK_CLANG`,
            'assembly/tool-missing',
        );
    if (!existsSync(ndkRoot) || !statSync(ndkRoot).isDirectory())
        throw new ToolchainError(
            `Android NDK directory selected by ANDROID_NDK_HOME/ANDROID_NDK_ROOT does not exist: ${ndkRoot}`,
            'assembly/tool-missing',
        );
    const executable = process.platform === 'win32' ? 'clang.exe' : 'clang';
    const clang = join(ndkRoot, 'toolchains', 'llvm', 'prebuilt', HOST_TAG, 'bin', executable);
    if (!existsSync(clang))
        throw new ToolchainError(
            `Android NDK clang is missing at ${clang}; set ANDROID_NDK_CLANG or install NDK ${ANDROID_NDK_BASELINE}`,
            'assembly/tool-missing',
        );
    return { clang, ndkRoot };
}

function compareVersions(a: string, b: string): number {
    const left = a
        .split(/[^0-9]+/)
        .filter(Boolean)
        .map(Number);
    const right = b
        .split(/[^0-9]+/)
        .filter(Boolean)
        .map(Number);
    for (let index = 0; index < Math.max(left.length, right.length); index++) {
        const diff = (left[index] ?? 0) - (right[index] ?? 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

function hashTree(root: string, paths: readonly string[]): string {
    const hash = createHash('sha256');
    const visit = (relative: string): void => {
        const absolute = join(root, relative);
        let stat;
        try {
            stat = lstatSync(absolute);
        } catch {
            return;
        }
        if (stat.isSymbolicLink()) throw Error(`SDL2 root must not contain symlinks: ${absolute}`);
        if (stat.isDirectory()) {
            for (const name of readdirSync(absolute).sort())
                visit(relative ? `${relative}/${name}` : name);
            return;
        }
        if (!stat.isFile()) return;
        hash.update(relative);
        hash.update('\0');
        hash.update(readFileSync(absolute));
        hash.update('\0');
    };
    for (const path of [...paths].sort()) visit(path);
    return `sha256:${hash.digest('hex')}`;
}

function resolveSdl2(
    lookup: EnvLookup,
    env: NodeJS.ProcessEnv,
    abi: AndroidAbi,
): Pick<
    ResolvedAndroidToolchain,
    'sdl2Root' | 'sdl2Version' | 'sdl2IncludeDir' | 'sdl2LibDir' | 'sdl2JavaDir' | 'sdl2Fingerprint'
> {
    const explicitRoot = lookup('ANDROID_SDL2_ROOT');
    const root = explicitRoot ?? androidSdl2CacheRoot(env);
    const missing: string[] = [];
    if (!existsSync(root) || !statSync(root).isDirectory()) {
        missing.push(`root directory ${root}`);
    } else {
        const includeCandidates = [join(root, 'include', 'SDL2'), join(root, 'include')];
        if (!includeCandidates.some((dir) => existsSync(join(dir, 'SDL.h'))))
            missing.push('headers include/SDL2/SDL.h');
        if (!existsSync(join(root, 'lib', abi, 'libSDL2.so')))
            missing.push(`lib/${abi}/libSDL2.so`);
        if (!existsSync(join(root, 'java', 'org', 'libsdl', 'app', 'SDLActivity.java')))
            missing.push('Java sources java/org/libsdl/app/SDLActivity.java');
        if (!existsSync(join(root, 'version.txt'))) missing.push('version.txt');
    }
    if (missing.length) {
        const where = explicitRoot
            ? `ANDROID_SDL2_ROOT (${root})`
            : `the prepared SDL2 cache (${root}; set ANDROID_SDL2_ROOT or run \`${ANDROID_PREPARE_COMMAND}\`)`;
        throw new ToolchainError(
            `c-android assembly needs a prepared SDL2 ${ANDROID_SDL2_VERSION} Android root for ${abi}: ${where} is missing ${missing.join(
                ', ',
            )}; run \`${ANDROID_PREPARE_COMMAND}\``,
            'assembly/library-missing',
        );
    }
    const versionText = readFileSync(join(root, 'version.txt'), 'utf8').trim();
    if (!versionText)
        throw new ToolchainError(
            `Prepared SDL2 root ${root} has an empty version.txt; run \`${ANDROID_PREPARE_COMMAND}\``,
            'assembly/library-missing',
        );
    const includeDir = existsSync(join(root, 'include', 'SDL2', 'SDL.h'))
        ? join(root, 'include', 'SDL2')
        : join(root, 'include');
    const libDir = join(root, 'lib', abi);
    const javaDir = join(root, 'java', 'org', 'libsdl', 'app');
    const fingerprint = hashTree(root, [
        'version.txt',
        'include',
        `lib/${abi}/libSDL2.so`,
        'java/org/libsdl/app',
    ]);
    return {
        sdl2Root: root,
        sdl2Version: versionText,
        sdl2IncludeDir: includeDir,
        sdl2LibDir: libDir,
        sdl2JavaDir: javaDir,
        sdl2Fingerprint: fingerprint,
    };
}

function recipeAppOf(ctx: ToolchainDriverContext): {
    app: ResolvedAndroidApp;
    recipe: Extract<AssemblyRecipe, { profile: 'c-android' }>;
} {
    const recipe = ctx.recipe;
    if (!recipe || recipe.profile !== 'c-android')
        throw new ToolchainError(
            'c-android toolchain resolution requires a c-android recipe',
            'assembly/tool-missing',
        );
    const app = resolveRecipeAndroidApp(recipe.appName, recipe.app);
    const expected = ANDROID_ABI_TRIPLES[app.abi];
    if (recipe.abiTarget !== expected)
        throw new ToolchainError(
            `Android recipe target triple ${JSON.stringify(recipe.abiTarget)} does not match app ABI ${JSON.stringify(
                app.abi,
            )} (${expected})`,
            'assembly/invalid-config',
        );
    return { app, recipe };
}

/** Resolve the Android SDK/NDK/Gradle/Java/adb and prepared SDL2 toolchain. */
export function resolveAndroidToolchain(ctx: ToolchainDriverContext): ResolvedToolchain {
    const { target, environment } = ctx;
    const lookup = envLookup(environment);
    const { app, recipe } = recipeAppOf(ctx);
    const androidLibraries = (recipe.androidLibraries ?? ['sdl2']) as readonly string[];
    if (!androidLibraries.includes('sdl2'))
        throw new ToolchainError(
            `Unsupported androidLibraries ${JSON.stringify(androidLibraries)}; only "sdl2" is prepared in this release`,
            'assembly/library-missing',
        );

    const sdkRoot = lookup('ANDROID_SDK_ROOT') ?? lookup('ANDROID_HOME');
    if (!sdkRoot)
        throw new ToolchainError(
            `c-android assembly needs the Android SDK: set ANDROID_SDK_ROOT or ANDROID_HOME (platform android-${app.compileSdk}, baseline build-tools ${ANDROID_BUILD_TOOLS_BASELINE})`,
            'assembly/tool-missing',
        );
    if (!existsSync(sdkRoot) || !statSync(sdkRoot).isDirectory())
        throw new ToolchainError(
            `Android SDK directory selected by ANDROID_SDK_ROOT/ANDROID_HOME does not exist: ${sdkRoot}`,
            'assembly/tool-missing',
        );

    const platformName = `android-${app.compileSdk}`;
    const platformDir = join(sdkRoot, 'platforms', platformName);
    if (!existsSync(platformDir) || !statSync(platformDir).isDirectory())
        throw new ToolchainError(
            `Android SDK platform ${platformName} is missing under ${join(
                sdkRoot,
                'platforms',
            )}; install it with sdkmanager "platforms;${platformName}" (baseline android-${app.compileSdk})`,
            'assembly/tool-missing',
        );
    let platformVersion = platformName;
    try {
        const properties = readFileSync(join(platformDir, 'source.properties'), 'utf8');
        const match = /^Pkg\.Revision\s*=\s*(.+)$/m.exec(properties);
        if (match) platformVersion = match[1]!.trim();
    } catch {
        /* A minimal SDK layout may omit source.properties. */
    }

    const buildToolsRoot = join(sdkRoot, 'build-tools');
    let buildToolsVersions: string[] = [];
    try {
        buildToolsVersions = readdirSync(buildToolsRoot)
            .filter((name) => {
                try {
                    return statSync(join(buildToolsRoot, name)).isDirectory();
                } catch {
                    return false;
                }
            })
            .sort(compareVersions);
    } catch {
        /* reported below */
    }
    if (buildToolsVersions.length === 0)
        throw new ToolchainError(
            `Android SDK build-tools are missing under ${buildToolsRoot}; install them with sdkmanager "build-tools;${ANDROID_BUILD_TOOLS_BASELINE}" (baseline ${ANDROID_BUILD_TOOLS_BASELINE})`,
            'assembly/tool-missing',
        );
    const buildToolsVersion = buildToolsVersions[buildToolsVersions.length - 1]!;

    const { clang: ndkClang, ndkRoot } = resolveNdkClang(lookup);
    const clangVersion = probeRequired(
        ndkClang,
        ['--version'],
        environment,
        'Android NDK clang',
        `set ANDROID_NDK_HOME/ANDROID_NDK_ROOT or ANDROID_NDK_CLANG (baseline NDK ${ANDROID_NDK_BASELINE})`,
    );

    const explicitGradle = lookup('ANDROID_GRADLE') ?? lookup('GRADLE');
    const gradle = explicitGradle
        ? requireFileEnv('ANDROID_GRADLE', explicitGradle, 'Gradle')
        : findOnPath('gradle', environment);
    if (!gradle)
        throw new ToolchainError(
            `c-android assembly needs Gradle: set ANDROID_GRADLE (or GRADLE) to a Gradle ${androidTemplateInfo().wrapperVersion} installation or put gradle on PATH`,
            'assembly/tool-missing',
        );
    const gradleText = probeRequired(
        gradle,
        ['--version'],
        environment,
        'Gradle',
        'set ANDROID_GRADLE or install Gradle 8.11.1',
    );
    const gradleVersion = /Gradle\s+([^\s]+)/.exec(gradleText)?.[1] ?? gradleText;

    const explicitJava = lookup('ANDROID_JAVA');
    let java: string | undefined;
    if (explicitJava) {
        java = requireFileEnv('ANDROID_JAVA', explicitJava, 'Java');
    } else {
        const javaHome = lookup('ANDROID_JAVA_HOME') ?? lookup('JAVA_HOME');
        if (javaHome) {
            const candidate = join(
                javaHome,
                'bin',
                process.platform === 'win32' ? 'java.exe' : 'java',
            );
            if (existsSync(candidate) && statSync(candidate).isFile()) java = candidate;
        }
        java ??= findOnPath('java', environment);
    }
    if (!java)
        throw new ToolchainError(
            'c-android assembly needs Java 17: set ANDROID_JAVA_HOME or JAVA_HOME, ANDROID_JAVA, or put java on PATH',
            'assembly/tool-missing',
        );
    const javaText = probeRequired(
        java,
        ['-version'],
        environment,
        'Java',
        'set ANDROID_JAVA_HOME or JAVA_HOME to a JDK 17 installation',
    );

    const explicitAdb = lookup('ANDROID_ADB');
    let adb: string | undefined;
    if (explicitAdb) {
        adb = requireFileEnv('ANDROID_ADB', explicitAdb, 'adb');
    } else {
        const candidate = join(
            sdkRoot,
            'platform-tools',
            process.platform === 'win32' ? 'adb.exe' : 'adb',
        );
        if (existsSync(candidate) && statSync(candidate).isFile()) adb = candidate;
        else adb = findOnPath('adb', environment);
    }
    if (!adb)
        throw new ToolchainError(
            `c-android assembly needs adb from Android SDK platform-tools: install platform-tools under ${join(
                sdkRoot,
                'platform-tools',
            )} or set ANDROID_ADB`,
            'assembly/tool-missing',
        );
    const adbText = probeRequired(
        adb,
        ['version'],
        environment,
        'adb',
        'install Android SDK platform-tools',
    );

    const template = androidTemplateInfo();
    const sdl = resolveSdl2(lookup, environment, app.abi);
    const sdkFingerprint = fingerprintParts({
        id: 'android-sdk',
        platform: { name: platformName, version: platformVersion },
        buildTools: buildToolsVersion,
    });
    const fingerprint = fingerprintParts({
        schemaVersion: 1,
        id: 'android-clang',
        version: clangVersion,
        targetKey: targetKey(target),
        sdk: { id: 'android-sdk', fingerprint: sdkFingerprint },
        ndk: { baseline: ANDROID_NDK_BASELINE },
        gradle: { version: gradleVersion, wrapper: template.wrapperVersion },
        java: javaText,
        agp: template.agpVersion,
        platform: { id: platformName, version: platformVersion },
        buildTools: buildToolsVersion,
        adb: adbText,
        sdl2: { version: sdl.sdl2Version, fingerprint: sdl.sdl2Fingerprint },
        template: { version: template.fingerprint },
        abi: app.abi,
        minSdk: app.minSdk,
        compileSdk: app.compileSdk,
        libraries: androidLibraries,
    });
    return {
        id: 'android-clang',
        compiler: ndkClang,
        version: clangVersion,
        fingerprint,
        runtime: [target.runtime],
        sdk: { id: 'android-sdk', fingerprint: sdkFingerprint },
        cacheable: true,
        android: {
            abi: app.abi,
            triple: recipe.abiTarget,
            sdkRoot,
            ndkRoot,
            ndkClang,
            gradle,
            java,
            adb,
            sdkPlatform: platformName,
            platformVersion,
            buildToolsVersion,
            agpVersion: template.agpVersion,
            gradleVersion,
            gradleWrapperVersion: template.wrapperVersion,
            javaVersion: javaText,
            adbVersion: adbText,
            ...sdl,
            templateFingerprint: template.fingerprint,
        },
    };
}

const androidCompilerFlags = (options: Parameters<typeof cCompilerFlags>[0]): string[] => [
    ...cCompilerFlags(options),
    '-fPIC',
    '-shared',
    '-Wl,--no-undefined',
    '-Wl,-z,max-page-size=16384',
];

function hashCInputs(stage: string): string {
    const hash = createHash('sha256');
    const visit = (relative: string): void => {
        const absolute = relative === '.' ? stage : join(stage, relative);
        for (const name of readdirSync(absolute).sort()) {
            const child = relative === '.' ? name : `${relative}/${name}`;
            if (
                child === 'build/recipe.json' ||
                child === 'android' ||
                child.startsWith('android/') ||
                child === 'assets' ||
                child.startsWith('assets/')
            )
                continue;
            const stat = lstatSync(join(stage, child));
            if (stat.isDirectory()) {
                visit(child);
                continue;
            }
            if (!stat.isFile()) continue;
            hash.update(child);
            hash.update('\0');
            hash.update(readFileSync(join(stage, child)));
            hash.update('\0');
        }
    };
    visit('.');
    return `sha256:${hash.digest('hex')}`;
}

function cachedLibmain(
    ctx: AssemblyBuildContext,
    emitted: EmittedBoundary,
    android: ResolvedAndroidToolchain,
    app: ResolvedAndroidApp,
    stage: string,
    libmain: string,
    args: readonly string[],
): AssemblyDiagnostic | undefined {
    const cacheOptions = ctx.options.cache;
    const cacheDirectory =
        cacheOptions?.mode === 'enabled' && cacheOptions.directory
            ? cacheOptions.directory
            : undefined;
    const key = fingerprintParts({
        schemaVersion: 1,
        profile: 'c-android',
        stageInputs: hashCInputs(stage),
        compiler: android.ndkClang,
        compilerVersion: (ctx.toolchain as ResolvedToolchain).version,
        toolchain: (ctx.toolchain as ResolvedToolchain).fingerprint,
        abi: app.abi,
        triple: android.triple,
        minSdk: app.minSdk,
        compileSdk: app.compileSdk,
        flags: args.map((arg) => arg.replaceAll(stage, '<stage>')),
    });
    const entry = cacheDirectory
        ? join(cacheDirectory, 'android-c', key.slice('sha256:'.length), 'libmain.so')
        : undefined;
    if (entry && existsSync(entry)) {
        mkdirSync(dirname(libmain), { recursive: true });
        writeFileSync(libmain, readFileSync(entry));
        return undefined;
    }
    const result = runTool(android.ndkClang, args, {
        cwd: stage,
        env: ctx.environment,
        timeout: 300000,
    });
    if (result.status !== 0)
        return invocationDiagnostic(
            emitted.profile,
            stage,
            'Android C build',
            android.ndkClang,
            args,
            result,
        );
    if (!existsSync(libmain))
        return diag('assembly/tool-failure', `Android C build did not produce ${libmain}`, 'tool', {
            stage: 'build',
        });
    if (entry) {
        try {
            mkdirSync(dirname(entry), { recursive: true });
            const temporary = `${entry}.tmp-${process.pid}`;
            writeFileSync(temporary, readFileSync(libmain));
            renameSync(temporary, entry);
        } catch {
            /* cache storage is best effort */
        }
    }
    return undefined;
}

function androidBuildFlags(
    emitted: EmittedBoundary,
    options: Parameters<typeof androidCompilerFlags>[0],
): string[] {
    const recipe = emitted.recipe;
    if (recipe.profile !== 'c-android') return [];
    const app = resolveRecipeAndroidApp(recipe.appName, recipe.app);
    return [
        ...androidCompilerFlags(options),
        `--target=${recipe.abiTarget}${app.minSdk}`,
        '-lSDL2',
        '-llog',
        '-lm',
        `--android-template=${androidTemplateInfo().fingerprint}`,
    ];
}

export const cAndroidAssemblyDriver: AssemblyDriver = {
    profiles: ['c-android'],
    toolName: () => 'android-clang',
    stage: (emitted, ctx) => stageCInputs(emitted, ctx),
    toolchain: (ctx) => ({
        environmentDefaults: androidEnvironmentDefaults(ctx.environment),
        resolve: resolveAndroidToolchain,
    }),
    build: (emitted, ctx) => {
        const recipe = emitted.recipe;
        if (recipe.profile !== 'c-android')
            throw Error('c-android assembly driver called for a non-C-Android recipe');
        const android = ctx.toolchain?.android;
        if (!ctx.toolchain || !android)
            return diag(
                'assembly/tool-missing',
                'c-android build requires a resolved Android toolchain',
                'tool',
                { stage: 'build' },
            );
        const app = resolveRecipeAndroidApp(recipe.appName, recipe.app);
        if (app.artifact !== 'apk')
            return diag(
                'assembly/unsupported-artifact',
                `c-android release packaging ("artifact": "aab") is not supported yet; set "artifact": "apk" in android.json`,
                'validation',
                { stage: 'build' },
            );
        if (android.abi !== app.abi || android.triple !== recipe.abiTarget)
            return diag(
                'assembly/invalid-config',
                `Android toolchain ABI ${android.abi}/${android.triple} does not match recipe ${app.abi}/${recipe.abiTarget}`,
                'validation',
                { stage: 'build' },
            );

        stageAndroidProjectTemplate(ctx.stage, app);
        const sdlJavaTarget = join(
            ctx.stage,
            'android',
            'app',
            'src',
            'main',
            'java',
            'org',
            'libsdl',
            'app',
        );
        copyDirectoryFiles(android.sdl2JavaDir, sdlJavaTarget);
        const jniDir = join(ctx.stage, 'android', 'app', 'src', 'main', 'jniLibs', app.abi);
        mkdirSync(jniDir, { recursive: true });
        cpSync(join(android.sdl2LibDir, 'libSDL2.so'), join(jniDir, 'libSDL2.so'));
        const assets = join(ctx.stage, 'assets');
        if (existsSync(assets) && statSync(assets).isDirectory())
            copyDirectoryFiles(assets, join(ctx.stage, 'android', 'app', 'src', 'main', 'assets'));

        const libmain = join(jniDir, 'libmain.so');
        const includeDirs = [...new Set([...recipe.includeRoots, ...recipe.sourceRoots])].map(
            (path) => join(ctx.stage, path),
        );
        const args = [
            `--target=${recipe.abiTarget}${app.minSdk}`,
            ...androidCompilerFlags(ctx.options),
            ...includeDirs.map((dir) => `-I${dir}`),
            `-I${android.sdl2IncludeDir}`,
            ...recipe.sources.map((source) => join(ctx.stage, source)),
            `-L${android.sdl2LibDir}`,
            '-lSDL2',
            '-llog',
            '-lm',
            '-Wl,--no-undefined',
            '-Wl,-z,max-page-size=16384',
            '-o',
            libmain,
        ];
        const compiled = cachedLibmain(ctx, emitted, android, app, ctx.stage, libmain, args);
        if (compiled) return compiled;

        const project = join(ctx.stage, 'android');
        writeFileSync(
            join(project, 'local.properties'),
            `sdk.dir=${android.sdkRoot.replaceAll('\\', '\\\\')}\n`,
        );
        const gradleEnvironment: NodeJS.ProcessEnv = {
            ...ctx.environment,
            ANDROID_HOME: android.sdkRoot,
            ANDROID_SDK_ROOT: android.sdkRoot,
        };
        const javaHomeCandidate = dirname(dirname(android.java));
        if (
            !gradleEnvironment.JAVA_HOME &&
            dirname(android.java).toLowerCase().endsWith('bin') &&
            existsSync(join(javaHomeCandidate, 'bin'))
        )
            gradleEnvironment.JAVA_HOME = javaHomeCandidate;
        const gradleArgs = ['--no-daemon', 'assembleDebug'];
        const gradle = runTool(android.gradle, gradleArgs, {
            cwd: project,
            env: gradleEnvironment,
            timeout: 600000,
        });
        if (gradle.status !== 0)
            return invocationDiagnostic(
                emitted.profile,
                ctx.stage,
                'Android Gradle build',
                android.gradle,
                gradleArgs,
                gradle,
            );
        const builtApk = join(project, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
        if (!existsSync(builtApk))
            return diag(
                'assembly/tool-failure',
                `Android Gradle build did not produce ${builtApk}`,
                'tool',
                { stage: 'build' },
            );
        const stableApk = join(ctx.stage, recipe.executable);
        mkdirSync(dirname(stableApk), { recursive: true });
        cpSync(builtApk, stableApk);
        if (process.platform !== 'win32') chmodSync(stableApk, 0o755);
        // Keep the artifact relocatable and small: Gradle caches/build outputs are not project files.
        rmSync(join(project, 'local.properties'), { force: true });
        for (const path of [
            join(project, 'app', 'build'),
            join(project, 'build'),
            join(project, '.gradle'),
            join(project, 'app', '.gradle'),
        ])
            rmSync(path, { recursive: true, force: true });
        return undefined;
    },
    recordOutputs: (emitted, ctx) => {
        const recipe = emitted.recipe;
        if (recipe.profile !== 'c-android') return;
        ctx.expected.set(recipe.executable, 'executable');
        recordTree(ctx.stage, ctx.expected, 'android', () => 'source');
    },
    artifactKind: (_emitted, ctx) => (ctx.browserProduct ? 'browser-module' : 'android-apk'),
    artifactAndroid: (emitted, ctx) => {
        const recipe = emitted.recipe;
        if (recipe.profile !== 'c-android') return undefined;
        const app = resolveRecipeAndroidApp(recipe.appName, recipe.app);
        const sdl2Version = ctx.toolchain?.android?.sdl2Version;
        return {
            applicationId: app.applicationId,
            label: app.label,
            versionName: app.versionName,
            versionCode: app.versionCode,
            abi: app.abi,
            abis: [...app.abis],
            minSdk: app.minSdk,
            compileSdk: app.compileSdk,
            targetSdk: app.targetSdk,
            orientation: app.orientation,
            templateVersion: recipe.templateVersion,
            ...(sdl2Version !== undefined ? { sdl2Version } : {}),
        };
    },
    buildFlags: (emitted, options) => androidBuildFlags(emitted, options),
    untrackedInput: (_emitted, entry) => {
        const text = new TextDecoder().decode(entry.bytes);
        return /\b__(?:FILE|BASE_FILE|DATE|TIME|TIMESTAMP)__\b|\\\r?\n|%:|\?\?=|#\s*(?:include_next|import)|\.incbin/.test(
            text,
        );
    },
};

/** Exposed for toolchain-free tests and diagnostics. */
export function androidSdlCacheHint(): string {
    return `run \`${ANDROID_PREPARE_COMMAND}\` (cache: ${ANDROID_SDL2_CACHE_SUBDIR}; set ANDROID_SDL2_ROOT to override)`;
}
