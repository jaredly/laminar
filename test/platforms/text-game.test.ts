// Phase 1 of docs/plans/text-game-platform.md: the `local:text-game` platform package checks an
// application against its contract, pins the `fps :: U32` annotation requirement, and the smoke
// app plays under the ts-node host with scripted stdin.
// Phase 2 adds a headless scripted run of the snake app on the same compiled ts target. (The plan
// names a reference hot session here, but the reference host factory is phase 4; hot-session and
// swap coverage belongs to phases 5-6.)
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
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
import { buildArtifact, prepareProject } from '../../src/platform-project.ts';
import { runArtifact } from '../../src/boundary/index.ts';
import { tsTarget } from '../../src/backend/target.ts';
import { CompileError } from '../../src/frontend.ts';

setDefaultTimeout(600_000);

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const packageRoot = join(repoRoot, 'examples/platforms/text-game');
const apps = join(packageRoot, 'apps');
const roots: string[] = [];
/** A copy of the real package, with the edited app inside, as in the authored layout. */
const tempApp = (text: string) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-text-game-')));
    roots.push(root);
    for (const name of readdirSync(packageRoot))
        if (name !== 'apps') cpSync(join(packageRoot, name), join(root, name), { recursive: true });
    mkdirSync(join(root, 'apps'), { recursive: true });
    const file = join(root, 'apps/smoke.lm');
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
        mode: 'dual',
        resolveTarget: () => tsTarget('text-game'),
    });
}

function run(file: string, stdin: string) {
    const project = check(file);
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-text-game-run-')));
    roots.push(root);
    const artifact = buildArtifact(project, {
        destination: join(root, 'build-out'),
        cache: { mode: 'disabled' },
    });
    const result = runArtifact(artifact, {
        args: [],
        stdin,
        environment: { ...process.env },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

const smoke = join(apps, 'smoke.lm');

describe('text-game platform', () => {
    it('the contract checks the annotated smoke app', () => {
        expect(() => check(smoke)).not.toThrow();
    });

    it('an unannotated fps infers Int and is rejected where the driver needs U32', () => {
        const text = readFileSync(smoke, 'utf8').replace('fps :: U32\n', '');
        const file = tempApp(text);
        expect(() => check(file)).toThrow(CompileError);
        try {
            check(file);
            throw Error('expected the check to fail');
        } catch (error) {
            expect(String(error)).toContain('must be `U32`, but it is `Int`');
        }
    });

    it('the smoke app counts three keys, shows the done frame and exits 0', () => {
        const result = run(smoke, 'xyz');
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        // Each frame clears the screen and replaces it; the last frame is the done state.
        expect(result.stdout).toBe(
            [
                '\x1b[H\x1b[2Jcount: 0',
                '\x1b[H\x1b[2Jcount: 1',
                '\x1b[H\x1b[2Jcount: 2',
                '\x1b[H\x1b[2Jcount: 3',
            ].join(''),
        );
    });

    it('end of input raises Closed and the driver exits 0 after the last frame', () => {
        const result = run(smoke, 'ab');
        expect(result.status).toBe(0);
        expect(result.stdout).toBe(
            '\x1b[H\x1b[2Jcount: 0\x1b[H\x1b[2Jcount: 1\x1b[H\x1b[2Jcount: 2',
        );
    });

    // Phase 2: the snake app, driven headlessly through the same compiled ts target. The phase 1
    // host delivers one byte per frame, so the script below is one key per frame. With the
    // deterministic food rule (first free cell in row-major order) the initial food sits at
    // (0, 0); the script steers the snake there, eats, and quits.
    it('the snake app plays a scripted run: frames, steering, reversal, score and quit', () => {
        const snake = join(apps, 'snake-game.lm');
        // w (up), s (reversal, ignored), a a a a a (left to column 0), w w w (up onto the food
        // at (0, 0)), q (quit). 11 keys: the initial frame plus one frame per key.
        const result = run(snake, 'wsaaaaawwwq');
        expect(result.status).toBe(0);
        expect(result.stderr).toBe('');
        const clear = '\x1b[H\x1b[2J';
        expect(result.stdout.startsWith(clear)).toBe(true);
        const frames = result.stdout.slice(clear.length).split(clear);
        expect(frames).toHaveLength(12);
        const lines = (frame: string) => frame.split('\n');

        // (a) the first frame renders the board and score: food at (0, 0), the initial body
        // [(5, 5), (4, 5), (3, 5)] heading right.
        expect(frames[0]).toBe(
            [
                'score: 0   (w/a/s/d to steer, q to quit)',
                '*...................',
                '....................',
                '....................',
                '....................',
                '....................',
                '...ooO..............',
                '....................',
                '....................',
                '....................',
                '....................',
                '',
            ].join('\n'),
        );

        // (b) steering up moves the head from (5, 5) to (5, 4).
        expect(lines(frames[1])[5]).toBe('.....O..............');
        expect(lines(frames[1])[6]).toBe('....oo..............');

        // (c) pressing s (the reversal of up) is ignored: the head keeps going up, to (5, 3).
        expect(lines(frames[2])[4]).toBe('.....O..............');

        // (d) eating the food at (0, 0) raises the score and respawns the food at the first
        // free cell, (1, 0).
        expect(lines(frames[10])[0]).toBe('score: 1   (w/a/s/d to steer, q to quit)');
        expect(lines(frames[10])[1]).toBe('O*..................');

        // (e) q ends the run: the final frame is the game-over frame showing the score, and the
        // driver exits 0 (asserted above).
        expect(frames[11]).toBe(frames[10]);
    });
});
