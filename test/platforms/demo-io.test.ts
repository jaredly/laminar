// Stage 1 of docs/plans/no-builtin-effects.md: the `demo-io` platform (line and key input, files,
// seeded random numbers) behaves identically on every adapter it declares: C, Go and ts-node.
// Execution is skipped per missing toolchain, as in phase6-extensibility.test.ts.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildArtifact, prepareProject } from '../../src/platform-project.ts';
import { runArtifact } from '../../src/boundary/index.ts';
import { detectTarget } from '../../src/backend/host.ts';
import { tsTarget } from '../../src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const apps = join(repoRoot, 'examples/platforms/demo-io/apps');
const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Target = 'native' | 'go' | 'ts';
const targets: readonly Target[] = ['native', 'go', 'ts'];
const available: Record<Target, boolean> = {
    native: backendAvailable('native'),
    go: backendAvailable('go'),
    ts: true,
};

function run(app: string, target: Target, stdin = '', environment: Record<string, string> = {}) {
    const file = join(apps, app);
    const text = readFileSync(file, 'utf8');
    const project = prepareProject({
        file,
        text,
        sourceId: file,
        target,
        typeErrors: 'strict',
        mode: 'dual',
        resolveTarget: target === 'ts' ? () => tsTarget('demo-io') : () => detectTarget(target),
    });
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-demo-io-')));
    roots.push(root);
    const artifact = buildArtifact(project, {
        destination: join(root, 'build-out'),
        cache: { mode: 'disabled' },
    });
    const result = runArtifact(artifact, {
        args: [],
        stdin,
        environment: { ...process.env, ...environment },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { status: result.status, stdout: result.stdout ?? '' };
}

/** The reference xorshift32 (13, 17, 5) the runtime documents, reduced modulo the bound. */
function xorshift32(seed: number, count: number, bound: number): number[] {
    let x = seed >>> 0 || 2463534242;
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
        x = (x ^ (x << 13)) >>> 0;
        x = (x ^ (x >>> 17)) >>> 0;
        x = (x ^ (x << 5)) >>> 0;
        out.push(x % bound);
    }
    return out;
}

describe('demo-io conformance', () => {
    for (const target of targets) {
        const it_ = available[target] ? it : it.skip;

        it_(`${target}: scripted stdin, a file round trip and a seeded sequence`, () => {
            const result = run('conformance.lm', target, 'ann\nbob\nxyz', { LAMINAR_SEED: '7' });
            expect(result.status).toBe(0);
            expect(result.stdout).toBe(
                [
                    // The prompts carry no newline, so they run into the next output.
                    'first? second? [ann][bob][x]',
                    'no newline',
                    'read 3 bytes',
                    'copied 3 bytes',
                    `random ${xorshift32(7, 3, 1000).join(' ')}`,
                    '',
                ].join('\n'),
            );
        });

        it_(`${target}: end of input gives empty lines and an empty key`, () => {
            const result = run('conformance.lm', target, '', { LAMINAR_SEED: '7' });
            expect(result.status).toBe(0);
            expect(result.stdout.split('\n')[0]).toBe('first? second? [][][]');
        });

        it_(`${target}: carriage returns end a line without staying in it`, () => {
            const result = run('conformance.lm', target, 'ann\r\nbob\r\n!', { LAMINAR_SEED: '7' });
            expect(result.stdout.split('\n')[0]).toBe('first? second? [ann][bob][!]');
        });

        it_(`${target}: checked errors reach the driver's exit codes`, () => {
            expect(run('bad-byte.lm', target).status).toBe(65);
            expect(run('bad-bound.lm', target).status).toBe(64);
            expect(run('missing-file.lm', target).status).toBe(74);
        });
    }
});
