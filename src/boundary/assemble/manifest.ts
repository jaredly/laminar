// Validation of the stage-3 assembly manifest section (TOML).
//
// The parser accepts just this assembly data. Only the caller-selected profile's `[targets.*]`
// section is validated; the other profile's section may be present but is not assembled. This
// module performs no filesystem access: paths are checked structurally and shared with the
// in-memory/disk materializers in `inputs.ts`.
import type {
    AssemblyAsset,
    AssemblyCNativeSection,
    AssemblyGoNativeSection,
    AssemblyInput,
    BoundaryDiagnostic,
    BoundaryProfile,
    ValidatedAssemblySection,
    Validation,
} from '../types.ts';
import { invalid, valid } from '../types.ts';
import {
    findPathCollisions,
    isPathProblem,
    isUnder,
    normalizeRelativePath,
    normalizeRootPath,
    parentDir,
    type PathProblem,
} from './path.ts';
import { parseToml, type TomlTable, type TomlValue } from './toml.ts';

const diag = (code: string, message: string, help: readonly string[] = []): BoundaryDiagnostic => ({
    stage: 'backend',
    code,
    message,
    related: [],
    help: [...help],
});

const isTable = (value: TomlValue | undefined): value is TomlTable =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const describe = (value: TomlValue | undefined): string =>
    value === undefined
        ? 'missing'
        : Array.isArray(value)
          ? 'array'
          : isTable(value)
            ? 'table'
            : typeof value;

const unknownFields = (
    table: TomlTable,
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
    table: TomlTable,
    key: string,
    where: string,
    diagnostics: BoundaryDiagnostic[],
): TomlValue | undefined => {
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
    value: TomlValue | undefined,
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
    value: TomlValue | undefined,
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
    value: TomlValue | undefined,
    where: string,
    diagnostics: BoundaryDiagnostic[],
): AssemblyAsset[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
        diagnostics.push(
            diag(
                'assembly/wrong-type',
                `Field "assets" in ${where} must be an array of { source, destination } tables`,
            ),
        );
        return [];
    }
    const assets: AssemblyAsset[] = [];
    value.forEach((entry, index) => {
        if (!isTable(entry)) {
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `Field "assets"[${index}] in ${where} must be an inline table with exactly source and destination`,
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

const parseOutput = (
    value: TomlValue | undefined,
    where: string,
    diagnostics: BoundaryDiagnostic[],
): 'executable' => {
    if (value === undefined) return 'executable';
    if (value !== 'executable') {
        diagnostics.push(
            diag(
                'assembly/unsupported-output',
                `Field "output" in ${where} must be "executable"; got ${
                    typeof value === 'string' ? JSON.stringify(value) : describe(value)
                }`,
            ),
        );
        return 'executable';
    }
    return 'executable';
};

const sections = (
    manifest: TomlTable,
    path: string,
): { targets?: TomlTable; diagnostics: BoundaryDiagnostic[] } => {
    const diagnostics: BoundaryDiagnostic[] = [];
    for (const key of Object.keys(manifest)) {
        if (key !== 'schema_version' && key !== 'targets')
            diagnostics.push(
                diag(
                    'assembly/unknown-field',
                    `Unknown top-level field ${JSON.stringify(key)} in ${path}`,
                    ['The assembly manifest accepts only schema_version and [targets.*] tables'],
                ),
            );
    }
    const version = manifest.schema_version;
    if (version === undefined)
        diagnostics.push(
            diag('assembly/missing-field', `Missing required field "schema_version" in ${path}`),
        );
    else if (typeof version !== 'number' || !Number.isInteger(version) || version !== 1)
        diagnostics.push(
            diag(
                'assembly/unsupported-schema',
                `Unsupported assembly schema_version ${JSON.stringify(version)}; expected 1`,
            ),
        );
    const targets = manifest.targets;
    if (targets === undefined) {
        diagnostics.push(diag('assembly/missing-field', `Missing [targets] table in ${path}`));
        return { diagnostics };
    }
    if (!isTable(targets)) {
        diagnostics.push(diag('assembly/wrong-type', `Field "targets" in ${path} must be a table`));
        return { diagnostics };
    }
    for (const key of Object.keys(targets)) {
        if (key !== 'c-native' && key !== 'go-native')
            diagnostics.push(
                diag(
                    'assembly/unknown-field',
                    `Unknown target profile ${JSON.stringify(key)} in ${path}`,
                ),
            );
    }
    return { targets, diagnostics };
};

const cSection = (table: TomlTable, diagnostics: BoundaryDiagnostic[]): AssemblyCNativeSection => {
    const where = '[targets.c-native]';
    diagnostics.push(
        ...unknownFields(
            table,
            ['sources', 'source_roots', 'include_roots', 'bindings', 'assets', 'output'],
            where,
        ),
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

    const rawBindings = asString(
        requireField(table, 'bindings', where, diagnostics),
        'bindings',
        where,
        diagnostics,
    );
    const bindings = rawBindings
        ? normalizePathField(rawBindings, `${where}.bindings`, diagnostics)
        : undefined;

    const rawSourceRoots = asStringArray(table.source_roots, 'source_roots', where, diagnostics);
    const sourceRoots =
        rawSourceRoots === undefined
            ? [...new Set(sources.map(parentDir))]
            : normalizePaths(rawSourceRoots, `${where}.source_roots`, diagnostics, {
                  allowRoot: true,
              });

    const rawIncludeRoots = asStringArray(table.include_roots, 'include_roots', where, diagnostics);
    const includeRoots =
        rawIncludeRoots === undefined
            ? []
            : normalizePaths(rawIncludeRoots, `${where}.include_roots`, diagnostics, {
                  allowRoot: true,
              });

    const assets = parseAssets(table.assets, where, diagnostics);
    const output = parseOutput(table.output, where, diagnostics);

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
        bindings: bindings ?? '',
        assets,
        output,
    };
};

const goSection = (
    table: TomlTable,
    diagnostics: BoundaryDiagnostic[],
): AssemblyGoNativeSection => {
    const where = '[targets.go-native]';
    diagnostics.push(...unknownFields(table, ['module', 'bindings', 'assets', 'output'], where));
    for (const field of ['sources', 'source_roots', 'include_roots']) {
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

    const rawBindings = asString(
        requireField(table, 'bindings', where, diagnostics),
        'bindings',
        where,
        diagnostics,
    );
    const bindings = rawBindings
        ? normalizePathField(rawBindings, `${where}.bindings`, diagnostics)
        : undefined;

    const assets = parseAssets(table.assets, where, diagnostics);
    const output = parseOutput(table.output, where, diagnostics);

    return {
        kind: 'go-native',
        module: module ?? '',
        bindings: bindings ?? '',
        assets,
        output,
    };
};

/**
 * Parse and validate the caller's assembly manifest section for the selected profile.
 * Only `[targets.<profile>]` is assembled; the other profile's table is ignored.
 */
export function validateAssemblyManifest(
    assembly: AssemblyInput,
    profile: BoundaryProfile,
): Validation<ValidatedAssemblySection> {
    const manifest = assembly.manifest;
    if (!manifest)
        return invalid(diag('assembly/missing-manifest', 'No assembly manifest was supplied'));
    const parsed = parseToml(manifest.text);
    if (!parsed.ok) {
        const location = manifest.path ? ` in ${manifest.path}` : '';
        return invalid(
            diag('assembly/invalid-manifest', `Invalid TOML${location}: ${parsed.error}`),
        );
    }
    const { targets, diagnostics } = sections(parsed.value, manifest.path || 'assembly manifest');
    if (targets) {
        const selected = targets[profile];
        if (selected === undefined) {
            diagnostics.push(
                diag(
                    'assembly/missing-profile',
                    `Assembly manifest has no [targets.${profile}] section for the selected profile`,
                ),
            );
        } else if (!isTable(selected)) {
            diagnostics.push(
                diag(
                    'assembly/wrong-type',
                    `[targets.${profile}] must be a table, got ${describe(selected)}`,
                ),
            );
        } else {
            const section =
                profile === 'c-native'
                    ? cSection(selected, diagnostics)
                    : goSection(selected, diagnostics);
            if (diagnostics.length) return invalid(...diagnostics);
            return valid({ schemaVersion: 1, profile, section });
        }
    }
    return invalid(...diagnostics);
}

/**
 * Assemble the recipe's input declarations without a caller manifest. This preserves stage-2
 * emission (only generated inputs) while keeping one code path in `emitBoundary`.
 */
export function defaultAssemblySection(
    profile: BoundaryProfile,
    assets: readonly AssemblyAsset[],
): ValidatedAssemblySection {
    if (profile === 'c-native')
        return {
            schemaVersion: 1,
            profile,
            section: {
                kind: 'c-native',
                sources: [],
                sourceRoots: [],
                includeRoots: [],
                bindings: '',
                assets: [...assets],
                output: 'executable',
            },
        };
    return {
        schemaVersion: 1,
        profile,
        section: {
            kind: 'go-native',
            module: '.',
            bindings: '',
            assets: [...assets],
            output: 'executable',
        },
    };
}
