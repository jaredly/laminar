// Phase 1 of docs/plans/text-game-platform.md: the `local:text-game` platform package checks an
// application against its contract, pins the `fps :: U32` annotation requirement, and the smoke
// app plays under the ts-node host with scripted stdin.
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
});
