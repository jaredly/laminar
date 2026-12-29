// In-source placement of the generated boundary files a platform host imports.
//
// `emitProject` stays a pure inventory; this module maps its `laminar_generated/` files to
// package-relative paths and mirrors them into the authored platform source tree so host imports
// such as `./laminar_generated/program.js` resolve while developing. These copies are outputs
// for tooling: builds always emit from the in-memory boundary, never from the source tree.
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
    GENERATED_DIRECTORY,
    isPathProblem,
    joinRelative,
    normalizeRelativePath,
} from './boundary/assemble/path.ts';
import type { EmittedBoundary } from './boundary/emit/types.ts';

export type InPlaceGeneratedFile = {
    readonly path: string;
    readonly bytes: Uint8Array;
};

/** Map an emitted boundary's laminar_generated/ files to package-relative source paths. */
export function generatedSourceFiles(emitted: EmittedBoundary): InPlaceGeneratedFile[] {
    const { module, inputs } = emitted.recipe;
    const prefix = `${joinRelative(module, GENERATED_DIRECTORY)}/`;
    const sourceDirectory = joinRelative(inputs?.module ?? module, GENERATED_DIRECTORY);
    const files: InPlaceGeneratedFile[] = [];
    for (const file of emitted.files) {
        if (!file.path.startsWith(prefix)) continue;
        files.push({
            path: joinRelative(sourceDirectory, file.path.slice(prefix.length)),
            bytes: file.bytes,
        });
    }
    return files;
}

/** Prune obsolete editor copies previously written for reused TypeScript hosts. */
export function pruneReusedSources(
    root: string,
    emitted: EmittedBoundary,
    files: readonly InPlaceGeneratedFile[],
): void {
    if (emitted.recipe.profile !== 'ts-node') return;
    const { module, inputs, operationsRouter } = emitted.recipe;
    const generated = joinRelative(inputs?.module ?? module, GENERATED_DIRECTORY);
    const inventory = joinRelative(generated, '.reused-operations.json');
    const isReuseOutput = (path: string) =>
        path === `${generated}/operations.ts` ||
        path === `${generated}/runtime.ts` ||
        path.startsWith(`${generated}/operations/`) ||
        path.startsWith(`${generated}/providers/`);
    const current = new Set(files.map((file) => file.path));
    const active = operationsRouter ? [...current].filter(isReuseOutput).sort() : [];
    let previous: unknown;
    try {
        previous = JSON.parse(readFileSync(resolve(root, inventory), 'utf8'));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        if (!active.length) return;
    }
    for (const path of Array.isArray(previous) ? previous : []) {
        if (
            typeof path !== 'string' ||
            !isReuseOutput(path) ||
            isPathProblem(normalizeRelativePath(path)) ||
            current.has(path)
        )
            continue;
        const destination = resolve(root, path);
        try {
            // The mirror never prunes through a symlink to another directory.
            if (realpathSync(dirname(destination)) === dirname(destination))
                rmSync(destination, { force: true });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }
    writeGeneratedSources(root, [
        {
            path: inventory,
            bytes: new TextEncoder().encode(JSON.stringify(active) + '\n'),
        },
    ]);
}

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
    return true;
};

let temporaryCounter = 0;

/**
 * Write generated files under `root`, comparing existing bytes and replacing changed files
 * atomically through a sibling temporary name. Unchanged files are left untouched.
 */
export function writeGeneratedSources(root: string, files: readonly InPlaceGeneratedFile[]): void {
    if (files.length === 0) return;
    const rootPath = resolve(root);
    for (const file of files) {
        const destination = resolve(rootPath, file.path);
        const relativePath = relative(rootPath, destination);
        if (
            relativePath === '' ||
            relativePath === '..' ||
            relativePath.startsWith(`..${sep}`) ||
            isAbsolute(relativePath)
        ) {
            throw new Error(
                `Generated source path ${JSON.stringify(file.path)} resolves outside ${rootPath}`,
            );
        }
        try {
            let existing: Uint8Array | undefined;
            try {
                existing = readFileSync(destination);
            } catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code !== 'ENOENT') throw error;
            }
            if (existing !== undefined && bytesEqual(existing, file.bytes)) continue;
            mkdirSync(dirname(destination), { recursive: true });
            const temporary = `${destination}.${process.pid}.${temporaryCounter++}.tmp`;
            try {
                writeFileSync(temporary, file.bytes);
                renameSync(temporary, destination);
            } catch (error) {
                rmSync(temporary, { force: true });
                throw error;
            }
        } catch (error) {
            throw new Error(
                `Cannot write generated source ${JSON.stringify(file.path)} under ${rootPath}: ${
                    error instanceof Error ? error.message : String(error)
                }`,
                { cause: error },
            );
        }
    }
}
