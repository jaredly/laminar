// Stage 1 of docs/plans/no-builtin-effects.md: the `demo-io` platform (line and key input, files,
// seeded random numbers) behaves identically on every adapter it declares: C, Go, ts-node and direct Wasm.
// Execution is skipped per missing toolchain, as in phase6-extensibility.test.ts.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildArtifact, prepareProject } from '../../src/platform-project.ts';
import { runArtifact } from '../../src/boundary/index.ts';
import { detectTarget } from '../../src/backend/host.ts';
import { tsTarget, wasmTarget } from '../../src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const apps = join(repoRoot, 'examples/platforms/demo-io/apps');
const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Target = 'native' | 'go' | 'ts' | 'wasm';
const targets: readonly Target[] = ['native', 'go', 'ts', 'wasm'];
const available: Record<Target, boolean> = {
    native: backendAvailable('native'),
    go: backendAvailable('go'),
    ts: true,
    wasm: true,
};

function run(app: string, target: Target, stdin = '', environment: Record<string, string> = {}) {
    return runFile(join(apps, app), target, { stdin, environment });
}

function runFile(
    file: string,
    target: Target,
    options: {
        stdin?: string;
        environment?: Record<string, string>;
        typeErrors?: 'strict' | 'defer';
    } = {},
) {
    const text = readFileSync(file, 'utf8');
    const project = prepareProject({
        file,
        text,
        sourceId: file,
        target,
        typeErrors: options.typeErrors ?? 'strict',
        mode: 'dual',
        resolveTarget:
            target === 'ts'
                ? () => tsTarget('demo-io')
                : target === 'wasm'
                  ? () => wasmTarget()
                  : () => detectTarget(target),
    });
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-demo-io-')));
    roots.push(root);
    const artifact = buildArtifact(project, {
        destination: join(root, 'build-out'),
        cache: { mode: 'disabled' },
    });
    const result = runArtifact(artifact, {
        args: [],
        stdin: options.stdin ?? '',
        environment: { ...process.env, ...options.environment },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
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

describe('demo-io implicit main', () => {
    function script(body: string) {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-demo-io-script-')));
        roots.push(root);
        cpSync(join(apps, '..'), join(root, 'pf'), { recursive: true });
        const file = join(root, 'script.lm');
        writeFileSync(
            file,
            `app { pf: platform "./pf" }\nimport pf.Console\nimport pf.File\n\n${body}\n`,
        );
        return file;
    }

    for (const target of targets) {
        const it_ = available[target] ? it : it.skip;

        it_(`${target}: runs top-level expressions in order without printing their values`, () => {
            const result = runFile(
                script(`Console.print("first")
1 + 2
Console.print(message())
fn message() { "last" }`),
                target,
            );
            expect(result).toEqual({ status: 0, stdout: 'first\nlast\n', stderr: '' });
        });

        it_(`${target}: a checked IoError still exits 74`, () => {
            const result = runFile(
                script(`Console.print("before")
File.readBytes("no-such-directory/no-such-file")
Console.print("unreachable")`),
                target,
            );
            expect(result.status).toBe(74);
            expect(result.stdout).toBe('before\n');
        });

        it_(`${target}: an extra error in defer mode still aborts and names the case`, () => {
            const result = runFile(script('Console.print("before")\nthrow Boom'), target, {
                typeErrors: 'defer',
            });
            expect(result.stdout).toStartWith('before\n');
            // TS and direct Wasm report a host fatal exit; C and Go abort directly at the uncaught throw.
            expect(result.status).toBe(target === 'ts' || target === 'wasm' ? 70 : 1);
            const hostFatal = target === 'ts' || target === 'wasm';
            const fatal = hostFatal ? result.stderr : result.stdout;
            // The direct Wasm guest traps (Laminar trap 4) without naming the thrown case.
            if (target !== 'wasm') expect(fatal).toContain('Boom');
            else expect(fatal).toContain('Laminar trap');
            if (!hostFatal) expect(fatal).toContain('laminar uncaught error:');
        });
    }
});
