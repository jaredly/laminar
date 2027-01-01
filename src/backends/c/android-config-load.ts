// Filesystem adapter for `android-config.ts`: finds `android.json` beside an application, reads
// it and checks that the icon it names is a usable file.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CompileError } from '@/src/core/errors.ts';
import {
    androidAppName,
    androidFileExtension,
    parseAndroidJson,
    resolveAndroidAppConfig,
    type ResolvedAndroidApp,
} from './android-config.ts';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function validateAndroidIconFile(appFile: string, configPath: string, icon: string): void {
    const iconPath = join(dirname(appFile), ...icon.replaceAll('\\', '/').split('/'));
    const fail = (message: string): never => {
        throw new CompileError(
            'build',
            'android/invalid-config',
            `${configPath}: android.json field "icon" ${message}`,
        );
    };
    let stat;
    try {
        stat = statSync(iconPath);
    } catch {
        return fail(`does not exist: ${iconPath}`);
    }
    if (!stat.isFile()) return fail(`is not a file: ${iconPath}`);
    const bytes = readFileSync(iconPath);
    if (bytes.length === 0) return fail(`is empty: ${iconPath}`);
    const extension = androidFileExtension(icon).toLowerCase();
    if (extension === '.png') {
        if (
            bytes.length < PNG_SIGNATURE.length ||
            PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)
        )
            fail(`must be a valid PNG (bad signature): ${iconPath}`);
    } else if (extension === '.xml') {
        const text = new TextDecoder().decode(bytes);
        if (!/^\s*(?:<\?xml[^>]*\?>\s*)?</.test(text))
            fail(`must be a valid Android XML resource: ${iconPath}`);
    } else {
        fail(`must be a .png or .xml path inside the application directory`);
    }
}

/**
 * The optional Android metadata file beside an application. An application-specific
 * `<app-name>.android.json` lets several applications share one directory; a directory-wide
 * `android.json` is the fallback.
 */
function findAndroidConfigPath(appFile: string): string | undefined {
    const directory = dirname(appFile);
    for (const name of [`${androidAppName(appFile)}.android.json`, 'android.json']) {
        const path = join(directory, name);
        if (existsSync(path)) return path;
    }
    return undefined;
}

/**
 * Load the optional Android metadata beside an application. Missing file means development
 * defaults; invalid content (including a missing or malformed icon) is reported as
 * `android/invalid-config`.
 */
export function loadAndroidAppConfig(appFile: string): ResolvedAndroidApp {
    const path = findAndroidConfigPath(appFile);
    if (path === undefined) {
        const defaults = resolveAndroidAppConfig(androidAppName(appFile), undefined);
        if (!defaults.ok) throw Error('Android development defaults must be valid');
        return defaults.value;
    }
    let text: string;
    try {
        text = readFileSync(path, 'utf8');
    } catch (error) {
        throw new CompileError(
            'build',
            'android/invalid-config',
            `Cannot read ${path}: ${(error as Error).message}`,
        );
    }
    const result = parseAndroidJson(appFile, text);
    if (!result.ok)
        throw new CompileError(
            'build',
            result.problems[0]?.code ?? 'android/invalid-config',
            `${path}: ${result.problems.map((problem) => problem.message).join('; ')}`,
        );
    if (result.value.icon !== undefined) validateAndroidIconFile(appFile, path, result.value.icon);
    return result.value;
}
