// What identifies a build of the compiler, for caches that outlive the process
// (docs/plans/aggressive-caching.md, Phase 6 and 7).
//
// The compiler's own sources decide what a check, a lowering or an emit produces, so a digest of
// them is the version of everything a persistent cache holds: forgetting to bump a constant can
// no longer serve stale entries. Two digests are made of the same set of files:
//
// - `contentDigest` hashes the paths and bytes. It is the same on every machine and checkout, so
//   a build whose output is deterministic (the playground's precompiled cache) uses it.
// - `statDigest` hashes the paths, sizes and modification times, which costs a few milliseconds
//   instead of reading the tree. The CLI running from source uses it; a touched file only
//   changes the version, which is a harmless miss, and an edited one always does.
//
// Node-only. A browser build is given its version at build time.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** The repository root this module sits in (`src/..`). */
export const compilerRoot = join(import.meta.dirname, '..');

/**
 * The directories whose files shape what the compiler makes: the compiler itself, and the
 * parser generator with its grammars (the generated parsers are checked in under `src/`).
 */
export const COMPILER_SOURCE_DIRECTORIES = ['src', 'parser-generator'] as const;

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.cst', '.json'];

/** Whether a file under the source directories can change what the compiler makes. */
export function isCompilerSource(name: string): boolean {
    return SOURCE_EXTENSIONS.some((e) => name.endsWith(e)) && !name.includes('.test.');
}

/** The compiler's source files under `root`, as sorted `/`-separated paths relative to it. */
export function compilerSourceFiles(root: string = compilerRoot): string[] {
    const found: string[] = [];
    const visit = (directory: string) => {
        let entries;
        try {
            entries = readdirSync(directory, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
            const path = join(directory, entry.name);
            if (entry.isDirectory()) visit(path);
            else if (entry.isFile() && isCompilerSource(entry.name))
                found.push(relative(root, path).split(sep).join('/'));
        }
    };
    for (const directory of COMPILER_SOURCE_DIRECTORIES) visit(join(root, directory));
    return found.sort();
}

function digestOf(root: string, describe: (path: string) => string): string {
    const hash = createHash('sha256');
    for (const file of compilerSourceFiles(root)) {
        hash.update(file);
        hash.update('\0');
        try {
            hash.update(describe(join(root, file)));
        } catch {
            // Removed since it was listed: the digest differs from the one without it anyway.
            hash.update('?');
        }
        hash.update('\0');
    }
    return hash.digest('hex').slice(0, 16);
}

/** A digest of the paths and contents of the compiler's sources: stable across checkouts. */
export function contentDigest(root: string = compilerRoot): string {
    return digestOf(root, (path) => createHash('sha256').update(readFileSync(path)).digest('hex'));
}

/** A digest of the paths, sizes and modification times of the compiler's sources. */
export function statDigest(root: string = compilerRoot): string {
    return digestOf(root, (path) => {
        const info = statSync(path);
        return `${info.size}:${info.mtimeMs}`;
    });
}
