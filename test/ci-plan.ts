/**
 * Which jobs of .github/workflows/backend.yml a pull request needs. A path that no rule names runs
 * every job. A push to main runs every job too, which catches a rule that is wrong.
 */
import { spawnSync } from 'node:child_process';

export const jobs = [
    'regression',
    'typescript',
    'wasm',
    'native',
    'go',
    'algorithms',
    'platforms',
    'playground',
] as const;
export type Job = (typeof jobs)[number];

// The first match wins.
const rules: readonly [RegExp, readonly Job[]][] = [
    [/\.md$|^(docs|misc|spikes)\//, []],
    [/^src\/backends\/c\//, ['regression', 'native', 'algorithms', 'platforms', 'playground']],
    [/^src\/backends\/go\//, ['regression', 'go', 'algorithms', 'platforms', 'playground']],
    [/^src\/backends\/ts\//, ['regression', 'typescript', 'algorithms', 'platforms', 'playground']],
    [/^src\/backends\/wasm\//, ['regression', 'wasm', 'algorithms', 'playground']],
    [/^src\/backends\/(js|lean)\//, ['regression', 'playground']],
    [/^web\//, ['regression', 'playground']],
    [/^bench\//, ['regression', 'algorithms']],
    // Test files only. Helpers beside them are imported across directories, so they run everything.
    [/^test\/ts\/[^/]+\.test\.ts$/, ['regression', 'typescript']],
    [/^test\/wasm\/[^/]+\.test\.ts$/, ['regression', 'wasm']],
    [/^test\/go\/[^/]+\.test\.ts$/, ['regression', 'go']],
    [/^test\/c\/[^/]+\.test\.ts$/, ['regression', 'native']],
];

export function jobsFor(paths: readonly string[]): Job[] {
    const needed = new Set<Job>();
    for (const path of paths)
        for (const job of rules.find(([pattern]) => pattern.test(path))?.[1] ?? jobs)
            needed.add(job);
    return jobs.filter((job) => needed.has(job));
}

/** The paths a pull request changes: CI checks out its merge commit, whose first parent is the base. */
function pullRequestPaths() {
    const diff = spawnSync('git', ['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD'], {
        encoding: 'utf8',
    });
    if (diff.status !== 0) throw Error(diff.stderr);
    return diff.stdout.split('\0').filter(Boolean);
}

if (import.meta.main) {
    const needed =
        process.env.GITHUB_EVENT_NAME === 'pull_request' ? jobsFor(pullRequestPaths()) : [...jobs];
    console.log(`jobs=${JSON.stringify(needed)}`);
    console.log(
        `execution=${JSON.stringify(needed.filter((job) => job === 'native' || job === 'go'))}`,
    );
}
