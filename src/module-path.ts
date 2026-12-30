/** Portable slash paths shared by virtual and filesystem module hosts. */
export class ModuleHostError extends Error {
    constructor(
        readonly code: 'import-path' | 'import-not-found' | 'import-case',
        message: string,
    ) {
        super(message);
    }
}
const lower = /^[a-z][a-zA-Z0-9_']*$/;
export const typeIdentifier = /^[A-Z][a-zA-Z0-9_']*$/;

/** Validate spelling before normalizing navigation; directories are not module names. */
export function validateImportPath(path: string): void {
    const parts = path.split('/');
    if (
        !typeIdentifier.test(parts.at(-1) ?? '') ||
        parts.slice(0, -1).some((p) => p !== '.' && p !== '..' && !lower.test(p))
    )
        throw new ModuleHostError(
            'import-path',
            `Invalid import path "${path}"; use lowercase directories and a capitalized type name`,
        );
}
/** Host filesystem path in the slash-separated form module identities use (Windows backslashes too). */
export function toModulePath(path: string): string {
    return path.replace(/\\/g, '/');
}
export function normalizeModulePath(path: string): string {
    const absolute = path.startsWith('/');
    const result: string[] = [];
    for (const part of path.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..' && result.length && result.at(-1) !== '..') result.pop();
        else if (part === '..' && absolute) continue;
        else result.push(part);
    }
    return (absolute ? '/' : '') + result.join('/');
}
export function moduleDirectory(path: string): string {
    const slash = path.lastIndexOf('/');
    return slash < 0 ? '.' : path.slice(0, slash) || '/';
}
export function importFilename(path: string, importer: string, sourceRoot: string): string {
    validateImportPath(path);
    return normalizeModulePath(
        `${path.startsWith('./') || path.startsWith('../') ? moduleDirectory(importer) : sourceRoot}/${path}.lm`,
    );
}
