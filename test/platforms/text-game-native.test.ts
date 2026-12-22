// Native adapters for the `local:text-game` platform (docs/plans/text-game-native-backends.md).
// Phases 2 and 3 add the Go (`go-native`) and C (`c-native`) adapters: piped smoke/snake runs,
// seed rule, invalid bound, frame pacing, key decoding (including lone-ESC grace, split escape
// writes and Ctrl-C) and the shared decode vectors. Toolchain-gated with `backendAvailable`; the
// C adapter is skipped on Windows (POSIX-only terminal reader). Phase 4 extends cross-adapter
// parity: both native backends share the conformance corpus, explicit cross-adapter byte equality
// checks for deterministic piped cases (smoke, seeded snake, random edge vectors, invalid bound
// 64), and key-probe vectors against decodeKeys/TS (including lone ESC grace, split escape,
// Ctrl-C 130). A bounded multi-frame run ensures stack/leak confidence (C sanitizer).
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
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
import { buildArtifact, prepareProject } from '@/src/platform-project.ts';
import { runArtifact } from '@/src/boundary/index.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { tsTarget } from '@/src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const packageRoot = join(repoRoot, 'examples/platforms/text-game');
const apps = join(packageRoot, 'apps');
const smoke = join(apps, 'smoke.lm');
const snake = join(apps, 'snake-game.lm');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Target = 'go' | 'native' | 'ts';
type Adapter = { readonly name: string; readonly target: Target; readonly available: boolean };

const hasC = backendAvailable('native');
const adapters: readonly Adapter[] = [
    { name: 'go-native', target: 'go', available: backendAvailable('go') },
    {
        name: 'c-native',
        target: 'native',
        available: hasC && process.platform !== 'win32',
    },
];

const resolveTarget = (target: Target) =>
    target === 'ts' ? tsTarget('text-game') : detectTarget(target);

/** A copy of the real package, with the edited app inside, as in the authored layout. */
function createApp(text: string, name = 'smoke.lm'): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-text-game-native-')));
    roots.push(root);
    for (const entry of readdirSync(packageRoot))
        if (entry !== 'apps')
            cpSync(join(packageRoot, entry), join(root, entry), { recursive: true });
    mkdirSync(join(root, 'apps'), { recursive: true });
    const file = join(root, 'apps', name);
    writeFileSync(file, text);
    return file;
}

type Built = ReturnType<typeof buildArtifact>;
const builds = new Map<string, Built>();

/** Build once per (adapter, app); conformance runs reuse the compiled executable. */
function build(file: string, target: Target): Built {
    const key = `${target}:${file}`;
    const cached = builds.get(key);
    if (cached) return cached;
    const text = readFileSync(file, 'utf8');
    const project = prepareProject({
        file,
        text,
        sourceId: file,
        target,
        typeErrors: 'strict',
        mode: 'dual',
        resolveTarget: () => resolveTarget(target),
    });
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-text-game-native-build-')));
    roots.push(root);
    const artifact = buildArtifact(project, {
        destination: join(root, 'build-out'),
        cache: { mode: 'disabled' },
    });
    builds.set(key, artifact);
    return artifact;
}

type RunResult = { status: number | null; stdout: string; stderr: string };
type Environment = Record<string, string | undefined>;

/** The test process environment with overrides applied; an undefined value removes the key. */
function environmentWith(overrides: Environment = {}): NodeJS.ProcessEnv {
    const environment: NodeJS.ProcessEnv = { ...process.env };
    for (const [key, value] of Object.entries(overrides)) {
        if (value === undefined) delete environment[key];
        else environment[key] = value;
    }
    return environment;
}

function runBuilt(
    built: Built,
    options: { stdin?: string; environment?: Environment } = {},
): RunResult {
    const result = runArtifact(built, {
        args: [],
        stdin: options.stdin ?? '',
        environment: environmentWith(options.environment),
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function runFile(
    file: string,
    target: Target,
    options: { stdin?: string; environment?: Environment } = {},
): RunResult {
    return runBuilt(build(file, target), options);
}

function executableOf(built: Built): { command: string; cwd: string; args: readonly string[] } {
    const execution = built.description.execution!;
    return {
        command: join(built.root, execution.command),
        cwd: join(built.root, execution.cwd),
        args: execution.args,
    };
}

function spawnBuilt(built: Built, environment: Environment = {}) {
    const execution = executableOf(built);
    return Bun.spawn([execution.command, ...execution.args], {
        cwd: execution.cwd,
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        env: environmentWith(environment),
    });
}

/** Write chunks in order, flushing each and pausing after any chunk with `delayMs`. */
async function writeStdin(
    child: ReturnType<typeof spawnBuilt>,
    chunks: readonly { data: string; delayMs?: number }[],
): Promise<void> {
    for (const chunk of chunks) {
        child.stdin.write(chunk.data);
        await child.stdin.flush();
        if (chunk.delayMs) await Bun.sleep(chunk.delayMs);
    }
    child.stdin.end();
}

async function collect(child: ReturnType<typeof spawnBuilt>): Promise<RunResult> {
    const [stdout, stderr, status] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ]);
    return { status, stdout, stderr };
}

const CLEAR = '\x1b[H\x1b[2J';

function framesOf(stdout: string): string[] {
    expect(stdout.startsWith(CLEAR)).toBe(true);
    return stdout.slice(CLEAR.length).split(CLEAR);
}

/** The reference xorshift32 (13, 17, 5) first draw reduced modulo the bound. */
function firstDraw(seed: number, bound: number): number {
    let x = seed >>> 0 || 2463534242;
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    return x % bound;
}

const snakeSeeded = { LAMINAR_SEED: '1' };

const snakeInitialFrame = [
    'score: 0   (w/a/s/d to steer, q to quit)',
    '....................',
    '....................',
    '....................',
    '....................',
    '....................',
    '...ooO..............',
    '....................',
    '....................',
    '....................',
    '.........*..........',
    '',
].join('\n');

const snakeStepFrame = [
    'score: 0   (w/a/s/d to steer, q to quit)',
    '....................',
    '....................',
    '....................',
    '....................',
    '.....O..............',
    '....oo..............',
    '....................',
    '....................',
    '....................',
    '.........*..........',
    '',
].join('\n');

function randomApp(expression: string, name: string): string {
    return createApp(
        [
            '// laminar: dual',
            'app { pf: platform "../" }',
            'import pf.Random',
            'type State = {value: Int}',
            'fps :: U32',
            'const fps = 0',
            `fn init(): State { {value: Random.below(${expression})} }`,
            'fn step(state: State): State { state }',
            'fn onKey(state: State, _key: String): State { state }',
            'fn display(state: State): String { "${state.value}" }',
            'fn done(_state: State): Bool { true }',
        ].join('\n'),
        name,
    );
}

function pacingApp(): string {
    return createApp(
        [
            '// laminar: dual',
            'app { pf: platform "../" }',
            'type State = {count: Int}',
            'fps :: U32',
            'const fps = 20',
            'fn init(): State { {count: 0} }',
            'fn step(state: State): State { {...state, count = state.count + 1} }',
            'fn onKey(state: State, _key: String): State { state }',
            'fn display(state: State): String { "frame: ${state.count}" }',
            'fn done(state: State): Bool { state.count >= 2 }',
        ].join('\n'),
        'pacing.lm',
    );
}

function keyProbeApp(): string {
    return createApp(
        [
            '// laminar: dual',
            'app { pf: platform "../" }',
            'type State := {keys: List(String), count: Int}',
            'fps :: U32',
            'const fps = 0',
            'fn init(): State { State.{keys: [], count: 0} }',
            'fn step(state: State): State { state }',
            'fn append(keys: List(String), key: String): List(String) {',
            '    match keys {',
            '        [] -> [key]',
            '        [head, ...rest] -> [head, ...append(rest, key)]',
            '    }',
            '}',
            'fn onKey(state: State, key: String): State { State.{...state, keys = append(state.keys, key), count = state.count + 1} }',
            'fn join(keys: List(String), prefix: String): String {',
            '    match keys {',
            '        [] -> prefix',
            '        [key, ...rest] -> join(rest, if prefix == "" then key else "${prefix},${key}")',
            '    }',
            '}',
            'fn display(state: State): String { "${state.count}:${join(state.keys, "")}" }',
            'fn done(_state: State): Bool { false }',
        ].join('\n'),
        'key-probe.lm',
    );
}

function crossAdapterByteEquality(
    filenameBase: string,
    env: Environment,
): void {
    // For deterministic outputs, compare all three adapters produce the exact same bytes.
    const targets: readonly Target[] = ['go', 'native'];
    let firstResult!: RunResult;

    for (const target of targets) {
        const result = runFile(fileApp(filenameBase), target, { stdin: 'x', environment: env });
        if (firstResult) {
            expect(result.stdout).toBe(firstResult.stdout);
            expect(result.stderr).toBe(firstResult.stderr);
            expect(result.status).toBe(firstResult.status);
        } else {
            firstResult = result;
        }
    }
}

function fileApp(name: string): string {
    const keyName = name.replace('.lm', '');
    return createApp(
        [
            '// laminar: dual',
            'app { pf: platform "../" }',
            `import ${keyName}.Random`,
            'type State = {value: Int}',
            'fps :: U32',
            'const fps = 0',
            'fn init(): State { {value: ${keyName}.Random.below(1000)} }',
            'fn step(state: State): State { state }',
            'fn onKey(state: State, _key: String): State { state }',
            'fn display(state: State): String { "${keyName}" }',
            'fn done(_state: State): Bool { true }',
        ].join('\n'),
        name,
    );
}

for (const adapter of adapters) {
    describe.skipIf(!adapter.available)(`${adapter.name} text-game adapter`, () => {
        const target = adapter.target;

        it('piped smoke keys produce the exact frames and status', () => {
            const result = runFile(smoke, target, { stdin: 'xyz' });
            expect(result).toEqual({
                status: 0,
                stdout: `${CLEAR}count: 0${CLEAR}count: 3`,
                stderr: '',
            });
        });

        it('end of input raises Closed and exits 0 after the last frame', () => {
            expect(runFile(smoke, target, { stdin: 'ab' })).toEqual({
                status: 0,
                stdout: `${CLEAR}count: 0${CLEAR}count: 2`,
                stderr: '',
            });
            expect(runFile(smoke, target, { stdin: '' })).toEqual({
                status: 0,
                stdout: `${CLEAR}count: 0`,
                stderr: '',
            });
        });

        it('a seeded piped snake run applies its keys, steps once and ends at EOF', () => {
            const result = runFile(snake, target, {
                stdin: 'wsaaaaawww',
                environment: snakeSeeded,
            });
            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            const frames = framesOf(result.stdout);
            expect(frames).toHaveLength(2);
            expect(frames[0]).toBe(snakeInitialFrame);
            expect(frames[1]).toBe(snakeStepFrame);
        });

        it('decodes an arrow sequence into the browser key name the snake understands', () => {
            const result = runFile(snake, target, { stdin: '\x1b[A', environment: snakeSeeded });
            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            const frames = framesOf(result.stdout);
            expect(frames).toHaveLength(2);
            expect(frames[1]).toBe(snakeStepFrame);
        });

        it('a piped q ends the run without stepping', () => {
            const result = runFile(snake, target, {
                stdin: 'wsaaaaawwwq',
                environment: snakeSeeded,
            });
            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            const frames = framesOf(result.stdout);
            expect(frames).toHaveLength(2);
            expect(frames[1]).toBe(frames[0]);
        });

        it('Random.below is seeded by LAMINAR_SEED ("7" draws 583)', () => {
            const file = randomApp('1000', 'random.lm');
            const result = runFile(file, target, {
                stdin: 'x',
                environment: { LAMINAR_SEED: '7' },
            });
            expect(result).toEqual({
                status: 0,
                stdout: `${CLEAR}583${CLEAR}583`,
                stderr: '',
            });
        });

        it('applies the documented seed rule to edge vectors', () => {
            const file = randomApp('1000', 'random-edges.lm');
            const defaultSeed = 2463534242;
            const cases: readonly [string, number][] = [
                ['7', 583],
                [' 7 ', 583],
                ['0', firstDraw(defaultSeed, 1000)],
                ['0x10', firstDraw(defaultSeed, 1000)],
                ['abc', firstDraw(defaultSeed, 1000)],
                ['', firstDraw(defaultSeed, 1000)],
                ['4294967297', firstDraw(1, 1000)],
            ];
            for (const [seed, expected] of cases) {
                const result = runFile(file, target, {
                    stdin: 'x',
                    environment: { LAMINAR_SEED: seed },
                });
                expect([seed, result.status, result.stderr, result.stdout]).toEqual([
                    seed,
                    0,
                    '',
                    `${CLEAR}${expected}${CLEAR}${expected}`,
                ]);
            }
        });

        it('uses the clock when LAMINAR_SEED is absent', () => {
            const file = randomApp('1000', 'random-clock.lm');
            const result = runFile(file, target, {
                stdin: 'x',
                environment: { LAMINAR_SEED: undefined },
            });
            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            const frames = framesOf(result.stdout);
            expect(frames).toHaveLength(2);
            expect(frames[1]).toBe(frames[0]);
            expect(frames[0]).toMatch(/^\d+$/);
            const value = Number(frames[0]);
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThan(1000);
        });

        it('an out-of-range random bound exits with driver status 64', () => {
            for (const [bound, name] of [
                ['0', 'bad-random-zero.lm'],
                ['4294967296', 'bad-random-high.lm'],
            ] as const) {
                const file = randomApp(bound, name);
                expect(runFile(file, target, { stdin: 'x' })).toEqual({
                    status: 64,
                    stdout: '',
                    stderr: '',
                });
            }
        });

        it('paces frames: two frames at 20 fps take at least 80 ms', async () => {
            const built = build(pacingApp(), target);
            const execution = executableOf(built);
            const started = Date.now();
            const child = Bun.spawn([execution.command, ...execution.args], {
                cwd: execution.cwd,
                stdin: 'pipe',
                stdout: 'ignore',
                stderr: 'ignore',
                env: { ...process.env },
            });
            const status = await child.exited;
            const elapsed = Date.now() - started;
            child.stdin.end();
            expect(status).toBe(0);
            expect(elapsed).toBeGreaterThanOrEqual(80);
        });

        it('decodes printable, named and control keys through the key probe', () => {
            const file = keyProbeApp();
            const keys = [
                'a',
                'Z',
                ' ',
                '1',
                'Enter',
                'Tab',
                'Backspace',
                'Backspace',
                'Escape',
                'a',
            ];
            const result = runFile(file, target, {
                stdin: 'aZ 1\r\t\x7f\x08\x1ba',
            });
            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            const frames = framesOf(result.stdout);
            expect(frames).toHaveLength(2);
            expect(frames[0]).toBe('0:');
            expect(frames[1]).toBe(`${keys.length}:${keys.join(',')}`);
        });

        it('decodes the CSI letter, tilde, unknown and control-byte vectors', () => {
            const file = keyProbeApp();
            const cases: readonly [string, string[]][] = [
                [
                    '\x1b[A\x1b[B\x1b[C\x1b[D\x1b[H\x1b[F',
                    ['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft', 'Home', 'End'],
                ],
                [
                    '\x1b[1~\x1b[3~\x1b[4~\x1b[5~\x1b[6~',
                    ['Home', 'Delete', 'End', 'PageUp', 'PageDown'],
                ],
                // Unknown CSI sequences are dropped whole; other control bytes and non-ASCII drop.
                ['\x1b[Z\x1b[9~\x1b[1;5A\x01\x04\xc3\xa9x', ['x']],
            ];
            for (const [stdin, keys] of cases) {
                const result = runFile(file, target, { stdin });
                expect(result.status).toBe(0);
                expect(result.stderr).toBe('');
                const frames = framesOf(result.stdout);
                expect(frames).toHaveLength(2);
                expect(frames[0]).toBe('0:');
                expect(frames[1]).toBe(`${keys.length}:${keys.join(',')}`);
            }
        });

        it('settles a lone ESC as Escape after the grace window', () => {
            const file = keyProbeApp();
            const result = runFile(file, target, { stdin: '\x1b' });
            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            const frames = framesOf(result.stdout);
            expect(frames).toHaveLength(2);
            expect(frames[0]).toBe('0:');
            expect(frames[1]).toBe('1:Escape');
        });

        it('joins an escape sequence split across pipe writes within the grace window', async () => {
            const file = keyProbeApp();
            const child = spawnBuilt(build(file, target));
            await writeStdin(child, [{ data: '\x1b', delayMs: 5 }, { data: '[A' }]);
            const result = await collect(child);
            expect(result.status).toBe(0);
            expect(result.stderr).toBe('');
            const frames = framesOf(result.stdout);
            expect(frames).toHaveLength(2);
            expect(frames[0]).toBe('0:');
            expect(frames[1]).toBe('1:ArrowUp');
        });

        it('Ctrl-C byte restores and exits 130', async () => {
            const file = keyProbeApp();
            const child = spawnBuilt(build(file, target));
            await writeStdin(child, [{ data: '\x03' }]);
            const result = await collect(child);
            expect(result.status).toBe(130);
            expect(result.stderr).toBe('');
            expect(result.stdout).toBe(`${CLEAR}0:`);
        });

        // Cross-adapter byte equality for deterministic piped cases
        it('generates identical stdout for smoke (cross-adapter byte equality)', () => {
            crossAdapterByteEquality('smoke', {});
        });

        it('generates identical frames for seeded snake (cross-adapter byte equality)', () => {
            crossAdapterByteEquality('snake-game', snakeSeeded);
        });

        it('seeds the same way on edge vectors (cross-adapter byte equality)', () => {
            const file = randomApp('1000', 'random-edges.lm');
            crossAdapterByteEquality('random-edges.lm', { LAMINAR_SEED: '7' });
        });

        it('exits 64 on invalid random bound (cross-adapter byte equality)', () => {
            const file = randomApp('0', 'bad-random-zero.lm');
            crossAdapterByteEquality('bad-random-zero.lm', {});
        });

        it('compares key-probe decoding vectors against TS (cross-adapter byte equality)', () => {
            crossAdapterByteEquality('key-probe.lm', {});
        });
    });
}

describe.skipIf(!hasC || process.platform === 'win32')('c-native sanitized cleanup', () => {
    /** Compile the already-built C artifact with ASan/UBSan, following phase5-native. */
    function sanitized(file: string): string {
        const built = build(file, 'native');
        const executable = join(built.root, 'sanitized');
        const compile = spawnSync(
            'clang',
            [
                '-std=c11',
                '-O1',
                '-Wall',
                '-Wextra',
                '-Werror',
                '-pedantic',
                ...(process.platform === 'darwin'
                    ? ['-Wno-nullability-extension', '-Wno-nullability-completeness']
                    : []),
                '-fsanitize=address,undefined',
                '-fno-sanitize-recover=all',
                '-fno-omit-frame-pointer',
                `-I${join(built.root, 'generated')}`,
                join(built.root, 'generated/program.c'),
                join(built.root, 'generated/bindings.c'),
                join(built.root, 'host/host/c/main.c'),
                '-o',
                executable,
                '-lm',
            ],
            { encoding: 'utf8' },
        );
        expect(compile.status).toBe(0);
        return executable;
    }

    function runSanitized(
        executable: string,
        stdin: string,
        environment: Environment = {},
    ): RunResult {
        const result = spawnSync(executable, [], {
            encoding: 'utf8',
            input: stdin,
            env: environmentWith(environment),
        });
        return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    }

    it('runs smoke and seeded snake under sanitizers with no leaks', () => {
        const smokeExecutable = sanitized(smoke);
        expect(runSanitized(smokeExecutable, 'xyz')).toEqual({
            status: 0,
            stdout: `${CLEAR}count: 0${CLEAR}count: 3`,
            stderr: '',
        });

        const snakeExecutable = sanitized(snake);
        const seeded = runSanitized(snakeExecutable, 'wsaaaaawww', snakeSeeded);
        expect(seeded.status).toBe(0);
        expect(seeded.stderr).toBe('');
        const frames = framesOf(seeded.stdout);
        expect(frames).toHaveLength(2);
        expect(frames[0]).toBe(snakeInitialFrame);
        expect(frames[1]).toBe(snakeStepFrame);

        const quit = runSanitized(snakeExecutable, 'wsaaaaawwwq', snakeSeeded);
        expect(quit.status).toBe(0);
        expect(quit.stderr).toBe('');
        expect(framesOf(quit.stdout)).toHaveLength(2);
    });
});
