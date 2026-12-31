// Input materialization for stage 3. Callers supply either bytes/content-addressed references
// in memory or a disk root; only assembly reads and stages them. Both routes share
// `path.ts` validation, so portability never depends on the staging filesystem.
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AssemblyFile } from '../types.ts';
import {
    findPathCollisions,
    isPathProblem,
    isUnder,
    normalizeRelativePath,
    normalizeRootPath,
    parentDir,
    type PathProblem,
} from './path.ts';

export class InputMaterializationError extends Error {
    constructor(
        readonly inputPath: string,
        readonly reason: string,
    ) {
        super(`${inputPath}: ${reason}`);
        this.name = 'InputMaterializationError';
    }
}

export interface InputMaterializer {
    kind(path: string): 'file' | 'directory' | 'symlink' | 'missing' | 'other';
    read(path: string): Uint8Array | undefined;
    /** Every regular file under a directory, recursively, as root-relative paths. */
    tree(directory: string): readonly string[];
    /** Declared file list, when the materializer has one (memory inputs). */
    paths?(): readonly string[];
}

export type InputProblem = { readonly code: string; readonly message: string };
export type InputResult<T> =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly problems: readonly InputProblem[] };

export const normalizeInputPath = (path: string, allowRoot = false): string => {
    const normalized = normalizeRelativePath(path, { allowRoot });
    if (isPathProblem(normalized)) throw new InputMaterializationError(path, normalized.message);
    return normalized;
};

/** In-memory input materializer over caller-supplied bytes/content-addressed refs. */
export function memoryInputMaterializer(options: {
    readonly files: readonly AssemblyFile[];
    readonly resolveContentRef?: (ref: string) => Uint8Array | undefined;
}): InputMaterializer {
    const entries = [...options.files];
    const normalized = (): { raw: AssemblyFile; path: string }[] =>
        entries.map((entry) => ({ raw: entry, path: normalizeInputPath(entry.path) }));

    const bytesFor = (entry: AssemblyFile): Uint8Array | undefined => {
        if (entry.bytes !== undefined) return entry.bytes;
        if (entry.contentRef !== undefined && options.resolveContentRef)
            return options.resolveContentRef(entry.contentRef);
        return undefined;
    };

    return {
        kind(path) {
            const target = normalizeInputPath(path, true);
            const files = normalized();
            if (files.some((entry) => entry.path === target)) return 'file';
            if (files.some((entry) => isUnder(entry.path, target))) return 'directory';
            return 'missing';
        },
        read(path) {
            const target = normalizeInputPath(path);
            const found = normalized().find((entry) => entry.path === target);
            return found ? bytesFor(found.raw) : undefined;
        },
        tree(directory) {
            const target = normalizeRootPath(directory);
            if (isPathProblem(target))
                throw new InputMaterializationError(directory, target.message);
            return normalized()
                .map((entry) => entry.path)
                .filter((path) => path !== target && isUnder(path, target))
                .sort();
        },
        paths() {
            return normalized().map((entry) => entry.path);
        },
    };
}

/**
 * Disk input materializer rooted at the caller's assembly root. Symlinks are rejected. A tree
 * leaves out the entries whose name `ignores` accepts.
 */
export function diskInputMaterializer(
    root: string,
    ignores?: (name: string) => boolean,
): InputMaterializer {
    const rootPath = resolve(root);
    const absolute = (path: string, allowRoot = false): string => {
        const normalized = normalizeInputPath(path, allowRoot);
        return normalized === '.' ? rootPath : resolve(rootPath, normalized);
    };
    const kindOf = (path: string, allowRoot = false): ReturnType<InputMaterializer['kind']> => {
        try {
            const stat = lstatSync(absolute(path, allowRoot));
            if (stat.isSymbolicLink()) return 'symlink';
            if (stat.isFile()) return 'file';
            if (stat.isDirectory()) return 'directory';
            return 'other';
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
            throw error;
        }
    };
    const walk = (directory: string): string[] => {
        const base = normalizeRootPath(directory);
        if (isPathProblem(base)) throw new InputMaterializationError(directory, base.message);
        const files: string[] = [];
        const visit = (relative: string): void => {
            const target = relative === '.' ? rootPath : absolute(relative);
            let names: string[];
            try {
                names = readdirSync(target).sort();
            } catch (error) {
                throw new InputMaterializationError(
                    relative,
                    (error as NodeJS.ErrnoException).code === 'ENOENT'
                        ? 'directory is missing'
                        : `cannot read directory: ${(error as Error).message}`,
                );
            }
            for (const name of names) {
                if (ignores?.(name)) continue;
                const child = relative === '.' ? name : `${relative}/${name}`;
                const stat = lstatSync(absolute(child));
                if (stat.isSymbolicLink())
                    throw new InputMaterializationError(child, 'symlinks are not supported');
                if (stat.isDirectory()) visit(child);
                else if (stat.isFile()) files.push(child);
                else throw new InputMaterializationError(child, 'not a regular file');
            }
        };
        visit(base);
        return files;
    };

    return {
        kind: (path) => kindOf(path, true),
        read(path) {
            if (kindOf(path) !== 'file') return undefined;
            return readFileSync(absolute(path));
        },
        tree(directory) {
            return walk(directory);
        },
    };
}

export type MaterializedTree = {
    /** Input-root-relative path. */
    readonly inputPath: string;
    /** Artifact-relative staged path. */
    readonly stagedPath: string;
    readonly bytes: Uint8Array;
};

export type TreeCollection = {
    readonly files: readonly MaterializedTree[];
    readonly problems: readonly InputProblem[];
};

const pathProblems = (problems: readonly PathProblem[]): InputProblem[] =>
    problems.map((problem) => ({ code: problem.code, message: problem.message }));

/**
 * Materialize a complete directory tree. `stagedPath` maps the input-relative file path to the
 * artifact-relative destination (used instead of the default `host/<path>` for Go modules).
 */
export function collectTree(
    materializer: InputMaterializer,
    root: string,
    stagedPath: (inputPath: string) => string,
    label: string,
): TreeCollection {
    const problems: InputProblem[] = [];
    let paths: readonly string[];
    try {
        paths = materializer.tree(root);
    } catch (error) {
        if (error instanceof InputMaterializationError)
            problems.push({
                code: 'assembly/invalid-input',
                message: `${label}: ${error.message}`,
            });
        else throw error;
        return { files: [], problems };
    }
    const normalized: string[] = [];
    for (const path of paths) {
        const valid = normalizeRelativePath(path);
        if (isPathProblem(valid)) {
            problems.push({
                code: valid.code,
                message: `${label}: ${valid.message}`,
            });
            continue;
        }
        normalized.push(valid);
    }
    problems.push(...pathProblems(findPathCollisions(normalized.map((path) => ({ path, label })))));
    const files: MaterializedTree[] = [];
    for (const path of normalized) {
        let bytes: Uint8Array | undefined;
        try {
            bytes = materializer.read(path);
        } catch (error) {
            if (error instanceof InputMaterializationError) {
                problems.push({
                    code: 'assembly/invalid-input',
                    message: `${label}: ${error.message}`,
                });
                continue;
            }
            throw error;
        }
        if (!bytes) {
            problems.push({
                code: 'assembly/missing-input',
                message: `${label}: input ${JSON.stringify(path)} is missing`,
            });
            continue;
        }
        files.push({ inputPath: path, stagedPath: stagedPath(path), bytes });
    }
    return { files, problems };
}

/** Materialize one declared input file (not a tree). */
export function collectFile(
    materializer: InputMaterializer,
    path: string,
    stagedPath: string,
    label: string,
): { file?: MaterializedTree; problems: readonly InputProblem[] } {
    const normalized = normalizeRelativePath(path);
    if (isPathProblem(normalized))
        return {
            problems: [{ code: normalized.code, message: `${label}: ${normalized.message}` }],
        };
    try {
        const kind = materializer.kind(normalized);
        if (kind === 'symlink')
            return {
                problems: [
                    {
                        code: 'assembly/invalid-input',
                        message: `${label}: ${JSON.stringify(normalized)} is a symlink`,
                    },
                ],
            };
        if (kind !== 'file')
            return {
                problems: [
                    {
                        code: 'assembly/missing-input',
                        message: `${label}: ${JSON.stringify(normalized)} is not a regular file`,
                    },
                ],
            };
        const bytes = materializer.read(normalized);
        if (!bytes)
            return {
                problems: [
                    {
                        code: 'assembly/missing-input',
                        message: `${label}: input ${JSON.stringify(normalized)} is missing`,
                    },
                ],
            };
        return { file: { inputPath: normalized, stagedPath, bytes }, problems: [] };
    } catch (error) {
        if (error instanceof InputMaterializationError)
            return {
                problems: [
                    { code: 'assembly/invalid-input', message: `${label}: ${error.message}` },
                ],
            };
        throw error;
    }
}

// ---- C local include validation -----------------------------------------------------------

const C_SOURCE_EXTENSIONS = ['.c', '.h', '.cc', '.cpp', '.hpp', '.hh', '.inc'];
const decoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Resolve `base/include` without escaping `base`. Returns undefined when the path escapes or is
 * absolute.
 */
function resolveInclude(base: string, include: string): string | undefined {
    if (
        include.startsWith('/') ||
        include.startsWith('~') ||
        /^[A-Za-z]:/.test(include) ||
        include.includes('\\') ||
        include.includes('\0')
    )
        return undefined;
    const segments = include.split('/');
    const resolved: string[] = base === '.' || base === '' ? [] : base.split('/');
    for (const segment of segments) {
        if (segment === '' || segment === '.') continue;
        if (segment === '..') {
            if (resolved.length === 0) return undefined;
            resolved.pop();
        } else {
            resolved.push(segment);
        }
    }
    return resolved.length ? resolved.join('/') : undefined;
}

export type IncludeScanInput = {
    /** Host input files by input-root-relative path. */
    readonly files: ReadonlyMap<string, Uint8Array>;
    readonly sourceRoots: readonly string[];
    readonly includeRoots: readonly string[];
    /** Generated files that are available as an implicit include root. */
    readonly generatedPaths: ReadonlySet<string>;
    readonly generatedRoot: string;
    /** Additional per-ABI generated roots (multi-ABI Android emission). */
    readonly generatedRoots?: readonly string[];
};

/** Reject quoted includes that do not resolve inside the host or generated roots. */
export function scanCIncludes(input: IncludeScanInput): InputProblem[] {
    const problems: InputProblem[] = [];
    const roots = [...input.sourceRoots, ...input.includeRoots];
    const inRoots = (path: string): boolean => roots.some((root) => isUnder(path, root));
    for (const [path, bytes] of input.files) {
        if (!inRoots(path)) continue;
        if (!C_SOURCE_EXTENSIONS.some((extension) => path.endsWith(extension))) continue;
        const text = decoder.decode(bytes);
        const lines = text.split(/\r?\n/);
        lines.forEach((line, index) => {
            const match = /^\s*#\s*include\s*(.*)$/.exec(line);
            if (!match) return;
            const directive = match[1]!.split('//')[0]!.trim();
            if (directive.startsWith('<') && directive.endsWith('>')) {
                const header = directive.slice(1, -1);
                if (
                    header.startsWith('/') ||
                    header.includes('\\') ||
                    header.split('/').includes('..')
                )
                    problems.push({
                        code: 'assembly/include-unresolved',
                        message: `${path}:${index + 1}: system header must be relative to the selected SDK`,
                    });
                return;
            }
            if (!(directive.startsWith('"') && directive.endsWith('"'))) {
                problems.push({
                    code: 'assembly/unsupported-include',
                    message: `${path}:${index + 1}: only literal <...> and "..." includes are supported`,
                });
                return;
            }
            const include = directive.slice(1, -1);
            const bases = [
                parentDir(path),
                input.generatedRoot,
                ...(input.generatedRoots ?? []),
                ...input.includeRoots,
                ...input.sourceRoots,
            ];
            for (const base of bases) {
                const candidate = resolveInclude(base, include);
                if (
                    candidate &&
                    (input.files.has(candidate) || input.generatedPaths.has(candidate))
                )
                    return;
            }
            problems.push({
                code: 'assembly/include-unresolved',
                message: `${path}:${index + 1}: quoted include ${JSON.stringify(
                    include,
                )} does not resolve within the declared source/include roots`,
            });
        });
    }
    return problems;
}

// ---- Go module inspection -----------------------------------------------------------------

export type GoRequirement = { path: string; version: string; indirect: boolean };
export type GoModuleInfo = {
    readonly modulePath: string;
    readonly requires: readonly GoRequirement[];
    readonly hasVendor: boolean;
    readonly hasReplace: boolean;
    readonly hasToolchain: boolean;
};

const moduleOf = (path: string, root: string): string | undefined => {
    if (path === root) return '';
    return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : undefined;
};

export type GoModInfo = {
    readonly modulePath: string;
    readonly requires: readonly GoRequirement[];
    readonly hasReplace: boolean;
    readonly hasToolchain: boolean;
};

/**
 * Parse a `go.mod` without a toolchain: module path, requirements and the directives assembly
 * forbids. Shared by assembly inspection and dependency preparation.
 */
export function parseGoModText(
    text: string,
    moduleRoot: string,
): { info: GoModInfo; problems: InputProblem[] } {
    const problems: InputProblem[] = [];
    let modulePath = '';
    const requires: GoRequirement[] = [];
    let hasReplace = false;
    let hasToolchain = false;
    let block: 'require' | 'replace' | undefined;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/\/\/.*$/, '').trim();
        if (!line) continue;
        if (block) {
            if (line === ')') {
                block = undefined;
                continue;
            }
            if (block === 'replace') {
                hasReplace = true;
                continue;
            }
            const parts = line.split(/\s+/);
            if (parts.length >= 2)
                requires.push({
                    path: parts[0]!,
                    version: parts[1]!,
                    indirect: /\/\/\s*indirect/.test(raw),
                });
            continue;
        }
        const requireBlock = /^require\s*\(\s*$/.exec(line);
        if (requireBlock) {
            block = 'require';
            continue;
        }
        const replaceBlock = /^replace\s*\(\s*$/.exec(line);
        if (replaceBlock) {
            hasReplace = true;
            block = 'replace';
            continue;
        }
        const module = /^module\s+(\S+)\s*$/.exec(line);
        if (module) {
            modulePath = module[1]!;
            continue;
        }
        if (/^require\s+/.test(line)) {
            const parts = line
                .replace(/^require\s+/, '')
                .trim()
                .split(/\s+/);
            if (parts.length >= 2)
                requires.push({
                    path: parts[0]!,
                    version: parts[1]!,
                    indirect: /\/\/\s*indirect/.test(raw),
                });
            continue;
        }
        if (/^replace\s+/.test(line)) {
            hasReplace = true;
            continue;
        }
        if (/^toolchain\s+/.test(line)) hasToolchain = true;
    }
    if (!modulePath)
        problems.push({
            code: 'assembly/go-module-missing',
            message: `go.mod in ${JSON.stringify(moduleRoot)} needs a module directive`,
        });
    if (hasReplace)
        problems.push({
            code: 'assembly/go-replace',
            message: 'replace directives are not supported in version 1',
        });
    if (hasToolchain)
        problems.push({
            code: 'assembly/go-toolchain-directive',
            message: 'toolchain directives are not supported; use the selected local Go toolchain',
        });
    return { info: { modulePath, requires, hasReplace, hasToolchain }, problems };
}

/**
 * Inspect a materialized Go module without a toolchain: required files, `package main` at the
 * module root, forbidden directives and vendoring policy. The selected Go toolchain verifies
 * `vendor/modules.txt` later, immediately before the build.
 */
export function inspectGoModule(
    moduleRoot: string,
    files: ReadonlyMap<string, Uint8Array>,
    options: { readonly prepareCommand?: string } = {},
): InputResult<GoModuleInfo> {
    const problems: InputProblem[] = [];
    const required = (path: string): boolean => files.has(path);
    const goModPath = moduleRoot === '.' ? 'go.mod' : `${moduleRoot}/go.mod`;
    const goSumPath = moduleRoot === '.' ? 'go.sum' : `${moduleRoot}/go.sum`;
    const vendorPath =
        moduleRoot === '.' ? 'vendor/modules.txt' : `${moduleRoot}/vendor/modules.txt`;
    if (!required(goModPath))
        problems.push({
            code: 'assembly/go-mod-missing',
            message: `Go module ${JSON.stringify(moduleRoot)} must contain go.mod`,
        });
    if (!required(goSumPath))
        problems.push({
            code: 'assembly/go-sum-missing',
            message: `Go module ${JSON.stringify(
                moduleRoot,
            )} must contain go.sum (it may be empty when there are no dependencies)`,
        });

    const goMod = files.get(goModPath);
    const parsed = goMod
        ? parseGoModText(decoder.decode(goMod), moduleRoot)
        : {
              info: { modulePath: '', requires: [], hasReplace: false, hasToolchain: false },
              problems: [],
          };
    if (goMod) problems.push(...parsed.problems);
    const { modulePath, requires, hasReplace, hasToolchain } = parsed.info;

    // `package main` in at least one Go file directly at the module root.
    let hasMain = false;
    for (const [path, bytes] of files) {
        const relative = moduleRoot === '.' ? path : moduleOf(path, moduleRoot);
        if (relative === undefined) continue;
        if (relative.includes('/') || !relative.endsWith('.go')) continue;
        if (/^\s*package\s+main\b/m.test(decoder.decode(bytes))) {
            hasMain = true;
            break;
        }
    }

    if (!hasMain)
        problems.push({
            code: 'assembly/go-main-missing',
            message: `Go module ${JSON.stringify(moduleRoot)} must contain package main at its root`,
        });
    const hasVendor = required(vendorPath);
    if (requires.length > 0 && !hasVendor)
        problems.push({
            code: 'assembly/go-vendor-required',
            message: `Go module ${JSON.stringify(moduleRoot)} has external requirements; ${
                options.prepareCommand
                    ? `run \`${options.prepareCommand}\` to vendor the module tree (vendor/modules.txt)`
                    : 'vendor the module tree (vendor/modules.txt) with `laminar deps <app.lm> --target go`'
            } before assembling`,
        });

    if (problems.length) return { ok: false, problems };
    return {
        ok: true,
        value: { modulePath, requires, hasVendor, hasReplace, hasToolchain },
    };
}
