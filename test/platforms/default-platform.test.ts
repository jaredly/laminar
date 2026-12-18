import { afterAll, expect, it } from 'bun:test';
import { testPlatformDirectory } from './test-platform.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@/src/backends/js/runtime.ts';
import { compileTsJavaScript } from '@/src/backends/ts/javascript.ts';
import { runWasm } from '@/src/backends/wasm/run.ts';
import { executeTypedProgram } from '@/src/eval-typed.ts';
import { checkPlaygroundSource } from '@/web/platform.ts';
import { inspectSource } from '@/web/inspect.ts';
import { starterExamples } from '@/web/starter-examples.ts';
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
        `runs the implicit default platform on ${target}`,
        () => {
            const file = app(`smoke-${target}`, smoke);
            const result = cli('run', file, '--target', target, ...strict);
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
            const file = app(target, smoke);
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
    const file = app('value-passing', smoke);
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
    const concrete = cli('emit', file, '--target', 'wasm', '--concrete', ...strict);
    expect([concrete.status, concrete.stderr]).toEqual([0, '']);
    expect(concrete.stdout).toContain('wasm32-unknown-unknown');
});

it('keeps explicit stdout before an uncaught app error', () => {
    const file = app('aborted', 'Console.print("before")\nthrow Failed(2)');
    for (const target of ['ts', 'wasm']) {
        const result = cli('run', file, '--target', target);
        expect(result.status).not.toBe(0);
        expect(result.stdout).toBe('before\n');
        expect(result.stderr).not.toBe('');
    }
});

it('reports a throwing main at the user main in strict mode and runs it in defer', () => {
    const file = app('throwing-main', 'fn main() {throw Foo}\n');
    const checked = cli('check', file);
    expect(checked.status).not.toBe(0);
    expect(checked.stderr + checked.stdout).toContain('[uncaught-error]');
    expect(checked.stderr + checked.stdout).toContain('Nothing catches Foo');
    expect(checked.stderr + checked.stdout).toContain('1 | fn main() {throw Foo}');
    expect(checked.stderr + checked.stdout).not.toContain('laminarDefaultRun');
    const strictRun = cli('run', file, '--target', 'reference', ...strict);
    expect(strictRun.status).not.toBe(0);
    expect(strictRun.stderr + strictRun.stdout).toContain('[uncaught-error]');
    // Without strict, the check passes and the error is reported when it is thrown.
    const deferred = cli('run', file, '--target', 'reference');
    expect(deferred.status).not.toBe(0);
    expect(deferred.stderr + deferred.stdout).toContain('uncaught-error');
    expect(deferred.stderr + deferred.stdout).not.toContain('throws-mismatch');
});

it('preserves exact TypeScript integers when printing an application result', () => {
    const file = app('exact', 'Console.print("${9007199254740993}")');
    const result = cli('run', file, '--target', 'ts', '--ints', 'exact', ...strict);
    expect([result.status, result.stdout, result.stderr]).toEqual([0, '9007199254740993\n', '']);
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
            const result = cli('test', file, '--target', target, ...strict);
            expect(result.stderr).toBe('');
            expect(result.status).toBe(1);
            expect(result.stdout).toContain('output:\n    captured test output\n');
            expect(result.stdout).toContain('1 passed, 1 failed');
        },
        60_000,
    );
}

it('requires a unit result at the authored span and keeps standalone results with an explicit opt-out', () => {
    const file = app('unselected', plainFunctions);
    expect(
        cli('run', file, '--platform', testPlatformDirectory, '--target', 'reference', ...strict)
            .stdout,
    ).toBe('[25,15]\n');
    const rejected = cli('check', file, '--target', 'ts');
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toContain('required main interface');
    expect(rejected.stderr).toContain(':12:5');
    const unbound = cli('check', app('unbound', 'print("not ambient")'), '--target', 'ts');
    expect(unbound.status).toBe(1);
    expect(unbound.stderr).toContain('platform/unauthorized-operation');
});

it('allows an explicit import without colliding with the auto-import', () => {
    const file = app(
        'explicit',
        header + 'import host.Console\nfn main() { Console.print("explicit") }\n',
    );
    for (const flag of [[], ['--no-default-platform']]) {
        const result = cli('run', file, '--target', 'reference', ...strict, ...flag);
        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
        expect(result.stdout).toBe('explicit\n');
    }
});

it('checks a default-platform application without a target toolchain', () => {
    const file = app('tool-free', 'Console.print("checked")');
    for (const target of ['native', 'go', 'wasm32']) {
        const result = spawnSync(process.execPath, [command, 'check', file, '--target', target], {
            encoding: 'utf8',
            cwd: root,
            env: { ...process.env, PATH: root },
        });
        expect([result.status, result.stdout, result.stderr]).toEqual([0, `${file}: ok\n`, '']);
    }
});

it('keeps an authored local platform ahead of either default flag', () => {
    const file = join(import.meta.dir, '../../examples/platforms/hello-cli/main.lm');
    for (const flag of [[], ['--default-platform'], ['--no-default-platform']]) {
        const result = cli('check', file, '--target', 'ts', ...flag);
        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
    }
});

it('allows a silent application, including files with only definitions', () => {
    for (const [name, source] of [
        ['silent', '42\n()'],
        ['definitions', 'fn identity(x) { x }'],
    ] as const) {
        const file = app(name, source);
        for (const flag of [[], ['--default-platform']]) {
            const result = cli('run', file, '--target', 'reference', ...strict, ...flag);
            expect([result.status, result.stdout, result.stderr]).toEqual([0, '', '']);
        }
    }
});

it('does not mount an application contract for modules, published checks or C exports', () => {
    const module = app('Lib', 'type Lib := Int\nimpl Lib { fn value(Lib.(n)) { n } }');
    expect(cli('check', module).status).toBe(0);
    expect(cli('check', module, '--published').stderr).toContain('[inferred-export]');
    const pure = app('published', '42');
    expect(cli('check', pure, '--published').status).toBe(0);
    const library = app('library', 'inc :: (Int) => Int\nfn inc(x) { x + 1 }');
    const output = join(root, 'library.h');
    const emitted = cli('emit', library, '--export', 'inc', '--header', output, ...strict);
    expect(emitted.status).toBe(0);
    expect(emitted.stdout).not.toContain('app_run');
    expect(readFileSync(output, 'utf8')).toContain('laminar_inc');
});

it('diagnoses standalone-only flags instead of changing the selected platform', () => {
    const file = app('flags', 'Console.print("still an app")');
    for (const args of [
        ['run', file, '--time'],
        ['run', file, '--sanitize'],
        ['emit', file, '--specialize-lenses', '*'],
        ['emit', file, '--target', 'ts', '--runtime', './runtime'],
    ]) {
        const result = cli(...args);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('--no-default-platform');
    }
    expect(cli('emit', file, '--concrete').stdout).toContain('concrete-ir');
    expect(
        cli('run', file, '--target', 'js', '--adapter', 'laminar:default/ts-node').stderr,
    ).toContain('--adapter needs an assembled target');
    expect(cli('check', file, '--no-default-platform', '--default-platform').stderr).toContain(
        'Conflicting default platform flags',
    );
});

it('checks and runs the unflagged Hello starter using both playground engines', () => {
    const source = starterExamples.hello.source;
    const checked = checkPlaygroundSource(source);
    expect(checked.platform).toBe(true);
    expect(checkPlaygroundSource(header + source).platform).toBe(true);
    expect(checkPlaygroundSource('1', {}, false).platform).toBe(false);
    let output = '';
    const host = { stdout: (text: string) => (output += text) };
    expect(Number(executeTypedProgram(checked.program, host))).toBe(0);
    expect(output).toBe('Hello, world!\n');
    output = '';
    const compiled = compileTsJavaScript(checked.program, { suspending: true });
    const done = compiled.program.startProgram(host).next();
    expect(done.done).toBe(true);
    expect(Number(done.value)).toBe(0);
    expect(output).toBe('Hello, world!\n');
    const inspected = inspectSource(source, 'ts');
    expect(inspected.error).toBeUndefined();
    expect(inspected.code).toContain('Hello,');
});
