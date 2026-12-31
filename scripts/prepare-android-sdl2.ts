// Prepare pinned SDL2 Android artifacts into the documented cache root (or ANDROID_SDL2_ROOT).
// Ordinary builds never run this and never access the network; after preparation they only read
// the versioned root (`include/`, `lib/<abi>/libSDL2.so`, `java/org/libsdl/app/`, `version.txt`).
import { spawnSync } from 'node:child_process';
import {
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import {
    ANDROID_NDK_BASELINE,
    ANDROID_SDL2_URL,
    ANDROID_SDL2_VERSION,
    androidSdl2CacheRoot,
} from '../src/backends/c/android-baseline.ts';
import { ANDROID_ABIS, type AndroidAbi } from '../src/backends/c/android-config.ts';

const usage = `usage: bun run android:prepare-sdl2 [--root <dir>] [--abi <abi>]... [--force] [--archive <file>]

Builds SDL2 ${ANDROID_SDL2_VERSION} for Android from the pinned source release with the Android NDK
(baseline ${ANDROID_NDK_BASELINE}) and installs it into the prepared SDL2 root:

  include/SDL2/             SDL2 headers
  lib/<abi>/libSDL2.so      per-ABI shared library
  java/org/libsdl/app/      SDLActivity and helper Java sources
  version.txt               pinned SDL2 version

Default root: $ANDROID_SDL2_ROOT or $LAMINAR_CACHE/android-sdl2 or ~/.cache/laminar/android-sdl2.
Requires: ANDROID_NDK_HOME/ANDROID_NDK_ROOT (or Android NDK r27c+), cmake, ninja and tar.`;

function fail(message: string): never {
    console.error(`android:prepare-sdl2: ${message}`);
    process.exit(1);
}

function findOnPath(names: readonly string[], env: NodeJS.ProcessEnv): string | undefined {
    const path = env.PATH ?? env.Path ?? '';
    const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
    for (const dir of path.split(delimiter)) {
        if (!dir) continue;
        for (const name of names)
            for (const ext of exts) {
                const candidate = join(dir, `${name}${ext}`);
                try {
                    if (statSync(candidate).isFile()) return candidate;
                } catch {
                    /* keep searching */
                }
            }
    }
    return undefined;
}

function run(command: string, args: readonly string[], cwd?: string): void {
    const result = spawnSync(command, [...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30 * 60 * 1000,
        maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
        const detail =
            result.error?.message ||
            result.stderr?.trim() ||
            result.stdout?.trim() ||
            `exit status ${String(result.status)}`;
        fail(`${basename(command)} failed: ${command} ${args.join(' ')}\n${detail}`);
    }
}

function copyTree(source: string, target: string): void {
    mkdirSync(target, { recursive: true });
    for (const name of readdirSync(source).sort()) {
        const from = join(source, name);
        const to = join(target, name);
        const stat = lstatSync(from);
        if (stat.isSymbolicLink()) fail(`source archive contains a symlink: ${from}`);
        if (stat.isDirectory()) copyTree(from, to);
        else if (stat.isFile()) writeFileSync(to, readFileSync(from));
    }
}

function findFile(root: string, name: string): string | undefined {
    for (const entry of readdirSync(root).sort()) {
        const path = join(root, entry);
        const stat = lstatSync(path);
        if (stat.isDirectory()) {
            const found = findFile(path, name);
            if (found) return found;
        } else if (stat.isFile() && entry === name) return path;
    }
    return undefined;
}

function preparedRootComplete(root: string, abis: readonly AndroidAbi[]): boolean {
    try {
        if (readFileSync(join(root, 'version.txt'), 'utf8').trim() !== ANDROID_SDL2_VERSION)
            return false;
        const include = [join(root, 'include', 'SDL2', 'SDL.h'), join(root, 'include', 'SDL.h')];
        if (!include.some((path) => existsSync(path))) return false;
        if (!existsSync(join(root, 'java', 'org', 'libsdl', 'app', 'SDLActivity.java')))
            return false;
        return abis.every((abi) => existsSync(join(root, 'lib', abi, 'libSDL2.so')));
    } catch {
        return false;
    }
}

function parseArgs(argv: string[]): {
    root?: string;
    abis: AndroidAbi[];
    force: boolean;
    archive?: string;
    help: boolean;
} {
    let root: string | undefined;
    let force = false;
    let archive: string | undefined;
    let help = false;
    const abis: AndroidAbi[] = [];
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index]!;
        if (arg === '--help' || arg === '-h') help = true;
        else if (arg === '--force') force = true;
        else if (arg === '--root') {
            root = argv[++index];
            if (!root) fail(`${arg} needs a directory\n${usage}`);
        } else if (arg === '--archive') {
            archive = argv[++index];
            if (!archive) fail(`${arg} needs a file\n${usage}`);
        } else if (arg === '--abi') {
            const value = argv[++index];
            if (!value) fail(`${arg} needs an ABI (${ANDROID_ABIS.join(', ')})\n${usage}`);
            for (const one of value.split(',')) {
                if (!(ANDROID_ABIS as readonly string[]).includes(one))
                    fail(
                        `unsupported ABI ${JSON.stringify(one)}; supported: ${ANDROID_ABIS.join(', ')}`,
                    );
                if (!abis.includes(one as AndroidAbi)) abis.push(one as AndroidAbi);
            }
        } else fail(`unknown argument ${arg}\n${usage}`);
    }
    return {
        ...(root ? { root } : {}),
        abis: abis.length ? abis : [...ANDROID_ABIS],
        force,
        ...(archive ? { archive } : {}),
        help,
    };
}

async function main(): Promise<void> {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
        console.log(usage);
        return;
    }
    const root = resolve(options.root ?? process.env.ANDROID_SDL2_ROOT ?? androidSdl2CacheRoot());
    if (!options.force && preparedRootComplete(root, options.abis)) {
        console.log(
            `${root}: SDL2 ${ANDROID_SDL2_VERSION} already prepared (${options.abis.join(', ')})`,
        );
        return;
    }

    const ndkRoot = process.env.ANDROID_NDK_HOME || process.env.ANDROID_NDK_ROOT;
    if (!ndkRoot || !existsSync(ndkRoot))
        fail(
            `an Android NDK is required (baseline ${ANDROID_NDK_BASELINE}); set ANDROID_NDK_HOME or ANDROID_NDK_ROOT`,
        );
    const clangName = process.platform === 'win32' ? 'clang.exe' : 'clang';
    const hostTag =
        process.platform === 'win32'
            ? 'windows-x86_64'
            : process.platform === 'darwin'
              ? 'darwin-x86_64'
              : 'linux-x86_64';
    const ndkClang = join(ndkRoot, 'toolchains', 'llvm', 'prebuilt', hostTag, 'bin', clangName);
    if (!existsSync(ndkClang))
        fail(
            `NDK clang not found at ${ndkClang}; check ANDROID_NDK_HOME (baseline ${ANDROID_NDK_BASELINE})`,
        );
    const toolchainFile = join(ndkRoot, 'build', 'cmake', 'android.toolchain.cmake');
    if (!existsSync(toolchainFile)) fail(`NDK CMake toolchain file not found at ${toolchainFile}`);
    const cmake = process.env.CMAKE || findOnPath(['cmake'], process.env);
    if (!cmake)
        fail(
            'cmake is required to build SDL2 for Android; install CMake 3.22+ and put it on PATH or set CMAKE',
        );
    const ninja =
        process.env.NINJA ||
        join(
            ndkRoot,
            'prebuilt',
            hostTag,
            'bin',
            process.platform === 'win32' ? 'ninja.exe' : 'ninja',
        );
    const ninjaPath = existsSync(ninja) ? ninja : findOnPath(['ninja'], process.env);
    if (!ninjaPath)
        fail(
            `ninja is required to build SDL2 for Android; install ninja or use an NDK that bundles it (${ninja})`,
        );
    const tar = findOnPath(['tar'], process.env);
    if (!tar && !options.archive) fail('tar is required to extract the SDL2 source release');
    else if (!tar) fail('tar is required to extract the SDL2 source archive');

    const parent = dirname(root);
    mkdirSync(parent, { recursive: true });
    const work = mkdtempSync(join(tmpdir(), 'laminar-sdl2-'));
    const stage = mkdtempSync(join(parent, '.android-sdl2-'));
    try {
        let archive = options.archive ? resolve(options.archive) : undefined;
        if (archive) {
            if (!existsSync(archive)) fail(`source archive does not exist: ${archive}`);
            console.log(`Using SDL2 source archive ${archive}`);
        } else {
            archive = join(work, `SDL2-${ANDROID_SDL2_VERSION}.tar.gz`);
            console.log(`Downloading SDL2 ${ANDROID_SDL2_VERSION} from ${ANDROID_SDL2_URL}`);
            let response: Response;
            try {
                response = await fetch(ANDROID_SDL2_URL);
            } catch (error) {
                fail(
                    `could not download SDL2 ${ANDROID_SDL2_VERSION} from ${ANDROID_SDL2_URL}: ${(error as Error).message}. Pass --archive <file> for an offline copy`,
                );
            }
            if (!response.ok)
                fail(
                    `could not download SDL2 ${ANDROID_SDL2_VERSION} from ${ANDROID_SDL2_URL}: HTTP ${response.status}`,
                );
            writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
        }
        const extract = join(work, 'src');
        mkdirSync(extract, { recursive: true });
        console.log('Extracting SDL2 source...');
        // android-project-ant contains symlinks (AndroidManifest.xml and src) that Windows tar cannot
        // create without elevated/developer-mode privileges. The script never reads that directory.
        run(tar, ['-xzf', archive, '-C', extract, '--exclude', '*/android-project-ant']);
        const extracted = readdirSync(extract)
            .map((name) => join(extract, name))
            .find(
                (path) => statSync(path).isDirectory() && existsSync(join(path, 'CMakeLists.txt')),
            );
        if (!extracted) fail(`archive ${archive} did not contain an SDL2 source directory`);
        const sourceRoot = extracted;
        const includeSource = join(sourceRoot, 'include');
        const javaSource = join(
            sourceRoot,
            'android-project',
            'app',
            'src',
            'main',
            'java',
            'org',
            'libsdl',
            'app',
        );
        if (
            !existsSync(join(includeSource, 'SDL.h')) ||
            !existsSync(join(javaSource, 'SDLActivity.java'))
        )
            fail(`unexpected SDL2 source layout under ${sourceRoot}`);

        copyTree(javaSource, join(stage, 'java', 'org', 'libsdl', 'app'));

        let headersStaged = false;
        for (const abi of options.abis) {
            const buildDir = join(work, `build-${abi}`);
            const installDir = join(work, `install-${abi}`);
            console.log(`Building SDL2 libSDL2.so for ${abi}...`);
            run(cmake, [
                '-S',
                sourceRoot,
                '-B',
                buildDir,
                '-G',
                'Ninja',
                `-DCMAKE_MAKE_PROGRAM=${ninjaPath}`,
                `-DCMAKE_TOOLCHAIN_FILE=${toolchainFile}`,
                `-DANDROID_ABI=${abi}`,
                '-DANDROID_PLATFORM=android-24',
                '-DCMAKE_BUILD_TYPE=Release',
                '-DSDL_SHARED=ON',
                '-DSDL_STATIC=OFF',
                '-DSDL_TEST=OFF',
                '-DSDL2_DISABLE_INSTALL=OFF',
                `-DCMAKE_INSTALL_PREFIX=${installDir}`,
            ]);
            run(cmake, ['--build', buildDir, '--config', 'Release']);
            run(cmake, ['--install', buildDir, '--config', 'Release']);
            const library = findFile(installDir, 'libSDL2.so') ?? findFile(buildDir, 'libSDL2.so');
            if (!library)
                fail(`SDL2 build for ${abi} did not produce libSDL2.so under ${buildDir}`);
            mkdirSync(join(stage, 'lib', abi), { recursive: true });
            writeFileSync(join(stage, 'lib', abi, 'libSDL2.so'), readFileSync(library));
            if (!headersStaged) {
                // Install headers include the configured SDL_config.h generated by CMake.
                const installedInclude = [
                    join(installDir, 'include', 'SDL2'),
                    join(installDir, 'include'),
                ].find((dir) => existsSync(join(dir, 'SDL.h')));
                if (!installedInclude)
                    fail(
                        `SDL2 install for ${abi} did not produce headers under ${installDir}/include`,
                    );
                copyTree(installedInclude, join(stage, 'include', 'SDL2'));
                headersStaged = true;
            }
        }
        writeFileSync(join(stage, 'version.txt'), `${ANDROID_SDL2_VERSION}\n`);
        rmSync(root, { recursive: true, force: true });
        renameSync(stage, root);
        console.log(
            `${root}: prepared SDL2 ${ANDROID_SDL2_VERSION} (${options.abis.join(', ')}). Builds now run offline; set ANDROID_SDL2_ROOT=${root} or use this default cache location.`,
        );
    } finally {
        rmSync(work, { recursive: true, force: true });
        if (existsSync(stage)) rmSync(stage, { recursive: true, force: true });
    }
}

await main();
