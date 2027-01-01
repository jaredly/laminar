import { afterAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSource } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { runArtifact } from '../src/boundary/index.ts';
import { buildArtifact, prepareProject } from '../src/platform-project.ts';
import { tsTarget } from '../src/backend/target.ts';

setDefaultTimeout(120_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * Builds an example that names the `demo-io` platform for the ts-node adapter and runs it with
 * scripted stdin (lines for `getInput`, one byte per `waitKey`, "" once spent). `edit` rewrites
 * the source first; `root` is the artifact directory, where relative output files land.
 */
const play = (file: string, stdin = '', seed = 3, edit = (text: string) => text) => {
    const path = realpathSync(new URL(`../examples/${file}`, import.meta.url).pathname);
    const project = prepareProject({
        file: path,
        text: edit(readFileSync(path, 'utf8')),
        sourceId: path,
        target: 'ts',
        typeErrors: 'strict',
        resolveTarget: () => tsTarget('examples'),
    });
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-example-')));
    roots.push(root);
    const artifact = buildArtifact(project, {
        destination: join(root, 'build-out'),
        cache: { mode: 'disabled' },
    });
    const result = runArtifact(artifact, {
        args: [],
        stdin,
        environment: { ...process.env, LAMINAR_SEED: String(seed) },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    expect(result.status).toBe(0);
    return { output: result.stdout, cwd: join(artifact.root, result.cwd) };
};

/** Plays a platformless example on the reference evaluator. */
const evaluate = (file: string) => {
    let output = '';
    const result = executeTypedProgram(
        checkSource(readFileSync(new URL(`../examples/${file}`, import.meta.url), 'utf8')),
        { stdout: (text) => (output += text) },
    );
    expect(result).toMatchObject({ kind: 'variant', name: 'Completed' });
    return { result: (result as { items: unknown[] }).items[0], output };
};

const frames = (output: string) => output.split('\x1b[H\x1b[2J').slice(1);

it('snake: eats the food, then runs into the wall', () => {
    // Seed 3 puts the first food at (7, 1); the snake starts at (5, 5) heading right.
    const { output } = play('programs/snake.lm', 'wwwwdd');
    expect(frames(output)[0]).toContain('score: 0');
    expect(output).toContain('game over, score 1\n');
    // the food shows until it is eaten
    expect(frames(output)[1]).toContain('*');
});

it('snake: q quits with the current score', () => {
    expect(play('programs/snake.lm', 'wq').output).toContain('game over, score 0\n');
});

it('snake: a turn onto the neck is ignored', () => {
    // 'a' while heading right would reverse; the snake keeps going right until it crashes.
    const { output } = play('programs/snake.lm', 'aaaa');
    expect(output).toContain('game over, score 0\n');
    expect(output).toContain('ooO');
});

it('tic-tac-toe: X wins down the left column', () => {
    expect(play('programs/tic-tac-toe.lm', '1\n2\n4\n5\n7\n').output).toContain('X wins!');
});

it("guess-my-number: finds the number from the player's answers", () => {
    const { output } = play('programs/guess-my-number.lm', 'higher\nhigher\nlower\nlower\nmatch\n');
    expect(output).toContain('My guess is 50');
    expect(output).toContain('found it after 4 steps\n');
});

it('mandelbrot: writes a well-formed bmp', () => {
    // A small image keeps the run short. Ten pixels of 24-bit colour are 30 bytes, so each row is
    // padded to 32.
    const { cwd } = play('programs/mandelbrot.lm', '', 3, (text) => {
        const edited = text
            .replace(/fn width\(\) \{ \d+ \}/, 'fn width() { 10 }')
            .replace(/fn height\(\) \{ \d+ \}/, 'fn height() { 8 }');
        expect(edited).toContain('fn width() { 10 }');
        expect(edited).toContain('fn height() { 8 }');
        return edited;
    });
    const bmp = readFileSync(join(cwd, 'mandelbrot.bmp'));
    expect(bmp.length).toBe(54 + 32 * 8);
    expect(bmp.subarray(0, 2).toString('latin1')).toBe('BM');
    expect(bmp.readUInt32LE(2)).toBe(bmp.length);
    expect(bmp.readUInt32LE(10)).toBe(54);
    expect(bmp.readUInt32LE(18)).toBe(10);
    expect(bmp.readUInt32LE(22)).toBe(8);
    expect(bmp.readUInt16LE(28)).toBe(24);
    expect(bmp.readUInt32LE(34)).toBe(32 * 8);
    // (0, 0) is in the set, at column 7 of file row 3 (rows run bottom to top): black
    const inside = 54 + 3 * 32 + 7 * 3;
    expect([...bmp.subarray(inside, inside + 3)]).toEqual([0, 0, 0]);
    // the top-left corner escapes at once, so it is coloured, and the row padding stays zero
    const corner = 54 + 7 * 32;
    expect([...bmp.subarray(corner, corner + 3)]).not.toEqual([0, 0, 0]);
    expect([...bmp.subarray(54 + 30, 54 + 32)]).toEqual([0, 0]);
});

it('unions: handles shapes that were never declared', () => {
    expect(evaluate('language/unions.lm').result).toEqual([
        10,
        12,
        { kind: 'variant', name: 'Square', items: [6] },
        6,
    ]);
});

it('errors: catches, cleans up on the way out, and passes errors through', () => {
    expect(play('language/errors.lm').output.split('\n')).toEqual([
        '42',
        '0',
        'not a number: x',
        'closing the log, read 7',
        'done',
        "closing the log, reading 'seven'",
        "stopped at 's'",
        '18',
        '3',
        '3 is odd',
        '',
    ]);
});

it('readonly-lenses: a read-only renderer draws mutable and shared state', () => {
    expect(play('language/readonly-lenses.lm').output).toBe(
        'tick 1, score 1\ntick 2, score 3\ntick 10, score 100\ntick 2, score 3\n',
    );
});
