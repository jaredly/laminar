// Stage 6 of docs/done/platforms-plan-phase5.md: one corpus, every adapter. C, Go, ts-browser and
// (when Emscripten is installed) wasm-browser consume `image-draw-corpus.ts` and must agree on
// configuration validation, pixels and bounds behavior, ordinary and optimized, with strict and
// deferred type errors, and with repeated draws where the product is repeatable.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    buildArtifact,
    prepareProject,
    type PlatformProjectRequest,
} from '../../src/platform-project.ts';
import { runArtifact } from '../../src/boundary/index.ts';
import { detectTarget } from '../../src/backend/host.ts';
import { tsTarget, wasm32Emscripten } from '../../src/backend/target.ts';
import { CompileError } from '../../src/frontend.ts';
import { backendAvailable } from '../backend/backends.ts';
import {
    MAIN,
    SETTINGS,
    baseConfig,
    cliInvalid,
    createWorkspace,
    decodePng,
    pojoInvalid,
    surface,
    validCases,
} from './image-draw-corpus.ts';

setDefaultTimeout(600_000);

const hasC = backendAvailable('native');
const hasGo = backendAvailable('go');
const hasWasm = spawnSync('emcc', ['--version']).status === 0;

const sha = (bytes: Uint8Array | Buffer) => createHash('sha256').update(bytes).digest('hex');

const workspaces: string[] = [];
afterAll(() => {
    for (const root of workspaces.splice(0)) rmSync(root, { recursive: true, force: true });
});

const main = createWorkspace();
workspaces.push(main.root);

const resolvers = {
    native: () => detectTarget('native'),
    go: () => detectTarget('go'),
    'ts-browser': () => tsTarget('phase5-conformance', { features: ['browser'] }),
    'wasm-browser': () => wasm32Emscripten('phase5-conformance', 'emscripten-browser'),
} as const;
type Adapter = keyof typeof resolvers;

const request = (
    target: Adapter,
    workspace = main,
    typeErrors: 'strict' | 'defer' = 'strict',
): PlatformProjectRequest => ({
    file: workspace.file,
    text: workspace.text,
    sourceId: workspace.file,
    target,
    typeErrors,
    mode: 'dual',
    resolveTarget: resolvers[target],
});

function diagnosticCodes(workspace: typeof main, target: Adapter, typeErrors: 'strict' | 'defer') {
    try {
        prepareProject(request(target, workspace, typeErrors));
        return 'ok';
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.diagnostics.map((d) => d.code).join(',');
    }
}

// ---------------------------------------------------------------------------------------------
// Contract checking is adapter-independent and toolchain-free.

describe('contract acceptance is adapter independent', () => {
    const adapters = Object.keys(resolvers) as Adapter[];

    it('resolves the same Config identity, member and fingerprint for every adapter', () => {
        const resolved = adapters.map((adapter) =>
            prepareProject(request(adapter)).resolvedSchemas.map((s) => ({
                written: s.written,
                identity: s.identity,
                member: s.member,
                fingerprint: s.fingerprint,
            })),
        );
        for (const one of resolved) expect(one).toEqual(resolved[0]!);
        expect(resolved[0]!.map((s) => s.written)).toEqual(['Config']);
    });

    for (const typeErrors of ['strict', 'defer'] as const) {
        const scenarios: [
            string,
            Parameters<typeof createWorkspace>[0],
            (codes: string) => void,
        ][] = [
            [
                'a missing schema',
                { settings: SETTINGS.replace('    derive schema\n', '') },
                (c) => expect(c).not.toBe('ok'),
            ],
            [
                'an unsupported field',
                {
                    settings: SETTINGS.replace(
                        '    title: String = "image",',
                        '    title: String = "image",\n    callback: () ={![]}> Int,',
                    ),
                },
                // Strict checking stops at the declaration; deferral reaches the contract check.
                (c) => expect(c).toMatch(/schema-unsupported|platform\/schema-invalid/),
            ],
        ];
        for (const [name, options, check] of scenarios) {
            it(`rejects ${name} identically under ${typeErrors} checking`, () => {
                const workspace = createWorkspace(options);
                workspaces.push(workspace.root);
                const codes = adapters.map((adapter) =>
                    diagnosticCodes(workspace, adapter, typeErrors),
                );
                for (const one of codes) {
                    check(one);
                    expect(one).toBe(codes[0]!);
                }
            });
        }
    }

    it('defers an unrelated type error and rejects it under strict checking, per adapter', () => {
        const workspace = createWorkspace({
            main: MAIN.replace(
                'fn main(config, ~canvas) {',
                'fn unused() { 1 + "x" }\n\nfn main(config, ~canvas) {',
            ),
        });
        workspaces.push(workspace.root);
        for (const adapter of adapters) {
            expect([adapter, diagnosticCodes(workspace, adapter, 'defer')]).toEqual([
                adapter,
                'ok',
            ]);
            expect(diagnosticCodes(workspace, adapter, 'strict')).toContain('type-mismatch');
        }
    });
});

// ---------------------------------------------------------------------------------------------
// Native executables.

const nativeBuilds = new Map<string, ReturnType<typeof buildArtifact>>();
function nativeBuild(target: 'native' | 'go', optimize: boolean) {
    const key = `${target}:${optimize}`;
    let built = nativeBuilds.get(key);
    if (!built) {
        built = buildArtifact(prepareProject(request(target)), {
            destination: join(main.root, `build-${target}-${optimize ? 'o' : 'd'}`),
            optimize,
            cache: { mode: 'disabled' },
        });
        nativeBuilds.set(key, built);
    }
    return built;
}

function runNative(
    artifact: ReturnType<typeof buildArtifact>,
    label: string,
    args: readonly string[],
) {
    const output = join(main.root, `${label}.png`);
    rmSync(output, { force: true });
    const result = runArtifact(artifact, {
        args: [...args],
        environment: { ...process.env, LAMINAR_IMAGE_OUTPUT: output },
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
    return {
        status: result.status,
        stderr: result.stderr ?? '',
        png: existsSync(output) ? readFileSync(output) : undefined,
    };
}

/** Decoded native pixels, keyed by case; the browser pixel hash must match them. */
const nativePixelHashes = new Map<string, string>();

for (const [label, target] of [
    ['c-native', 'native'],
    ['go-native', 'go'],
] as const) {
    describe.skipIf(target === 'native' ? !hasC : !hasGo)(`${label} conformance`, () => {
        for (const optimize of [false, true]) {
            const mode = optimize ? 'optimized' : 'ordinary';

            it(`draws the corpus with agreed pixels (${mode})`, () => {
                const artifact = nativeBuild(target, optimize);
                for (const entry of validCases) {
                    const run = runNative(
                        artifact,
                        `${label}-${mode}-${entry.name.replace(/\s/g, '-')}`,
                        entry.args,
                    );
                    expect([entry.name, run.status, run.stderr]).toEqual([entry.name, 0, '']);
                    expect([entry.name, sha(run.png!)]).toEqual([entry.name, entry.pngHash]);
                    const pixels = sha(decodePng(run.png!));
                    // C and Go, ordinary and optimized, decode to one pixel buffer per case.
                    const known = nativePixelHashes.get(entry.name);
                    if (known) expect([entry.name, pixels]).toEqual([entry.name, known]);
                    nativePixelHashes.set(entry.name, pixels);
                    expect([entry.name, pixels]).toEqual([entry.name, entry.pixelHash]);
                }
            });

            it(`reports the corpus validation codes and draws nothing (${mode})`, () => {
                const artifact = nativeBuild(target, optimize);
                for (const entry of cliInvalid()) {
                    const run = runNative(
                        artifact,
                        `${label}-${mode}-${entry.name.replace(/\s/g, '-')}`,
                        entry.args!,
                    );
                    expect([entry.name, run.status, run.stderr]).toEqual([
                        entry.name,
                        2,
                        `${entry.cli}\n`,
                    ]);
                    expect(run.png).toBeUndefined();
                }
            });

            it(`is stable across repeated one-shot runs (${mode})`, () => {
                // The native products are single-entry per process; a second process starts clean.
                const artifact = nativeBuild(target, optimize);
                const entry = validCases[0]!;
                const first = runNative(artifact, `${label}-${mode}-again-1`, entry.args);
                const second = runNative(artifact, `${label}-${mode}-again-2`, entry.args);
                expect(sha(first.png!)).toBe(sha(second.png!));
            });
        }
    });
}

// ---------------------------------------------------------------------------------------------
// Browser products.

type DrawResult = { ok: boolean; kind?: string; errors?: { code: string; path: string[] }[] };
type Driver = { draw(target: ReturnType<typeof surface>['target'], config: unknown): DrawResult };

const summary = (result: DrawResult) =>
    result.ok ? 'ok' : (result.errors ?? []).map((e) => `${e.code}:${e.path.join('.')}`).join(',');

const loaders: Record<'ts-browser' | 'wasm-browser', () => Promise<Driver>> = {
    'ts-browser': async () => {
        const destination = join(main.root, 'build-ts-browser');
        buildArtifact(prepareProject(request('ts-browser')), {
            destination,
            cache: { mode: 'disabled' },
        });
        return await import(pathToFileURL(join(destination, 'dist/host/ts-browser/index.js')).href);
    },
    'wasm-browser': async () => {
        const destination = join(main.root, 'build-wasm-browser');
        buildArtifact(prepareProject(request('wasm-browser')), {
            destination,
            cache: { mode: 'disabled' },
        });
        const module = await import(pathToFileURL(join(destination, 'dist/index.js')).href);
        return await module.createImageDraw();
    },
};
const drivers = new Map<string, Promise<Driver>>();
const driverFor = (label: 'ts-browser' | 'wasm-browser') => {
    let driver = drivers.get(label);
    if (!driver) drivers.set(label, (driver = loaders[label]()));
    return driver;
};

for (const label of ['ts-browser', 'wasm-browser'] as const) {
    describe.skipIf(label === 'wasm-browser' && !hasWasm)(`${label} conformance`, () => {
        it('draws the corpus to the agreed pixel hashes', async () => {
            const driver = await driverFor(label);
            for (const entry of validCases) {
                const { pixels, target } = surface();
                expect([entry.name, driver.draw(target, entry.config).ok]).toEqual([
                    entry.name,
                    true,
                ]);
                expect([entry.name, sha(pixels)]).toEqual([entry.name, entry.pixelHash]);
            }
        });

        it('reports the corpus validation codes and draws nothing', async () => {
            const driver = await driverFor(label);
            for (const entry of pojoInvalid()) {
                const { pixels, target } = surface();
                const result = driver.draw(target, entry.config);
                expect([entry.name, result.ok, result.kind]).toEqual([
                    entry.name,
                    false,
                    'invalid',
                ]);
                expect([entry.name, summary(result)]).toEqual([entry.name, entry.pojo!]);
                expect(pixels.every((byte) => byte === 0)).toBe(true);
            }
        });

        it('survives repeated draws, a failure, and a bounds error on one instance', async () => {
            const driver = await driverFor(label);
            const hashes: string[] = [];
            const sequence: [unknown, boolean][] = [
                [baseConfig, true],
                [{ ...baseConfig, width: 999 }, false], // declared validation failure
                [{ ...baseConfig, width: 200 }, true], // caught OutOfBounds still completes
                [baseConfig, true],
            ];
            for (const [config, ok] of sequence) {
                const { pixels, target } = surface();
                expect(driver.draw(target, config).ok).toBe(ok);
                hashes.push(sha(pixels));
            }
            // Neither the rejection nor the bounds error poisons the instance or leaks state.
            expect(hashes[3]).toBe(hashes[0]!);
            expect(hashes[1]).toBe(sha(new Uint8Array(32 * 24 * 4)));
        });
    });
}

describe.skipIf(!hasC || !hasGo)('cross-adapter agreement', () => {
    it('browser pixels equal decoded native pixels for every valid case', async () => {
        const driver = await driverFor('ts-browser');
        const artifact = nativeBuild('native', false);
        for (const entry of validCases) {
            const run = runNative(artifact, `cross-${entry.name.replace(/\s/g, '-')}`, entry.args);
            const { pixels, target } = surface();
            driver.draw(target, entry.config);
            expect([entry.name, sha(decodePng(run.png!))]).toEqual([entry.name, sha(pixels)]);
        }
    });
});
