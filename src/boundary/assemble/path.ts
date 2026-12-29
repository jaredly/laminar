// Shared path policy for stage 3 assembly.
//
// Every declared input (manifest path, source/include root tree member, module tree member,
// asset) and every artifact output uses the same normalized relative form: `/` separators, no
// absolute paths, no `.`/`..`/empty segments. Validation never depends on the staging filesystem:
// case-folding collisions are rejected here, before a file is written.

export type PathProblem = { readonly code: string; readonly message: string };

/** True when `value` is a structured path problem rather than a normalized path. */
export function isPathProblem(value: string | PathProblem): value is PathProblem {
    return typeof value !== 'string';
}

/**
 * Normalize one relative path. `allowRoot` permits the single path `.` for a directory root;
 * `.` is never accepted as a segment inside a longer path.
 */
export function normalizeRelativePath(
    input: string,
    options: { allowRoot?: boolean } = {},
): string | PathProblem {
    if (input.length === 0)
        return { code: 'assembly/invalid-path', message: 'Path must not be empty' };
    if (input.includes('\0'))
        return { code: 'assembly/invalid-path', message: 'Path must not contain NUL' };
    if (input.includes('\\'))
        return {
            code: 'assembly/invalid-path',
            message: `Path ${JSON.stringify(input)} must use "/" separators`,
        };
    if (input === '.')
        return options.allowRoot
            ? '.'
            : {
                  code: 'assembly/invalid-path',
                  message: 'Path must name a file, not the assembly root',
              };
    if (input.startsWith('/'))
        return {
            code: 'assembly/absolute-path',
            message: `Path ${JSON.stringify(input)} must be relative`,
        };
    if (input.startsWith('~') || /^[A-Za-z]:/.test(input))
        return {
            code: 'assembly/absolute-path',
            message: `Path ${JSON.stringify(input)} must not be absolute`,
        };
    const segments = input.split('/');
    for (const segment of segments) {
        if (segment === '')
            return {
                code: 'assembly/invalid-path',
                message: `Path ${JSON.stringify(input)} has an empty segment`,
            };
        if (segment === '.')
            return {
                code: 'assembly/invalid-path',
                message: `Path ${JSON.stringify(input)} has a "." segment`,
            };
        if (segment === '..')
            return {
                code: 'assembly/invalid-path',
                message: `Path ${JSON.stringify(input)} must not contain ".."`,
            };
    }
    return input;
}

/** Normalize a directory root, permitting `.` to mean the assembly root. */
export function normalizeRootPath(input: string): string | PathProblem {
    return normalizeRelativePath(input, { allowRoot: true });
}

/** `path` is `root` or is nested under it. `.` is the assembly root. */
export function isUnder(path: string, root: string): boolean {
    if (root === '.' || root === '') return path !== '.';
    return path === root || path.startsWith(root + '/');
}

/** Parent directory in normalized form; top-level files have parent `.`. */
export function parentDir(path: string): string {
    const slash = path.lastIndexOf('/');
    return slash < 0 ? '.' : path.slice(0, slash) || '.';
}

/** Join a normalized base and relative path. `.` is the identity. */
export function joinRelative(base: string, path: string): string {
    if (base === '.' || base === '') return path;
    if (path === '.' || path === '') return base;
    return `${base}/${path}`;
}

export const GENERATED_DIRECTORY = 'laminar_generated';

/** Whether the path occupies a reserved generated directory at any depth. */
export function isGeneratedPath(path: string): boolean {
    return path.toLowerCase().split('/').includes(GENERATED_DIRECTORY);
}

/** Host paths are staged under `host/`; the assembly root itself maps to `host`. */
export function stageHostPath(inputPath: string): string {
    return inputPath === '.' ? 'host' : `host/${inputPath}`;
}

/** The staged root for a Go module declared at `moduleInput`. */
export function stageModulePath(moduleInput: string): string {
    return stageHostPath(moduleInput);
}

export type PathCollision = PathProblem & { readonly path: string };

/**
 * Reject exact duplicate paths and paths that collide when case-folded. Portability must not
 * depend on whether the staging filesystem is case-sensitive.
 */
export function findPathCollisions(
    entries: readonly { readonly path: string; readonly label?: string }[],
): PathCollision[] {
    const problems: PathCollision[] = [];
    const exact = new Map<string, string>();
    const folded = new Map<string, string>();
    for (const entry of entries) {
        const label = entry.label ? ` (${entry.label})` : '';
        if (exact.has(entry.path)) {
            problems.push({
                code: 'assembly/duplicate-path',
                path: entry.path,
                message: `Duplicate input path ${JSON.stringify(entry.path)}${label}`,
            });
            continue;
        }
        exact.set(entry.path, entry.path);
        const key = entry.path.toLowerCase();
        const previous = folded.get(key);
        if (previous !== undefined && previous !== entry.path) {
            problems.push({
                code: 'assembly/case-collision',
                path: entry.path,
                message: `Paths ${JSON.stringify(previous)} and ${JSON.stringify(
                    entry.path,
                )} collide when case-folded`,
            });
            continue;
        }
        folded.set(key, entry.path);
    }
    return problems;
}

/** Areas that declared inputs and assets may not shadow. */
export function collidesWithReserved(path: string): boolean {
    return (
        path === 'artifact.json' ||
        path === 'build' ||
        path.startsWith('build/') ||
        isGeneratedPath(path) ||
        path === 'assets' ||
        path === 'bin' ||
        path.startsWith('bin/')
    );
}

/** Windows executable naming for a target triple. */
export function executablePathForTriple(triple: string): string {
    return /windows|mingw|msvc|win32/i.test(triple) ? 'bin/program.exe' : 'bin/program';
}
