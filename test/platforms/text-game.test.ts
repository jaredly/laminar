// Phase 1 of docs/done/text-game-platform.md: the `local:text-game` platform package checks an
// application against its contract, pins the `fps :: U32` annotation requirement, and the smoke
// app plays under the ts-node host with scripted stdin.
// Phase 2 adds a headless scripted run of the snake app on the same compiled ts target.
// Phase 3 adds the timed reader: the decoding table, piped runs that end through `Closed`, a
// frame-pacing bound, and the two copies of `timed-input.ts`. A real terminal is verified by hand
// (the reader's TTY path needs a pseudo-terminal, which the suite does not provide). (The plan
// names a reference hot session here, but the reference host factory is phase 4; hot-session and
// swap coverage belongs to phases 5-6.) Phase 6 consolidates the acceptance coverage: the package
// checks the snake app itself, the contract's three error reports, and the snake fixture's exact
// initial and final frames.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSeedText } from '../../src/hot/timed-input.ts';
import { buildArtifact, prepareProject } from '@/src/platform-project.ts';
import { runArtifact } from '@/src/boundary/index.ts';
import { tsTarget } from '@/src/backend/target.ts';
import { CompileError } from '@/src/frontend.ts';
import { decodeKeys } from '@/src/hot/timed-input.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const packageRoot = join(repoRoot, 'examples/platforms/text-game');
const apps = join(packageRoot, 'apps');
const roots: string[] = [];
/** A copy of the real package, with the edited app inside, as in the authored layout. */
const tempApp = (text: string, name = 'smoke.lm') => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-text-game-')));
    roots.push(root);
    for (const entry of readdirSync(packageRoot))
        if (entry !== 'apps' && entry !== 'laminar_generated')
            cpSync(join(packageRoot, entry), join(root, entry), { recursive: true });
    mkdirSync(join(root, 'apps'), { recursive: true });
    const file = join(root, 'apps', name);
    writeFileSync(file, text);
    return file;
};

function check(file: string, text = readFileSync(file, 'utf8')) {
    return prepareProject({
        file,
        text,
        sourceId: file,
        target: 'ts',
        typeErrors: 'strict',
        resolveTarget: () => tsTarget('text-game'),
    });
}

function build(file: string) {
    const project = check(file);
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-text-game-run-')));
    roots.push(root);
    return buildArtifact(project, {
        destination: join(root, 'build-out'),
        cache: { mode: 'disabled' },
    });
}

function run(file: string, stdin: string, environment: Record<string, string> = {}) {
    const artifact = build(file);
    const result = runArtifact(artifact, {
        args: [],
        stdin,
        environment: { ...process.env, ...environment },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

const smoke = join(apps, 'smoke.lm');

describe('the timed key decoder', () => {
    const decode = (bytes: number[]): string[] => decodeKeys(bytes).keys;

    it('maps printable ASCII and the named control keys', () => {
        expect(decode([...new TextEncoder().encode('aZ 1')])).toEqual(['a', 'Z', ' ', '1']);
        expect(decode([0x0d, 0x09, 0x7f, 0x08])).toEqual([
            'Enter',
            'Tab',
            'Backspace',
            'Backspace',
        ]);
    });

    it('maps the arrow, home, end, page and delete sequences', () => {
        expect(
            decode([0x1b, 0x5b, 0x41, 0x1b, 0x5b, 0x42, 0x1b, 0x5b, 0x43, 0x1b, 0x5b, 0x44]),
        ).toEqual(['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft']);
        expect(decode([0x1b, 0x5b, 0x48, 0x1b, 0x5b, 0x46])).toEqual(['Home', 'End']);
        expect(decode([0x1b, 0x5b, 0x31, 0x7e, 0x1b, 0x5b, 0x34, 0x7e])).toEqual(['Home', 'End']);
        expect(decode([0x1b, 0x5b, 0x35, 0x7e, 0x1b, 0x5b, 0x36, 0x7e])).toEqual([
            'PageUp',
            'PageDown',
        ]);
        expect(decode([0x1b, 0x5b, 0x33, 0x7e])).toEqual(['Delete']);
    });

    it('holds an incomplete sequence and reads a lone ESC as Escape', () => {
        expect(decodeKeys([0x1b])).toEqual({ keys: [], pending: [0x1b] });
        expect(decodeKeys([0x1b, 0x5b])).toEqual({ keys: [], pending: [0x1b, 0x5b] });
        expect(decodeKeys([0x1b, 0x5b, 0x31])).toEqual({ keys: [], pending: [0x1b, 0x5b, 0x31] });
        // ESC followed by anything but `[` is Escape, and the next byte stands alone.
        expect(decode([0x1b, 0x61])).toEqual(['Escape', 'a']);
        // A complete sequence after an incomplete prefix decodes on the next read.
        expect(decode([0x1b, 0x5b, 0x41, 0x78])).toEqual(['ArrowUp', 'x']);
    });

    it('drops unknown sequences and control bytes', () => {
        expect(decode([0x1b, 0x5b, 0x5a])).toEqual([]); // Shift-Tab
        expect(decode([0x1b, 0x5b, 0x39, 0x7e])).toEqual([]); // CSI 9 ~
        expect(decode([0x1b, 0x5b, 0x31, 0x3b, 0x35, 0x41])).toEqual([]); // Ctrl-Up
        expect(decode([0x01, 0x04, 0xc3, 0xa9])).toEqual([]);
    });
});

const snake = join(apps, 'snake-game.lm');

describe('text-game platform', () => {
    it('the contract checks the annotated smoke and snake apps', () => {
        expect(() => check(smoke)).not.toThrow();
        expect(() => check(snake)).not.toThrow();
    });

    // The phase 1 test's approach: the app fails to check, and the diagnostic names the
    // contract member the platform could not use, at the site that needed it.
    const checkRejects = (file: string) => {
        expect(() => check(file)).toThrow(CompileError);
        try {
            check(file);
            throw Error('expected the check to fail');
        } catch (error) {
            if (!(error instanceof CompileError)) throw error;
            return error.render(file);
        }
    };

    it('an app missing done is rejected, naming done at its call site', () => {
        const text = readFileSync(snake, 'utf8').replace(
            'fn done(state: State): Bool { state.over }',
            '',
        );
        const rendered = checkRejects(tempApp(text));
        expect(rendered).toContain('done');
        expect(rendered).toContain('done(state)');
    });

    it('an app with a wrongly typed step is rejected, naming step at its call site', () => {
        const text = readFileSync(snake, 'utf8').replace(
            'fn step(state: State): State {',
            'fn step(state: State, speed: Int): State {',
        );
        const rendered = checkRejects(tempApp(text));
        expect(rendered).toContain('`step` takes 2 arguments');
        expect(rendered).toContain('step(state)');
    });

    it('an unannotated fps infers Int and is rejected where the driver needs U32', () => {
        const text = readFileSync(smoke, 'utf8').replace('fps :: U32\n', '');
        const rendered = checkRejects(tempApp(text));
        expect(rendered).toContain('must be `U32`, but it is `Int`');
    });

    // The smoke app is event-driven (`fps = 0`). Piped input is one read: every byte available is
    // delivered in arrival order as one key batch, so the counter jumps straight to its last frame.
    it('the smoke app counts three piped keys, shows the done frame and exits 0', () => {
        const result = run(smoke, 'xyz');
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        // Each frame clears the screen and replaces it; the last frame is the done state.
        expect(result.stdout).toBe('\x1b[H\x1b[2Jcount: 0\x1b[H\x1b[2Jcount: 3');
    });

    it('end of input raises Closed and the driver exits 0 after the last frame', () => {
        const result = run(smoke, 'ab');
        expect(result.status).toBe(0);
        expect(result.stdout).toBe('\x1b[H\x1b[2Jcount: 0\x1b[H\x1b[2Jcount: 2');
    });

    // Phase 2: the snake app, driven headlessly through the compiled ts target. Piped keys arrive
    // as one batch, so this exercises arrival order, the reversal rule and a single step per frame
    // rather than the per-key frames of the phase 1 host. A terminal (phase 3) paces one batch per
    // `fps` window; that path is verified by hand.
    // `LAMINAR_SEED=1` makes the xorshift32 draws deterministic: the snake's `randomFreeCell`
    // samples x from 270369 % 20 = 9 and y from 67634689 % 10 = 9, both free, so food is at (9, 9).
    const seeded = { LAMINAR_SEED: '1' };

    it('a piped snake run applies its keys in order, then steps once and ends at EOF', () => {
        // w (up), s (reversal, ignored), a a a a a (left), w w w (up again), then EOF. One batch,
        // one step: the head moves from (5, 5) to (5, 4). EOF raises Closed and the driver exits 0.
        const result = run(snake, 'wsaaaaawww', seeded);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const clear = '\x1b[H\x1b[2J';
        expect(result.stdout.startsWith(clear)).toBe(true);
        const frames = result.stdout.slice(clear.length).split(clear);
        expect(frames).toHaveLength(2);

        // The initial frame: seeded food at (9, 9), the body [(5, 5), (4, 5), (3, 5)] heading right.
        expect(frames[0]).toBe(
            [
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
            ].join('\n'),
        );

        // The final frame: after w, s (ignored as a reversal), a→left, then w→up, one step moves
        // the head up to (5, 4).
        expect(frames[1]).toBe(
            [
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
            ].join('\n'),
        );
    });

    it('decodes an arrow sequence into the browser key name the snake understands', () => {
        // ESC [ A is ArrowUp; one batch, one step moves the head from (5, 5) up to (5, 4).
        const result = run(snake, '\x1b[A', seeded);
        expect(result.status).toBe(0);
        const clear = '\x1b[H\x1b[2J';
        const frames = result.stdout.slice(clear.length).split(clear);
        expect(frames).toHaveLength(2);
        const lines = frames[1]!.split('\n');
        expect(lines[5]).toBe('.....O..............');
        expect(lines[6]).toBe('....oo..............');
    });

    it('a piped q ends the run without stepping', () => {
        const result = run(snake, 'wsaaaaawwwq', seeded);
        expect(result.status).toBe(0);
        const clear = '\x1b[H\x1b[2J';
        const frames = result.stdout.slice(clear.length).split(clear);
        // The initial frame, then the done frame. `q` is applied after the turns but before the
        // frame's step, so the body is unchanged and the game ends through `done`.
        expect(frames).toHaveLength(2);
        expect(frames[1]).toBe(frames[0]);
    });

    it('Random.below is exposed to apps and seeded by LAMINAR_SEED', () => {
        const file = tempApp(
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
                'fn done(_state: State): Bool { true }',
            ].join('\n'),
            'random.lm',
        );
        const result = run(file, 'x', { LAMINAR_SEED: '7' });
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        // xorshift32(7) first draw is 583 (mod 1000); the initial frame and the done frame match.
        expect(result.stdout).toBe('\x1b[H\x1b[2J583\x1b[H\x1b[2J583');
    });

    it('an out-of-range random bound ends the run with the driver status 64', () => {
        const file = tempApp(
            [
                'app { pf: platform "../" }',
                'import pf.Random',
                'alias State = {value: Int}',
                'fps :: U32',
                'const fps = 0',
                'fn init(): State { {value: Random.below(0)} }',
                'fn step(state: State): State { state }',
                'fn onKey(state: State, _key: String): State { state }',
                'fn display(state: State): String { "${state.value}" }',
                'fn done(_state: State): Bool { true }',
            ].join('\n'),
            'bad-random.lm',
        );
        const result = run(file, 'x');
        expect(result.status).toBe(64);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe('');
    });

    it('paces frames: two frames at 20 fps take at least 80 ms', async () => {
        const file = tempApp(
            [
                'app { pf: platform "../" }',
                'alias State = {count: Int}',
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
        const artifact = build(file);
        const command = artifact.description.execution!.command;
        // Keep stdin open so the run does not end through `Closed` before both frames elapse.
        const started = Date.now();
        const child = Bun.spawn([join(artifact.root, command)], {
            cwd: artifact.root,
            stdin: 'pipe',
            stdout: 'ignore',
            stderr: 'ignore',
            env: { ...process.env },
        });
        const status = await child.exited;
        const elapsed = Date.now() - started;
        expect(status).toBe(0);
        expect(elapsed).toBeGreaterThanOrEqual(80);
    });

    it('the canonical reader and the adapter copy are byte-identical', () => {
        expect(readFileSync(join(repoRoot, 'src/hot/timed-input.ts'), 'utf8')).toBe(
            readFileSync(join(packageRoot, 'host/ts/timed-input.ts'), 'utf8'),
        );
    });

    // Phase 1 seed rule tests: parseSeedText cases from the plan (docs/plans/text-game-native-backends.md)
    it('seed rule parses "7" as 7', () => {
        const seed = parseSeedText('7');
        expect(seed).toBe(7);
    });

    it('seed rule trims surrounding whitespace (" 7 ") => 7', () => {
        const seed = parseSeedText(' 7 ');
        expect(seed).toBe(7);
    });

    it('seed rule maps zero to the default seed', () => {
        const seed = parseSeedText('0');
        expect(seed).toBe(2463534242);
    });

    it('seed rule rejects hexadecimal strings ("0x10")', () => {
        const seed = parseSeedText('0x10');
        expect(seed).toBe(2463534242);
    });

    it('seed rule rejects non-digit strings ("abc")', () => {
        const seed = parseSeedText('abc');
        expect(seed).toBe(2463534242);
    });

    it('seed rule rejects empty string', () => {
        const seed = parseSeedText('');
        expect(seed).toBe(2463534242);
    });

    it('seed rule handles 2^32 modulo ("4294967297" is "1")', () => {
        const seed = parseSeedText('4294967297');
        expect(seed).toBe(1);
    });

    it('an absent seed reports undefined so the host uses the clock', () => {
        expect(parseSeedText(undefined)).toBeUndefined();
    });
});

describe('prepareProject argument validation', () => {
    const request = () => ({
        file: smoke,
        text: readFileSync(smoke, 'utf8'),
        sourceId: smoke,
        target: 'ts',
        typeErrors: 'strict' as const,
        resolveTarget: () => tsTarget('text-game'),
    });

    it('rejects a missing text with a clear argument error instead of a lexer TypeError', () => {
        let caught: unknown;
        try {
            prepareProject({ ...request(), text: undefined as never });
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(TypeError);
        expect((caught as Error).message).toBe(
            'prepareProject: request.text must be a string (received undefined)',
        );
    });

    it('rejects non-string text and other missing required string fields', () => {
        expect(() => prepareProject({ ...request(), text: 42 as never })).toThrow(
            'prepareProject: request.text must be a string (received number)',
        );
        expect(() => prepareProject({ ...request(), target: undefined as never })).toThrow(
            'prepareProject: request.target must be a string (received undefined)',
        );
        expect(() => prepareProject({ ...request(), file: null as never })).toThrow(
            'prepareProject: request.file must be a string (received null)',
        );
        expect(() => prepareProject(null as never)).toThrow(
            'prepareProject: request must be an object',
        );
    });
});
