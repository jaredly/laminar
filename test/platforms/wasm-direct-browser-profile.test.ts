// Stage 3 phase 3: the `wasm-direct-browser` profile and its loader module.
//
// The same ABI-1 bridge and generated loader as `wasm-direct-node`, built as an embedded module a
// page imports. No browser runs here (phase 4 adds one): these tests pin the profile and target
// identities, the product shape, the browser-safe loader, and that the transcript matches the Node
// product of the same fixture.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    cpSync,
    existsSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackendDiagnostic, targetKey, wasmTarget } from '../../src/backend/target.ts';
import { wasm32Emscripten } from '../../src/backend/target.ts';
import {
    conventionsFor,
    isBrowserProfile,
    isCProfile,
    isDirectWasmProfile,
    isTsProfile,
    runArtifact,
    type BoundaryProfile,
    type CachePolicy,
} from '../../src/boundary/index.ts';
import {
    buildArtifact,
    contractCheckTarget,
    emitArtifact,
    prepareProject,
    profileForTarget,
    runProject,
    type PreparedPlatformProject,
} from '../../src/platform-project.ts';
import { requireImport } from '../../src/runtime-imports.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const examples = join(import.meta.dir, '../../examples/platforms');
const cliPath = join(import.meta.dir, '../../cli/laminar.ts');
const stepperApp = 'apps/counter/main.lm';
const noCache: CachePolicy = { mode: 'disabled' };
const throwingResolver = () => {
    throw Error('the direct Wasm profiles must not probe a toolchain');
};

const tempRoot = (label: string): string => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), `laminar-${label}-`)));
    roots.push(root);
    return root;
};
const tempDirectory = (label: string): string => join(tempRoot(label), 'out');

/** A private copy of the stepper package; reuse `root` to prepare the same sources again. */
function stepper(
    target: string,
    edit?: (adapters: any[]) => void,
    root = tempRoot('wasm-direct-browser'),
): PreparedPlatformProject {
    if (!existsSync(join(root, stepperApp)))
        cpSync(join(examples, 'stepper'), root, { recursive: true });
    if (edit) {
        const path = join(root, 'platform/platform.json');
        const json = JSON.parse(readFileSync(path, 'utf8'));
        edit(json.adapters);
        writeFileSync(path, JSON.stringify(json));
    }
    const file = join(root, stepperApp);
    return prepareProject({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target,
        typeErrors: 'strict',
    });
}

const build = (project: PreparedPlatformProject, destination: string, cache = noCache) =>
    buildArtifact(project, { destination, resolver: throwingResolver, cache });

const cli = (args: string[]) =>
    spawnSync(process.execPath, [cliPath, ...args], {
        encoding: 'utf8',
        env: { ...process.env, LAMINAR_ASSEMBLY_CACHE_DIR: tempDirectory('cli-cache') },
    });

describe('wasm-direct-browser: profile and target identity', () => {
    test('routing pins all four wasm spellings apart', () => {
        expect(profileForTarget('wasm')).toBe('wasm-direct-node');
        expect(profileForTarget('wasm-direct-browser')).toBe('wasm-direct-browser');
        expect(profileForTarget('wasm-browser')).toBe('wasm-browser');
        expect(profileForTarget('wasm32')).toBe('emscripten-node');
        expect(() => profileForTarget('wasm-direct')).toThrow(/wasm-direct-browser/);
    });

    test('profile predicates', () => {
        const browser: BoundaryProfile = 'wasm-direct-browser';
        expect(isBrowserProfile(browser)).toBe(true);
        expect(isDirectWasmProfile(browser)).toBe(true);
        expect(isCProfile(browser)).toBe(false);
        expect(isTsProfile(browser)).toBe(false);
        expect(isDirectWasmProfile('wasm-direct-node')).toBe(true);
        expect(isBrowserProfile('wasm-direct-node')).toBe(false);
        for (const other of ['wasm-browser', 'ts-browser', 'ts-node', 'c-native'] as const)
            expect(isDirectWasmProfile(other)).toBe(false);
        // Browser products are embedded and repeatable by default.
        expect(conventionsFor(browser).entryPolicy).toBe('repeatable');
    });

    test('the runtime identity keys the cache apart from every other wasm target', () => {
        const direct = wasmTarget({ runtime: 'wasm-direct-browser' });
        expect(direct.runtime).toBe('wasm-direct-browser');
        expect(direct.features).toEqual(['bulk-memory']);
        const keys = new Set([
            targetKey(direct),
            targetKey(wasmTarget()),
            targetKey(wasmTarget({ runtime: 'wasm-browser' })),
            targetKey(wasm32Emscripten('check-only', 'emscripten-browser')),
        ]);
        expect(keys.size).toBe(4);
        expect(contractCheckTarget('wasm-direct-browser')).toEqual(direct);
        // A browser page has no stdin: the feature is refused rather than ignored.
        expect(() => wasmTarget({ runtime: 'wasm-direct-browser', stdin: true })).toThrow(
            BackendDiagnostic,
        );
    });

    test('the browser runtime provides no native stdout or stdin', () => {
        // The Node runtime provides them; the page product refuses rather than discarding.
        for (const name of ['native/getInput', 'native/print']) {
            expect(() => requireImport(name, 'wasm', wasmTarget({ stdin: true }))).not.toThrow();
            expect(() =>
                requireImport(name, 'wasm', wasmTarget({ runtime: 'wasm-direct-browser' })),
            ).toThrow(/Runtime import \w+ (needs|has no)/);
        }
        expect(() =>
            requireImport('native/print', 'wasm', wasmTarget({ runtime: 'wasm-direct-browser' })),
        ).toThrow(/wasm-direct-browser runtime does not provide/);
    });

    test('a profile with a mismatched target fails validation by name', () => {
        const file = join(examples, 'stepper', stepperApp);
        const project = prepareProject({
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target: 'wasm-direct-browser',
            typeErrors: 'strict',
            // The node runtime is not the browser runtime.
            resolveTarget: () => wasmTarget(),
        });
        const result = project.validate();
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(result.diagnostics.map((d) => d.code)).toContain('boundary/profile-target');
    });
});

describe('wasm-direct-browser: embedded stepper product', () => {
    const expectedFiles = [
        'laminar_generated/program.wasm',
        'laminar_generated/loader.mjs',
        'laminar_generated/loader.d.ts',
        'laminar_generated/program-bindings.json',
        'build/recipe.json',
    ];

    test('prepare selects the browser adapter, the fixed target and an embedded product', () => {
        const project = stepper('wasm-direct-browser');
        expect(project.profile).toBe('wasm-direct-browser');
        expect(project.adapter.id).toBe('local:stepper/wasm-direct-browser');
        expect(project.product).toBe('embedded');
        expect(project.spec.target).toEqual(wasmTarget({ runtime: 'wasm-direct-browser' }));
        expect(project.spec.target.runtime).not.toBe(stepper('wasm').spec.target.runtime);
    });

    test('emit and build stage a browser-module with no launcher; run refuses', () => {
        const project = stepper('wasm-direct-browser');
        const emitted = emitArtifact(project, {
            destination: tempDirectory('browser-emit'),
            cache: noCache,
        });
        expect(emitted.description.state).toBe('emitted');
        expect(emitted.description.kind).toBe('browser-module');
        expect(emitted.description.profile).toBe('wasm-direct-browser');
        expect(emitted.description.execution).toBeUndefined();

        const destination = tempDirectory('browser-build');
        const built = build(project, destination);
        expect(built.description.state).toBe('built');
        expect(built.description.kind).toBe('browser-module');
        expect(built.description.execution).toBeUndefined();
        expect(built.files.map((file) => file.path)).toEqual(expect.arrayContaining(expectedFiles));
        expect(built.files.some((file) => file.role === 'executable')).toBe(false);
        expect(readFileSync(join(destination, 'host/wasm/index.mjs'), 'utf8')).not.toStartWith(
            '#!',
        );
        const recipe = JSON.parse(readFileSync(join(destination, 'build/recipe.json'), 'utf8'));
        expect(recipe.kind).toBe('wasm-direct-browser');
        expect(recipe.profile).toBe('wasm-direct-browser');
        expect(recipe.output).toBe('module');
        expect(recipe.executable).toBe('laminar_generated/loader.mjs');
        expect(() => runProject(project)).toThrow(/embedding host/);
        expect(runArtifact(built).ok).toBe(false);
    });

    test('a browser adapter declared executable is still a module, never launched', () => {
        const project = stepper('wasm-direct-browser', (adapters) => {
            adapters[1].product = 'executable';
            delete adapters[1].entryPolicy;
        });
        const artifact = build(project, tempDirectory('browser-exec'));
        expect(artifact.description.kind).toBe('browser-module');
        expect(artifact.files.some((file) => file.role === 'executable')).toBe(false);
    });

    test('target runtime and profile change the cache identity', () => {
        const shared = tempRoot('wasm-direct-browser-cache');
        const fingerprint = (target: string) => {
            const w = tempRoot('wasm-direct-browser-cache-out');
            return build(stepper(target, undefined, shared), join(w, 'out'), {
                mode: 'enabled',
                directory: join(w, 'cache'),
            }).assemblyFingerprint;
        };
        const browser = fingerprint('wasm-direct-browser');
        expect(fingerprint('wasm-direct-browser')).toBe(browser);
        expect(fingerprint('wasm')).not.toBe(browser);
    });

    test('emit and build are byte-reproducible', () => {
        const root = tempRoot('wasm-direct-browser-rep');
        const sha = (a: { files: readonly { path: string; sha256: string }[] }) =>
            a.files.map((file) => `${file.path} ${file.sha256}`);
        const one = build(stepper('wasm-direct-browser', undefined, root), tempDirectory('rep-a'));
        const two = build(stepper('wasm-direct-browser', undefined, root), tempDirectory('rep-b'));
        expect(sha(two)).toEqual(sha(one));
        expect(two.assemblyFingerprint).toBe(one.assemblyFingerprint);
    });

    test('the CLI emits and builds it; run is refused; the default platform has no browser host', () => {
        const root = tempRoot('wasm-direct-browser-cli');
        cpSync(join(examples, 'stepper'), root, { recursive: true });
        const file = join(root, stepperApp);
        const emitted = tempDirectory('browser-cli-emit');
        expect(cli(['emit', file, '--target', 'wasm-direct-browser', '-o', emitted]).status).toBe(
            0,
        );
        const destination = tempDirectory('browser-cli-build');
        const built = cli(['build', file, '--target', 'wasm-direct-browser', '-o', destination]);
        expect(built.status).toBe(0);
        expect(existsSync(join(destination, 'laminar_generated/loader.mjs'))).toBe(true);
        expect(cli(['run', file, '--target', 'wasm-direct-browser']).status).not.toBe(0);

        const plain = join(tempRoot('wasm-direct-browser-plain'), 'main.lm');
        writeFileSync(plain, 'Console.line("hi")\n');
        const refused = cli([
            'build',
            plain,
            '--target',
            'wasm-direct-browser',
            '-o',
            tempDirectory('x'),
        ]);
        expect(refused.status).not.toBe(0);
    });
});

describe('wasm-direct-browser: loader module', () => {
    const built = () => {
        const browserDir = tempDirectory('loader-browser');
        const nodeDir = tempDirectory('loader-node');
        build(stepper('wasm-direct-browser'), browserDir);
        build(stepper('wasm'), nodeDir);
        return { browserDir, nodeDir };
    };

    test('the browser loader touches no Node feature and has no stdin plumbing', () => {
        const { browserDir, nodeDir } = built();
        const source = readFileSync(join(browserDir, 'laminar_generated/loader.mjs'), 'utf8');
        for (const forbidden of [
            /\bimport\s*[({'"]/,
            /\brequire\b/,
            /\bprocess\b/,
            /\bBuffer\b/,
            /node:/,
            /\bfetch\b/,
            /options\.stdin/,
            /__dirname|__filename/,
        ])
            expect(source).not.toMatch(forbidden);
        expect(source).toContain('export function instantiate');
        expect(source).toContain('export default instantiate');
        const declarations = readFileSync(
            join(browserDir, 'laminar_generated/loader.d.ts'),
            'utf8',
        );
        expect(declarations).not.toContain('stdin');
        expect(declarations).toContain('export declare function instantiate');
        // The Node product keeps its stdin option, and (embedded) the same entry point.
        const node = readFileSync(join(nodeDir, 'laminar_generated/loader.mjs'), 'utf8');
        expect(node).toContain('options.stdin');
        expect(readFileSync(join(nodeDir, 'laminar_generated/loader.d.ts'), 'utf8')).toContain(
            'stdin',
        );
    });

    test('the loader runs in a global scope without process, require or Buffer', async () => {
        const { browserDir } = built();
        const source = readFileSync(join(browserDir, 'laminar_generated/loader.mjs'), 'utf8');
        // Evaluate the module body as a function whose Node globals are shadowed to throw, with
        // `export` rewritten into returned bindings.
        const body =
            source
                .replace(/^export (const|function|default)\b/gm, '$1')
                .replace(/^default instantiate;$/m, '') +
            '\nreturn { createProgram, instantiate, BRIDGE_VERSION };';
        const poisoned = ['process', 'require', 'Buffer', 'module', 'global', 'Bun', 'fetch'];
        const factory = new Function(...poisoned, `'use strict';\n${body}`) as (
            ...args: unknown[]
        ) => any;
        const loader = factory(...poisoned.map(() => undefined));
        const bytes = readFileSync(join(browserDir, 'laminar_generated/program.wasm'));
        const program = loader.instantiate(await WebAssembly.compile(bytes));
        expect(program.platformInit()).toBe(10n);
        expect(program.platformStep(10n, 'inc')).toEqual({ status: 'ok', value: 11n });
        expect(program.platformDescribe(11n)).toBe('state is 11');
    });

    test('bytes, ArrayBuffer and a compiled module give identical transcripts to the Node product', async () => {
        const { browserDir, nodeDir } = built();
        const transcript = async (dir: string) => {
            const loader = (await import(join(dir, 'laminar_generated/loader.mjs'))) as any;
            const bytes = readFileSync(join(dir, 'laminar_generated/program.wasm'));
            const compiled = await WebAssembly.compile(bytes);
            const out: unknown[] = [];
            for (const source of [bytes, new Uint8Array(bytes).buffer, compiled]) {
                const program = loader.instantiate(source);
                out.push(
                    program.platformInit(),
                    program.platformStep(10n, 'inc'),
                    program.platformStep(11n, 'double'),
                    program.platformStep(22n, 'reject'),
                    program.platformStep(22n, 'other'),
                    program.platformDescribe(22n),
                );
            }
            // Independent instances interleave without sharing state.
            const a = loader.default(compiled);
            const b = loader.createProgram(compiled, {});
            out.push(
                a.platformStep(1n, 'inc'),
                b.platformStep(5n, 'double'),
                a.platformStep(2n, 'inc'),
            );
            // A trap is permanent for that instance only.
            const trapped = loader.instantiate(compiled);
            let trap: any;
            try {
                trapped.platformStep(1n, 'x'.repeat(1024 * 1024));
            } catch (error) {
                trap = error;
            }
            out.push(trap?.status);
            let refused: any;
            try {
                trapped.platformInit();
            } catch (error) {
                refused = error;
            }
            out.push(refused?.status, loader.instantiate(compiled).platformInit());
            return out;
        };
        const browser = await transcript(browserDir);
        expect(browser).toEqual(await transcript(nodeDir));
        expect(browser).toContain('fatal');
        expect(browser).toContain('lifecycle');
    });

    test('rejects a source that is not bytes or a module', async () => {
        const { browserDir } = built();
        const loader = (await import(join(browserDir, 'laminar_generated/loader.mjs'))) as any;
        expect(() => loader.instantiate('program.wasm')).toThrow(/source must be/);
        expect(() => loader.instantiate(new Uint8Array([1, 2, 3]))).toThrow(/invalid WebAssembly/);
    });
});
