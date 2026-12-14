// Phase 1c gate: the real `portable-cli` package on the direct Wasm backend.
//
// These tests use the checked example package and application (no duplicated platform source).
// They prove `check`/`emit`/`build`/`run` through the normal project pipeline, the authored
// `.mjs` host, the declared-error and host-fault exit paths, cache reproducibility, boundary
// validation, and that building/emitting needs no foreign compiler (only Node to run the host).
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wasmTarget } from '../../src/backend/target.ts';
import { runArtifact, type CachePolicy } from '../../src/boundary/index.ts';
import { checkWasmWireSubset } from '../../src/boundary/validate.ts';
import type { SignatureCheck } from '../../src/boundary/transfer.ts';
import type { BoundaryDiagnostic, WireTypeGraph } from '../../src/boundary/types.ts';
import { CompileError } from '../../src/frontend.ts';
import {
    buildArtifact,
    emitArtifact,
    prepareProject,
    runProject,
    type PreparedPlatformProject,
} from '../../src/platform-project.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const examples = join(import.meta.dir, '../../examples/platforms');
const helloFile = join(examples, 'hello-cli/main.lm');
const helloText = readFileSync(helloFile, 'utf8');
const helloLine = 'hello from Laminar — C, Go and TypeScript';
const cliPath = join(import.meta.dir, '../../cli/laminar.ts');
const noCache: CachePolicy = { mode: 'disabled' };
const throwingResolver = () => {
    throw Error('the direct Wasm profile must not probe a toolchain');
};

const tempRoot = (label: string): string => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), `laminar-${label}-`)));
    roots.push(root);
    return root;
};

const tempDirectory = (label: string): string => join(tempRoot(label), 'out');

const defaultApp = `app { pf: platform "../pf" }
import pf.Console

Console.line("${helloLine}")
`;

/** A private copy of the example package and an application, with its own destination/cache. */
function workspace(options: { app?: string; host?: string; manifest?: (json: any) => void } = {}) {
    const root = tempRoot('wasm-direct-e2e');
    const packageRoot = join(root, 'pf');
    cpSync(join(examples, 'portable-cli'), packageRoot, { recursive: true });
    mkdirSync(join(root, 'app'));
    const file = join(root, 'app/main.lm');
    writeFileSync(file, options.app ?? defaultApp);
    if (options.host) writeFileSync(join(packageRoot, 'host/wasm/host.mjs'), options.host);
    if (options.manifest) {
        const path = join(packageRoot, 'platform.json');
        const json = JSON.parse(readFileSync(path, 'utf8'));
        options.manifest(json);
        writeFileSync(path, JSON.stringify(json));
    }
    const request = (extra: Record<string, unknown> = {}) => ({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target: 'wasm',
        typeErrors: 'strict' as const,
        ...extra,
    });
    return {
        root,
        packageRoot,
        file,
        request,
        hostPath: join(packageRoot, 'host/wasm/host.mjs'),
        destination: (name: string) => join(root, name),
        cache: (name = 'cache'): CachePolicy => ({
            mode: 'enabled',
            directory: join(root, name),
        }),
    };
}

const prepare = (w: ReturnType<typeof workspace>, extra: Record<string, unknown> = {}) =>
    prepareProject(w.request(extra));

const build = (
    project: PreparedPlatformProject,
    destination: string,
    options: { optimize?: boolean; cache?: CachePolicy } = {},
) =>
    buildArtifact(project, {
        destination,
        resolver: throwingResolver,
        cache: options.cache ?? noCache,
        ...(options.optimize !== undefined ? { optimize: options.optimize } : {}),
    });

const cli = (args: string[], options: { cache?: string; path?: string } = {}) =>
    spawnSync(process.execPath, [cliPath, ...args], {
        encoding: 'utf8',
        env: {
            ...process.env,
            LAMINAR_ASSEMBLY_CACHE_DIR: options.cache ?? tempDirectory('cli-cache'),
            ...(options.path !== undefined ? { PATH: options.path } : {}),
        },
    });

describe('wasm-direct-node: real portable-cli package', () => {
    test('check selects the wasm adapter and the fixed direct Wasm target', () => {
        const project = prepareProject({
            file: helloFile,
            text: helloText,
            sourceId: helloFile,
            target: 'wasm',
            typeErrors: 'strict',
            mode: 'dual',
        });
        expect(project.profile).toBe('wasm-direct-node');
        expect(project.adapter.id).toBe('local:portable-cli/wasm-direct-node');
        expect(project.product).toBe('executable');
        expect(project.spec.target).toEqual(wasmTarget());
        expect(project.spec.target.abi).toBe('wasm');
        expect(project.spec.target.runtime).toBe('wasm-node');
        expect(project.spec.target.toolchain.compiler).toBe('laminar-wasm');
    });

    test('emit stages the binary, loader and authored host without running it', () => {
        const project = prepareProject({
            file: helloFile,
            text: helloText,
            sourceId: helloFile,
            target: 'wasm',
            typeErrors: 'strict',
            mode: 'dual',
        });
        const destination = tempDirectory('emit');
        const artifact = emitArtifact(project, { destination, cache: noCache });
        expect(artifact.description.state).toBe('emitted');
        expect(artifact.description.execution).toBeUndefined();

        const paths = artifact.files.map((file) => file.path);
        expect(paths).toEqual(
            expect.arrayContaining([
                'laminar_generated/program.wasm',
                'laminar_generated/loader.mjs',
                'laminar_generated/loader.d.ts',
                'laminar_generated/program-bindings.json',
                'build/recipe.json',
                'host/wasm/driver.mjs',
                'host/wasm/host.mjs',
            ]),
        );
        expect(
            WebAssembly.validate(readFileSync(join(destination, 'laminar_generated/program.wasm'))),
        ).toBe(true);
        const recipe = JSON.parse(readFileSync(join(destination, 'build/recipe.json'), 'utf8'));
        expect(recipe.kind).toBe('wasm-direct-node');
        expect(recipe.output).toBe('executable');
        expect(recipe.bridgeVersion).toBe(2);
        expect(recipe.executable).toBe('host/wasm/driver.mjs');
    });

    for (const optimize of [false, true]) {
        test(`build and run the example (optimize=${optimize})`, () => {
            const project = prepareProject({
                file: helloFile,
                text: helloText,
                sourceId: helloFile,
                target: 'wasm',
                typeErrors: 'strict',
                mode: 'dual',
            });
            const built = build(project, tempDirectory(`built-${optimize}`), { optimize });
            expect(built.description.state).toBe('built');
            expect(built.description.kind).toBe('node-script');

            const ok = runArtifact(built);
            expect(ok.ok).toBe(true);
            if (!ok.ok) return;
            expect(ok.status).toBe(0);
            expect(ok.stdout).toBe(`${helloLine}\n`);
            expect(ok.stderr).toBe('');

            const failed = runArtifact(built, { args: ['--fail-output'] });
            expect(failed.ok).toBe(true);
            if (!failed.ok) return;
            expect(failed.status).toBe(74);
            expect(failed.stdout).toBe('');
            expect(failed.stderr).toBe('');
        });
    }
});

describe('wasm-direct-node: normal commands', () => {
    test('check, emit, build, run and the checked failure all behave', () => {
        const cache = tempDirectory('cli-cache');
        const check = cli(['check', helloFile, '--target', 'wasm'], { cache });
        expect(check.status).toBe(0);
        expect(check.stdout).toBe(`${helloFile}: ok\n`);

        const emitted = join(tempRoot('cli-emit'), 'artifact');
        const emit = cli(['emit', helloFile, '--target', 'wasm', '-o', emitted], { cache });
        expect(emit.status).toBe(0);
        expect(existsSync(join(emitted, 'laminar_generated/program.wasm'))).toBe(true);
        expect(existsSync(join(emitted, 'build/recipe.json'))).toBe(true);

        const built = join(tempRoot('cli-build'), 'artifact');
        const buildResult = cli(['build', helloFile, '--target', 'wasm', '-o', built], { cache });
        expect(buildResult.status).toBe(0);
        expect(existsSync(join(built, 'artifact.json'))).toBe(true);

        const run = cli(['run', helloFile, '--target', 'wasm'], { cache });
        expect(run.status).toBe(0);
        expect(run.stdout).toBe(`${helloLine}\n`);
        expect(run.stderr).toBe('');

        const failed = cli(['run', helloFile, '--target', 'wasm', '--', '--fail-output'], {
            cache,
        });
        expect(failed.status).toBe(74);
        expect(failed.stdout).toBe('');
        expect(failed.stderr).toBe('');
    });

    test('build and run need only Node on PATH, never a C/Go/TS compiler', () => {
        const node = Bun.which('node');
        // Without a Node binary there is no way to execute the authored host; say so loudly
        // rather than silently passing the no-compiler check.
        if (!node) throw Error('these tests need Node on PATH to run the authored host');
        const bin = tempRoot('minimal-path');
        symlinkSync(realpathSync(node), join(bin, 'node'));
        const cache = tempDirectory('minimal-cache');

        // Bun runs the CLI through its absolute path, so the CLI does not need PATH. The
        // driver's `#!/usr/bin/env node` shebang finds the single symlink.
        const run = cli(['run', helloFile, '--target', 'wasm'], { cache, path: bin });
        expect(run.status).toBe(0);
        expect(run.stdout).toBe(`${helloLine}\n`);

        const built = join(tempRoot('minimal-build'), 'artifact');
        const buildResult = cli(['build', helloFile, '--target', 'wasm', '-o', built], {
            cache,
            path: bin,
        });
        expect(buildResult.status).toBe(0);
        expect(existsSync(join(built, 'laminar_generated/program.wasm'))).toBe(true);
        expect(existsSync(join(built, 'host/wasm/driver.mjs'))).toBe(true);
    });
});

describe('wasm-direct-node: outcomes', () => {
    test('a thrown host implementation is a fatal host fault: exit 70, no stdout', () => {
        const w = workspace({ host: `export function line() { throw new Error('boom'); }\n` });
        const built = build(prepare(w), w.destination('built'));
        const run = runArtifact(built);
        expect(run.ok).toBe(true);
        if (!run.ok) return;
        expect(run.status).toBe(70);
        expect(run.stdout).toBe('');
        expect(run.stderr).toContain('boom');

        // The same artifact through the normal CLI reports the platform convention.
        const viaCli = cli(['run', w.file, '--target', 'wasm']);
        expect(viaCli.status).toBe(70);
        expect(viaCli.stdout).toBe('');
        expect(viaCli.stderr).toContain('boom');
    });

    test('emit never imports or evaluates the authored host module', () => {
        const sideEffect = 'emit-side-effect.txt';
        const w = workspace({
            host: `import { writeFileSync } from 'node:fs';
writeFileSync(new URL('./${sideEffect}', import.meta.url), 'imported');
throw new Error('the host module must not be imported by emit');
export function line() { return { status: 'ok', value: null }; }
`,
        });
        const destination = w.destination('emitted');
        const emitted = emitArtifact(prepare(w), { destination, cache: noCache });
        expect(emitted.description.state).toBe('emitted');
        // Neither the package copy nor the staged artifact shows an import side effect.
        expect(existsSync(join(w.packageRoot, 'host/wasm', sideEffect))).toBe(false);
        expect(existsSync(join(destination, 'host/wasm', sideEffect))).toBe(false);
    });

    test('strict check rejects an unreached type error while a deferred run still succeeds', () => {
        const w = workspace({
            app: `app { pf: platform "../pf" }
import pf.Console

fn unused() { 1 + "x" }

fn main() { Console.line("ok") }
`,
        });
        let code: string | undefined;
        try {
            prepare(w);
        } catch (error) {
            code = error instanceof CompileError ? error.diagnostics[0]?.code : undefined;
        }
        expect(code).toBe('type-mismatch');

        const deferred = prepare(w, { typeErrors: 'defer' });
        const run = runProject(deferred, { resolver: throwingResolver, cache: noCache });
        expect(run.status).toBe(0);
        expect(run.stdout).toBe('ok\n');
    });
});

describe('wasm-direct-node: reproducibility and validation', () => {
    test('the cache hits on identical inputs and misses after a host change', () => {
        const w = workspace();
        const cache = w.cache();
        const first = build(prepare(w), w.destination('cache-a'), { cache });
        expect(first.cacheStatus).toBe('miss');
        const second = build(prepare(w), w.destination('cache-b'), { cache });
        expect(second.cacheStatus).toBe('hit');
        expect(second.assemblyFingerprint).toBe(first.assemblyFingerprint);

        // Behavioural host change: prefix every line. The copied package is the app's package.
        const original = readFileSync(w.hostPath, 'utf8');
        const changed = original.replace('`${text}\\n`', '`[host] ${text}\\n`');
        expect(changed).not.toBe(original);
        writeFileSync(w.hostPath, changed);
        const third = build(prepare(w), w.destination('cache-c'), { cache });
        expect(third.cacheStatus).toBe('miss');
        expect(third.assemblyFingerprint).not.toBe(first.assemblyFingerprint);
        const run = runArtifact(third);
        expect(run.ok).toBe(true);
        if (!run.ok) return;
        expect(run.status).toBe(0);
        expect(run.stdout).toBe(`[host] ${helloLine}\n`);
    });

    test('a copied artifact directory still runs: descriptor and host paths are relative', () => {
        const w = workspace();
        const built = build(prepare(w), w.destination('built'));
        const copied = w.destination('copied');
        cpSync(built.root, copied, { recursive: true });
        const run = runArtifact(built.description, { root: copied });
        expect(run.ok).toBe(true);
        if (!run.ok) return;
        expect(run.status).toBe(0);
        expect(run.stdout).toBe(`${helloLine}\n`);
    });

    test('an adapter ABI version other than 1 is rejected before any host runs', () => {
        const w = workspace({
            manifest: (json) => {
                json.adapters.find(
                    (adapter: any) => adapter.profile === 'wasm-direct-node',
                ).abiVersion = 2;
            },
        });
        const project = prepare(w);
        // Adapter selection and source checking succeed; boundary validation refuses the ABI.
        const validated = project.validate();
        expect(validated.ok).toBe(false);
        if (!validated.ok) expect(validated.diagnostics[0]?.code).toBe('boundary/unsupported-abi');

        const destination = w.destination('abi');
        expect(() => build(project, destination)).toThrow(/unsupported-abi|ABI 1/);
        expect(existsSync(destination)).toBe(false);
    });

    // The whole declared operation inventory is checked, including operations the application
    // never calls. (The CLI's `check` command only checks the source/contract; the boundary plan
    // is validated by `project.validate()` and therefore by `emit`/`build`.) Each refusal below
    // adds an unused hosted declaration to the copied package and names the offending position.

    const addHostedOperation = (
        w: ReturnType<typeof workspace>,
        declaration: string,
        name: string,
    ) => {
        const consolePath = join(w.packageRoot, 'Console.lm');
        writeFileSync(
            consolePath,
            readFileSync(consolePath, 'utf8').replace(
                '    hosted line :: (String) ={OutputError, !Stdout}> ()\n',
                `    hosted line :: (String) ={OutputError, !Stdout}> ()\n${declaration}`,
            ),
        );
        const manifestPath = join(w.packageRoot, 'platform.json');
        const json = JSON.parse(readFileSync(manifestPath, 'utf8'));
        json.adapters.find((adapter: any) => adapter.profile === 'wasm-direct-node').operations[
            name
        ] = name.split('.').pop();
        writeFileSync(manifestPath, JSON.stringify(json));
    };

    test('a hosted operation with a List position is rejected at boundary validation', () => {
        // A guest `List` is a nil/cons chain; stage 3 (ABI 2) owns crossing it.
        const w = workspace();
        addHostedOperation(
            w,
            '    hosted putList :: (List(Int)) ={!Stdout}> ()\n',
            'Console.putList',
        );
        const project = prepare(w);
        const validated = project.validate();
        expect(validated.ok).toBe(false);
        if (!validated.ok) {
            expect(validated.diagnostics[0]?.code).toBe('boundary/wasm-wire-list');
            expect(validated.diagnostics[0]?.message).toContain(
                'Console.putList parameter 0 is a List position',
            );
        }
        const destination = w.destination('wire-list');
        expect(() => emitArtifact(project, { destination, cache: noCache })).toThrow(
            /wasm-wire-list/,
        );
        expect(existsSync(destination)).toBe(false);
    });

    test('a hosted operation with a recursive nominal is rejected at boundary validation', () => {
        const w = workspace();
        addHostedOperation(
            w,
            '    type Tree := {value: Int, kids: List(Tree)}\n    hosted putTree :: (Tree) ={!Stdout}> ()\n',
            'Console.putTree',
        );
        const project = prepare(w);
        const validated = project.validate();
        expect(validated.ok).toBe(false);
        if (!validated.ok) {
            expect(validated.diagnostics[0]?.code).toBe('boundary/wasm-wire-recursive');
            expect(validated.diagnostics[0]?.message).toContain(
                'Console.putTree parameter 0 is a recursive nominal type',
            );
        }
        const destination = w.destination('wire-recursive');
        expect(() => emitArtifact(project, { destination, cache: noCache })).toThrow(
            /wasm-wire-recursive/,
        );
        expect(existsSync(destination)).toBe(false);
    });

    test('a resource declaration is rejected by name at boundary validation', () => {
        // At the profile's ABI 1 the transfer layer refuses a resource first
        // (`boundary/resource-abi`). This case pins the bridge's own diagnostic by selecting
        // ABI 2, which authorizes the resource for resolution while the profile check refuses
        // the ABI independently; the wire walk must still name the resource itself.
        const w = workspace();
        writeFileSync(
            join(w.packageRoot, 'Socket.lm'),
            `import Console

type resource Socket

impl Socket {
    hosted use :: (~Socket) ={!Console.Stdout}> ()
}
`,
        );
        const manifestPath = join(w.packageRoot, 'platform.json');
        const json = JSON.parse(readFileSync(manifestPath, 'utf8'));
        json.modules.push('Socket');
        const adapter = json.adapters.find((entry: any) => entry.profile === 'wasm-direct-node');
        adapter.abiVersion = 2;
        adapter.operations['Socket.use'] = 'use';
        writeFileSync(manifestPath, JSON.stringify(json));
        const contractPath = join(w.packageRoot, 'platform.lm');
        writeFileSync(
            contractPath,
            readFileSync(contractPath, 'utf8').replace(
                'exposes [Console, Driver]',
                'exposes [Console, Driver, Socket]',
            ),
        );

        const project = prepare(w, { mode: 'dual' });
        const validated = project.validate();
        expect(validated.ok).toBe(false);
        if (!validated.ok) {
            const codes = validated.diagnostics.map((entry) => entry.code);
            expect(codes).toContain('boundary/unsupported-abi');
            expect(codes).toContain('boundary/wasm-wire-resource');
            expect(
                validated.diagnostics.find((entry) => entry.code === 'boundary/wasm-wire-resource')
                    ?.message,
            ).toContain('Socket.use parameter 0 is a resource');
        }
    });

    test('the retained unsupported-wire fallback names any other shape', () => {
        // Every shape the transfer layer admits on this profile now has its own diagnostic or
        // is accepted, so no pipeline signature can still reach the generic fallback; pin it
        // with a hand-built wire graph instead.
        const graph: WireTypeGraph = {
            nodes: new Map([
                ['x', { id: 'x', shape: { tag: 'opaque', nominalId: 'Handle' } }],
                ['u', { id: 'u', shape: { tag: 'unit' } }],
            ]),
            order: ['x', 'u'],
            components: [['x'], ['u']],
            cyclic: new Set<string>(),
        };
        const check: SignatureCheck = {
            diagnostics: [],
            graph,
            containers: new Map(),
            wire: { parameters: ['x'], result: 'u' },
            errors: { cases: [] },
        };
        const diagnostics: BoundaryDiagnostic[] = [];
        checkWasmWireSubset(
            'operation',
            '@probe/Console.lm@Console.put',
            check,
            undefined,
            diagnostics,
        );
        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]?.code).toBe('boundary/wasm-wire-unsupported');
        expect(diagnostics[0]?.message).toContain(
            'Console.put parameter 0 has unsupported wire kind opaque',
        );
    });
});
