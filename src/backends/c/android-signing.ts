// Release signing configuration for `artifact: "aab"` builds.
//
// Keys come from documented environment variables or Gradle properties (user-home
// `gradle.properties`, `ORG_GRADLE_PROJECT_*` environment variables, or the standard injected
// signing properties). Keystores are never staged, copied into the artifact, or committed; only
// the validated path and passwords are passed to Gradle through its environment.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fingerprintParts } from '@/src/boundary/assemble/toolchain.ts';

export type ReleaseSigningConfig = {
    /** Absolute path of the release keystore. */
    readonly keystorePath: string;
    readonly storePassword: string;
    readonly keyAlias: string;
    readonly keyPassword: string;
    /** Stable identity of the keystore, alias and passwords (never the raw secrets). */
    readonly fingerprint: string;
};

export type ReleaseSigningResult =
    | { readonly ok: true; readonly value: ReleaseSigningConfig }
    | { readonly ok: false; readonly problems: readonly string[] };

/** Environment variable and Gradle property names accepted for each signing field. */
export const ANDROID_RELEASE_SIGNING_FIELDS = [
    {
        field: 'keystore',
        env: ['ANDROID_KEYSTORE', 'ANDROID_KEYSTORE_PATH'],
        properties: ['laminar.android.keystore', 'android.injected.signing.store.file'],
    },
    {
        field: 'store password',
        env: ['ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEYSTORE_PASS'],
        properties: ['laminar.android.keystorePassword', 'android.injected.signing.store.password'],
    },
    {
        field: 'key alias',
        env: ['ANDROID_KEY_ALIAS'],
        properties: ['laminar.android.keyAlias', 'android.injected.signing.key.alias'],
    },
    {
        field: 'key password',
        env: ['ANDROID_KEY_PASSWORD', 'ANDROID_KEY_PASS'],
        properties: ['laminar.android.keyPassword', 'android.injected.signing.key.password'],
    },
] as const;

/** Signed APK/AAB build environment variables derived from a resolved signing config. */
export function releaseSigningEnvironment(config: ReleaseSigningConfig): Record<string, string> {
    return {
        ANDROID_KEYSTORE: config.keystorePath,
        ANDROID_KEYSTORE_PASSWORD: config.storePassword,
        ANDROID_KEY_ALIAS: config.keyAlias,
        ANDROID_KEY_PASSWORD: config.keyPassword,
    };
}

type EnvLookup = (name: string) => string | undefined;

function envLookup(environment: NodeJS.ProcessEnv): EnvLookup {
    const entries = Object.entries(environment).filter(
        (entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== '',
    );
    return (name) => {
        const exact = environment[name];
        if (exact !== undefined && exact !== '') return exact;
        if (process.platform !== 'win32') return undefined;
        const upper = name.toUpperCase();
        const found = entries.find(([key]) => key.toUpperCase() === upper);
        return found ? found[1] : undefined;
    };
}

function parseGradleProperties(text: string): Map<string, string> {
    const properties = new Map<string, string>();
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith('!')) continue;
        const separator = line.search(/[=:]/);
        const key = (separator < 0 ? line : line.slice(0, separator)).trim();
        const value = separator < 0 ? '' : line.slice(separator + 1).trim();
        if (key) properties.set(key, value);
    }
    return properties;
}

function gradlePropertySources(environment: NodeJS.ProcessEnv): {
    fileProperties: Map<string, string>;
    envKeys: EnvLookup;
} {
    const lookup = envLookup(environment);
    const fileProperties = new Map<string, string>();
    const candidates: string[] = [];
    const gradleHome = lookup('GRADLE_USER_HOME');
    if (gradleHome) candidates.push(join(gradleHome, 'gradle.properties'));
    else {
        const home = lookup('HOME') ?? lookup('USERPROFILE');
        if (home) candidates.push(join(home, '.gradle', 'gradle.properties'));
    }
    const seen = new Set<string>();
    for (const path of candidates) {
        const key = process.platform === 'win32' ? path.toLowerCase() : path;
        if (seen.has(key)) continue;
        seen.add(key);
        try {
            if (!existsSync(path)) continue;
            for (const [name, value] of parseGradleProperties(readFileSync(path, 'utf8')))
                fileProperties.set(name, value);
        } catch {
            /* Unreadable user Gradle properties are treated as absent. */
        }
    }
    return { fileProperties, envKeys: lookup };
}

function propertyValue(
    sources: { fileProperties: Map<string, string>; envKeys: EnvLookup },
    names: readonly string[],
): string | undefined {
    for (const name of names) {
        const fromFile = sources.fileProperties.get(name);
        if (fromFile !== undefined && fromFile !== '') return fromFile;
        const exact = sources.envKeys(`ORG_GRADLE_PROJECT_${name}`);
        if (exact !== undefined && exact !== '') return exact;
        const underscored = sources.envKeys(`ORG_GRADLE_PROJECT_${name.replaceAll('.', '_')}`);
        if (underscored !== undefined && underscored !== '') return underscored;
    }
    return undefined;
}

/** Resolve release signing from environment variables or Gradle properties. */
export function resolveReleaseSigning(
    environment: NodeJS.ProcessEnv,
    options: { readonly cwd?: string } = {},
): ReleaseSigningResult {
    const lookup = envLookup(environment);
    const gradle = gradlePropertySources(environment);
    const problems: string[] = [];
    const values: Record<string, string | undefined> = {};
    for (const entry of ANDROID_RELEASE_SIGNING_FIELDS) {
        let value = entry.env.map((name) => lookup(name)).find((one) => one !== undefined);
        value ??= propertyValue(gradle, entry.properties);
        values[entry.field] = value;
        if (value === undefined || value.trim() === '') {
            problems.push(
                `missing ${entry.field}: set ${entry.env.join(' or ')} or Gradle property ${entry.properties.join(
                    ' / ',
                )}`,
            );
        }
    }
    const rawKeystore = values.keystore;
    let keystorePath: string | undefined;
    if (rawKeystore !== undefined && rawKeystore.trim() !== '') {
        keystorePath = isAbsolute(rawKeystore)
            ? rawKeystore
            : resolve(options.cwd ?? process.cwd(), rawKeystore);
        try {
            const stat = statSync(keystorePath);
            if (!stat.isFile()) {
                problems.push(`release keystore is not a file: ${keystorePath}`);
                keystorePath = undefined;
            } else if (stat.size === 0) {
                problems.push(`release keystore is empty: ${keystorePath}`);
                keystorePath = undefined;
            }
        } catch {
            problems.push(`release keystore does not exist: ${keystorePath}`);
            keystorePath = undefined;
        }
    }
    if (problems.length > 0 || keystorePath === undefined)
        return { ok: false, problems: problems.length ? problems : ['missing release signing'] };
    const storePassword = values['store password']!;
    const keyAlias = values['key alias']!;
    const keyPassword = values['key password']!;
    const keystoreHash = createHash('sha256').update(readFileSync(keystorePath)).digest('hex');
    return {
        ok: true,
        value: {
            keystorePath,
            storePassword,
            keyAlias,
            keyPassword,
            fingerprint: fingerprintParts({
                schemaVersion: 1,
                id: 'android-release-signing',
                keystore: `sha256:${keystoreHash}`,
                storePassword,
                keyAlias,
                keyPassword,
            }),
        },
    };
}
