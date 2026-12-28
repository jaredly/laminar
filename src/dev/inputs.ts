/**
 * What a build read, and what was there when it did. Each path is looked at just before the build
 * reads it, so an edit that lands in between makes the inputs look changed when they are not (one
 * more build) and never the reverse. A path that does not exist is an input too: a failed import
 * may be fixed by creating the file.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { importFilename } from '../module-path.ts';
import type { ModuleHost } from '../modules.ts';
import type { ReadObserver } from '../platform-project.ts';

/** `tree` stands for every file under a directory, however deep. */
export type Input = { readonly kind: 'file' | 'tree'; readonly path: string };

/** Files that editors and `writeGeneratedSources` put beside the real ones, by name. */
export const isTemporaryName = (name: string): boolean =>
    /^(?:\.#.*|#.*#|.*~|\..*\.sw[a-z]|4913|.*\.tmp|\.DS_Store)$/.test(name);

/** The mirror that a build writes into a host tree. `relative` is a path in the tree. */
const isGenerated = (relative: string): boolean => /^laminar_generated(?:\/|$)/.test(relative);

/** Whether a path in a tree, relative to it, has no part in a build. */
export const isIgnoredInTree = (relative: string): boolean =>
    isGenerated(relative) || relative.split('/').some(isTemporaryName);

/** Calls `visit` for every directory (first) and other entry of a tree, in a fixed order. */
export function walkTree(
    root: string,
    visit: (relative: string, type: 'directory' | 'file' | 'other') => void,
): void {
    const walk = (directory: string) => {
        let entries;
        try {
            entries = readdirSync(join(root, directory), { withFileTypes: true });
        } catch {
            return; // Removed while it was walked, or never there.
        }
        for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
            const relative = directory ? `${directory}/${entry.name}` : entry.name;
            if (isIgnoredInTree(relative)) continue;
            const type = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other';
            visit(relative, type);
            if (type === 'directory') walk(relative);
        }
    };
    walk('');
}

function fileState(path: string): string {
    let real: string;
    try {
        // The native form has the spelling on disk, which matters where names ignore case.
        real = realpathSync.native(path);
    } catch {
        return 'missing';
    }
    try {
        return `${real}\0${createHash('sha256').update(readFileSync(real)).digest('hex')}`;
    } catch (error) {
        return `${real}\0${(error as NodeJS.ErrnoException).code}`;
    }
}

function treeState(root: string): string {
    const parts: string[] = [];
    walkTree(root, (relative, type) => {
        if (type !== 'directory')
            parts.push(relative, type === 'file' ? fileState(join(root, relative)) : type);
    });
    return JSON.stringify(parts);
}

const stateOf = ({ kind, path }: Input) => (kind === 'file' ? fileState(path) : treeState(path));

export class BuildInputs implements ReadObserver {
    readonly #states = new Map<string, Input & { state: string }>();

    #note(input: Input): void {
        // The first look counts: the build may read a path again after it has changed.
        const key = `${input.kind}:${input.path}`;
        if (!this.#states.has(key)) this.#states.set(key, { ...input, state: stateOf(input) });
    }

    file(path: string): void {
        this.#note({ kind: 'file', path: resolve(path) });
    }

    tree(path: string): void {
        this.#note({ kind: 'tree', path: resolve(path) });
    }

    ignores(name: string): boolean {
        return isTemporaryName(name);
    }

    /** `host`, with every file it is asked for noted, whether or not it is there. */
    observe(host: ModuleHost): ModuleHost {
        return {
            load: (request) => {
                const { path, importer, sourceRoot } = request;
                this.file(importFilename(path, importer.path, sourceRoot));
                return host.load(request);
            },
        };
    }

    list(): readonly Input[] {
        return [...this.#states.values()];
    }

    /** Whether any input differs from what it was when it was noted. */
    changed(): boolean {
        return [...this.#states.values()].some((input) => stateOf(input) !== input.state);
    }

    /** The same paths as they are now. */
    refreshed(): BuildInputs {
        const result = new BuildInputs();
        for (const { kind, path } of this.#states.values()) result.#note({ kind, path });
        return result;
    }

    /** The paths of both, `other` deciding the state of a path in both. */
    with(other: BuildInputs): BuildInputs {
        const result = new BuildInputs();
        for (const [key, input] of [...this.#states, ...other.#states])
            result.#states.set(key, input);
        return result;
    }
}
