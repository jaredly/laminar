// Validation of the adapter's assembly declaration (JSON data from `platform.json`).
//
// The declaration is unvalidated `unknown` data; only the caller-selected profile's declaration is
// validated. This module performs no filesystem access: paths are checked structurally and shared
// with the in-memory/disk materializers in `inputs.ts`.
import type {
    AssemblyAsset,
    AssemblyCNativeSection,
    AssemblyGoNativeSection,
    AssemblyInput,
    AssemblyTSBrowserSection,
    AssemblyTSNodeSection,
    AssemblyWasmBrowserSection,
    AssemblyWasmDirectNodeSection,
    BoundaryDiagnostic,
    BoundaryProfile,
    ValidatedAssemblySection,
    Validation,
} from '../types.ts';
import { invalid, isDirectWasmProfile, valid } from '../types.ts';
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

const cSection = (
    table: { readonly [k: string]: JsonValue },
    diagnostics: BoundaryDiagnostic[],
): AssemblyCNativeSection => {
    const where = 'the c-native assembly';
    diagnostics.push(
        ...unknownFields(table, ['sources', 'sourceRoots', 'includeRoots', 'assets'], where),
    );
    // A field belonging to the other profile is called out specifically.
    if (Object.prototype.hasOwnProperty.call(table, 'module'))
        diagnostics.push(
            diag(
                'assembly/profile-fields',
                `Field "module" belongs to go-native and cannot appear in ${where}`,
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

    return {
        kind: 'c-native',
        sources,
        sourceRoots,
        includeRoots,
        assets,
    };
};

const goSection = (
    table: { readonly [k: string]: JsonValue },
    diagnostics: BoundaryDiagnostic[],
): AssemblyGoNativeSection => {
    const where = 'the go-native assembly';
    diagnostics.push(...unknownFields(table, ['module', 'assets'], where));
    for (const field of ['sources', 'sourceRoots', 'includeRoots']) {
        if (Object.prototype.hasOwnProperty.call(table, field))
            diagnostics.push(
                diag(
                    'assembly/profile-fields',
                    `Field ${JSON.stringify(field)} belongs to c-native and cannot appear in ${where}`,
                ),
            );
    }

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
        kind: 'go-native',
        module: module ?? '',
        assets,
    };
};

const tsSection = (
    table: { readonly [k: string]: JsonValue },
    diagnostics: BoundaryDiagnostic[],
    kind: 'ts-node' | 'ts-browser' | 'wasm-direct-node' | 'wasm-direct-browser' = 'ts-node',
): AssemblyTSNodeSection | AssemblyTSBrowserSection | AssemblyWasmDirectNodeSection => {
    const where = `the ${kind} assembly`;
    diagnostics.push(
        ...unknownFields(
            table,
            kind === 'wasm-direct-node' || kind === 'wasm-direct-browser'
                ? ['module', 'entry', 'operations', 'maxMemoryPages', 'assets']
                : ['module', 'entry', 'operations', 'assets'],
            where,
        ),
    );
    for (const field of ['sources', 'sourceRoots', 'includeRoots']) {
        if (Object.prototype.hasOwnProperty.call(table, field))
            diagnostics.push(
                diag(
                    'assembly/profile-fields',
                    `Field ${JSON.stringify(field)} belongs to c-native and cannot appear in ${where}`,
                ),
            );
    }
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
    return {
        kind,
        module: module ?? '',
        entry: entry ?? '',
        ...(operations !== undefined ? { operations } : {}),
        ...(maxMemoryPages !== undefined ? { maxMemoryPages } : {}),
        assets,
    } as AssemblyTSNodeSection | AssemblyTSBrowserSection | AssemblyWasmDirectNodeSection;
};

/**
 * A wasm-browser assembly is a c-native assembly (sources, roots, assets) plus the host
 * JavaScript `module` directory and its `entry` wrapper.
 */
const wasmBrowserSection = (
    table: { readonly [k: string]: JsonValue },
    diagnostics: BoundaryDiagnostic[],
): AssemblyWasmBrowserSection => {
    const { module: rawModule, entry: rawEntry, ...cTable } = table;
    const where = 'the wasm-browser assembly';
    const c = cSection(cTable, diagnostics);
    const moduleText = asString(
        requireField(table, 'module', where, diagnostics),
        'module',
        where,
        diagnostics,
    );
    const module = moduleText
        ? (() => {
              const normalized = normalizeRootPath(moduleText);
              if (isPathProblem(normalized)) {
                  diagnostics.push(pathProblemDiagnostic(normalized, `${where}.module`));
                  return undefined;
              }
              return normalized;
          })()
        : undefined;
    const entryText = asString(
        requireField(table, 'entry', where, diagnostics),
        'entry',
        where,
        diagnostics,
    );
    const entry = entryText
        ? normalizePathField(entryText, `${where}.entry`, diagnostics)
        : undefined;
    void rawModule;
    void rawEntry;
    return { ...c, kind: 'wasm-browser', module: module ?? '', entry: entry ?? '' };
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
    const section =
        profile === 'c-native' || profile === 'emscripten-node'
            ? cSection(declaration, diagnostics)
            : profile === 'wasm-browser'
              ? wasmBrowserSection(declaration, diagnostics)
              : profile === 'go-native'
                ? goSection(declaration, diagnostics)
                : tsSection(
                      declaration,
                      diagnostics,
                      profile === 'ts-browser'
                          ? 'ts-browser'
                          : isDirectWasmProfile(profile)
                            ? (profile as 'wasm-direct-node' | 'wasm-direct-browser')
                            : 'ts-node',
                  );
    if (diagnostics.length) return invalid(...diagnostics);
    let bindings: string | undefined;
    if (assembly.bindings !== undefined) {
        bindings = normalizePathField(assembly.bindings, 'the generated bindings', diagnostics);
        if (diagnostics.length) return invalid(...diagnostics);
    }
    return valid({
        schemaVersion: 1,
        profile,
        section: bindings === undefined ? section : { ...section, bindings },
    });
}

/**
 * Assemble the recipe's input declarations without a caller declaration. This preserves stage-2
 * emission (only generated inputs) while keeping one code path in `emitBoundary`.
 */
export function defaultAssemblySection(
    profile: BoundaryProfile,
    assets: readonly AssemblyAsset[],
): ValidatedAssemblySection {
    if (profile === 'c-native' || profile === 'emscripten-node')
        return {
            schemaVersion: 1,
            profile,
            section: {
                kind: 'c-native',
                sources: [],
                sourceRoots: [],
                includeRoots: [],
                assets: [...assets],
            },
        };
    if (profile === 'wasm-browser')
        return {
            schemaVersion: 1,
            profile,
            section: {
                kind: 'wasm-browser',
                sources: [],
                sourceRoots: [],
                includeRoots: [],
                module: '.',
                entry: 'index.js',
                assets: [...assets],
            },
        };
    if (profile === 'ts-node' || profile === 'ts-browser')
        return {
            schemaVersion: 1,
            profile,
            section: {
                kind: profile,
                module: '.',
                entry: 'main.ts',
                assets: [...assets],
            },
        };
    if (profile === 'wasm-direct-node' || profile === 'wasm-direct-browser')
        return {
            schemaVersion: 1,
            profile,
            section: {
                kind: profile,
                module: '.',
                entry: 'main.mjs',
                assets: [...assets],
            },
        };
    return {
        schemaVersion: 1,
        profile,
        section: {
            kind: 'go-native',
            module: '.',
            assets: [...assets],
        },
    };
}
