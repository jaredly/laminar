// CI check for the playground build (docs/done/aggressive-caching.md, Phase 9): `bun run web:build`
// twice, from an empty `dist/web` each time, and every file of the two outputs must be byte for
// byte the same. Each build also runs the precompile's size budget (`scripts/precompile-examples.ts`
// exits non-zero over it), so a build over budget fails here too. `bun run web:check`.
//
// `dist/web` is cleared first because Vite does not empty an out directory outside its root: a
// stale chunk or worker from an earlier build would otherwise be part of the output.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/web/', import.meta.url));

/** Each file under `directory`, relative path to the SHA-256 of its bytes. */
function digests(directory: string): Map<string, string> {
    const found = new Map<string, string>();
    const walk = (current: string) => {
        for (const entry of readdirSync(current, { withFileTypes: true })) {
            const path = join(current, entry.name);
            if (entry.isDirectory()) walk(path);
            else
                found.set(
                    relative(directory, path),
                    createHash('sha256').update(readFileSync(path)).digest('hex'),
                );
        }
    };
    walk(directory);
    return found;
}

function build(label: string): Map<string, string> {
    rmSync(dist, { recursive: true, force: true });
    const started = performance.now();
    const run = spawnSync(process.execPath, ['run', 'web:build'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        stdio: 'inherit',
    });
    if (run.status !== 0) {
        console.error(`web:check: ${label} build failed (exit ${run.status ?? run.signal})`);
        process.exit(run.status ?? 1);
    }
    console.log(
        `web:check: ${label} build in ${((performance.now() - started) / 1000).toFixed(1)} s`,
    );
    return digests(dist);
}

const first = build('first');
const second = build('second');

const differing = new Set(
    [...first.keys(), ...second.keys()].filter((name) => first.get(name) !== second.get(name)),
);
if (differing.size) {
    for (const name of [...differing].sort()) {
        const status = !first.has(name)
            ? 'only in the second build'
            : !second.has(name)
              ? 'only in the first build'
              : 'different bytes';
        console.error(`web:check: ${name}: ${status}`);
    }
    console.error(
        `web:check: ${differing.size} files differ between two builds of the same sources`,
    );
    process.exit(1);
}
console.log(`web:check: ${first.size} files, identical across two builds`);
