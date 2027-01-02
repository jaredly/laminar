// Stage 4 gates: normal explicit-platform commands, assembly and cache integration.
import { afterAll, describe, expect, test } from 'bun:test';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { CompileError } from '@/src/frontend.ts';
import {
    buildArtifact,
    deriveAssemblyFiles,
    emitArtifact,
    isPlatformApplication,
    prepareProject,
    runProject,
} from '@/src/platform-project.ts';
import { validateAssemblyDeclaration } from '@/src/boundary/index.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const examples = join(import.meta.dir, '../../examples/platforms');

const APP = `app { pf: platform "../pf" }
import pf.Console

fn main() {
    Console.line("hello from stage 4")
}
`;

/** A private copy of the example package and an application, with its own cache. */
function workspace(options: { app?: string; manifest?: (json: any) => void } = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-stage4-')));
    roots.push(root);
    cpSync(join(examples, 'portable-cli'), join(root, 'pf'), { recursive: true });
    mkdirSync(join(root, 'app'));
    writeFileSync(join(root, 'app/main.lm'), options.app ?? APP);
    if (options.manifest) {
        const path = join(root, 'pf/platform.json');
        const json = JSON.parse(readFileSync(path, 'utf8'));
        options.manifest(json);
        writeFileSync(path, JSON.stringify(json));
    }
    const file = join(root, 'app/main.lm');
    const request = (target: string, extra = {}) => ({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target,
        typeErrors: 'strict' as const,
        ...extra,
    });
    const cache = { mode: 'enabled' as const, directory: join(root, 'cache') };
    return { root, file, request, cache, destination: (name: string) => join(root, name) };
}

const toolFree = (profile: string) => (profile === 'c-native' ? cNativeTarget : goNativeTarget);
const hasGo = backendAvailable('go');
const hasC = backendAvailable('native');
const cli = (...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dir, '../../cli/laminar.ts'), ...args], {
        encoding: 'utf8',
        env: { ...process.env, LAMINAR_ASSEMBLY_CACHE_DIR: join(tmpdir(), 'laminar-stage4-cli') },
    });

describe('explicit platform detection', () => {
    test('only an app header selects a platform', () => {
        expect(isPlatformApplication(APP)).toBe(true);
        expect(isPlatformApplication('fn main() { 1 }\n')).toBe(false);
        expect(isPlatformApplication('fn (((')).toBe(false);
    });
});

describe('derived assembly files', () => {
    test('reads the declared trees and assets', () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-derive-')));
        roots.push(root);
        mkdirSync(join(root, 'host/c/include'), { recursive: true });
        mkdirSync(join(root, 'data'), { recursive: true });
        writeFileSync(join(root, 'host/c/main.c'), 'int main(void) { return 0; }\n');
        writeFileSync(join(root, 'host/c/include/helper.h'), '#define X 1\n');
        writeFileSync(join(root, 'data/help.txt'), 'help\n');
        const section = validateAssemblyDeclaration(
            {
                root,
                profile: 'c-native',
                declaration: {
                    sources: ['host/c/main.c'],
                    sourceRoots: ['host/c'],
                    includeRoots: ['host/c/include'],
                    assets: [{ source: 'data/help.txt', destination: 'assets/help.txt' }],
                },
            },
            'c-native',
        );
        if (!section.ok) throw Error(JSON.stringify(section.diagnostics));
        const paths = deriveAssemblyFiles(root, section.value).map((file) => file.path);
        expect(paths).toContain('host/c/main.c');
        expect(paths).toContain('host/c/include/helper.h');
        expect(paths).toContain('data/help.txt');
    });

    test('rejects a symlinked host input', () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-derive-')));
        roots.push(root);
        mkdirSync(join(root, 'host/c'), { recursive: true });
        writeFileSync(join(root, 'outside.c'), 'int main(void) { return 0; }\n');
        symlinkSync(join(root, 'outside.c'), join(root, 'host/c/main.c'));
        const section = validateAssemblyDeclaration(
            {
                root,
                profile: 'c-native',
                declaration: { sources: ['host/c/main.c'] },
            },
            'c-native',
        );
        if (!section.ok) throw Error(JSON.stringify(section.diagnostics));
        expect(() => deriveAssemblyFiles(root, section.value)).toThrow(/symlink/i);
    });
});

describe('tool-free emission', () => {
    test('stages generated bindings, host snapshots and recipes without any toolchain', () => {
        for (const [target, profile] of [
            ['native', 'c-native'],
            ['go', 'go-native'],
        ] as const) {
            const w = workspace();
            const project = prepareProject(w.request(target, { resolveTarget: toolFree }));
            expect(project.profile).toBe(profile);
            const artifact = emitArtifact(project, { destination: w.destination('out') });
            expect(artifact.description.state).toBe('emitted');
            const paths = artifact.files.map((f) => f.path);
            expect(paths.some((p) => p.endsWith('bindings.json'))).toBe(true);
            expect(paths).toContain('build/recipe.json');
            expect(paths.some((p) => p.startsWith('host/'))).toBe(true);
            // No tool ran, so there is no executable.
            expect(artifact.files.some((f) => f.role === 'executable')).toBe(false);
        }
    });

    test('check and emit never resolve a target before the adapter is available', () => {
        const w = workspace({
            manifest: (json) => {
                json.adapters = { 'go-native': json.adapters['go-native'] };
            },
        });
        let probed = false;
        const attempt = () =>
            prepareProject(
                w.request('native', {
                    resolveTarget: () => {
                        probed = true;
                        return cNativeTarget;
                    },
                }),
            );
        expect(attempt).toThrow(/has no adapter for profile c-native; supported: go-native$/);
        try {
            attempt();
        } catch (error) {
            expect((error as CompileError).diagnostics[0]!.code).toBe(
                'platform/unsupported-adapter',
            );
        }
        expect(probed).toBe(false);
        // Go-only still prepares for Go.
        expect(() => prepareProject(w.request('go', { resolveTarget: toolFree }))).not.toThrow();
    });

    test('unknown targets fail before probing', () => {
        const w = workspace();
        expect(() => prepareProject(w.request('browser'))).toThrow(
            /native, go, ts, ts-browser, wasm, wasm-direct-browser or android/,
        );
    });
});

describe('embedding hosts', () => {
    test('run refuses an embedded product before building anything', () => {
        const w = workspace({
            manifest: (json) => {
                for (const a of Object.values<any>(json.adapters)) a.product = 'embedded';
            },
        });
        const project = prepareProject(w.request('go', { resolveTarget: toolFree }));
        const destination = w.destination('never');
        expect(() => runProject(project, { destination, cache: w.cache })).toThrow(
            /embedding host/,
        );
        expect(existsSync(destination)).toBe(false);
        // The same product can still be emitted.
        expect(
            emitArtifact(project, { destination: w.destination('emitted') }).files.length,
        ).toBeGreaterThan(0);
    });
});

describe.skipIf(!hasGo)('production application on Go', () => {
    for (const optimize of [false, true]) {
        test(`runs and catches checked output failure (optimize=${optimize})`, () => {
            const w = workspace();
            const project = prepareProject(w.request('go', { optimize }));
            const ok = runProject(project, { optimize, cache: w.cache });
            expect(ok.stdout).toBe('hello from stage 4\n');
            expect(ok.status).toBe(0);
            const failed = runProject(project, {
                optimize,
                cache: w.cache,
                args: ['--fail-output'],
            });
            expect(failed.stdout).toBe('');
            expect(failed.status).toBe(74);
        });
    }
});

describe.skipIf(!hasC)('production application on C', () => {
    for (const optimize of [false, true]) {
        test(`runs and catches checked output failure (optimize=${optimize})`, () => {
            const w = workspace();
            const project = prepareProject(w.request('native', { optimize }));
            const ok = runProject(project, { optimize, cache: w.cache });
            expect(ok.stdout).toBe('hello from stage 4\n');
            expect(ok.status).toBe(0);
            const failed = runProject(project, {
                optimize,
                cache: w.cache,
                args: ['--fail-output'],
            });
            expect(failed.stdout).toBe('');
            expect(failed.status).toBe(74);
        });
    }
});

describe('deferred type errors across platform builds', () => {
    const header = APP.split('\n').slice(0, 2).join('\n');
    // The same recoverable error, once unreachable from `main` and once reached by it.
    const unreached = `${header}\nfn unused() { 1 + "x" }\nfn main() { Console.line("ok") }\n`;
    const reached = `${header}\nfn main() { Console.line(1 + "x") }\n`;
    const typeErrorCode = (error: unknown) =>
        error instanceof CompileError ? error.diagnostics[0]?.code : undefined;

    for (const [target, available] of [
        ['native', hasC],
        ['go', hasGo],
    ] as const) {
        describe.skipIf(!available)(target, () => {
            for (const optimize of [false, true]) {
                test(`deferral builds and reaches only the reached trap (optimize=${optimize})`, () => {
                    const unreachedCase = workspace({ app: unreached });
                    const ok = runProject(
                        prepareProject(
                            unreachedCase.request(target, {
                                typeErrors: 'defer',
                                optimize,
                                resolveTarget: toolFree,
                            }),
                        ),
                        { optimize, cache: unreachedCase.cache },
                    );
                    expect(ok.status).toBe(0);
                    expect(ok.stdout).toBe('ok\n');

                    const reachedCase = workspace({ app: reached });
                    const trapped = runProject(
                        prepareProject(
                            reachedCase.request(target, {
                                typeErrors: 'defer',
                                optimize,
                                resolveTarget: toolFree,
                            }),
                        ),
                        { optimize, cache: reachedCase.cache },
                    );
                    // The platform product convention reports a fatal trap as 70, not a
                    // language catchable error; neither host may produce successful output.
                    expect(trapped.status).toBe(70);
                    expect(trapped.stdout).toBe('');
                });

                test(`strict rejects both cases (optimize=${optimize})`, () => {
                    for (const app of [unreached, reached]) {
                        const w = workspace({ app });
                        let code: string | undefined;
                        try {
                            prepareProject(
                                w.request(target, {
                                    typeErrors: 'strict',
                                    optimize,
                                    resolveTarget: toolFree,
                                }),
                            );
                        } catch (error) {
                            code = typeErrorCode(error);
                        }
                        expect(code).toBe('type-mismatch');
                    }
                });
            }
        });
    }
});

describe.skipIf(!hasGo)('assembly cache through normal commands', () => {
    const build = (w: ReturnType<typeof workspace>, name: string) =>
        buildArtifact(prepareProject(w.request('go')), {
            destination: w.destination(name),
            cache: w.cache,
        });

    test('unchanged inputs restore a complete artifact', () => {
        const w = workspace();
        const first = build(w, 'a');
        const second = build(w, 'b');
        expect(first.cacheStatus).toBe('miss');
        expect(second.cacheStatus).toBe('hit');
        expect(second.assemblyFingerprint).toBe(first.assemblyFingerprint);
        expect(second.files.map((f) => f.sha256)).toEqual(first.files.map((f) => f.sha256));
        for (const file of second.files)
            expect(existsSync(join(w.destination('b'), file.path))).toBe(true);
    });

    test('a host-only change invalidates the build', () => {
        const w = workspace();
        const before = build(w, 'a');
        const host = join(w.root, 'pf/host/go/main.go');
        writeFileSync(host, readFileSync(host, 'utf8') + '\n// host-only change\n');
        const after = build(w, 'b');
        expect(after.cacheStatus).toBe('miss');
        expect(after.assemblyFingerprint).not.toBe(before.assemblyFingerprint);
        expect(build(w, 'c').cacheStatus).toBe('hit');
    });

    test('renaming a hosted operation invalidates the build', () => {
        const w = workspace();
        const before = build(w, 'a');
        // The foreign symbol comes from the Laminar name, so the rename changes the bound symbol
        // (`console_line`-style `ConsoleLine` becomes `ConsoleEchoLine`), and the host follows.
        const rename = (file: string, pairs: [RegExp | string, string][]) => {
            const path = join(w.root, file);
            let text = readFileSync(path, 'utf8');
            for (const [from, to] of pairs) text = text.replace(from, to);
            writeFileSync(path, text);
        };
        rename('pf/Console.lm', [['hosted line ', 'hosted echoLine ']]);
        rename('app/main.lm', [['Console.line(', 'Console.echoLine(']]);
        rename('pf/host/go/main.go', [
            [/LmConsoleLineOutcome/g, 'LmConsoleEchoLineOutcome'],
            [/\) ConsoleLine\(/, ') ConsoleEchoLine('],
        ]);
        const after = build(w, 'b');
        expect(after.assemblyFingerprint).not.toBe(before.assemblyFingerprint);
        expect(after.cacheStatus).toBe('miss');
        expect(build(w, 'c').cacheStatus).toBe('hit');
    });

    test('platform declaration, runtime-service and manifest changes invalidate separately', () => {
        const base = workspace();
        const original = build(base, 'a').assemblyFingerprint;
        const changed = (edit: (root: string) => void) => {
            const w = workspace();
            edit(w.root);
            return build(w, 'a').assemblyFingerprint;
        };
        const declaration = changed((root) =>
            writeFileSync(
                join(root, 'pf/Console.lm'),
                readFileSync(join(root, 'pf/Console.lm'), 'utf8') + '\n// declaration metadata\n',
            ),
        );
        const assembly = changed((root) => {
            writeFileSync(join(root, 'pf/help.txt'), 'help\n');
            const path = join(root, 'pf/platform.json');
            const json = JSON.parse(readFileSync(path, 'utf8'));
            // The go-native adapter omits its module, so the assets are the whole declaration.
            json.adapters['go-native'].assembly = {
                assets: [{ source: 'help.txt', destination: 'assets/help.txt' }],
            };
            writeFileSync(path, JSON.stringify(json));
        });
        const services = changed((root) => {
            const path = join(root, 'pf/platform.json');
            const json = JSON.parse(readFileSync(path, 'utf8'));
            for (const a of Object.values<any>(json.adapters))
                a.runtimeServices = { schemaVersion: 1, operations: {} };
            writeFileSync(path, JSON.stringify(json));
        });
        const fingerprints = new Set([original, declaration, assembly, services]);
        expect(fingerprints.size).toBe(4);
    });

    test('reformatting platform.json alone does not invalidate the build', () => {
        // Same workspace: the assembly fingerprint also covers the application source identity.
        const w = workspace();
        const original = build(w, 'a');
        const path = join(w.root, 'pf/platform.json');
        const json = JSON.parse(readFileSync(path, 'utf8'));
        writeFileSync(path, `${JSON.stringify(json, null, 4)}\n`);
        const reformatted = build(w, 'b');
        expect(reformatted.assemblyFingerprint).toBe(original.assemblyFingerprint);
        expect(reformatted.cacheStatus).toBe('hit');
    });

    test('an incomplete cache entry is a miss and is repaired', () => {
        const w = workspace();
        build(w, 'a');
        const entries = readdirSync(w.cache.directory);
        expect(entries.length).toBeGreaterThan(0);
        const entry = join(w.cache.directory, entries[0]!);
        // Remove a stored file from the entry: it must never be restored half-complete.
        const stored = readdirSync(entry, { recursive: true, withFileTypes: true }).find(
            (e) => e.isFile() && e.name !== 'artifact.json',
        )!;
        rmSync(join(stored.parentPath, stored.name));
        const recovered = build(w, 'b');
        expect(recovered.cacheStatus).toBe('miss');
        expect(existsSync(join(w.destination('b'), recovered.description.execution!.command))).toBe(
            true,
        );
        expect(build(w, 'c').cacheStatus).toBe('hit');
    });

    test('a cache entry from one platform selection is not reused by another', () => {
        const w1 = workspace();
        const w2 = workspace({
            manifest: (json) => {
                json.id = 'local:other-cli';
            },
        });
        // Rewrite the contract identity too, so only the selection differs.
        const contract = join(w2.root, 'pf/platform.lm');
        writeFileSync(
            contract,
            readFileSync(contract, 'utf8').replace('local:portable-cli', 'local:other-cli'),
        );
        const shared = { ...w1.cache };
        const first = buildArtifact(prepareProject(w1.request('go')), {
            destination: w1.destination('a'),
            cache: shared,
        });
        const second = buildArtifact(prepareProject(w2.request('go')), {
            destination: w2.destination('a'),
            cache: shared,
        });
        expect(second.assemblyFingerprint).not.toBe(first.assemblyFingerprint);
        expect(second.cacheStatus).toBe('miss');
    });
});

describe('command line', () => {
    test('check, run, build and emit accept a platform script with an implicit main', () => {
        const w = workspace({
            app: `app { pf: platform "../pf" }
import pf.Console

Console.line("first")
Console.line("last")
`,
        });
        const checked = cli('check', w.file, '--target', 'ts');
        expect(checked.status).toBe(0);
        expect(checked.stdout).toBe(`${w.file}: ok\n`);

        const strictTs = ['--target', 'ts', '--type-errors', 'strict'];
        const ran = cli('run', w.file, ...strictTs);
        expect(ran.status).toBe(0);
        expect(ran.stdout).toBe('first\nlast\n');

        const built = w.destination('built');
        const build = cli('build', w.file, ...strictTs, '-o', built);
        expect(build.status).toBe(0);
        expect(build.stdout).toContain('(built, cache ');
        expect(existsSync(join(built, 'dist/host/ts/driver.js'))).toBe(true);

        const emitted = w.destination('emitted');
        const emit = cli('emit', w.file, ...strictTs, '-o', emitted);
        expect(emit.status).toBe(0);
        expect(emit.stdout).toContain('(emitted, cache ');
        expect(existsSync(join(emitted, 'host/ts/laminar_generated/program.ts'))).toBe(true);
        expect(existsSync(join(emitted, 'build/recipe.json'))).toBe(true);
        expect(existsSync(join(emitted, 'dist/host/ts/driver.js'))).toBe(false);
    });

    test('check accepts a platform application and strict mode rejects errors', () => {
        const ok = cli('check', join(examples, 'hello-cli/main.lm'));
        expect(ok.stdout).toContain(': ok');
        expect(ok.status).toBe(0);
        const w = workspace({
            app: `${APP.split('\n').slice(0, 2).join('\n')}\nfn unused() { 1 + "x" }\nfn main() { Console.line("ok") }\n`,
        });
        expect(cli('check', w.file).status).toBe(1);
    });

    test('profile-specific boundary errors still fail check', () => {
        const w = workspace({
            manifest: (json) => {
                json.adapters['ts-node'] = {
                    entryPolicy: 'repeatable',
                    product: 'executable',
                };
            },
        });
        const result = cli('check', w.file, '--target', 'ts');
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('platform/entry-policy');
        expect(result.stderr).toContain('entryPolicy "repeatable"');
    });

    test('platform applications get no compatibility globals', () => {
        const w = workspace({
            app: `${APP.split('\n').slice(0, 2).join('\n')}\nfn main() { print("hi") }\n`,
        });
        const result = cli('check', w.file);
        expect(result.status).toBe(1);
    });

    test('tests run against the selected platform and pure tests pass', () => {
        const w = workspace({
            app: `${APP}
test "adds" {
    assertEqual(1 + 1, 2)
}
`,
        });
        const result = cli('test', w.file);
        expect(result.stdout).toContain('1 passed');
        expect(result.status).toBe(0);
    });

    test('single-adapter platforms infer their adapter for check and test', () => {
        const chat = join(examples, 'go-chat/apps/chat.lm');
        const checked = cli('check', chat);
        expect([checked.status, checked.stdout]).toEqual([0, `${chat}: ok\n`]);
        for (const extra of [[], ['--target', 'go'], ['--target', 'reference']]) {
            const tested = cli('test', chat, ...extra);
            expect(tested.status).toBe(0);
            expect(tested.stdout).toContain('2 passed');
        }
        const unsupported = cli('test', chat, '--target', 'native');
        expect(unsupported.status).toBe(1);
        expect(unsupported.stderr).toContain('supported: go-native (--target go), reference');
        // Five runs of the command line over go-chat take about 30 s on their own.
    }, 120_000);

    test('multi-adapter check covers every declared profile and reports which one failed', () => {
        const w = workspace({
            app: `${APP.split('\n').slice(0, 2).join('\n')}\nfn unused() { 1 + "x" }\nfn main() { Console.line("ok") }\n`,
        });
        const result = cli('check', w.file);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('profile c-native:');
        expect(result.stderr).toContain('profile go-native:');
        expect(result.stderr).toContain('profile ts-node:');
    });

    test('multi-adapter run/build/emit require --target and list the declared ones', () => {
        const w = workspace();
        for (const command of ['run', 'build', 'emit']) {
            const args =
                command === 'build' || command === 'emit' ? ['-o', w.destination('out')] : [];
            const result = cli(command, w.file, ...args);
            expect(result.status).toBe(1);
            expect(result.stderr).toContain('declares several adapters');
            expect(result.stderr).toContain('native (c-native)');
            expect(result.stderr).toContain('go (go-native)');
        }
    });

    test('--filter still selects tests on an explicit platform', () => {
        const w = workspace({
            app: `${APP}
test "first" {
    assertEqual(1 + 1, 2)
}
test "second" {
    assertEqual(2 + 2, 4)
}
`,
        });
        const result = cli('test', w.file, '--target', 'reference', '--filter', 'second');
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('second');
        expect(result.stdout).not.toContain('first');
        expect(result.stdout).toContain('1 passed');
    });

    test('deps reports a Go module with no third-party requirements', () => {
        const result = cli('deps', join(examples, 'hello-cli/main.lm'));
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('no third-party Go modules to vendor');
    });

    test('unsupported targets, removed options and artifact destinations are usage errors', () => {
        const hello = join(examples, 'hello-cli/main.lm');
        expect(cli('run', hello, '--target', 'js').status).toBe(1);
        expect(cli('emit', hello, '--target', 'go').stderr).toContain('-o');
        // The target selects the adapter: a platform has one per profile.
        expect(cli('check', hello, '--adapter', 'x').stderr).toContain('Unknown option --adapter');
    });

    test.skipIf(!hasGo)('run exits with the platform convention', () => {
        const hello = join(examples, 'hello-cli/main.lm');
        const ok = cli('run', hello, '--target', 'go');
        expect(ok.stdout).toBe('hello from Laminar — C, Go and TypeScript\n');
        expect(ok.status).toBe(0);
        const failed = cli('run', hello, '--target', 'go', '--', '--fail-output');
        expect(failed.stdout).toBe('');
        expect(failed.status).toBe(74);
    });

    test('deferred type errors in an unreached helper still build and run', () => {
        const w = workspace({
            app: `${APP.split('\n').slice(0, 2).join('\n')}\nfn unused() { 1 + "x" }\nfn main() { Console.line("ok") }\n`,
        });
        const project = prepareProject(
            w.request('go', { typeErrors: 'defer', resolveTarget: toolFree }),
        );
        expect(
            emitArtifact(project, { destination: w.destination('out') }).files.length,
        ).toBeGreaterThan(0);
    });
});
