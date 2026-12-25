// The arguments of `laminar dev` and its clean exit (docs/done/browser-dev-server.md, phase 3).
// Each case runs the CLI in a child process, as a user would, and waits for what it prints.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerIn, ledgerMain, temporaryDirectory } from './helpers.ts';

setDefaultTimeout(120_000);

const cli = join(import.meta.dir, '../../cli/laminar.ts');
const temporary = temporaryDirectory();
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

async function run(...args: string[]) {
    const child = Bun.spawn([process.execPath, cli, ...args], {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, NO_COLOR: '1' },
    });
    const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ]);
    return { code, stdout, stderr };
}

describe('the arguments of laminar dev', () => {
    it('needs an application', async () => {
        const result = await run('dev');
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('usage: laminar dev <file>');
    });

    it('rejects a port that is not a number from 0 to 65535', async () => {
        for (const port of ['abc', '70000', '1.5']) {
            const result = await run('dev', 'x.lm', '--port', port);
            expect([port, result.code]).toEqual([port, 1]);
            expect(result.stderr).toContain('--port needs a port number from 0 to 65535');
        }
        // A negative number reads as a flag, so the value is missing.
        expect((await run('dev', 'x.lm', '--port', '-1')).stderr).toContain('--port needs a value');
    });

    it('needs a value for each flag that takes one', async () => {
        for (const flag of ['--port', '--page']) {
            const result = await run('dev', 'x.lm', flag);
            expect(result.code).toBe(1);
            expect(result.stderr).toContain(`${flag} needs a value`);
        }
    });

    it('rejects flags that do not apply to serving, and a second application', async () => {
        const target = await run('dev', 'x.lm', '--target', 'ts');
        expect(target.code).toBe(1);
        expect(target.stderr).toContain('dev takes no --target');
        const adapter = await run('dev', 'x.lm', '--adapter', 'x');
        expect(adapter.code).toBe(1);
        expect(adapter.stderr).toContain('--adapter');
        const output = await run('dev', 'x.lm', '-o', 'out');
        expect(output.stderr).toContain('dev takes no -o');
        const extra = await run('dev', 'x.lm', 'y.lm');
        expect(extra.stderr).toContain('dev takes one application; y.lm is extra');
    });

    it('rejects --port and --page on the other commands', async () => {
        const port = await run('run', 'x.lm', '--port', '3');
        expect(port.code).toBe(1);
        expect(port.stderr).toContain('--port needs dev');
        const page = await run('build', 'x.lm', '--page', 'p.html', '-o', 'out');
        expect(page.code).toBe(1);
        expect(page.stderr).toContain('--page needs dev');
    });
});

describe('serving', () => {
    it('refuses an application whose platform declares no page, before serving', async () => {
        const project = ledgerIn(temporary);
        const result = await run('dev', project.path(ledgerMain), '--port', '0', '--no-cache');
        expect(result.code).toBe(1);
        expect(result.stderr).toContain('declares no page');
        expect(result.stderr).toContain('--page <file.html>');
        expect(result.stdout).not.toContain('serving');
    });

    it('serves the page given by --page, and exits with 0 on interrupt', async () => {
        const project = ledgerIn(temporary);
        const page = join(temporary, 'page.html');
        writeFileSync(page, '<!doctype html>\n<title>given</title>\n<p>given page</p>\n');
        const child = Bun.spawn(
            [
                process.execPath,
                cli,
                'dev',
                project.path(ledgerMain),
                '--port',
                '0',
                '--page',
                page,
                '--no-cache',
            ],
            {
                stdout: 'pipe',
                stderr: 'pipe',
                env: { ...process.env, NO_COLOR: '1' },
            },
        );
        // Read stdout until the URL is printed: the server is listening from then on.
        const reader = child.stdout.getReader();
        const decoder = new TextDecoder();
        let seen = '';
        let url = '';
        while (!url) {
            const { value, done } = await reader.read();
            if (done) throw new Error(`exited before serving: ${seen}`);
            seen += decoder.decode(value);
            url = seen.match(/serving (http:\/\/127\.0\.0\.1:\d+\/)/)?.[1] ?? '';
        }
        const response = await fetch(`${url}host/ts-browser/page.html`);
        expect(response.status).toBe(200);
        expect(await response.text()).toContain('given page');
        child.kill('SIGINT');
        const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
        expect(code).toBe(0);
        expect(stderr).toBe('');
    });
});
