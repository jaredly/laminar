// Toolchain-free Android app metadata (`android.json` beside an application) and defaults.
//
// The recipe carries the canonical resolved metadata, so a packaging-only change invalidates the
// Android package without changing the generated C source or its lowering fingerprints.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import type { AndroidAppMetadata } from '@/src/boundary/emit/types.ts';
import type { AndroidTargetTriple } from '@/src/backend/target.ts';
import { CompileError } from '@/src/core/errors.ts';

/** Android ABI folder names accepted by the first cut, mapped to their NDK target triple. */
export const ANDROID_ABI_TRIPLES = {
    'arm64-v8a': 'aarch64-linux-android',
    x86_64: 'x86_64-linux-android',
} as const satisfies Record<string, AndroidTargetTriple>;

export type AndroidAbi = keyof typeof ANDROID_ABI_TRIPLES;
export const ANDROID_ABIS = Object.keys(ANDROID_ABI_TRIPLES) as readonly AndroidAbi[];

export const ANDROID_ORIENTATIONS = [
    'unspecified',
    'landscape',
    'portrait',
    'sensorLandscape',
    'sensorPortrait',
    'reverseLandscape',
    'reversePortrait',
    'userLandscape',
    'userPortrait',
    'sensor',
    'fullSensor',
    'locked',
    'user',
    'fullUser',
    'nosensor',
] as const;

export const ANDROID_DEFAULTS = {
    label: undefined,
    versionName: '1.0',
    versionCode: 1,
    minSdk: 24,
    compileSdk: 35,
    targetSdk: 35,
    abi: 'arm64-v8a',
    orientation: 'sensorLandscape',
    artifact: 'apk',
} as const;

export type ResolvedAndroidApp = {
    /** Application filename stem; also the Gradle project name and stable package filename stem. */
    readonly name: string;
    readonly applicationId: string;
    readonly label: string;
    readonly versionName: string;
    readonly versionCode: number;
    readonly minSdk: number;
    readonly compileSdk: number;
    readonly targetSdk: number;
    /** The primary ABI (the first entry of `abis`), used for the check/preview target. */
    readonly abi: AndroidAbi;
    readonly triple: AndroidTargetTriple;
    readonly abis: readonly AndroidAbi[];
    readonly orientation: string;
    readonly icon?: string;
    readonly artifact: 'apk' | 'aab';
    /** True when `applicationId` was explicitly present in `android.json`. */
    readonly explicitApplicationId: boolean;
};

export type AndroidConfigProblem = { readonly code: string; readonly message: string };
export type AndroidConfigResult =
    | { readonly ok: true; readonly value: ResolvedAndroidApp }
    | { readonly ok: false; readonly problems: readonly AndroidConfigProblem[] };

/** The application filename stem, used for development defaults. */
export function androidAppName(file: string): string {
    const stem = basename(file, extname(file));
    return stem.length > 0 ? stem : 'app';
}

/** A safe Android package-id segment derived from the app filename stem. */
export function androidPackageSegment(name: string): string {
    let segment = name.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (segment.length === 0) segment = 'app';
    if (/^[0-9]/.test(segment)) segment = `_${segment}`;
    return segment;
}

/** A safe Gradle root project name. */
export function androidProjectName(name: string): string {
    const clean = name.replace(/[^A-Za-z0-9_.-]/g, '_');
    return clean.length > 0 ? clean : 'app';
}

/** Stable staged path of an application icon inside the artifact inventory. */
export function androidIconStagePath(icon: string): string {
    return `android-metadata/icon${extname(icon).toLowerCase()}`;
}

const APPLICATION_ID = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isInteger = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value);

const KNOWN_FIELDS = [
    'applicationId',
    'label',
    'versionName',
    'versionCode',
    'minSdk',
    'compileSdk',
    'targetSdk',
    'abis',
    'orientation',
    'icon',
    'artifact',
] as const;

/** Validate raw `android.json` data and apply development defaults. */
export function resolveAndroidAppConfig(appName: string, raw: unknown): AndroidConfigResult {
    const problems: AndroidConfigProblem[] = [];
    const problem = (field: string, message: string): void => {
        problems.push({
            code: 'android/invalid-config',
            message: field ? `android.json field ${JSON.stringify(field)} ${message}` : message,
        });
    };
    if (raw !== undefined && !isRecord(raw)) {
        problem('', 'android.json must contain a JSON object');
        return { ok: false, problems };
    }
    const table: Record<string, unknown> = raw ?? {};
    for (const key of Object.keys(table)) {
        if (!(KNOWN_FIELDS as readonly string[]).includes(key)) {
            problems.push({
                code: 'android/unknown-field',
                message: `Unknown field ${JSON.stringify(key)} in android.json`,
            });
        }
    }

    const optionalString = (field: string): string | undefined => {
        const value = table[field];
        if (value === undefined) return undefined;
        if (typeof value !== 'string' || value.length === 0) {
            problem(field, 'must be a non-empty string');
            return undefined;
        }
        return value;
    };
    const optionalInteger = (field: string): number | undefined => {
        const value = table[field];
        if (value === undefined) return undefined;
        if (!isInteger(value) || value <= 0) {
            problem(field, 'must be a positive integer');
            return undefined;
        }
        return value;
    };

    const rawApplicationId = optionalString('applicationId');
    let applicationId = rawApplicationId;
    if (rawApplicationId !== undefined && !APPLICATION_ID.test(rawApplicationId)) {
        problem(
            'applicationId',
            `must be a valid Android application id such as "dev.laminar.app", got ${JSON.stringify(rawApplicationId)}`,
        );
        applicationId = undefined;
    }
    const explicitApplicationId =
        rawApplicationId !== undefined && APPLICATION_ID.test(rawApplicationId);
    if (
        applicationId === undefined &&
        !problems.some((one) => one.message.includes('applicationId'))
    )
        applicationId = `dev.laminar.${androidPackageSegment(appName)}`;

    const label = optionalString('label') ?? appName;
    if (/[\u0000-\u001f]/.test(label)) problem('label', 'must not contain control characters');

    const versionName = optionalString('versionName') ?? ANDROID_DEFAULTS.versionName;
    if (/["\\\u0000-\u001f]/.test(versionName))
        problem('versionName', 'must not contain quotes, backslashes or control characters');

    const versionCode = optionalInteger('versionCode') ?? ANDROID_DEFAULTS.versionCode;
    if (versionCode > 2_100_000_000) problem('versionCode', 'must fit an Android version code');

    const minSdk = optionalInteger('minSdk') ?? ANDROID_DEFAULTS.minSdk;
    const compileSdk = optionalInteger('compileSdk') ?? ANDROID_DEFAULTS.compileSdk;
    const targetSdk = optionalInteger('targetSdk') ?? ANDROID_DEFAULTS.targetSdk;
    for (const [field, value] of [
        ['minSdk', minSdk],
        ['compileSdk', compileSdk],
        ['targetSdk', targetSdk],
    ] as const) {
        if (value < 21 || value > 10000)
            problem(field, `must be between 21 and 10000, got ${value}`);
    }
    if (minSdk > compileSdk)
        problem('minSdk', `must not exceed compileSdk (${minSdk} > ${compileSdk})`);
    if (targetSdk > compileSdk)
        problem('targetSdk', `must not exceed compileSdk (${targetSdk} > ${compileSdk})`);
    if (targetSdk < minSdk)
        problem('targetSdk', `must not be below minSdk (${targetSdk} < ${minSdk})`);

    let abis: AndroidAbi[] = [ANDROID_DEFAULTS.abi];
    const rawAbis = table.abis;
    if (rawAbis !== undefined) {
        if (!Array.isArray(rawAbis)) {
            problem('abis', 'must be an array of ABI names');
        } else if (rawAbis.length === 0) {
            problem('abis', `must list at least one ABI (${ANDROID_ABIS.join(', ')})`);
        } else {
            const selected: AndroidAbi[] = [];
            rawAbis.forEach((entry, index) => {
                if (typeof entry !== 'string') {
                    problem('abis', `entry ${index} must be a string`);
                    return;
                }
                if (!(ANDROID_ABIS as readonly string[]).includes(entry)) {
                    problem(
                        'abis',
                        `contains unsupported ABI ${JSON.stringify(entry)}; supported: ${ANDROID_ABIS.join(', ')}`,
                    );
                    return;
                }
                if (selected.includes(entry as AndroidAbi)) {
                    problem('abis', `lists ABI ${JSON.stringify(entry)} more than once`);
                    return;
                }
                selected.push(entry as AndroidAbi);
            });
            if (selected.length > 0) abis = selected;
        }
    }
    const abi = abis[0]!;

    const orientation = optionalString('orientation') ?? ANDROID_DEFAULTS.orientation;
    if (!(ANDROID_ORIENTATIONS as readonly string[]).includes(orientation))
        problem(
            'orientation',
            `must be one of ${ANDROID_ORIENTATIONS.join(', ')}, got ${JSON.stringify(orientation)}`,
        );

    const icon = optionalString('icon');
    if (icon !== undefined) {
        const normalized = icon.replaceAll('\\', '/');
        if (
            isAbsolute(icon) ||
            /^[A-Za-z]:/.test(icon) ||
            normalized.startsWith('/') ||
            normalized.split('/').includes('..') ||
            !/\.(png|xml)$/i.test(normalized)
        )
            problem(
                'icon',
                'must be a relative .png or .xml path inside the application directory',
            );
    }

    const rawArtifact = optionalString('artifact') ?? ANDROID_DEFAULTS.artifact;
    if (rawArtifact !== 'apk' && rawArtifact !== 'aab')
        problem('artifact', `must be "apk" or "aab", got ${JSON.stringify(rawArtifact)}`);
    const artifact = rawArtifact === 'aab' ? 'aab' : 'apk';
    if (artifact === 'aab' && !explicitApplicationId)
        problem(
            'applicationId',
            'is required for a release build (artifact "aab") and has no development default',
        );

    if (problems.length) return { ok: false, problems };
    return {
        ok: true,
        value: {
            name: appName,
            applicationId: applicationId!,
            label,
            versionName,
            versionCode,
            minSdk,
            compileSdk,
            targetSdk,
            abi,
            triple: ANDROID_ABI_TRIPLES[abi],
            abis,
            orientation,
            ...(icon !== undefined ? { icon } : {}),
            artifact,
            explicitApplicationId,
        },
    };
}

/** Parse `android.json` text for the application named by `appFile`. */
export function parseAndroidJson(appFile: string, text: string): AndroidConfigResult {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (error) {
        return {
            ok: false,
            problems: [
                {
                    code: 'android/invalid-config',
                    message: `android.json is not valid JSON: ${(error as Error).message}`,
                },
            ],
        };
    }
    return resolveAndroidAppConfig(androidAppName(appFile), raw);
}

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
    const extension = extname(icon).toLowerCase();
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

/** The recipe-facing metadata (canonical, with defaults applied). */
export function androidRecipeMetadata(app: ResolvedAndroidApp): AndroidAppMetadata {
    return {
        applicationId: app.applicationId,
        label: app.label,
        versionName: app.versionName,
        versionCode: app.versionCode,
        minSdk: app.minSdk,
        compileSdk: app.compileSdk,
        targetSdk: app.targetSdk,
        abis: [...app.abis],
        orientation: app.orientation,
        ...(app.icon !== undefined ? { icon: app.icon } : {}),
        artifact: app.artifact,
    };
}

/** Resolve the recipe's canonical metadata back into the full app record. */
export function resolveRecipeAndroidApp(
    appName: string,
    metadata: AndroidAppMetadata | undefined,
): ResolvedAndroidApp {
    const result = resolveAndroidAppConfig(appName, metadata);
    if (!result.ok)
        throw new CompileError(
            'build',
            result.problems[0]?.code ?? 'android/invalid-config',
            `Invalid Android recipe metadata: ${result.problems
                .map((problem) => problem.message)
                .join('; ')}`,
        );
    return result.value;
}
