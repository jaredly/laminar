// Immutable Git baselines for old/new comparisons (layout-migration-probe.ts and
// bench/layout-matching.ts). A revision is archived into a temporary directory and imported from
// there, independently of the working-tree sources, so its reader/matcher/consumers stay frozen.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type ArchivedBaseline = {
    revision: string;
    directory: string;
    /** Import a module of the archived tree by its repository-relative path. */
    load<T = any>(path: string): Promise<T>;
    dispose(): void;
};

const repositoryRoot = resolve(import.meta.dir, '..');

/** Extract `git archive <revision>` into a fresh temporary directory. Call `dispose` when done. */
export function extractBaseline(revision: string, cwd = repositoryRoot): ArchivedBaseline {
    const directory = mkdtempSync(join(tmpdir(), 'laminar-layout-baseline-'));
    const dispose = () => rmSync(directory, { recursive: true, force: true });
    try {
        const archive = Bun.spawnSync(['git', 'archive', '--format=tar', revision], { cwd });
        if (archive.exitCode !== 0) throw new Error(`Cannot archive baseline ${revision}`);
        const extracted = Bun.spawnSync(['tar', '-xf', '-', '-C', directory], {
            stdin: archive.stdout,
        });
        if (extracted.exitCode !== 0) throw new Error(`Cannot extract baseline ${revision}`);
    } catch (error) {
        dispose();
        throw error;
    }
    return {
        revision,
        directory,
        load: (path) => import(pathToFileURL(join(directory, path)).href),
        dispose,
    };
}
