// Package-layout and optional external-tool checks for Android APK/AAB outputs.
//
// Zip/module/native-lib layout and 16 KB page alignment are always checked without extra tools.
// bundletool (for AAB manifest/identity), apkanalyzer (for APK identity) and aapt2 are used when
// available; ordinary builds never require them.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { runTool } from '@/src/boundary/assemble/toolchain.ts';

export type AndroidZipEntry = {
    readonly name: string;
    readonly method: number;
    readonly compressedSize: number;
    readonly uncompressedSize: number;
    readonly localOffset: number;
    readonly dataOffset: number;
};

/** Parse a ZIP central directory without external tools. */
export function readAndroidZip(pathOrBytes: string | Uint8Array): AndroidZipEntry[] {
    const bytes = typeof pathOrBytes === 'string' ? readFileSync(pathOrBytes) : pathOrBytes;
    const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocdMarker = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
    const eocd = view.lastIndexOf(eocdMarker);
    if (eocd < 0) throw Error('Android package has no zip end-of-central-directory');
    const count = view.readUInt16LE(eocd + 10);
    const centralOffset = view.readUInt32LE(eocd + 16);
    const entries: AndroidZipEntry[] = [];
    let offset = centralOffset;
    for (let index = 0; index < count; index++) {
        if (view.readUInt32LE(offset) !== 0x02014b50) throw Error('invalid zip central directory');
        const method = view.readUInt16LE(offset + 10);
        const compressedSize = view.readUInt32LE(offset + 20);
        const uncompressedSize = view.readUInt32LE(offset + 24);
        const nameLength = view.readUInt16LE(offset + 28);
        const extraLength = view.readUInt16LE(offset + 30);
        const commentLength = view.readUInt16LE(offset + 32);
        const localOffset = view.readUInt32LE(offset + 42);
        const name = view.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
        if (view.readUInt32LE(localOffset) !== 0x04034b50)
            throw Error(`invalid zip local header for ${name}`);
        const localNameLength = view.readUInt16LE(localOffset + 26);
        const localExtraLength = view.readUInt16LE(localOffset + 28);
        const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
        entries.push({
            name,
            method,
            compressedSize,
            uncompressedSize,
            localOffset,
            dataOffset,
        });
        offset += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
}

/** Check that every native library is stored uncompressed at a 16 KB page boundary. */
export function checkNativePageAlignment(pathOrBytes: string | Uint8Array): string[] {
    const problems: string[] = [];
    for (const entry of readAndroidZip(pathOrBytes)) {
        if (!entry.name.endsWith('.so')) continue;
        if (entry.method !== 0) {
            problems.push(
                `${entry.name} is compressed (zip method ${entry.method}); native libraries must be stored for 16 KB paging`,
            );
            continue;
        }
        if (entry.dataOffset % 16384 !== 0) {
            problems.push(
                `${entry.name} starts at offset ${entry.dataOffset}, not a 16 KB (16384-byte) page boundary`,
            );
        }
    }
    return problems;
}

export type AndroidPackageExpectation = {
    readonly applicationId: string;
    readonly versionName?: string;
    readonly versionCode?: number;
    readonly label?: string;
    readonly minSdk?: number;
    readonly targetSdk?: number;
    readonly abis: readonly string[];
};

/**
 * Check the module, manifest, dex and native-library layout of an APK or AAB using zip entries.
 * For AABs the base module carries `base/manifest`, `base/dex` and `base/lib/<abi>`.
 */
export function checkAndroidPackageLayout(
    pathOrBytes: string | Uint8Array,
    kind: 'apk' | 'aab',
    abis: readonly string[],
): string[] {
    const entries = readAndroidZip(pathOrBytes);
    const names = new Set(entries.map((entry) => entry.name));
    const problems: string[] = [];
    const require = (name: string, why: string): void => {
        if (!names.has(name)) problems.push(`${kind} is missing ${name} (${why})`);
    };
    if (kind === 'apk') {
        require('AndroidManifest.xml', 'manifest');
        require('classes.dex', 'dex');
        for (const abi of abis) {
            require(`lib/${abi}/libSDL2.so`, `SDL2 native library for ${abi}`);
            require(`lib/${abi}/libmain.so`, `Laminar native library for ${abi}`);
        }
        const actualAbis = new Set(
            entries
                .map((entry) => /^lib\/([^/]+)\//.exec(entry.name)?.[1])
                .filter((abi): abi is string => abi !== undefined),
        );
        for (const abi of actualAbis)
            if (!abis.includes(abi))
                problems.push(`apk contains native libraries for unexpected ABI ${abi}`);
    } else {
        if (!names.has('BundleConfig.pb'))
            problems.push('aab is missing BundleConfig.pb (bundle configuration)');
        require('base/manifest/AndroidManifest.xml', 'base module manifest');
        require('base/dex/classes.dex', 'base module dex');
        for (const abi of abis) {
            require(`base/lib/${abi}/libSDL2.so`, `SDL2 native library for ${abi}`);
            require(`base/lib/${abi}/libmain.so`, `Laminar native library for ${abi}`);
        }
        const actualAbis = new Set(
            entries
                .map((entry) => /^base\/lib\/([^/]+)\//.exec(entry.name)?.[1])
                .filter((abi): abi is string => abi !== undefined),
        );
        for (const abi of actualAbis)
            if (!abis.includes(abi))
                problems.push(
                    `aab base module contains native libraries for unexpected ABI ${abi}`,
                );
    }
    return problems;
}

function executableNames(command: string): string[] {
    if (process.platform !== 'win32') return [command];
    return /\.[a-z0-9]+$/i.test(command)
        ? [command]
        : [command, `${command}.exe`, `${command}.bat`, `${command}.cmd`];
}

function isFile(path: string): boolean {
    try {
        return statSync(path).isFile();
    } catch {
        return false;
    }
}

function findOnPath(command: string, env: NodeJS.ProcessEnv): string | undefined {
    const path = env.PATH ?? env.Path ?? '';
    for (const dir of path.split(delimiter)) {
        if (!dir) continue;
        for (const name of executableNames(command)) {
            const candidate = join(dir, name);
            if (isFile(candidate)) return candidate;
        }
    }
    return undefined;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
    const exact = env[name];
    if (exact !== undefined && exact !== '') return exact;
    if (process.platform !== 'win32') return undefined;
    const upper = name.toUpperCase();
    for (const [key, value] of Object.entries(env))
        if (key.toUpperCase() === upper && value !== undefined && value !== '') return value;
    return undefined;
}

export function findBundletool(env: NodeJS.ProcessEnv = process.env): string | undefined {
    const explicit = envValue(env, 'ANDROID_BUNDLETOOL');
    if (explicit && isFile(explicit)) return explicit;
    return findOnPath('bundletool', env);
}

export function findApkanalyzer(
    sdkRoot: string | undefined,
    env: NodeJS.ProcessEnv = process.env,
): string | undefined {
    const explicit = envValue(env, 'ANDROID_APKANALYZER');
    if (explicit && isFile(explicit)) return explicit;
    if (sdkRoot) {
        for (const relative of [
            ['cmdline-tools', 'latest', 'bin'],
            ['tools', 'bin'],
        ]) {
            for (const name of executableNames('apkanalyzer')) {
                const candidate = join(sdkRoot, ...relative, name);
                if (isFile(candidate)) return candidate;
            }
        }
    }
    return findOnPath('apkanalyzer', env);
}

export function findAapt2(
    sdkRoot: string | undefined,
    env: NodeJS.ProcessEnv = process.env,
): string | undefined {
    const explicit = envValue(env, 'ANDROID_AAPT2');
    if (explicit && isFile(explicit)) return explicit;
    if (sdkRoot) {
        const root = join(sdkRoot, 'build-tools');
        try {
            const versions = readdirSync(root).sort((a, b) =>
                a.localeCompare(b, undefined, { numeric: true }),
            );
            for (const version of versions.reverse()) {
                for (const name of executableNames(
                    process.platform === 'win32' ? 'aapt2.exe' : 'aapt2',
                )) {
                    const candidate = join(root, version, name);
                    if (isFile(candidate)) return candidate;
                }
            }
        } catch {
            /* fall back to PATH */
        }
    }
    return findOnPath('aapt2', env);
}

export function findKeytool(
    javaPath: string | undefined,
    env: NodeJS.ProcessEnv = process.env,
): string | undefined {
    const explicit = envValue(env, 'ANDROID_KEYTOOL');
    if (explicit && isFile(explicit)) return explicit;
    if (javaPath) {
        const candidate = join(
            dirname(javaPath),
            process.platform === 'win32' ? 'keytool.exe' : 'keytool',
        );
        if (isFile(candidate)) return candidate;
    }
    return findOnPath('keytool', env);
}

export type AndroidToolCheck = {
    readonly tool: string;
    readonly available: boolean;
    readonly problems: readonly string[];
};

/** Validate and inspect an AAB with bundletool when it is installed. */
export function checkAabWithBundletool(
    aabPath: string,
    expected: AndroidPackageExpectation,
    env: NodeJS.ProcessEnv = process.env,
): AndroidToolCheck {
    const bundletool = findBundletool(env);
    if (!bundletool) return { tool: 'bundletool', available: false, problems: [] };
    const problems: string[] = [];
    const validated = runTool(bundletool, ['validate', `--bundle=${aabPath}`], {
        env,
        timeout: 120000,
    });
    if (validated.status !== 0)
        problems.push(
            `bundletool validate failed: ${validated.stderr.trim() || validated.stdout.trim() || `exit ${validated.status}`}`,
        );
    const manifest = runTool(
        bundletool,
        ['dump', 'manifest', `--bundle=${aabPath}`, '--module=base'],
        { env, timeout: 120000 },
    );
    if (manifest.status !== 0) {
        problems.push(
            `bundletool dump manifest failed: ${manifest.stderr.trim() || manifest.stdout.trim() || `exit ${manifest.status}`}`,
        );
    } else if (manifest.stdout.includes('<manifest')) {
        const text = manifest.stdout;
        if (!text.includes(`package="${expected.applicationId}"`))
            problems.push(`bundletool manifest package does not match ${expected.applicationId}`);
        if (
            expected.versionName !== undefined &&
            !text.includes(`android:versionName="${expected.versionName}"`)
        )
            problems.push(`bundletool manifest versionName does not match ${expected.versionName}`);
        if (
            expected.versionCode !== undefined &&
            !text.includes(`android:versionCode="${expected.versionCode}"`)
        )
            problems.push(`bundletool manifest versionCode does not match ${expected.versionCode}`);
    }
    return { tool: 'bundletool', available: true, problems };
}

/** Inspect an APK's package identity with apkanalyzer when it is installed. */
export function checkApkWithApkanalyzer(
    apkPath: string,
    expected: AndroidPackageExpectation,
    sdkRoot: string | undefined,
    env: NodeJS.ProcessEnv = process.env,
): AndroidToolCheck {
    const apkanalyzer = findApkanalyzer(sdkRoot, env);
    if (!apkanalyzer) return { tool: 'apkanalyzer', available: false, problems: [] };
    const problems: string[] = [];
    const checks: { args: string[]; expected: string | undefined; field: string }[] = [
        {
            args: ['manifest', 'application-id', apkPath],
            expected: expected.applicationId,
            field: 'applicationId',
        },
        {
            args: ['manifest', 'version-name', apkPath],
            expected: expected.versionName,
            field: 'versionName',
        },
        {
            args: ['manifest', 'version-code', apkPath],
            expected: expected.versionCode?.toString(),
            field: 'versionCode',
        },
        {
            args: ['manifest', 'min-sdk', apkPath],
            expected: expected.minSdk?.toString(),
            field: 'minSdk',
        },
        {
            args: ['manifest', 'target-sdk', apkPath],
            expected: expected.targetSdk?.toString(),
            field: 'targetSdk',
        },
    ];
    for (const check of checks) {
        if (check.expected === undefined) continue;
        const result = runTool(apkanalyzer, check.args, { env, timeout: 60000 });
        if (result.status !== 0) {
            problems.push(
                `apkanalyzer ${check.args.slice(0, 2).join(' ')} failed: ${
                    result.stderr.trim() || result.stdout.trim() || `exit ${result.status}`
                }`,
            );
            continue;
        }
        if (result.stdout.trim() !== check.expected)
            problems.push(
                `apkanalyzer ${check.field} is ${JSON.stringify(result.stdout.trim())}, expected ${JSON.stringify(check.expected)}`,
            );
    }
    return { tool: 'apkanalyzer', available: true, problems };
}
