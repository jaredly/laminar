/**
 * Rebuilds a `DevSession` when an input of its last build changes. Directories are watched and not
 * files, since editors save by renaming, and an event is only a reason to look: what decides is
 * whether the contents differ from those the build saw (`DevSession.stale`).
 */
import { watch as watchDirectory, realpathSync, type FSWatcher } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { isIgnoredInTree, walkTree, type Input } from './inputs.ts';
import type { DevResult, DevSession } from './session.ts';

export type WatchOptions = {
    /** Called after each build, whether or not it succeeded, with the time the build took. */
    onResult(result: DevResult, milliseconds: number): void;
    /** How long there must be no events before a build. */
    debounceMs?: number;
};

const isUnder = (path: string, directory: string): boolean =>
    path.startsWith(directory.endsWith(sep) ? directory : directory + sep);

/** The inputs by the paths they are given by and, where symlinks differ, those they are at. */
function located(inputs: readonly Input[]): Input[] {
    return inputs.flatMap((input) => {
        let real = input.path;
        try {
            real = realpathSync(input.path);
        } catch {
            // Not there yet: its nearest ancestor that exists is watched.
        }
        return real === input.path ? [input] : [input, { ...input, path: real }];
    });
}

/** The directory furthest down that all of `paths` are under. */
function commonAncestor(paths: readonly string[]): string {
    let common = dirname(paths[0]!);
    for (const path of paths) while (!isUnder(path, common)) common = dirname(common);
    return common;
}

/**
 * Every directory in which an event may concern an input. Ancestors are among them, since a
 * directory that is removed, moved or not yet there says nothing itself. They go up to one above
 * what the inputs have in common.
 */
function directoriesOf(inputs: readonly Input[]): Set<string> {
    const directories = new Set<string>();
    if (inputs.length === 0) return directories;
    const top = dirname(commonAncestor(inputs.map((input) => input.path)));
    for (const { kind, path } of inputs) {
        if (kind === 'tree') {
            directories.add(path);
            walkTree(path, (name, type) => {
                if (type === 'directory') directories.add(join(path, name));
            });
        }
        for (let at = dirname(path); !directories.has(at); at = dirname(at)) {
            directories.add(at);
            if (at === top) break;
        }
    }
    return directories;
}

/** Whether something happening to `path` can change an input. */
const concerns = (path: string, inputs: readonly Input[]): boolean =>
    inputs.some(
        (input) =>
            input.path === path ||
            isUnder(input.path, path) ||
            (input.kind === 'tree' &&
                isUnder(path, input.path) &&
                !isIgnoredInTree(relative(input.path, path).split(sep).join('/'))),
    );

/**
 * Watches until closed. It looks at the inputs once to begin with, so nothing is missed between
 * a build made before this call and the watching, and a session that has not built yet does.
 */
export function watch(session: DevSession, options: WatchOptions): { close(): void } {
    const { onResult, debounceMs = 40 } = options;
    const watchers = new Map<string, FSWatcher>();
    let inputs: Input[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;

    const schedule = () => {
        if (closed) return;
        clearTimeout(timer);
        timer = setTimeout(look, debounceMs);
    };
    const stop = (directory: string) => {
        watchers.get(directory)?.close();
        watchers.delete(directory);
    };
    const onEvent = (directory: string, name: string | null) => {
        if (closed) return;
        const path = name === null ? undefined : join(directory, name);
        if (path !== undefined) {
            if (!concerns(path, inputs)) return;
            // A watched directory may now be another one by the same name, which a watcher does not
            // follow. `refresh` watches it anew.
            for (const watched of [...watchers.keys()])
                if (watched === path || isUnder(watched, path)) stop(watched);
        }
        schedule();
    };
    const refresh = () => {
        inputs = located(session.inputs);
        const wanted = directoriesOf(inputs);
        for (const directory of [...watchers.keys()]) if (!wanted.has(directory)) stop(directory);
        for (const directory of wanted) {
            if (watchers.has(directory)) continue;
            try {
                const watcher = watchDirectory(directory, (_event, name) =>
                    onEvent(directory, name),
                );
                watchers.set(directory, watcher);
                watcher.on('error', () => {
                    if (watchers.get(directory) !== watcher) return;
                    stop(directory);
                    schedule();
                });
            } catch (error) {
                // Not there, or an ancestor that is none of our business.
                const { code } = error as NodeJS.ErrnoException;
                if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(code ?? '')) throw error;
            }
        }
    };
    /** Watches first and compares second, so an edit in between is seen by one or the other. */
    function look(): void {
        refresh();
        if (!session.stale()) return;
        const started = performance.now();
        const result = session.rebuild();
        const milliseconds = performance.now() - started;
        refresh();
        // Edits made during the build, however many, are one more build.
        if (session.stale()) schedule();
        onResult(result, milliseconds);
    }

    refresh();
    schedule();
    return {
        close() {
            closed = true;
            clearTimeout(timer);
            for (const directory of [...watchers.keys()]) stop(directory);
        },
    };
}
