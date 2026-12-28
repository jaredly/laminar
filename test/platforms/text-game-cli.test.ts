// Piped stdin in `laminar run` for platform applications (plan phase 7): when stdin is not a
// TTY the program gets the CLI's own, and its output is captured, so a scripted text game
// receives its keys instead of seeing immediate EOF. These tests drive the real CLI on every
// supported text-game run target (ts always; go and C where their toolchains are installed).
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareProject, runProject } from '@/src/platform-project.ts';
import { tsTarget } from '@/src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const cliPath = join(repoRoot, 'cli/laminar.ts');
const packageRoot = join(repoRoot, 'examples/platforms/text-game');
const apps = join(packageRoot, 'apps');
const smoke = join(apps, 'smoke.lm');
const sobokan = join(apps, 'sobokan.lm');

const CLEAR = '\x1b[H\x1b[2J';
const SOBOKAN_SOLUTION = 'aawwwwdsswwddss';

type Target = 'ts' | 'go' | 'native';
const targets: readonly { target: Target; available: boolean }[] = [
    { target: 'ts', available: true },
    { target: 'go', available: backendAvailable('go') },
    {
        target: 'native',
        available: backendAvailable('native') && process.platform !== 'win32',
    },
];

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function runCli(file: string, target: Target, input: string) {
    const result = spawnSync(process.execPath, [cliPath, 'run', file, '--target', target], {
        encoding: 'utf8',
        input,
        env: { ...process.env },
    });
    if (result.error) throw result.error;
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

it('does not wait for the end of a stdin that the program never reads', async () => {
    const file = join(repoRoot, 'examples/platforms/async-demo/deadlock.lm');
    const child = spawn(process.execPath, [cliPath, 'run', file, '--target', 'ts'], {
        stdio: ['pipe', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    // Its stdin is left open, so only a run that does not read it ends.
    const late = setTimeout(() => child.kill(), 60_000);
    const status = await new Promise((resolve) => child.on('close', resolve));
    clearTimeout(late);
    expect({ status, stderr }).toEqual({
        status: 70,
        stderr: 'Every task is blocked, so none can ever continue\n',
    });
});

for (const { target, available } of targets) {
    describe.skipIf(!available)(`laminar run --target ${target} with piped stdin`, () => {
        it('smoke.lm receives piped keys and exits 0', () => {
            const result = runCli(smoke, target, 'xyz');
            expect(result).toEqual({
                status: 0,
                stdout: `${CLEAR}count: 0${CLEAR}count: 3`,
                stderr: '',
            });
        });

        it('smoke.lm with empty stdin renders the initial frame and exits 0', () => {
            expect(runCli(smoke, target, '')).toEqual({
                status: 0,
                stdout: `${CLEAR}count: 0`,
                stderr: '',
            });
        });

        it('sobokan.lm wins on the 15-move piped solution and exits 0', () => {
            const result = runCli(sobokan, target, SOBOKAN_SOLUTION);
            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            expect(result.stdout.startsWith(`${CLEAR}sobokan: 0 moves`)).toBe(true);
            const frames = result.stdout.slice(CLEAR.length).split(CLEAR);
            expect(frames).toHaveLength(2);
            expect(frames[1]).toContain('solved in 15 moves!');
            expect(frames[1]).toContain('# * * #');
        });

        it('sobokan.lm quits on piped q and exits 0', () => {
            const result = runCli(sobokan, target, 'q');
            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            const frames = result.stdout.slice(CLEAR.length).split(CLEAR);
            expect(frames).toHaveLength(2);
            expect(frames[1]).toContain('sobokan: 0 moves');
            expect(frames[1]).not.toContain('solved');
        });
    });
}

describe('runProject forwards captured run options', () => {
    it('passes stdin to the child', () => {
        const project = prepareProject({
            file: smoke,
            text: readFileSync(smoke, 'utf8'),
            sourceId: smoke,
            target: 'ts',
            typeErrors: 'strict',
            resolveTarget: () => tsTarget('text-game'),
        });
        const result = runProject(project, {
            stdin: 'xyz',
            cache: { mode: 'disabled' },
        });
        expect(result).toEqual({
            status: 0,
            stdout: `${CLEAR}count: 0${CLEAR}count: 3`,
            stderr: '',
        });
    });

    it('passes environment to the child', () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-text-game-cli-')));
        roots.push(root);
        for (const entry of readdirSync(packageRoot))
            if (entry !== 'apps')
                cpSync(join(packageRoot, entry), join(root, entry), { recursive: true });
        mkdirSync(join(root, 'apps'), { recursive: true });
        const file = join(root, 'apps', 'random.lm');
        writeFileSync(
            file,
            [
                'app { pf: platform "../" }',
                'import pf.Random',
                'alias State = {value: Int}',
                'fps :: U32',
                'const fps = 0',
                'fn init(): State { {value: Random.below(1000)} }',
                'fn step(state: State): State { state }',
                'fn onKey(state: State, _key: String): State { state }',
                'fn display(state: State): String { "${state.value}" }',
                'fn done(state: State): Bool { true }',
            ].join('\n'),
        );
        const project = prepareProject({
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target: 'ts',
            typeErrors: 'strict',
            resolveTarget: () => tsTarget('text-game'),
        });
        const result = runProject(project, {
            stdin: 'x',
            environment: { ...process.env, LAMINAR_SEED: '7' },
            cache: { mode: 'disabled' },
        });
        expect(result).toEqual({ status: 0, stdout: `${CLEAR}583${CLEAR}583`, stderr: '' });
    });
});
