// Validation of the adapter's assembly declaration (JSON data from `platform.json`).
//
// The declaration is unvalidated `unknown` data; only the caller-selected profile's declaration is
// validated. This module performs no filesystem access: paths are checked structurally and shared
// with the in-memory/disk materializers in `inputs.ts`.
import type {
    AndroidLibrary,
    AssemblyAsset,
    AssemblyCAndroidSection,
    AssemblyCNativeSection,
    AssemblyGoNativeSection,
    AssemblyInput,
    AssemblyTSSection,
    AssemblyWasmDirectSection,
    BoundaryDiagnostic,
    BoundaryProfile,
    ValidatedAssemblySection,
    Validation,
} from '../types.ts';
import { ANDROID_LIBRARIES, invalid, isDirectWasmProfile, valid } from '../types.ts';
import {
    findPathCollisions,
    isPathProblem,
    isUnder,
    normalizeRelativePath,
    normalizeRootPath,
    parentDir,
    type PathProblem,
} from './path.ts';

type JsonValue =
    | null
    | boolean
    | number
    | string
    | readonly JsonValue[]
    | { readonly [k: string]: JsonValue };

const diag = (code: string, message: string, help: readonly string[] = []): BoundaryDiagnostic => ({
    stage: 'backend',
    code,
    message,
    related: [],
    help: [...help],
});

const isObject = (value: unknown): value is { readonly [k: string]: JsonValue } =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const describe = (value: unknown): string =>
    value === undefined
        ? 'missing'
        : Array.isArray(value)
          ? 'array'
          : isObject(value)
            ? 'object'
            : value === null
              ? 'null'
              : typeof value;

const unknownFields = (
    table: { readonly [k: string]: JsonValue },
    allowed: readonly string[],
    where: string,
): BoundaryDiagnostic[] => {
    const allowedSet = new Set(allowed);
    return Object.keys(table)
        .filter((key) => !allowedSet.has(key))
        .map((key) =>
            diag('assembly/unknown-field', `Unknown field ${JSON.stringify(key)} in ${where}`, [
                `Allowed fields: ${allowed.join(', ')}`,
            ]),
        );
};

const requireField = (
    table: { readonly [k: string]: JsonValue },
    key: string,
    where: string,
    diagnostics: BoundaryDiagnostic[],
): JsonValue | undefined => {
    if (!Object.prototype.hasOwnProperty.call(table, key)) {
        diagnostics.push(
            diag(
                'assembly/missing-field',
                `Missing required field ${JSON.stringify(key)} in ${where}`,
            ),
        );
        return undefined;
    }
    return table[key];
};

const asString = (
    value: JsonValue | undefined,
    key: string,
    where: string,
    diagnostics: BoundaryDiagnostic[],
): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value.length === 0) {
        diagnostics.push(
            diag(
                'assembly/wrong-type',
                `Field ${JSON.stringify(key)} in ${where} must be a non-empty string, got ${describe(value)}`,
            ),
        );
        return undefined;
    }
    return value;
};

const asStringArray = (
    value: JsonValue | undefined,
    key: string,
    where: string,
    diagnostics: BoundaryDiagnostic[],
): string[] | undefined => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) {
        diagnostics.push(
            diag(
                'assembly/wrong-type',
                `Field ${JSON.stringify(key)} in ${where} must be an array of strings, got ${describe(value)}`,
            ),
        );
        return undefined;
    }
    const result: string[] = [];
    value.forEach((entry, index) => {
        if (typeof entry !== 'string' || entry.length === 0) {
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `Field ${JSON.stringify(key)}[${index}] in ${where} must be a non-empty string`,
                ),
            );
            return;
        }
        result.push(entry);
    });
    return result;
};

const pathProblemDiagnostic = (problem: PathProblem, where: string): BoundaryDiagnostic =>
    diag(problem.code, `${problem.message} (${where})`);

const normalizePathField = (
    raw: string,
    where: string,
    diagnostics: BoundaryDiagnostic[],
    options: { allowRoot?: boolean } = {},
): string | undefined => {
    const normalized = normalizeRelativePath(raw, options);
    if (isPathProblem(normalized)) {
        diagnostics.push(pathProblemDiagnostic(normalized, where));
        return undefined;
    }
    return normalized;
};

const normalizePaths = (
    raw: readonly string[],
    where: string,
    diagnostics: BoundaryDiagnostic[],
    options: { allowRoot?: boolean } = {},
): string[] => {
    const paths: string[] = [];
    for (const entry of raw) {
        const normalized = normalizePathField(entry, where, diagnostics, options);
        if (normalized !== undefined) paths.push(normalized);
    }
    const problems = findPathCollisions(paths.map((path) => ({ path, label: where })));
    for (const problem of problems) diagnostics.push(pathProblemDiagnostic(problem, where));
    return paths;
};

const parseAssets = (
    value: JsonValue | undefined,
    where: string,
    diagnostics: BoundaryDiagnostic[],
): AssemblyAsset[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
        diagnostics.push(
            diag(
                'assembly/wrong-type',
                `Field "assets" in ${where} must be an array of { source, destination } objects`,
            ),
        );
        return [];
    }
    const assets: AssemblyAsset[] = [];
    value.forEach((entry, index) => {
        if (!isObject(entry)) {
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `Field "assets"[${index}] in ${where} must be an object with exactly source and destination`,
                ),
            );
            return;
        }
        diagnostics.push(...unknownFields(entry, ['source', 'destination'], `assets[${index}]`));
        const source = asString(entry.source, 'source', `assets[${index}]`, diagnostics);
        const destination = asString(
            entry.destination,
            'destination',
            `assets[${index}]`,
            diagnostics,
        );
        if (source === undefined || destination === undefined) return;
        const normalizedSource = normalizePathField(source, `assets[${index}].source`, diagnostics);
        const normalizedDestination = normalizePathField(
            destination,
            `assets[${index}].destination`,
            diagnostics,
        );
        if (normalizedSource === undefined || normalizedDestination === undefined) return;
        if (!normalizedDestination.startsWith('assets/')) {
            diagnostics.push(
                diag(
                    'assembly/asset-path',
                    `Asset destination ${JSON.stringify(
                        normalizedDestination,
                    )} must start with "assets/"`,
                ),
            );
            return;
        }
        assets.push({ source: normalizedSource, destination: normalizedDestination });
    });
    const problems = findPathCollisions(
        assets.map((asset) => ({ path: asset.destination, label: 'asset destination' })),
    );
    for (const problem of problems) diagnostics.push(pathProblemDiagnostic(problem, 'assets'));
    return assets;
};

const PKG_CONFIG_MODULE = /^[A-Za-z0-9._+-]+$/;

const parsePkgConfig = (
    value: JsonValue | undefined,
    where: string,
    diagnostics: BoundaryDiagnostic[],
): string[] | undefined => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) {
        diagnostics.push(
            diag(
                'assembly/wrong-type',
                `Field "pkgConfig" in ${where} must be an array of module names, got ${describe(value)}`,
            ),
        );
        return undefined;
    }
    if (value.length === 0) {
        diagnostics.push(
            diag('assembly/wrong-type', `Field "pkgConfig" in ${where} must be non-empty`),
        );
        return [];
    }
    const modules: string[] = [];
    const seen = new Set<string>();
    value.forEach((entry, index) => {
        if (typeof entry !== 'string' || entry.length === 0) {
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `Field "pkgConfig"[${index}] in ${where} must be a non-empty string`,
                ),
            );
            return;
        }
        if (!PKG_CONFIG_MODULE.test(entry)) {
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `Field "pkgConfig"[${index}] in ${where} must be a pkg-config module name matching [A-Za-z0-9._+-]+, got ${JSON.stringify(entry)}`,
                ),
            );
            return;
        }
        if (seen.has(entry)) {
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `Field "pkgConfig" in ${where} lists module ${JSON.stringify(entry)} more than once`,
                ),
            );
            return;
        }
        seen.add(entry);
        modules.push(entry);
    });
    return modules;
};

const parseAndroidLibraries = (
    value: JsonValue | undefined,
    where: string,
    diagnostics: BoundaryDiagnostic[],
): AndroidLibrary[] | undefined => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) {
        diagnostics.push(
            diag(
                'assembly/wrong-type',
                `Field "androidLibraries" in ${where} must be an array of library names, got ${describe(value)}`,
            ),
        );
        return undefined;
    }
    if (value.length === 0) {
        diagnostics.push(
            diag('assembly/wrong-type', `Field "androidLibraries" in ${where} must be non-empty`),
        );
        return [];
    }
    const libraries: AndroidLibrary[] = [];
    const seen = new Set<string>();
    value.forEach((entry, index) => {
        if (typeof entry !== 'string' || entry.length === 0) {
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `Field "androidLibraries"[${index}] in ${where} must be a non-empty string`,
                ),
            );
            return;
        }
        if (!(ANDROID_LIBRARIES as readonly string[]).includes(entry)) {
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `Field "androidLibraries"[${index}] in ${where} must name a supported Android library (${ANDROID_LIBRARIES.join(', ')}), got ${JSON.stringify(entry)}`,
                ),
            );
            return;
        }
        if (seen.has(entry)) {
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `Field "androidLibraries" in ${where} lists library ${JSON.stringify(entry)} more than once`,
                ),
            );
            return;
        }
        seen.add(entry);
        libraries.push(entry as AndroidLibrary);
    });
    return libraries;
};

const cSection = (
    table: { readonly [k: string]: JsonValue },
    diagnostics: BoundaryDiagnostic[],
    profile: 'c-native' | 'c-android',
): AssemblyCNativeSection | AssemblyCAndroidSection => {
    const where = `the ${profile} assembly`;
    const android = profile === 'c-android';
    diagnostics.push(
        ...unknownFields(
            table,
            android
                ? ['sources', 'sourceRoots', 'includeRoots', 'androidLibraries', 'assets']
                : ['sources', 'sourceRoots', 'includeRoots', 'pkgConfig', 'assets'],
            where,
        ),
    );
    // Fields belonging to the other profiles are called out specifically.
    if (Object.prototype.hasOwnProperty.call(table, 'module'))
        diagnostics.push(
            diag(
                'assembly/profile-fields',
                `Field "module" belongs to go-native and cannot appear in ${where}`,
            ),
        );
    if (android && Object.prototype.hasOwnProperty.call(table, 'pkgConfig'))
        diagnostics.push(
            diag(
                'assembly/profile-fields',
                `Field "pkgConfig" belongs to c-native and cannot appear in ${where}`,
            ),
        );
    if (!android && Object.prototype.hasOwnProperty.call(table, 'androidLibraries'))
        diagnostics.push(
            diag(
                'assembly/profile-fields',
                `Field "androidLibraries" belongs to c-android and cannot appear in ${where}`,
            ),
        );

    const rawSources = asStringArray(
        requireField(table, 'sources', where, diagnostics),
        'sources',
        where,
        diagnostics,
    );
    const sources = normalizePaths(rawSources ?? [], `${where}.sources`, diagnostics);
    if (rawSources !== undefined && rawSources.length === 0)
        diagnostics.push(
            diag('assembly/missing-field', `Field "sources" in ${where} must be non-empty`),
        );

    const rawSourceRoots = asStringArray(table.sourceRoots, 'sourceRoots', where, diagnostics);
    const sourceRoots =
        rawSourceRoots === undefined
            ? [...new Set(sources.map(parentDir))]
            : normalizePaths(rawSourceRoots, `${where}.sourceRoots`, diagnostics, {
                  allowRoot: true,
              });

    const rawIncludeRoots = asStringArray(table.includeRoots, 'includeRoots', where, diagnostics);
    const includeRoots =
        rawIncludeRoots === undefined
            ? []
            : normalizePaths(rawIncludeRoots, `${where}.includeRoots`, diagnostics, {
                  allowRoot: true,
              });

    const pkgConfig = android ? undefined : parsePkgConfig(table.pkgConfig, where, diagnostics);
    const androidLibraries = android
        ? parseAndroidLibraries(table.androidLibraries, where, diagnostics)
        : undefined;
    const assets = parseAssets(table.assets, where, diagnostics);

    for (const source of sources) {
        if (!sourceRoots.some((root) => isUnder(source, root)))
            diagnostics.push(
                diag(
                    'assembly/source-outside-root',
                    `C source ${JSON.stringify(source)} is not under a declared source root (${sourceRoots
                        .map((root) => JSON.stringify(root))
                        .join(', ')})`,
                ),
            );
    }

    if (android)
        return {
            sources,
            sourceRoots,
            includeRoots,
            ...(androidLibraries !== undefined ? { androidLibraries } : {}),
            assets,
        };
    return {
        sources,
        sourceRoots,
        includeRoots,
        ...(pkgConfig !== undefined ? { pkgConfig } : {}),
        assets,
    };
};

const goSection = (
    table: { readonly [k: string]: JsonValue },
    diagnostics: BoundaryDiagnostic[],
): AssemblyGoNativeSection => {
    const where = 'the go-native assembly';
    diagnostics.push(...unknownFields(table, ['module', 'assets'], where));
    for (const field of ['sources', 'sourceRoots', 'includeRoots', 'pkgConfig']) {
        if (Object.prototype.hasOwnProperty.call(table, field))
            diagnostics.push(
                diag(
                    'assembly/profile-fields',
                    `Field ${JSON.stringify(field)} belongs to c-native and cannot appear in ${where}`,
                ),
            );
    }
    if (Object.prototype.hasOwnProperty.call(table, 'androidLibraries'))
        diagnostics.push(
            diag(
                'assembly/profile-fields',
                `Field "androidLibraries" belongs to c-android and cannot appear in ${where}`,
            ),
        );

    const rawModule = asString(
        requireField(table, 'module', where, diagnostics),
        'module',
        where,
        diagnostics,
    );
    const module = rawModule
        ? (() => {
              const normalized = normalizeRootPath(rawModule);
              if (isPathProblem(normalized)) {
                  diagnostics.push(pathProblemDiagnostic(normalized, `${where}.module`));
                  return undefined;
              }
              return normalized;
          })()
        : undefined;

    const assets = parseAssets(table.assets, where, diagnostics);

    return {
        module: module ?? '',
        assets,
    };
};

/** The ts-browser page: a path inside the host module that must name an `.html` file. */
const pageField = (
    value: JsonValue | undefined,
    where: string,
    diagnostics: BoundaryDiagnostic[],
): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string') {
        diagnostics.push(
            diag(
                'assembly/wrong-type',
                `Field "page" in ${where} must be a string, got ${describe(value)}`,
            ),
        );
        return undefined;
    }
    if (!value.endsWith('.html')) {
        diagnostics.push(
            diag(
                'assembly/page-extension',
                `Field "page" in ${where} must name an .html file, got ${JSON.stringify(value)}`,
            ),
        );
        return undefined;
    }
    return normalizePathField(value, `${where}.page`, diagnostics);
};

const tsSection = (
    table: { readonly [k: string]: JsonValue },
    diagnostics: BoundaryDiagnostic[],
    profile: 'ts-node' | 'ts-browser' | 'wasm-direct-node' | 'wasm-direct-browser',
): AssemblyTSSection | AssemblyWasmDirectSection => {
    const where = `the ${profile} assembly`;
    const directWasm = isDirectWasmProfile(profile);
    const browser = profile === 'ts-browser';
    // `page` is listed only for ts-browser, so any other profile gets an unknown-field diagnostic.
    diagnostics.push(
        ...unknownFields(
            table,
            directWasm
                ? ['module', 'entry', 'operations', 'maxMemoryPages', 'assets']
                : browser
                  ? ['module', 'entry', 'operations', 'page', 'assets']
                  : ['module', 'entry', 'operations', 'assets'],
            where,
        ),
    );
    for (const field of ['sources', 'sourceRoots', 'includeRoots', 'pkgConfig']) {
        if (Object.prototype.hasOwnProperty.call(table, field))
            diagnostics.push(
                diag(
                    'assembly/profile-fields',
                    `Field ${JSON.stringify(field)} belongs to c-native and cannot appear in ${where}`,
                ),
            );
    }
    if (Object.prototype.hasOwnProperty.call(table, 'androidLibraries'))
        diagnostics.push(
            diag(
                'assembly/profile-fields',
                `Field "androidLibraries" belongs to c-android and cannot appear in ${where}`,
            ),
        );
    const rawModule = asString(
        requireField(table, 'module', where, diagnostics),
        'module',
        where,
        diagnostics,
    );
    const module = rawModule
        ? (() => {
              const normalized = normalizeRootPath(rawModule);
              if (isPathProblem(normalized)) {
                  diagnostics.push(pathProblemDiagnostic(normalized, `${where}.module`));
                  return undefined;
              }
              return normalized;
          })()
        : undefined;
    const fileField = (key: 'entry' | 'operations', required: boolean): string | undefined => {
        const value = required ? requireField(table, key, where, diagnostics) : table[key];
        if (value === undefined) return undefined;
        const raw = asString(value, key, where, diagnostics);
        return raw === undefined
            ? undefined
            : normalizePathField(raw, `${where}.${key}`, diagnostics);
    };
    const entry = fileField('entry', true);
    const operations = fileField('operations', false);
    const page = browser ? pageField(table.page, where, diagnostics) : undefined;
    const assets = parseAssets(table.assets, where, diagnostics);
    // The direct Wasm arena bound, in 64 KiB pages (lower.ts accepts [1, 32767]; default 256).
    const pages = table.maxMemoryPages;
    let maxMemoryPages: number | undefined;
    if (pages !== undefined) {
        if (typeof pages !== 'number' || !Number.isInteger(pages) || pages < 1 || pages > 32767)
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `Field "maxMemoryPages" in ${where} must be an integer in [1, 32767], got ${describe(pages)}`,
                ),
            );
        else maxMemoryPages = pages;
    }
    const section: AssemblyTSSection = {
        module: module ?? '',
        entry: entry ?? '',
        ...(operations !== undefined ? { operations } : {}),
        ...(page !== undefined ? { page } : {}),
        assets,
    };
    return directWasm && maxMemoryPages !== undefined ? { ...section, maxMemoryPages } : section;
};

/**
 * Validate the selected adapter's assembly declaration for the selected profile. The declaration
 * is unvalidated JSON data; `bindings` is coordinator-assigned and never read from it.
 */
export function validateAssemblyDeclaration(
    assembly: AssemblyInput,
    profile: BoundaryProfile,
): Validation<ValidatedAssemblySection> {
    const declaration = assembly.declaration;
    if (declaration === undefined)
        return invalid(
            diag('assembly/missing-declaration', 'No assembly declaration was supplied'),
        );
    if (!isObject(declaration))
        return invalid(
            diag(
                'assembly/wrong-type',
                `The assembly declaration must be an object, got ${describe(declaration)}`,
            ),
        );
    const diagnostics: BoundaryDiagnostic[] = [];
    const bindingDiagnostics: BoundaryDiagnostic[] = [];
    let bindings: string | undefined;
    if (assembly.bindings !== undefined)
        bindings = normalizePathField(
            assembly.bindings,
            'the generated bindings',
            bindingDiagnostics,
        );
    const withBindings = <T extends { readonly bindings?: string }>(section: T): T =>
        bindings === undefined ? section : { ...section, bindings };
    let section: ValidatedAssemblySection;
    switch (profile) {
        case 'c-native':
            section = {
                schemaVersion: 1,
                profile,
                section: withBindings(
                    cSection(declaration, diagnostics, profile) as AssemblyCNativeSection,
                ),
            };
            break;
        case 'c-android':
            section = {
                schemaVersion: 1,
                profile,
                section: withBindings(
                    cSection(declaration, diagnostics, profile) as AssemblyCAndroidSection,
                ),
            };
            break;
        case 'go-native':
            section = {
                schemaVersion: 1,
                profile,
                section: withBindings(goSection(declaration, diagnostics)),
            };
            break;
        case 'ts-node':
        case 'ts-browser':
            section = {
                schemaVersion: 1,
                profile,
                section: withBindings(
                    tsSection(declaration, diagnostics, profile) as AssemblyTSSection,
                ),
            };
            break;
        case 'wasm-direct-node':
        case 'wasm-direct-browser':
            section = {
                schemaVersion: 1,
                profile,
                section: withBindings(
                    tsSection(declaration, diagnostics, profile) as AssemblyWasmDirectSection,
                ),
            };
            break;
    }
    diagnostics.push(...bindingDiagnostics);
    if (diagnostics.length) return invalid(...diagnostics);
    return valid(section);
}

/**
 * Assemble the recipe's input declarations without a caller declaration. This preserves stage-2
 * emission (only generated inputs) while keeping one code path in `emitBoundary`.
 */
export function defaultAssemblySection(
    profile: BoundaryProfile,
    assets: readonly AssemblyAsset[],
): ValidatedAssemblySection {
    const list = [...assets];
    switch (profile) {
        case 'c-native':
        case 'c-android':
            return {
                schemaVersion: 1,
                profile,
                section: { sources: [], sourceRoots: [], includeRoots: [], assets: list },
            };
        case 'go-native':
            return {
                schemaVersion: 1,
                profile,
                section: { module: '.', assets: list },
            };
        case 'ts-node':
            return {
                schemaVersion: 1,
                profile,
                section: { module: '.', entry: 'main.ts', assets: list },
            };
        case 'ts-browser':
            return {
                schemaVersion: 1,
                profile,
                section: { module: '.', entry: 'main.ts', assets: list },
            };
        case 'wasm-direct-node':
            return {
                schemaVersion: 1,
                profile,
                section: { module: '.', entry: 'main.mjs', assets: list },
            };
        case 'wasm-direct-browser':
            return {
                schemaVersion: 1,
                profile,
                section: { module: '.', entry: 'main.mjs', assets: list },
            };
    }
}
