// The pinned generic Android Gradle project template and deterministic renderer/stager.
// The template stays generic (no game-2d content); Gradle owns Java/dex/resource packaging and
// Laminar owns native C compilation.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANDROID_AGP_BASELINE, ANDROID_GRADLE_BASELINE } from './android-baseline.ts';
import { androidProjectName, type ResolvedAndroidApp } from './android-config.ts';

/** Every template file staged into `android/` in the artifact. */
export const ANDROID_TEMPLATE_FILES = [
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
] as const;

export function androidTemplateDir(): string {
    return fileURLToPath(new URL('./android-template/', import.meta.url));
}

export type AndroidTemplateInfo = {
    readonly fingerprint: string;
    readonly agpVersion: string;
    readonly wrapperVersion: string;
    readonly files: ReadonlyMap<string, string>;
};

let cachedTemplate: AndroidTemplateInfo | undefined;

/** Read the template once; its exact file bytes join the build fingerprint. */
export function androidTemplateInfo(): AndroidTemplateInfo {
    if (cachedTemplate) return cachedTemplate;
    const root = androidTemplateDir();
    const files = new Map<string, string>();
    for (const path of ANDROID_TEMPLATE_FILES) {
        files.set(path, readFileSync(join(root, path), 'utf8'));
    }
    const buildGradle = files.get('build.gradle.kts') ?? '';
    const wrapper = files.get('gradle/wrapper/gradle-wrapper.properties') ?? '';
    const agpVersion =
        /id\("com\.android\.application"\)\s+version\s+"([^"]+)"/.exec(buildGradle)?.[1] ??
        ANDROID_AGP_BASELINE;
    const wrapperVersion =
        /gradle-([0-9][^/]*)-bin\.zip/.exec(wrapper)?.[1] ?? ANDROID_GRADLE_BASELINE;
    const hash = createHash('sha256');
    for (const path of [...files.keys()].sort()) {
        hash.update(path);
        hash.update('\0');
        hash.update(files.get(path)!);
        hash.update('\0');
    }
    cachedTemplate = {
        fingerprint: `sha256:${hash.digest('hex')}`,
        agpVersion,
        wrapperVersion,
        files,
    };
    return cachedTemplate;
}

const escapeXml = (value: string): string =>
    value
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&apos;');

export type AndroidTemplateValues = Readonly<Record<string, string>>;

const escapeKotlinString = (value: string): string =>
    value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('$', '\\$');

export function androidTemplateValues(app: ResolvedAndroidApp): AndroidTemplateValues {
    return {
        PROJECT_NAME: androidProjectName(app.name),
        APPLICATION_ID: app.applicationId,
        APP_LABEL: escapeXml(app.label),
        VERSION_NAME: escapeKotlinString(app.versionName),
        VERSION_CODE: String(app.versionCode),
        MIN_SDK: String(app.minSdk),
        COMPILE_SDK: String(app.compileSdk),
        TARGET_SDK: String(app.targetSdk),
        // The template writes `abiFilters += listOf("{{ABI}}")`; multiple ABIs render as a
        // quoted, comma-separated list body.
        ABI: app.abis.join('", "'),
        ORIENTATION: app.orientation,
    };
}

/** Render the literal `{{TOKEN}}` placeholders; unresolved tokens are an internal error. */
export function renderAndroidTemplate(source: string, values: AndroidTemplateValues): string {
    const rendered = source.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_match, name: string) => {
        const value = values[name];
        if (value === undefined) throw Error(`unresolved Android template token ${name}`);
        return value;
    });
    const leftover = /\{\{[A-Z0-9_]+\}\}/.exec(rendered);
    if (leftover) throw Error(`unresolved Android template token ${leftover[0]}`);
    return rendered;
}

/** Write the rendered template below `<stage>/android/`. */
export function stageAndroidProjectTemplate(stage: string, app: ResolvedAndroidApp): void {
    const info = androidTemplateInfo();
    const values = androidTemplateValues(app);
    const root = join(stage, 'android');
    for (const path of ANDROID_TEMPLATE_FILES) {
        if (path === 'app/src/main/res/drawable/ic_launcher.xml' && app.icon !== undefined)
            continue;
        const target = join(root, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, renderAndroidTemplate(info.files.get(path)!, values));
    }
}

/** Copy every regular file of a directory tree (used for SDLActivity Java sources). */
export function copyDirectoryFiles(source: string, target: string): void {
    mkdirSync(target, { recursive: true });
    for (const name of readdirSync(source).sort()) {
        const from = join(source, name);
        const to = join(target, name);
        const stat = lstatSync(from);
        if (stat.isSymbolicLink())
            throw Error(`Android SDL2 tree must not contain symlinks: ${from}`);
        if (stat.isDirectory()) copyDirectoryFiles(from, to);
        else if (stat.isFile()) {
            mkdirSync(dirname(to), { recursive: true });
            writeFileSync(to, readFileSync(from));
        }
    }
}
