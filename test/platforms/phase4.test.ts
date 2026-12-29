// Phase 4 gates: a TypeScript host/driver (including tasks) and portable deployment environments,
// while unsupported environments fail before any tool runs.
import { afterAll, describe, expect, test } from 'bun:test';
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    emitProject,
    prepareProject,
    profileForTarget,
    runProject,
} from '@/src/platform-project.ts';
import { tsTarget } from '@/src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const examples = join(import.meta.dir, '../../examples/platforms');
const hasC = backendAvailable('native');
const hasGo = backendAvailable('go');

function workspace(platform: string, app: string, name = 'main.lm') {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-phase4-')));
    roots.push(root);
    cpSync(join(examples, platform), join(root, 'pf'), { recursive: true });
    mkdirSync(join(root, 'app'), { recursive: true });
    writeFileSync(join(root, 'app', name), app);
    const file = join(root, 'app', name);
    return {
        root,
        file,
        request: (target: string, extra: object = {}) => ({
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target,
            typeErrors: 'strict' as const,
            ...extra,
        }),
        destination: (name: string) => join(root, name),
    };
}

const APP = `app { pf: platform "../pf" }
import pf.Console

fn main() {
    Console.line("hello from phase 4 — ünïcode")
}
`;

const ts = () => tsTarget('test');
const portableTargets = [
    ...(hasC ? [['native', 'c-native', () => cNativeTarget] as const] : []),
    ...(hasGo ? [['go', 'go-native', () => goNativeTarget] as const] : []),
    ['ts', 'ts-node', ts] as const,
];

describe('profile selection', () => {
    test('maps supported targets and rejects environments that are not advertised', () => {
        expect(profileForTarget('native')).toBe('c-native');
        expect(profileForTarget('go')).toBe('go-native');
        expect(profileForTarget('ts')).toBe('ts-node');
        expect(profileForTarget('ts-browser')).toBe('ts-browser');
        for (const unsupported of ['browser', 'web'])
            expect(() => profileForTarget(unsupported)).toThrow(/native, go, ts/);
    });

    test('an unsupported profile in the manifest is a config error, not a tool failure', () => {
        const w = workspace('portable-cli', APP);
        const manifest = join(w.root, 'pf/platform.json');
        const json = JSON.parse(readFileSync(manifest, 'utf8'));
        json.adapters['deno-web'] = {};
        writeFileSync(manifest, JSON.stringify(json));
        expect(() => prepareProject(w.request('ts', { resolveTarget: ts }))).toThrow(
            /Unknown profile "deno-web" in "adapters"; expected one of c-native, /,
        );
    });

    test('a platform with entries needs its entry.lm', () => {
        const w = workspace('portable-cli', APP);
        rmSync(join(w.root, 'pf/entry.lm'));
        expect(() => prepareProject(w.request('ts', { resolveTarget: ts }))).toThrow(
            `Cannot read platform entry source ${join(w.root, 'pf/entry.lm')}`,
        );
    });
});

describe('TypeScript host and driver', () => {
    for (const optimize of [false, true]) {
        test(`runs the shared application and checked failure (optimize=${optimize})`, () => {
            const w = workspace('portable-cli', APP);
            const project = prepareProject(w.request('ts', { resolveTarget: ts, optimize }));
            expect(project.profile).toBe('ts-node');
            const ok = runProject(project, { optimize, cache: { mode: 'disabled' } });
            expect(ok.stdout).toBe('hello from phase 4 — ünïcode\n');
            expect(ok.status).toBe(0);
            const failed = runProject(project, {
                optimize,
                cache: { mode: 'disabled' },
                args: ['--fail-output'],
            });
            expect(failed.stdout).toBe('');
            expect(failed.status).toBe(74);
        });
    }

    test('emits a TypeScript program, host snapshot and ts-node recipe without a toolchain', () => {
        const w = workspace('portable-cli', APP);
        const emitted = emitProject(prepareProject(w.request('ts', { resolveTarget: ts })));
        const paths = emitted.files.map((file) => file.path);
        expect(paths).toContain('host/ts/laminar_generated/program.ts');
        expect(paths).toContain('build/recipe.json');
        expect(emitted.recipe.profile).toBe('ts-node');
        expect(emitted.recipe.executable).toBe('dist/host/ts/driver.js');
        expect(
            emitted.files.find((file) => file.path === 'host/ts/laminar_generated/program.ts')!
                .text,
        ).toMatch(/export function platformRun\(\)/);
    });

    test('the same contract preserves output and checked errors across native, Go and TS', () => {
        for (const [target, profile, resolveTarget] of portableTargets) {
            const w = workspace('portable-cli', APP);
            const project = prepareProject(w.request(target, { resolveTarget }));
            expect(project.profile).toBe(profile);
            const ok = runProject(project, { cache: { mode: 'disabled' } });
            expect(ok.stdout).toBe('hello from phase 4 — ünïcode\n');
            expect(ok.status).toBe(0);
            const failed = runProject(project, {
                cache: { mode: 'disabled' },
                args: ['--fail-output'],
            });
            expect(failed.stdout).toBe('');
            expect(failed.status).toBe(74);
        }
    });
});

describe('a TypeScript platform with tasks', () => {
    const app = (body: string) => `app { pf: platform "../pf" }\n\nfn main() {\n${body}\n}\n`;

    test('yielding, ordering and shutdown of an outstanding task', () => {
        const w = workspace(
            'async-cli',
            app(`
    let slow = chanNew()
    let fast = chanNew()
    let slowSender = dup(~slow)
    let fastSender = dup(~fast)
    Task.detach(~async (fn () { sleep(20)
        chanSend(slowSender, 2) })())
    Task.detach(~async chanSend(fastSender, 1))
    Console.line("\${chanRecv(fast)}")
    Console.line("\${chanRecv(slow)}")`),
        );
        const project = prepareProject(w.request('ts', { resolveTarget: ts }));
        const result = runProject(project, { cache: { mode: 'disabled' } });
        expect(result.status).toBe(0);
        expect(result.stdout).toBe('1\n2\n');
    });

    test('a completion failure becomes the fatal product exit', () => {
        const w = workspace(
            'async-cli',
            app(`
    let ch = chanNew()
    chanRecv(ch)`),
        );
        const project = prepareProject(w.request('ts', { resolveTarget: ts }));
        const result = runProject(project, { cache: { mode: 'disabled' } });
        expect(result.status).toBe(70);
        expect(result.stdout).toBe('');
        expect(result.stderr).toMatch(/Every task is blocked/);
    });

    test('main-task completion drops a detached task that still waits', () => {
        const w = workspace(
            'async-cli',
            app(`
    let ch = chanNew()
    Task.detach(~async (fn () {
        let _ = chanRecv(ch)
        let _ = try { Console.line("never") } catch { OutputFailed -> () }
        ()
    })())
    sleep(5)
    Console.line("main finished")`),
        );
        const project = prepareProject(w.request('ts', { resolveTarget: ts }));
        const result = runProject(project, { cache: { mode: 'disabled' } });
        expect(result.status).toBe(0);
        expect(result.stdout).toBe('main finished\n');
    });

    test('unbound task slots in a non-task adapter fail during checking', () => {
        const w = workspace(
            'portable-cli',
            app(`
    let ch = chanNew()
    Task.detach(~async chanSend(ch, 1))
    let _ = chanRecv(ch)
    ()`),
        );
        expect(() => prepareProject(w.request('ts', { resolveTarget: ts }))).toThrow(
            'does not grant chanNew',
        );
    });
});

describe('an operation of a TypeScript host that is declared `!Async`', () => {
    test('is not performed by a cancelled task, except in a cleanup', () => {
        const w = workspace(
            'portable-cli',
            `app { pf: platform "../pf" }
import pf.Console

fn say(text) { try { Console.line(text) } catch { OutputFailed -> () } }
fn open(mut name: String) ~{
    lens held <- name
    say("close \${held}")
}
fn work() {
    let x = ~open("x")
    say("not reached")
}
fn main() {
    let done = ~async say("done")
    Task.await(~done)
    let t = ~async work()
    Task.cancel(~t)
    say("after")
}
`,
        );
        for (const name of ['Console.lm', 'Driver.lm', 'entry.lm', 'platform.lm']) {
            const path = join(w.root, 'pf', name);
            const text = readFileSync(path, 'utf8');
            writeFileSync(path, text.replaceAll(/!((?:Console\.)?Stdout)}>/g, '!$1, !Async}>'));
        }
        // The entry waits now, so it gives a promise.
        const driver = join(w.root, 'pf/host/ts/driver.ts');
        const text = readFileSync(driver, 'utf8');
        expect(text).toContain('process.exitCode = platformRun();');
        writeFileSync(driver, text.replace('= platformRun()', '= await platformRun()'));
        for (const optimize of [false, true]) {
            const project = prepareProject(w.request('ts', { resolveTarget: ts, optimize }));
            const result = runProject(project, { optimize, cache: { mode: 'disabled' } });
            expect(result).toEqual({ status: 0, stdout: 'done\nclose x\nafter\n', stderr: '' });
        }
    });
});

const script = (body: string) => `app { pf: platform "../pf" }\n\n${body}\n`;

describe('portable-cli implicit main', () => {
    for (const [target, profile, resolveTarget] of portableTargets) {
        test(`${target}: runs the script and preserves the checked and fatal exits`, () => {
            const w = workspace('portable-cli', script('import pf.Console\nConsole.line("hello")'));
            const project = prepareProject(w.request(target, { resolveTarget }));
            expect(project.profile).toBe(profile);
            const ok = runProject(project, { cache: { mode: 'disabled' } });
            expect(ok.stdout).toBe('hello\n');
            expect(ok.status).toBe(0);

            const extra = workspace(
                'portable-cli',
                script('import pf.Console\nConsole.line("before")\nthrow Boom'),
            );
            const deferred = prepareProject(
                extra.request(target, { resolveTarget, typeErrors: 'defer' }),
            );
            const cache = { mode: 'enabled' as const, directory: extra.destination('cache') };
            // A checked output failure takes the typed path even with Boom in the inferred row.
            const checked = runProject(deferred, { cache, args: ['--fail-output'] });
            expect(checked.stdout).toBe('');
            expect(checked.status).toBe(74);

            const fatal = runProject(deferred, { cache });
            expect(fatal.stdout).toStartWith('before\n');
            expect(fatal.status).toBe(target === 'ts' ? 70 : 1);
            expect(target === 'ts' ? fatal.stderr : fatal.stdout).toContain('Boom');
        });
    }
});

describe('async-cli implicit main', () => {
    function runScript(body: string, typeErrors: 'strict' | 'defer' = 'strict') {
        const w = workspace('async-cli', script(body));
        const project = prepareProject(w.request('ts', { resolveTarget: ts, typeErrors }));
        return runProject(project, { cache: { mode: 'disabled' } });
    }

    test('runs top-level expressions and waits for a task', () => {
        const result = runScript(`Console.line("start")
{
    let ch = chanNew()
    let sender = dup(~ch)
    Task.detach(~async (fn () {
        sleep(5)
        chanSend(sender, 42)
    })())
    Console.line("\${chanRecv(ch)}")
}`);
        expect(result.stdout).toBe('start\n42\n');
        expect(result.status).toBe(0);
    });

    test('the driver still handles a checked OutputFailed', () => {
        const result = runScript('Console.line("before")\nthrow OutputFailed');
        expect(result.stdout).toBe('before\n');
        expect(result.status).toBe(74);
    });

    test('an extra error in defer mode still reaches the host fatal exit', () => {
        const result = runScript('Console.line("before")\nthrow Boom', 'defer');
        expect(result.stdout).toBe('before\n');
        expect(result.stderr).toContain('Boom');
        expect(result.status).toBe(70);
    });
});
