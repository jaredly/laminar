import { afterAll, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '../../src/backends/js/runtime.ts';
import { compileTsJavaScript } from '../../src/backends/ts/javascript.ts';
import { runWasm } from '../../src/backends/wasm/run.ts';
import { executeTypedProgram } from '../../src/eval-typed.ts';
import { checkPlaygroundSource, playgroundResult } from '../../web/platform.ts';
import { inspectSource } from '../../web/inspect.ts';
import { starterExamples } from '../../web/starter-examples.ts';
import { backendAvailable } from '../backend/backends.ts';

const root = mkdtempSync(join(tmpdir(), 'laminar-default-platform-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const command = join(import.meta.dir, '../../cli/laminar.ts');
const cli = (...args: string[]) =>
    spawnSync(process.execPath, [command, ...args], { encoding: 'utf8', cwd: root });
const app = (name: string, source: string) => {
    const file = join(root, `${name}.lm`);
    writeFileSync(file, source);
    return file;
};
const header = 'app { host: platform "laminar:default" }\n';
const strict = ['--type-errors', 'strict'];
const plainFunctions = readFileSync(
    new URL('../../examples/1-plain-fns.lm', import.meta.url),
    'utf8',
);
// Migrate the standalone plain-functions example's final tuple to explicit scalar interpolation.
// Also pin sequencing, UTF-8, and a trailing write that must not grow a line ending or a result.
const smoke =
    plainFunctions.slice(0, plainFunctions.lastIndexOf('\n{')) +
    `
Console.write("résultat: ")
Console.print("\${add5(width())}, \${fib(5)}")
Console.write("終")
`;
const expected = 'résultat: 25, 15\n終';
const hasEmscripten = !!Bun.which('emcc') && !!Bun.which('node');

for (const [target, available] of [
    ['reference', true],
    ['js', true],
    ['wasm', true],
    ['native', backendAvailable('native')],
    ['go', backendAvailable('go')],
    ['ts', true],
    ['wasm32', hasEmscripten],
] as const) {
    it.skipIf(!available)(
        `runs the opt-in default platform on ${target}`,
        () => {
            const file = app(`smoke-${target}`, smoke);
            const result = cli('run', file, '--default-platform', '--target', target, ...strict);
            expect(result.stderr).toBe('');
            expect(result.status).toBe(0);
            expect(result.stdout).toBe(expected);
        },
        60_000,
    );
}

for (const [target, entry, available] of [
    ['ts-browser', 'dist/host/ts-browser/index.js', !!Bun.which('node')],
    ['wasm-browser', 'dist/index.js', hasEmscripten],
] as const) {
    it.skipIf(!available)(
        `builds and executes the ${target} browser product`,
        () => {
            const file = app(target, header + smoke);
            const destination = join(root, target);
            const built = cli('build', file, '--target', target, '-o', destination, ...strict);
            expect(built.stderr).toBe('');
            expect(built.status).toBe(0);
            const result = spawnSync(
                'node',
                [
                    '--input-type=module',
                    '-e',
                    `
            import { run } from ${JSON.stringify(pathToFileURL(join(destination, entry)).href)};
            let text = '';
            const status = await run((chunk) => { text += chunk; });
            const ioFailure = await run(() => { throw Error('output closed'); });
            process.stdout.write(JSON.stringify({ status, text, ioFailure }));
        `,
                ],
                { encoding: 'utf8' },
            );
            expect(result.stderr).toBe('');
            expect(result.status).toBe(0);
            expect(JSON.parse(result.stdout)).toEqual({ status: 0, text: expected, ioFailure: 74 });
        },
        60_000,
    );
}

it('emits linear IR and produces executable JS and direct Wasm modules', async () => {
    const file = app('value-passing', header + smoke);
    const linear = cli('emit', file, '--target', 'linear', ...strict);
    expect(linear.stderr).toBe('');
    expect(linear.status).toBe(0);
    expect(linear.stdout).toContain(' print(');

    const js = join(root, 'app.mjs');
    const jsBuild = cli('build', file, '--target', 'js', '-o', js, ...strict);
    expect(jsBuild.stderr).toBe('');
    expect(jsBuild.status).toBe(0);
    let output = '';
    const { default: program } = await import(pathToFileURL(js).href);
    expect(Number(program(createRuntime({ stdout: (text) => (output += text) })))).toBe(0);
    expect(output).toBe(expected);

    const wasm = join(root, 'app.wasm');
    const wasmBuild = cli('build', file, '--target', 'wasm', '-o', wasm, ...strict);
    expect(wasmBuild.stderr).toBe('');
    expect(wasmBuild.status).toBe(0);
    expect(runWasm(Uint8Array.from(readFileSync(wasm)))).toMatchObject({
        status: 0,
        text: expected,
        results: [],
    });
});

for (const [target, available] of [
    ['reference', true],
    ['native', backendAvailable('native')],
    ['go', backendAvailable('go')],
] as const) {
    it.skipIf(!available)(
        `tests a default-platform test-only file on ${target}`,
        () => {
            const file = app(
                `test-${target}`,
                `
fn twice(n) { n * 2 }
test "arithmetic" { assert(twice(21) == 42) }
test "output before failure" {
    Console.print("captured test output")
    assert(twice(21) == 43)
}
`,
            );
            const result = cli('test', file, '--default-platform', '--target', target, ...strict);
            expect(result.stderr).toBe('');
            expect(result.status).toBe(1);
            expect(result.stdout).toContain('output:\n    captured test output\n');
            expect(result.stdout).toContain('1 passed, 1 failed');
        },
        60_000,
    );
}

it('keeps standalone results unless selected and pins the unit contract at the authored span', () => {
    const file = app('unselected', plainFunctions);
    expect(cli('run', file, '--target', 'reference', ...strict).stdout).toBe('[25,15]\n');
    const rejected = cli('check', file, '--default-platform', '--target', 'ts');
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toContain('required main interface');
    expect(rejected.stderr).toContain(':12:5');
    const unbound = cli(
        'check',
        app('unbound', 'print("not ambient")'),
        '--default-platform',
        '--target',
        'ts',
    );
    expect(unbound.status).toBe(1);
    expect(unbound.stderr).toContain('platform/unauthorized-operation');
});

it('allows an explicit import without colliding with the auto-import', () => {
    const file = app(
        'explicit',
        header + 'import host.Console\nfn main() { Console.print("explicit") }\n',
    );
    const result = cli('run', file, '--target', 'reference', ...strict);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('explicit\n');
});

it('does not override an authored local platform when the flag is present', () => {
    const file = join(import.meta.dir, '../../examples/platforms/hello-cli/main.lm');
    const result = cli('check', file, '--default-platform', '--target', 'ts');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
});

it('checks and runs the migrated Hello starter using both playground engines', () => {
    const hello = starterExamples.hello.source.replace(
        'greet("world")',
        'Console.print(greet("world"))',
    );
    const source = header + hello;
    const checked = checkPlaygroundSource(source);
    expect(checked.platform).toBe(true);
    expect(checkPlaygroundSource(hello, {}, true).platform).toBe(true);
    expect(checkPlaygroundSource(starterExamples.hello.source).platform).toBe(false);
    let output = '';
    const host = { stdout: (text: string) => (output += text) };
    expect(
        playgroundResult(
            checked.platform,
            executeTypedProgram(checked.program, host),
            JSON.stringify,
        ),
    ).toBe('');
    expect(output).toBe('Hello, world!\n');
    output = '';
    const compiled = compileTsJavaScript(checked.program, { suspending: true });
    const done = compiled.program.startProgram(host).next();
    expect(done.done).toBe(true);
    expect(playgroundResult(checked.platform, done.value, JSON.stringify)).toBe('');
    expect(output).toBe('Hello, world!\n');
    const inspected = inspectSource(source, 'ts');
    expect(inspected.error).toBeUndefined();
    expect(inspected.code).toContain('Hello,');
});
