// Pinned Android build baseline documented in src/backends/c/android-template/README.md.
// Changing any pinned value must be reflected in the toolchain/template fingerprints and docs.
import { homedir } from 'node:os';
import { join } from 'node:path';

export const ANDROID_NDK_BASELINE = 'r27c (27.2.12479018)';
export const ANDROID_SDK_PLATFORM_BASELINE = 35;
export const ANDROID_BUILD_TOOLS_BASELINE = '35.0.0';
export const ANDROID_GRADLE_BASELINE = '8.11.1';
export const ANDROID_AGP_BASELINE = '8.7.3';
export const ANDROID_JAVA_BASELINE = 17;
export const ANDROID_SDL2_VERSION = '2.30.10';
export const ANDROID_SDL2_URL =
    'https://github.com/libsdl-org/SDL/releases/download/release-2.30.10/SDL2-2.30.10.tar.gz';
export const ANDROID_SDL2_CACHE_SUBDIR = 'android-sdl2';
export const ANDROID_PREPARE_COMMAND = 'bun run android:prepare-sdl2';

/** Documented prepared-SDL2 cache root used when `ANDROID_SDL2_ROOT` is not set. */
export function androidSdl2CacheRoot(env: NodeJS.ProcessEnv = process.env): string {
    const base = env.LAMINAR_CACHE || join(homedir(), '.cache', 'laminar');
    return join(base, ANDROID_SDL2_CACHE_SUBDIR);
}

/** Environment variables that select Android hosts/tools explicitly. */
export const ANDROID_TOOL_ENV_DEFAULTS = [
    'ANDROID_HOME',
    'ANDROID_SDK_ROOT',
    'ANDROID_NDK_HOME',
    'ANDROID_NDK_ROOT',
    'ANDROID_NDK_CLANG',
    'ANDROID_SDL2_ROOT',
    'ANDROID_GRADLE',
    'GRADLE',
    'ANDROID_JAVA',
    'ANDROID_JAVA_HOME',
    'JAVA_HOME',
    'ANDROID_ADB',
    'GRADLE_USER_HOME',
    'ANDROID_USER_HOME',
    'ANDROID_PREFS_ROOT',
    'ANDROID_KEYSTORE',
    'ANDROID_KEYSTORE_PATH',
    'ANDROID_KEYSTORE_PASSWORD',
    'ANDROID_KEYSTORE_PASS',
    'ANDROID_KEY_ALIAS',
    'ANDROID_KEY_PASSWORD',
    'ANDROID_KEY_PASS',
    'LAMINAR_CACHE',
    'LOCALAPPDATA',
    'APPDATA',
    'USERPROFILE',
    'HOME',
    'COMSPEC',
] as const;
