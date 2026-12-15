import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = join(import.meta.dir, '../cli/laminar.ts');
const root = join(import.meta.dir, '..');
const example = join(root, 'examples/1-plain-fns.lm');

/** The real CLI, so flag parsing and the Node wiring are both exercised. */
const laminar = (args: string[], input?: string) =>
    spawnSync(process.execPath, [cli, ...args], {
        cwd: root,
        encoding: 'utf8',
        ...(input !== undefined ? { input } : {}),
    });

const directory = mkdtempSync(join(tmpdir(), 'laminar-hot-cli-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe('hot reload CLI flags', () => {
    // Each case starts a CLI process, which loads the compiler before answering.
    setDefaultTimeout(60_000);

    it('refuses an explicit target with no in-process hot support', () => {
        const result = laminar(['run', example, '--repl', '--target', 'native']);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('reference');
        expect(result.stderr).toContain('native');
    });

    it('rejects --repl outside run', () => {
        const result = laminar(['check', example, '--repl']);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('--repl needs run');
    });

    it('rejects a source root for now', () => {
        const result = laminar(['run', example, '--repl', '--source-root', 'x']);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('--source-root');
    });

    it('runs a definitions-only document in the prompt loop', () => {
        const file = join(directory, 'functions.lm');
        writeFileSync(file, 'fn f(n) { n + 1 }\n');
        const result = laminar(['run', file, '--repl', '--no-default-platform'], 'f(41)\n:quit\n');
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('42 : Int');
    });

    it('hot-runs a demo-io application through the disk mount and foreign host', () => {
        const workspace = join(directory, 'demo-io-app');
        cpSync(join(root, 'examples/platforms/demo-io'), join(workspace, 'platforms/demo-io'), {
            recursive: true,
        });
        const file = join(workspace, 'app.lm');
        writeFileSync(
            file,
            'app { pf: platform "./platforms/demo-io" }\n' +
                'import pf.Console\n' +
                'fn main() { Console.print("hello from demo-io") }\n',
        );
        const result = laminar(['run', file, '--hot-reload']);
        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('hello from demo-io');
    });
});
