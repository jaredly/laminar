/**
 * Writes the declarations of an accepted build into the platform package, so that an editor and
 * `tsc` resolve a host's imports of `laminar_generated/` without a build (docs/done/browser-dev-server.md,
 * phase 8). It is what `build` mirrors, but with the facade as `program.ts`, and it writes only the
 * files whose bytes differ. Each host's `laminar_generated/` is ignored by the watcher, so these
 * writes start no build.
 */
import { isGeneratedPath } from '../boundary/assemble/path.ts';
import { writeGeneratedSources, type InPlaceGeneratedFile } from '../platform-generated.ts';
import type { DevBuild } from './session.ts';

/**
 * Writes the build's `laminar_generated/` declarations under the package, unless the package is not
 * one that may be written: a bundled or locked package has no `generatedSourceRoot`, and nothing
 * is written there. Throws if a file cannot be written.
 */
export function mirrorBuild(build: DevBuild): void {
    const root = build.project.generatedSourceRoot;
    if (root === undefined) return;
    const files: InPlaceGeneratedFile[] = build.sources
        .filter(({ path }) => isGeneratedPath(path))
        .map(({ path, text }) => ({ path, bytes: new TextEncoder().encode(text) }));
    writeGeneratedSources(root, files);
}
