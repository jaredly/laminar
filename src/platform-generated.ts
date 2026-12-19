// In-source placement of the generated boundary files a platform host imports.
//
// `emitProject` stays a pure inventory; this module maps its `laminar_generated/` files to
// package-relative paths and mirrors them into the authored platform source tree so host imports
// such as `../../laminar_generated/program.js` resolve while developing. These copies are outputs
// for tooling: builds always emit from the in-memory boundary, never from the source tree.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { joinRelative } from './boundary/assemble/path.ts';
import type { EmittedBoundary } from './boundary/emit/types.ts';

export type InPlaceGeneratedFile = {
    readonly path: string;
    readonly bytes: Uint8Array;
};

const GENERATED_DIRECTORY = 'laminar_generated';

const isGeneratedPath = (path: string): boolean =>
    path === GENERATED_DIRECTORY || path.startsWith(`${GENERATED_DIRECTORY}/`);

/** Map an emitted boundary's laminar_generated/ files to package-relative source paths. */
export function generatedSourceFiles(emitted: EmittedBoundary): InPlaceGeneratedFile[] {
    // Go's generated package lives inside the authored module root so the module import path
    // (`<module>/laminar_generated/bindings`) matches the source-tree location.
    const goModule =
        emitted.recipe.profile === 'go-native' ? (emitted.recipe.inputs?.module ?? '.') : undefined;
    const files: InPlaceGeneratedFile[] = [];
    for (const file of emitted.files) {
        if (!isGeneratedPath(file.path)) continue;
        files.push({
            path: goModule === undefined ? file.path : joinRelative(goModule, file.path),
            bytes: file.bytes,
        });
    }
    return files;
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
