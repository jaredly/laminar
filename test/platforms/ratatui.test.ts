// The local:ratatui platform: a Rust library behind a C shim on the c-native profile. The headless
// host reads scripted events from stdin and prints each frame as text, followed by its styled runs.
// Execution needs cargo, clang and pkg-config; without them it is skipped with a visible warning.
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHost } from '@/examples/platforms/ratatui/build-host.ts';
import { detectTarget } from '@/src/backend/host.ts';
import { buildArtifact, prepareProject } from '@/src/platform-project.ts';

setDefaultTimeout(600_000);

const apps = join(import.meta.dir, '../../examples/platforms/ratatui/apps');
const missing = ['cargo', 'clang', 'pkg-config'].filter((tool) => !Bun.which(tool));
if (missing.length)
    console.warn(`[ratatui] UNAVAILABLE tools: missing ${missing.join(', ')}. No case ran.`);

(missing.length ? describe.skip : describe)('ratatui through a C shim', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-ratatui-')));
    const saved = process.env.PKG_CONFIG_PATH;
    const built = new Map<string, string>();

    beforeAll(() => {
        process.env.PKG_CONFIG_PATH = [buildHost(), saved].filter(Boolean).join(':');
        for (const app of ['counter', 'dashboard']) {
            const file = join(apps, `${app}.lm`);
            const project = prepareProject({
                file,
                text: readFileSync(file, 'utf8'),
                sourceId: file,
                target: 'native',
                typeErrors: 'strict',
                resolveTarget: () => detectTarget('native'),
            });
            const destination = join(root, app);
            buildArtifact(project, { destination, cache: { mode: 'disabled' } });
            built.set(app, destination);
        }
    });
    afterAll(() => {
        if (saved === undefined) delete process.env.PKG_CONFIG_PATH;
        else process.env.PKG_CONFIG_PATH = saved;
        rmSync(root, { recursive: true, force: true });
    });

    const run = (app: string, size: string, events: string[]) => {
        const result = spawnSync(join(built.get(app)!, 'bin/program'), {
            input: events.map((event) => `${event}\n`).join(''),
            env: { ...process.env, LAMINAR_TUI_HEADLESS: size },
            encoding: 'utf8',
        });
        const frames = result.stdout.split(/^--- frame \d+\n/m).slice(1);
        return { status: result.status, stderr: result.stderr, frames };
    };

    it('delivers keys and resizes, and stops when done', () => {
        const { status, frames } = run('counter', '14x3', [
            'key ArrowUp',
            'key ArrowUp',
            'resize 12 3',
            'key ArrowDown',
            'key q',
            'key ArrowUp',
        ]);
        expect(status).toBe(0);
        expect(frames.map((frame) => /count: (-?\d+)/.exec(frame)?.[1])).toEqual([
            '0',
            '1',
            '2',
            '2',
            '1',
            '1',
        ]);
        expect(frames[0]).toBe('┌counter─────┐\n│count: 0    │\n└────────────┘\n');
        expect(frames[3]).toBe('┌counter───┐\n│count: 2  │\n└──────────┘\n');
    });

    it('draws every widget with its style', () => {
        const { status, frames } = run('dashboard', '60x20', [
            'tick',
            'tick',
            'key ArrowDown',
            'tick',
        ]);
        expect(status).toBe(0);
        const last = frames.at(-1)!;
        expect(last).toContain('│check           ││███████████████check 70% ███            │');
        expect(last).toContain('││lower                 30%    running    │');
        expect(last).toContain('│█▇▇ ');
        // The shim maps colors by case order, which the C compiler cannot check.
        expect(last).toContain('@0,0 Rgb(120, 180, 255) Reset BOLD "laminar + ratatui  tick 3');
        expect(last).toContain('Green Reset NONE');
        expect(last).toContain('Yellow Reset NONE');
        expect(last).toContain('Cyan Reset NONE "█▇▇"');
        expect(last).toContain('REVERSED "lower ');
    });

    it('runs the event loop as a loop', () => {
        const program = readFileSync(join(built.get('dashboard')!, 'generated/program.c'), 'utf8');
        const play = /^int64_t play\([^;]*?\{\n[\s\S]*?^\}/m.exec(program)?.[0];
        expect(play).toContain('for (;;)');
    });

    it('reports a failure in the library', () => {
        const { status, stderr } = run('counter', '14x3', ['bogus']);
        expect(status).toBe(70);
        expect(stderr).toContain('unknown scripted event "bogus"');
        expect(run('counter', 'wide', []).status).toBe(70);
    });
});
