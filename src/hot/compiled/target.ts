/** What the harness of a compiled target needs of its toolchain (docs/plans/hot-reload-compiled.md). */
import { join } from 'node:path';
import { write } from '@/src/backend/boundary-assemble.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';

/**
 * A target whose running programs can load modules. The host is staged before it is built, with
 * the platform's own files. A module is not: it gets a new directory inside that of the host,
 * whose files it may refer to, and the target writes there what it needs.
 *
 * Both throw a `CompileError` when the toolchain fails, and give the path of what they built.
 */
export interface CompiledHotTarget {
    /** The name that `--target` and a prepared project know it by. */
    readonly name: 'native' | 'go';
    /** Builds the program that is staged in `directory`. */
    buildHost(emitted: EmittedBoundary, directory: string): string;
    /** Builds one version for the host of `place`. No two calls get the same `place`. */
    buildModule(emitted: EmittedBoundary, place: HotModulePlace): string;
    /**
     * Whether a program that was built can handle signals itself, for a target whose processes
     * always look as if they did.
     */
    handlesSignals?(executable: string): boolean;
}

export type HotModulePlace = {
    /** Where the running host is staged. */
    host: string;
    /** Where to build, relative to the host. It does not exist yet. */
    directory: string;
};

/** Writes the generated files to a directory, without the host's own. */
export function writeEmitted(emitted: EmittedBoundary, directory: string): void {
    for (const { path, bytes } of emitted.files) write(directory, path, bytes);
}

export const placePath = ({ host, directory }: HotModulePlace): string => join(host, directory);
