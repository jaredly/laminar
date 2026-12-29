import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const cli = join(import.meta.dir, '../cli/laminar.ts');
const root = join(import.meta.dir, '..');
const example = join(root, 'examples/pure/1-plain-fns.lm');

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

    it.each([
        [
            '--repl',
            'native',
            '--repl runs the program in this process, so it needs --target reference',
        ],
        ['--repl', 'go', '--repl runs the program in this process, so it needs --target reference'],
        [
            '--hot-reload',
            'wasm',
            '--hot-reload takes --target reference, ts, native or go, not wasm',
        ],
    ])('refuses %s with --target %s', (flag, target, message) => {
        const result = laminar(['run', example, '--pure', flag, '--target', target]);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(message);
    });

    it('refuses options that a compiled hot run has no use for', () => {
        const args = ['--hot-reload', '--target', 'native', '--sanitize', '--time', '--optimize'];
        const result = laminar(['run', example, ...args]);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('--hot-reload takes no --sanitize, --time\n');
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
        writeFileSync(file, 'fn f(mut n) { n + 1 }\n');
        const result = laminar(['run', file, '--repl'], 'f(41)\n:quit\n');
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('42 : Int');
    });

    it('takes a cell over several lines', () => {
        const file = join(directory, 'multi.lm');
        writeFileSync(file, 'fn f(n) { n + 1 }\n');
        const input = 'fn g(n) {\n    f(n) * 2\n}\ng(20)\n:quit\n';
        const result = laminar(['run', file, '--repl'], input);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('42 : Int');
    });

    it.each(['reference', 'ts'])(
        'keeps the prompt of `repl <file>` after the program ends on %s',
        (target) => {
            const file = join(directory, `ends-${target}.lm`);
            writeFileSync(
                file,
                'fn double(n) { n * 2 }\nfn main() {\n    try Console.print("ran") catch { _ -> () }\n}\n',
            );
            const result = laminar(['repl', file, '--target', target], 'double(21)\n');
            expect(result.status).toBe(0);
            expect(result.stdout).toContain('ran\n');
            expect(result.stdout).toContain('42 : Int');
        },
    );

    it('runs cells over a file without its program on an engine that cannot attach', () => {
        const file = join(directory, 'cells-only.lm');
        writeFileSync(
            file,
            'fn double(n) { n * 2 }\nfn main() {\n    try Console.print("ran") catch { _ -> () }\n}\n',
        );
        const result = laminar(['repl', file, '--target', 'wasm'], 'double(21)\n');
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('the program is not run');
        expect(result.stdout).not.toContain('ran\n');
        expect(result.stdout).toContain('42 : Int');
    });

    it('opens a prompt with no file', () => {
        const result = laminar(['repl'], 'const a = 40\na + 2\n:quit\n');
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('42 : Int');
    });

    it.each(['reference', 'ts'])(
        'hot-runs a demo-io application with its host on %s, naming the real file in errors',
        (target) => {
            const workspace = join(directory, `demo-io-${target}`);
            cpSync(join(root, 'examples/platforms/demo-io'), join(workspace, 'platforms/demo-io'), {
                recursive: true,
            });
            const file = join(workspace, 'app.lm');
            const app = (body: string) =>
                'app { pf: platform "./platforms/demo-io" }\n' +
                'import pf.Console\n' +
                `fn main() { ${body} }\n`;
            writeFileSync(file, app('Console.print("hello from demo-io")'));
            const result = laminar(['run', file, '--hot-reload', '--target', target]);
            expect(result.stderr).toBe('');
            expect(result.status).toBe(0);
            expect(result.stdout).toContain('hello from demo-io');

            writeFileSync(file, app('Console.print(1 + "a")'));
            const bad = laminar(['run', file, '--repl', '--target', target], '');
            expect(bad.stderr).not.toContain('/playground/');
        },
    );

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

    // The game needs a terminal, and the REPL a second process, so this runs both for real.
    it.skipIf(process.platform === 'win32').each(['reference', 'ts'])(
        'runs a text game and its REPL in separate terminals on %s',
        async (target) => {
            let screen = '';
            const game = Bun.spawn(
                [
                    process.execPath,
                    cli,
                    'run',
                    join(root, 'examples/platforms/text-game/apps/smoke.lm'),
                    '--repl',
                    '--target',
                    target,
                ],
                {
                    cwd: root,
                    terminal: {
                        cols: 400,
                        rows: 40,
                        data: (_, bytes) => void (screen += Buffer.from(bytes).toString()),
                    },
                },
            );
            const shows = async (text: string): Promise<void> => {
                for (let tries = 0; !screen.includes(text); tries++) {
                    if (tries > 1_500 || game.exitCode !== null)
                        throw new Error(`the game never showed ${text}: ${screen}`);
                    await Bun.sleep(20);
                }
            };
            const attach = async (path: string, input: string) => {
                const client = Bun.spawn([process.execPath, cli, 'attach', path], {
                    stdin: new Blob([input]),
                    stdout: 'pipe',
                    stderr: 'pipe',
                });
                const [stdout, stderr, status] = await Promise.all([
                    new Response(client.stdout).text(),
                    new Response(client.stderr).text(),
                    client.exited,
                ]);
                return { stdout, stderr, status };
            };
            try {
                await shows('when the REPL attaches');
                expect(screen).not.toContain('count: 0');
                const socket = /attach (\S+repl\.sock)/.exec(screen)![1]!;

                // Leaving the REPL leaves the game running, and the REPL can come back.
                expect(await attach(socket, 'fps + 41\n')).toEqual({
                    stdout: '41 : U32\n',
                    stderr: 'detached; the program is still running\n',
                    status: 0,
                });
                await shows('count: 0');
                game.terminal!.write('x');
                await shows('count: 1');
                expect(await attach(socket, ':quit\n')).toEqual({
                    stdout: '',
                    stderr: 'the program ended\n',
                    status: 0,
                });
                expect(await game.exited).toBe(0);
                expect(existsSync(dirname(socket))).toBe(false);
            } finally {
                game.kill();
                game.terminal!.close();
            }
        },
    );
});
