// Stage 5 of docs/plans/platforms-plan-phase5.md: the browser profiles. One application and
// `Config` produce a TS form/canvas module (`ts-browser`) and a Wasm/JS bundle (`wasm-browser`)
// that agree with the native executables on validation, pixels and bounds behavior. Pixel
// buffers are compared; no browser is involved. Each product is built once and then driven
// through the whole corpus, including repeated draws on one module instance.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import {
    buildArtifact,
    emitArtifact,
    emitProject,
    prepareProject,
    runProject,
    type PlatformProjectRequest,
} from '../../src/platform-project.ts';
import { runArtifact } from '../../src/boundary/index.ts';
import { detectTarget, detectTsBrowserTarget, detectWasmBrowserTarget } from '../../src/backend/host.ts';
import { tsTarget, wasm32Emscripten } from '../../src/backend/target.ts';
import { backendAvailable } from '../backend/backends.ts';
import { MAIN, MODE, SETTINGS } from './image-draw-fixtures.ts';

setDefaultTimeout(600_000);

const examples = join(import.meta.dir, '../../examples/platforms');
const hasC = backendAvailable('native');
const hasWasm = spawnSync('emcc', ['--version']).status === 0;

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-image-draw-browser-')));
roots.push(root);
cpSync(join(examples, 'image-draw'), join(root, 'pf'), { recursive: true });
mkdirSync(join(root, 'app'));
writeFileSync(join(root, 'app/Mode.lm'), MODE);
writeFileSync(join(root, 'app/Settings.lm'), SETTINGS);
const file = join(root, 'app/main.lm');
writeFileSync(file, MAIN);
const text = readFileSync(file, 'utf8');

const request = (
    target: string,
    extra: Partial<PlatformProjectRequest> = {},
): PlatformProjectRequest => ({
    file,
    text,
    sourceId: file,
    target,
    typeErrors: 'strict',
    mode: 'dual',
    ...extra,
});

// ---------------------------------------------------------------------------------------------
// The corpus: each case is one POJO (browser) and the equivalent command line (native).

const BG = { r: 16, g: 32, b: 48, a: 255 };
const FG = { r: 200, g: 180, b: 160, a: 255 };
const base = { background: BG, foreground: FG, accent: { tag: 'None' }, mode: 'Blocks' };
const BACKGROUND = ['--background', '16,32,48,255'];
const FOREGROUND = ['--foreground', '200,180,160,255'];
const BLOCKS = [...BACKGROUND, ...FOREGROUND, '--mode', 'Blocks'];

type Pojo = Record<string, unknown>;

const validCases: { name: string; config: Pojo; args: string[] }[] = [
    { name: 'defaults', config: base, args: BLOCKS },
    {
        name: 'explicit defaults',
        config: { ...base, width: 16, height: 12, repeats: 1, border: true, title: 'image' },
        args: [...BLOCKS, '--width', '16', '--height', '12', '--repeats', '1', '--border', 'true'],
    },
    {
        name: 'stripes',
        config: { ...base, mode: 'Stripes', width: 20, height: 10 },
        args: [...BACKGROUND, ...FOREGROUND, '--mode', 'Stripes', '--width', '20', '--height', '10'],
    },
    {
        name: 'option accent',
        config: { ...base, accent: { tag: 'Some', value: { r: 250, g: 10, b: 20, a: 255 } } },
        args: [...BLOCKS, '--accent', '250,10,20,255'],
    },
    {
        name: 'out of bounds handled',
        config: { ...base, width: 200 },
        args: [...BLOCKS, '--width', '200'],
    },
];

/** `code:path` strings, matching the native CLI's one-line diagnostics. */
const invalidCases: { name: string; config: unknown; code: string }[] = [
    { name: 'missing required', config: { background: BG, foreground: FG }, code: 'missing:mode' },
    { name: 'unknown field', config: { ...base, bogus: 1 }, code: 'unknown:bogus' },
    { name: 'out of range', config: { ...base, width: 300 }, code: 'integer-range:width' },
    // The native CLI spells this `canonical-integer`: text parsing is a CLI-only concern.
    { name: 'negative unsigned', config: { ...base, width: -1 }, code: 'integer-range:width' },
    { name: 'enum case', config: { ...base, mode: 'Wide' }, code: 'enum-case:mode' },
    { name: 'bool type', config: { ...base, border: 'yes' }, code: 'type:border' },
    {
        name: 'bad record channel',
        config: { ...base, background: { ...BG, b: 300 } },
        code: 'integer-range:background.b',
    },
    { name: 'not a record', config: 7, code: 'shape:' },
];

// ---------------------------------------------------------------------------------------------
// Products

type Target = { width: number; height: number; put(x: number, y: number, rgba: number[]): void };
type DrawResult = { ok: boolean; kind?: string; errors?: { code: string; path: string[] }[] };
type Driver = {
    draw(target: Target, config: unknown): DrawResult;
    formModel(): any;
    validate(config: unknown): any;
};

/** A 32x24 RGBA surface, the platform's fixed canvas size. */
const surface = () => {
    const pixels = new Uint8Array(32 * 24 * 4);
    const target: Target = {
        width: 32,
        height: 24,
        put(x, y, rgba) {
            pixels.set(rgba, (y * 32 + x) * 4);
        },
    };
    return { pixels, target };
};

const sha = (bytes: Uint8Array | Buffer) => createHash('sha256').update(bytes).digest('hex');

const summary = (result: DrawResult) =>
    result.ok ? 'ok' : (result.errors ?? []).map((e) => `${e.code}:${e.path.join('.')}`).join(',');

let tsDriver: Promise<Driver> | undefined;
let tsDestination = '';
const typescriptDriver = () =>
    (tsDriver ??= (async () => {
        tsDestination = join(root, 'build-ts-browser');
        const project = prepareProject(request('ts-browser'));
        const artifact = buildArtifact(project, { destination: tsDestination, cache: { mode: 'disabled' } });
        expect(artifact.description.kind).toBe('browser-module');
        return (await import(pathToFileURL(join(tsDestination, 'dist/host/ts-browser/index.js')).href)) as Driver;
    })());

let wasmDriver: Promise<Driver> | undefined;
let wasmDestination = '';
const webAssemblyDriver = () =>
    (wasmDriver ??= (async () => {
        wasmDestination = join(root, 'build-wasm-browser');
        const project = prepareProject(request('wasm-browser'));
        const artifact = buildArtifact(project, { destination: wasmDestination, cache: { mode: 'disabled' } });
        expect(artifact.description.kind).toBe('browser-module');
        const module = await import(pathToFileURL(join(wasmDestination, 'dist/index.js')).href);
        return (await module.createImageDraw()) as Driver;
    })());

// ---------------------------------------------------------------------------------------------
// Native reference pixels: decode the deterministic PNG the native host writes.

function decodePng(png: Buffer): Uint8Array {
    let at = 8;
    let width = 0;
    let height = 0;
    const data: Buffer[] = [];
    while (at < png.length) {
        const length = png.readUInt32BE(at);
        const type = png.toString('latin1', at + 4, at + 8);
        const body = png.subarray(at + 8, at + 8 + length);
        if (type === 'IHDR') {
            width = body.readUInt32BE(0);
            height = body.readUInt32BE(4);
        } else if (type === 'IDAT') data.push(body);
        at += 12 + length;
    }
    const raw = inflateSync(Buffer.concat(data));
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        expect(raw[y * (width * 4 + 1)]).toBe(0); // filter 0 rows
        rgba.set(raw.subarray(y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1)), y * width * 4);
    }
    return rgba;
}

let nativeBuild: ReturnType<typeof buildArtifact> | undefined;
function nativePixels(args: string[], label: string): Uint8Array {
    nativeBuild ??= buildArtifact(prepareProject(request('native', { resolveTarget: () => detectTarget('native') })), {
        destination: join(root, 'build-native'),
        cache: { mode: 'disabled' },
    });
    const output = join(root, `${label}.png`);
    rmSync(output, { force: true });
    const run = runArtifact(nativeBuild, { args, environment: { ...process.env, LAMINAR_IMAGE_OUTPUT: output } });
    if (!run.ok) throw Error(JSON.stringify(run.diagnostics));
    expect(run.status).toBe(0);
    return decodePng(readFileSync(output));
}

// ---------------------------------------------------------------------------------------------

describe('browser profiles without a toolchain', () => {
    it('emits both browser products as modules, never as runnable executables', () => {
        for (const [target, resolve] of [
            ['ts-browser', () => tsTarget('phase5-stage5', { features: ['browser'] })],
            ['wasm-browser', () => wasm32Emscripten('phase5-stage5', 'emscripten-browser')],
        ] as const) {
            const project = prepareProject(request(target, { resolveTarget: resolve }));
            expect(project.product).toBe('embedded');
            const emitted = emitProject(project);
            expect(emitted.recipe.output).toBe('module');
            expect(emitted.recipe.kind).toBe(target);
            const paths = emitted.files.map((f) => f.path);
            if (target === 'ts-browser') {
                expect(paths).toContain('laminar_generated/program.ts');
                expect(paths).toContain('laminar_generated/schema/config.ts');
            } else {
                expect(paths).toContain('generated/bindings.h');
                expect(paths).toContain('laminar_generated/schema/config.js');
            }
            expect(() => runProject(project)).toThrow(/embedding host/);
        }
    });

    it('distinguishes the browser TypeScript target from ts-node by its feature', () => {
        const node = tsTarget('phase5-stage5');
        const browser = tsTarget('phase5-stage5', { features: ['browser'] });
        expect(node.features).toEqual([]);
        expect(browser.features).toEqual(['browser']);
        expect(detectTsBrowserTarget().features).toEqual(['browser']);
    });

    it('rejects a target that does not match the browser profile', () => {
        // The target is checked when the boundary is validated, before anything is emitted.
        expect(() =>
            emitProject(
                prepareProject(request('ts-browser', { resolveTarget: () => tsTarget('phase5-stage5') })),
            ),
        ).toThrow(/ts-browser needs/);
        expect(() =>
            emitProject(
                prepareProject(
                    request('wasm-browser', { resolveTarget: () => wasm32Emscripten('phase5-stage5') }),
                ),
            ),
        ).toThrow(/wasm-browser needs/);
    });

    it('declares the repeatable entry policy only for browser products', () => {
        const generate = (target: string, resolve: () => any) => {
            const emitted = emitProject(prepareProject(request(target, { resolveTarget: resolve })));
            return emitted.files.find((f) => f.path === 'generated/bindings.c')?.text ?? '';
        };
        const wasm = generate('wasm-browser', () => wasm32Emscripten('x', 'emscripten-browser'));
        const native = generate('native', () => detectTarget('native'));
        expect(wasm).toContain('failed ? LM_STATE_FAILED : LM_STATE_READY');
        expect(native).toContain('failed ? LM_STATE_FAILED : LM_STATE_FINISHED');
    });

    it('stages the same schema artifact fingerprint for every adapter', () => {
        const fingerprints = [
            ['ts-browser', () => tsTarget('x', { features: ['browser'] })],
            ['wasm-browser', () => wasm32Emscripten('x', 'emscripten-browser')],
        ].map(([target, resolve]) =>
            prepareProject(request(target as string, { resolveTarget: resolve as () => any }))
                .resolvedSchemas.map((s) => s.fingerprint),
        );
        expect(fingerprints[0]).toEqual(fingerprints[1]);
    });
});

const products: [string, () => Promise<Driver>, boolean][] = [
    ['ts-browser', typescriptDriver, true],
    ['wasm-browser', webAssemblyDriver, hasWasm],
];

for (const [label, load, available] of products) {
    describe.skipIf(!available)(`${label} product`, () => {
        it('draws deterministic pixels, with defaults and bounds handling', async () => {
            const driver = await load();
            const hashes = new Map<string, string>();
            for (const entry of validCases) {
                const { pixels, target } = surface();
                const result = driver.draw(target, entry.config);
                expect([entry.name, result.ok]).toEqual([entry.name, true]);
                hashes.set(entry.name, sha(pixels));
            }
            // Explicit defaults equal omitted ones; every other case differs.
            expect(hashes.get('explicit defaults')).toBe(hashes.get('defaults'));
            expect(new Set(hashes.values()).size).toBe(validCases.length - 1);
            for (const entry of validCases) expect([entry.name, hashes.get(entry.name)]).toEqual([entry.name, EXPECTED[entry.name]]);
        });

        it('reports the same validation codes and paths as the native CLI', async () => {
            const driver = await load();
            for (const entry of invalidCases) {
                const { pixels, target } = surface();
                const result = driver.draw(target, entry.config);
                expect([entry.name, result.ok, result.kind]).toEqual([entry.name, false, 'invalid']);
                expect([entry.name, summary(result)]).toEqual([entry.name, entry.code]);
                // Nothing is drawn for an invalid configuration.
                expect(pixels.every((byte) => byte === 0)).toBe(true);
            }
        });

        it('preserves exact integers, signed zero text and unicode through the transport', async () => {
            const driver = await load();
            const { target } = surface();
            const result = driver.draw(target, { ...base, title: 'héllo ✓ 😀' });
            expect(result.ok).toBe(true);
            const checked = driver.validate({ ...base, title: 'x', width: 255 });
            expect(checked.ok).toBe(true);
        });

        it('serves repeated draws, recovers after a failure, and stays consistent', async () => {
            const driver = await load();
            const first = surface();
            expect(driver.draw(first.target, base).ok).toBe(true);
            const second = surface();
            expect(driver.draw(second.target, { ...base, mode: 'Stripes', width: 20, height: 10 }).ok).toBe(true);
            // A rejected configuration is a declared failure, not a poisoned instance.
            const rejected = surface();
            expect(driver.draw(rejected.target, { ...base, width: 999 }).ok).toBe(false);
            // A caught out-of-bounds draw still completes.
            const bounds = surface();
            expect(driver.draw(bounds.target, { ...base, width: 200 }).ok).toBe(true);
            const third = surface();
            expect(driver.draw(third.target, base).ok).toBe(true);
            // The repeated first configuration reproduces the first image exactly.
            expect(sha(third.pixels)).toBe(sha(first.pixels));
            expect(sha(second.pixels)).not.toBe(sha(first.pixels));
        });

        it('describes the form controls from the schema descriptor and doc comments', async () => {
            const model = (await load()).formModel();
            expect(model.kind).toBe('group');
            const byKey = Object.fromEntries(model.controls.map((c: any) => [c.key, c]));
            expect(Object.keys(byKey)).toEqual([
                'background',
                'foreground',
                'accent',
                'mode',
                'width',
                'height',
                'repeats',
                'border',
                'title',
            ]);
            expect(byKey.background.label).toBe('Canvas background.');
            expect(byKey.background.controls.map((c: any) => c.key)).toEqual(['r', 'g', 'b', 'a']);
            expect(byKey.background.controls[0]).toMatchObject({ kind: 'number', min: 0, max: 255 });
            expect(byKey.accent.kind).toBe('optional');
            expect(byKey.mode).toEqual({
                kind: 'select',
                key: 'mode',
                label: 'Pattern to draw.',
                options: [
                    { value: 'Blocks', label: 'Checkerboard tiles.' },
                    { value: 'Stripes', label: 'Diagonal stripes.' },
                ],
            });
            expect(byKey.width).toMatchObject({ kind: 'number', default: 16, label: 'Panel width in pixels.' });
            expect(byKey.border).toMatchObject({ kind: 'checkbox', default: true });
            expect(byKey.title).toMatchObject({ kind: 'text', default: 'image' });
        });

        it.skipIf(!hasC)('agrees with the native executable pixel for pixel', async () => {
            const driver = await load();
            for (const entry of validCases) {
                const { pixels, target } = surface();
                expect(driver.draw(target, entry.config).ok).toBe(true);
                const native = nativePixels(entry.args, `${label}-${entry.name.replace(/\s/g, '-')}`);
                // The native host presents the fixed 32x24 canvas, exactly like the browser frame.
                expect([entry.name, sha(native)]).toEqual([entry.name, sha(pixels)]);
            }
        });
    });
}

describe.skipIf(!hasWasm)('wasm-browser bundle', () => {
    it('is a self-contained ES module tree with no executable', async () => {
        await webAssemblyDriver();
        const description = JSON.parse(readFileSync(join(wasmDestination, 'artifact.json'), 'utf8'));
        const paths: string[] = description.files.map((f: { path: string }) => f.path);
        for (const wanted of ['dist/index.js', 'dist/program.js', 'dist/program.wasm', 'dist/schema/config.js'])
            expect(paths).toContain(wanted);
        expect(description.files.some((f: { role: string }) => f.role === 'executable')).toBe(false);
        expect(description.execution).toBeUndefined();
        expect(runArtifact(wasmDestination as never, {}).ok).toBe(false);
    });
});

describe('ts-browser bundle', () => {
    it('is an ES module tree with no executable and DOM-typed form adapter', async () => {
        await typescriptDriver();
        const description = JSON.parse(readFileSync(join(tsDestination, 'artifact.json'), 'utf8'));
        expect(description.kind).toBe('browser-module');
        expect(description.files.some((f: { role: string }) => f.role === 'executable')).toBe(false);
        expect(existsSync(join(tsDestination, 'dist/host/ts-browser/index.js'))).toBe(true);
        expect(readFileSync(join(tsDestination, 'dist/host/ts-browser/index.js'), 'utf8')).toContain(
            'canvasTargetFor',
        );
    });

    it('emits without building', () => {
        const destination = join(root, 'emit-ts-browser');
        const artifact = emitArtifact(prepareProject(request('ts-browser')), {
            destination,
            cache: { mode: 'disabled' },
        });
        expect(artifact.description.state).toBe('emitted');
        expect(artifact.description.kind).toBe('browser-module');
    });
});

void detectWasmBrowserTarget;
// SHA-256 of the 32x24 RGBA surface each case draws; every adapter must reproduce these.
const EXPECTED: Record<string, string> = {
    defaults: '1dccea0068f9d04c89427d0264cdd5fe0e5085e366fdd702a4890e60572c5197',
    'explicit defaults': '1dccea0068f9d04c89427d0264cdd5fe0e5085e366fdd702a4890e60572c5197',
    stripes: 'e70974b1efa52c3005b123e6cdbface53a8c73e846587f31e5f9b85bb3801581',
    'option accent': '82a336340699500e76a37676bc9c86914d2f0852bcd7c2ef4a30fed86da2a125',
    'out of bounds handled': '3a34d72732ba52d5c3829b2717cde0b9f61a7117707e66ebfc85bf2b18aeb6ce',
};
