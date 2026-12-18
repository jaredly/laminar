import { expect, it } from 'bun:test';
import { testPlatformDirectory } from '../platforms/test-platform.ts';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

it('emits, builds and runs direct Wasm without a foreign compiler', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'laminar-wasm-cli-'));
    try {
        const input = join(directory, 'sample.lm'),
            output = join(directory, 'sample.wasm');
        await writeFile(input, '{let x = 1\n x + 2}');
        const cli = join(import.meta.dir, '../../cli/laminar.ts');
        const invoke = async (command: string, extra: string[] = []) => {
            const child = Bun.spawn(
                [
                    process.execPath,
                    cli,
                    command,
                    input,
                    '--platform',
                    testPlatformDirectory,
                    '--target',
                    'wasm',
                    '--type-errors',
                    'strict',
                    ...extra,
                ],
                { stdout: 'pipe', stderr: 'pipe' },
            );
            const [status, stdout, stderr] = await Promise.all([
                child.exited,
                new Response(child.stdout).text(),
                new Response(child.stderr).text(),
            ]);
            expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
            return stdout;
        };
        await invoke('emit', ['-o', output]);
        expect(WebAssembly.validate(new Uint8Array(await readFile(output)))).toBe(true);
        await invoke('build', ['-o', output]);
        expect(WebAssembly.validate(new Uint8Array(await readFile(output)))).toBe(true);
        expect(await invoke('run')).toBe('3\n');
        expect(await invoke('emit', ['--concrete'])).toContain('wasm32-unknown-unknown');
    } finally {
        await rm(directory, { recursive: true });
    }
});

it('exits nonzero when a Wasm program reaches an uncaught error', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'laminar-wasm-uncaught-'));
    try {
        const input = join(directory, 'uncaught.lm');
        await writeFile(input, 'type E := [Gone]\nfn f() { throw Gone }\nf()\n');
        const child = Bun.spawn(
            [
                process.execPath,
                join(import.meta.dir, '../../cli/laminar.ts'),
                'run',
                input,
                '--platform',
                testPlatformDirectory,
                '--target',
                'wasm',
            ],
            { stdout: 'pipe', stderr: 'pipe' },
        );
        const [status, stdout, stderr] = await Promise.all([
            child.exited,
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
        ]);
        expect(status).not.toBe(0);
        expect(`${stdout}${stderr}`).toContain('wasm-runtime');
    } finally {
        await rm(directory, { recursive: true });
    }
});
