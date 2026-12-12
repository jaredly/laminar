// Phase 4 gates: a TypeScript host/driver (including tasks) and Emscripten Node as a separate
// deployment environment, while unsupported environments fail before any tool runs.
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
} from '../../src/platform-project.ts';
import { tsTarget, wasm32Emscripten } from '../../src/backend/target.ts';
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
const wasm = () => wasm32Emscripten('test');
const portableTargets = [
    ...(hasC ? [['native', 'c-native', () => cNativeTarget] as const] : []),
    ...(hasGo ? [['go', 'go-native', () => goNativeTarget] as const] : []),
    ['ts', 'ts-node', ts] as const,
];

describe('profile selection', () => {
    test('maps supported targets and rejects environments that are not advertised', () => {
        expect(profileForTarget('native')).toBe('c-native');
        expect(profileForTarget('wasm32')).toBe('emscripten-node');
        expect(profileForTarget('go')).toBe('go-native');
        expect(profileForTarget('ts')).toBe('ts-node');
        expect(profileForTarget('ts-browser')).toBe('ts-browser');
        expect(profileForTarget('wasm-browser')).toBe('wasm-browser');
        for (const unsupported of ['browser', 'web'])
            expect(() => profileForTarget(unsupported)).toThrow(/native, wasm32, go, ts/);
    });

    test('an unsupported profile in the manifest is a config error, not a tool failure', () => {
        const w = workspace('portable-cli', APP);
        const manifest = join(w.root, 'pf/platform.json');
        const json = JSON.parse(readFileSync(manifest, 'utf8'));
        json.adapters[0].profile = 'deno-web';
        writeFileSync(manifest, JSON.stringify(json));
        expect(() => prepareProject(w.request('ts', { resolveTarget: ts }))).toThrow(
            /Invalid local platform contract/,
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
        expect(paths).toContain('laminar_generated/program.ts');
        expect(paths).toContain('build/recipe.json');
        expect(emitted.recipe.kind).toBe('ts-node');
        expect(emitted.recipe.profile).toBe('ts-node');
        expect(emitted.recipe.executable).toBe('dist/host/ts/driver.js');
        expect(
            emitted.files.find((file) => file.path === 'laminar_generated/program.ts')!.text,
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
    spawn(fn () { sleep(20)
        chanSend(slowSender, 2) })
    spawn(fn () { chanSend(fastSender, 1) })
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

    test('main-task completion drops a spawned task that still waits', () => {
        const w = workspace(
            'async-cli',
            app(`
    let ch = chanNew()
    spawn(fn () {
        let _ = chanRecv(ch)
        try { Console.line("never") } catch { OutputFailed -> () }
    })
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
    spawn(fn () { chanSend(ch, 1) })
    let _ = chanRecv(ch)`),
        );
        expect(() => prepareProject(w.request('ts', { resolveTarget: ts }))).toThrow();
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

    test('runs top-level expressions and waits for a spawned task', () => {
        const result = runScript(`Console.line("start")
{
    let ch = chanNew()
    let sender = dup(~ch)
    spawn(fn () {
        sleep(5)
        chanSend(sender, 42)
    })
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

describe('wider backend environments', () => {
    test('an unadvertised environment fails before the target is resolved', () => {
        const w = workspace('portable-cli', APP);
        let probed = false;
        const attempt = () =>
            prepareProject(
                w.request('wasm32', {
                    resolveTarget: () => {
                        probed = true;
                        return wasm32Emscripten('test');
                    },
                }),
            );
        expect(attempt).toThrow(
            /Select exactly one adapter|has no adapter for|platform\/unsupported-adapter/,
        );
        expect(probed).toBe(false);
    });

    test('an adapter can select Emscripten Node without sharing native products', () => {
        const w = workspace('portable-cli', APP);
        const manifest = join(w.root, 'pf/platform.json');
        const json = JSON.parse(readFileSync(manifest, 'utf8'));
        const native = json.adapters.find((adapter: any) => adapter.profile === 'c-native');
        json.adapters = [
            {
                ...native,
                id: 'local:portable-cli/emscripten-node',
                profile: 'emscripten-node',
            },
        ];
        writeFileSync(manifest, JSON.stringify(json));
        const project = prepareProject(w.request('wasm32', { resolveTarget: wasm }));
        expect(project.profile).toBe('emscripten-node');
        const emitted = emitProject(project);
        expect(emitted.recipe.kind).toBe('c-native');
        expect(emitted.recipe.profile).toBe('emscripten-node');
        expect(emitted.recipe.executable).toBe('bin/program.js');
    });
});
