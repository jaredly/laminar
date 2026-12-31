import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
    androidTarget,
    ANDROID_TARGET_POINTER_BITS,
    BackendDiagnostic,
    goTarget,
    isAndroidTargetTriple,
    targetConfig,
    tsTarget,
    type AndroidTargetTriple,
    type TargetConfig,
} from './target.ts';

/** Target selections the compiler command understands. */
export type TargetName = 'native' | 'go';
export const targetNames: readonly TargetName[] = ['native', 'go'];

const tool = (command: string, args: string[]) => {
    const result = spawnSync(command, args, { encoding: 'utf8' });
    if (result.error || result.status !== 0)
        throw new BackendDiagnostic(
            'missing-toolchain',
            `${command} is required for this target but could not be run; for Android set ANDROID_NDK_HOME/ANDROID_NDK_ROOT or ANDROID_NDK_CLANG`,
        );
    return result.stdout.trim() || result.stderr.trim();
};

/** The NDK's bundled clang, from explicit configuration or an installed NDK root. */
function androidClang(): string {
    const explicit = process.env.ANDROID_NDK_CLANG;
    if (explicit) return explicit;
    const executable = process.platform === 'win32' ? 'clang.exe' : 'clang';
    const hostTag =
        process.platform === 'win32'
            ? 'windows-x86_64'
            : process.platform === 'darwin'
              ? 'darwin-x86_64'
              : 'linux-x86_64';
    for (const root of [process.env.ANDROID_NDK_HOME, process.env.ANDROID_NDK_ROOT]) {
        if (!root) continue;
        const candidate = join(root, 'toolchains', 'llvm', 'prebuilt', hostTag, 'bin', executable);
        if (existsSync(candidate)) return candidate;
    }
    // A PATH clang still needs an Android target triple and sysroot to be a real NDK build, but
    // lets a development shell with a target-specific wrapper report the exact version.
    return process.env.ANDROID_NDK_HOME || process.env.ANDROID_NDK_ROOT ? executable : 'clang';
}

/**
 * Describe an Android target with the NDK clang that will build it: the exact compiler version,
 * the ABI triple it reports and the pointer width/byte order it defines.
 */
export function detectAndroidTarget(
    triple: AndroidTargetTriple = 'aarch64-linux-android',
): TargetConfig {
    if (!isAndroidTargetTriple(triple))
        throw new BackendDiagnostic('invalid-target', `Unsupported Android target ${triple}`);
    const command = androidClang();
    const targetFlag = `--target=${triple}`;
    const version = tool(command, ['--version']);
    const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
    const macros = tool(command, [targetFlag, '-dM', '-E', '-x', 'c', nullDevice]);
    const detected = tool(command, [targetFlag, '-dumpmachine']);
    const canonical: AndroidTargetTriple = /^aarch64/.test(detected)
        ? 'aarch64-linux-android'
        : /^x86_64/.test(detected)
          ? 'x86_64-linux-android'
          : (() => {
                throw new BackendDiagnostic(
                    'invalid-target',
                    `Android clang reported unsupported target triple ${JSON.stringify(detected)}`,
                );
            })();
    const pointerBits =
        Number(macros.match(/#define __SIZEOF_POINTER__ (\d+)/)?.[1]) === 4 ? 32 : 64;
    const byteOrder = /#define __BYTE_ORDER__ __ORDER_BIG_ENDIAN__/.test(macros) ? 'big' : 'little';
    if (pointerBits !== ANDROID_TARGET_POINTER_BITS[canonical])
        throw new BackendDiagnostic(
            'invalid-target',
            `Android target ${canonical} reported ${pointerBits}-bit pointers`,
        );
    return androidTarget(version, { triple: canonical, pointerBits, byteOrder });
}

/**
 * Describe a target from the toolchain that will build it. Layout never comes from
 * the machine running the compiler: the native target asks clang for its triple,
 * pointer width and byte order.
 */
export function detectTarget(name: TargetName | 'android'): TargetConfig {
    switch (name) {
        case 'native': {
            const version = tool('clang', ['--version']);
            const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
            const macros = tool('clang', ['-dM', '-E', '-x', 'c', nullDevice]);
            return targetConfig({
                schemaVersion: 1,
                triple: tool('clang', ['-dumpmachine']),
                pointerBits:
                    Number(macros.match(/#define __SIZEOF_POINTER__ (\d+)/)?.[1]) === 4 ? 32 : 64,
                byteOrder: /#define __BYTE_ORDER__ __ORDER_BIG_ENDIAN__/.test(macros)
                    ? 'big'
                    : 'little',
                abi: 'c11',
                toolchain: { compiler: 'clang', version },
                runtime: 'native',
                features: [],
            });
        }
        case 'android':
            return detectAndroidTarget();
        case 'go':
            return goTarget(tool('go', ['version']));
        default:
            throw new BackendDiagnostic('invalid-target', `Unknown target ${String(name)}`);
    }
}

/**
 * The TypeScript toolchain is pinned by this checkout, not discovered on PATH. Its exact
 * version is the physical specialization identity for the ts-node profile.
 */
export function detectTsTarget(): TargetConfig {
    const require = createRequire(import.meta.url);
    const version = (require('typescript/package.json') as { version: string }).version;
    return tsTarget(version);
}

/** The same pinned compiler, distinguished from `ts-node` by the `browser` environment feature. */
export function detectTsBrowserTarget(): TargetConfig {
    const require = createRequire(import.meta.url);
    const version = (require('typescript/package.json') as { version: string }).version;
    return tsTarget(version, { features: ['browser'] });
}
