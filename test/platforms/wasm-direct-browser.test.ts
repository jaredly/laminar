// Stage 3 phase 4: the `wasm-direct-browser` product in a real browser.
//
// The emitted loader is served from an in-process HTTP server and imported by a page in Chromium
// (driven through `playwright-core`). The loader never fetches the `.wasm` itself: the page fetches
// the bytes and hands them to `instantiate`. Cases cover independent instances, a long run on a
// small arena, a checked error followed by success, a trap that permanently fails one instance
// (and not a fresh one), and the host-exception and invalid-value paths surfacing as the shared
// statuses (`host-fault`, `invalid-value`).
//
// A missing Chromium is reported as UNAVAILABLE (a visible skip, never a pass); the dedicated CI
// job sets LAMINAR_REQUIRE_BROWSER=1, which makes a missing Chromium a failure.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
    cpSync,
    existsSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { wasmTarget } from '@/src/backend/target.ts';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import { generateWasmLoader } from '@/src/backends/wasm/loader.ts';
import { planWasmBoundary } from '@/src/backends/wasm/boundary.ts';
import type { CachePolicy } from '@/src/boundary/index.ts';
import { buildBoundaryFixture } from '@/test/boundary/fixture.ts';
import { buildArtifact, prepareProject } from '@/src/platform-project.ts';
import { boundaryEffectAliases } from '../boundary/helpers.ts';
import { EXPECTED, emitDirect } from '../boundary/recursive-conformance-corpus.ts';
import { DIRECT_DRIVER } from '../boundary/recursive-conformance-direct-host.ts';
import { findChromium } from '../browser/chromium.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';
import { PROBE_MODULE, buildProbeBundle, expectProbeFits } from '../wasm/recursion-probe.ts';

const required = process.env.LAMINAR_REQUIRE_BROWSER === '1';
const lookup = findChromium();
if (lookup.status === 'UNAVAILABLE')
    console.warn(
        `[wasm-direct-browser] UNAVAILABLE chromium: ${lookup.reason}. The browser cases did not run.`,
    );
const suite = lookup.status === 'found' ? describe : describe.skip;

if (required && lookup.status !== 'found')
    test('LAMINAR_REQUIRE_BROWSER needs a Chromium', () => {
        throw Error(
            `LAMINAR_REQUIRE_BROWSER=1 but ${lookup.status === 'UNAVAILABLE' ? lookup.reason : ''}`,
        );
    });

const roots: string[] = [];
const tempRoot = (label: string): string => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), `laminar-${label}-`)));
    roots.push(root);
    return root;
};
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const noCache: CachePolicy = { mode: 'disabled' };
const examples = join(import.meta.dir, '../../examples/platforms');

/** The stepper platform built for the browser profile into `<site>/stepper`. */
function buildStepper(site: string): void {
    const root = tempRoot('wasm-direct-browser-src');
    cpSync(join(examples, 'stepper'), root, { recursive: true });
    const file = join(root, 'apps/counter/main.lm');
    const project = prepareProject({
        file,
        text: readFileSync(file, 'utf8'),
        sourceId: file,
        target: 'wasm-direct-browser',
        typeErrors: 'strict',
    });
    buildArtifact(project, {
        destination: join(site, 'stepper'),
        resolver: () => {
            throw Error('the direct Wasm profiles must not probe a toolchain');
        },
        cache: noCache,
    });
}

const HOSTED_SOURCE = `alias StepError = [Rejected(String), Negative]
type Hooks = {}
impl Hooks {
    gate :: (Int) ={StepError}> Int
    fn gate(n) { n }
}

gated :: (Int) ={StepError}> Int
fn gated(n) { Hooks.gate(n) }
`;

/** A browser loader with one hosted operation, so the host-exception paths have something to hit. */
function buildHosted(site: string): void {
    const fixture = buildBoundaryFixture({
        root: '/app/main.lm',
        modules: { '/app/Hooks.lm': HOSTED_SOURCE, '/app/main.lm': 'import Hooks\n()' },
        operations: [{ module: '/app/Hooks.lm', name: 'Hooks.gate', ownerId: 'fixture' }],
        exports: [{ name: 'gated' }],
        effectAliases: boundaryEffectAliases,
        profile: 'wasm-direct-browser',
        target: wasmTarget({ runtime: 'wasm-direct-browser' }),
        abiVersion: 1,
        entryPolicy: 'repeatable',
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation) => ({
                operation: operation.id,
                symbol: 'gate',
            })),
            exports: fixture.exports.map((entry) => ({
                definition: entry.definition,
                symbol: 'gated',
            })),
        },
    };
    const result = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, undefined, 2));
    const boundary = result.value;
    const plan = planWasmBoundary(boundary, { optimization: { optimize: true } });
    const wasm = emitWasm(plan.concrete, { boundary: plan.boundary });
    const files = generateWasmLoader(plan.boundary, {
        abiVersion: boundary.abiVersion,
        targetKey: boundary.targetKey,
        generatorVersion: boundary.generatorVersion,
        loweringFingerprint: 'sha256:test',
        host: 'browser',
        embedded: true,
    });
    const directory = join(site, 'hosted');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'loader.mjs'), files.loader);
    writeFileSync(join(directory, 'program.wasm'), wasm);
}

/** The recursive-conformance corpus as a browser product, its shared driver, and the probe. */
function buildRecursive(site: string): void {
    const write = (path: string, content: string | Uint8Array): void => {
        const file = join(site, path);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, content);
    };
    for (const entry of emitDirect('wasm-direct-browser', true).files)
        write(`recursive/${entry.path}`, entry.bytes);
    write('recursive/driver.mjs', DIRECT_DRIVER);
    const probe = buildProbeBundle('wasm-direct-browser');
    write('probe/loader.mjs', probe.loader);
    write('probe/program.wasm', probe.wasm);
    write('probe/probe.mjs', PROBE_MODULE);
    write('probe/input.json', JSON.stringify(probe.input));
}

/** Loads a product from the server; results cross back to Node as JSON (bigint as "<n>n"). */
const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>wasm-direct-browser</title>
<script type="module">
    const plain = (value) =>
        JSON.parse(JSON.stringify(value, (key, item) => (typeof item === 'bigint' ? item + 'n' : item)));
    // Runs one call and reports either its value or the thrown status.
    const attempt = (run) => {
        try {
            return { returned: plain(run()) };
        } catch (error) {
            return { thrown: { status: error.status, name: error.name, message: String(error.message) } };
        }
    };
    const load = async (dir, wasm) => {
        const loader = await import(dir + '/loader.mjs');
        const bytes = new Uint8Array(await (await fetch(dir + '/' + wasm)).arrayBuffer());
        return { loader, bytes };
    };
    window.harness = { plain, attempt, load };
    window.ready = true;
</script>
`;

const contentTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.wasm': 'application/wasm',
    '.json': 'application/json',
};

suite('wasm-direct-browser: a real Chromium runs the emitted loader', () => {
    let browser: Browser;
    let server: ReturnType<typeof Bun.serve>;
    let origin = '';
    let userAgent = '';

    beforeAll(async () => {
        const site = tempRoot('wasm-direct-browser-site');
        buildStepper(site);
        buildHosted(site);
        buildRecursive(site);
        server = Bun.serve({
            port: 0,
            hostname: '127.0.0.1',
            fetch(request) {
                const path = new URL(request.url).pathname;
                if (path === '/index.html')
                    return new Response(PAGE, {
                        headers: { 'content-type': contentTypes['.html']! },
                    });
                const file = join(site, path);
                // Only files inside the built site, with no way out through "..".
                if (path.includes('..') || !file.startsWith(site) || !existsSync(file))
                    return new Response('not found', { status: 404 });
                return new Response(Bun.file(file), {
                    headers: {
                        'content-type': contentTypes[extname(file)] ?? 'application/octet-stream',
                    },
                });
            },
        });
        origin = `http://127.0.0.1:${server.port}`;
        browser = await chromium.launch({
            executablePath: (lookup as { executable: string }).executable,
            headless: true,
        });
        userAgent = await browser.newPage().then(async (page) => {
            const agent = await page.evaluate(() => navigator.userAgent);
            await page.close();
            return agent;
        });
        console.log(
            `[wasm-direct-browser] ${userAgent} (${(lookup as { source: string }).source})`,
        );
    }, 60_000);

    afterAll(async () => {
        await browser?.close();
        await server?.stop(true);
    });

    /** A fresh page with the harness loaded; page errors fail the test. */
    async function openPage(): Promise<Page> {
        const page = await browser.newPage();
        page.on('pageerror', (error) => {
            throw error;
        });
        await page.goto(`${origin}/index.html`);
        await page.waitForFunction(() => (globalThis as any).ready === true);
        return page;
    }

    test('the page really is a browser: no process, require or Buffer', async () => {
        const page = await openPage();
        try {
            const globals = await page.evaluate(() => ({
                process: typeof (globalThis as any).process,
                require: typeof (globalThis as any).require,
                buffer: typeof (globalThis as any).Buffer,
                bun: typeof (globalThis as any).Bun,
                window: typeof (globalThis as any).window,
            }));
            expect(globals).toEqual({
                process: 'undefined',
                require: 'undefined',
                buffer: 'undefined',
                bun: 'undefined',
                window: 'object',
            });
        } finally {
            await page.close();
        }
    });

    test('two independent instances interleave without sharing state', async () => {
        const page = await openPage();
        try {
            const result = await page.evaluate(async () => {
                const { harness } = globalThis as any;
                const { loader, bytes } = await harness.load(
                    '/stepper/host/wasm/laminar_generated',
                    'program.wasm',
                );
                // `instantiate` takes bytes; `createProgram` takes a compiled module.
                const a = loader.instantiate(bytes);
                const b = loader.createProgram(await WebAssembly.compile(bytes), {});
                const out: unknown[] = [];
                out.push(a.platformInit(), b.platformInit());
                out.push(a.platformStep(1n, 'inc'), b.platformStep(5n, 'double'));
                out.push(a.platformStep(2n, 'inc'), b.platformStep(10n, 'double'));
                out.push(a.platformDescribe(3n), b.platformDescribe(20n));
                return harness.plain(out);
            });
            const ok = (value: string) => ({ status: 'ok', value });
            expect(result).toEqual([
                '10n',
                '10n',
                ok('2n'),
                ok('10n'),
                ok('3n'),
                ok('20n'),
                'state is 3',
                'state is 20',
            ]);
        } finally {
            await page.close();
        }
    });

    test('5000 calls on one instance with a small arena', async () => {
        const page = await openPage();
        try {
            const result = await page.evaluate(async () => {
                const { harness } = globalThis as any;
                const { loader, bytes } = await harness.load(
                    '/stepper/host/wasm/laminar_generated',
                    'program.wasm',
                );
                const program = loader.instantiate(bytes);
                // The arena is 8 pages (512 KiB). Each call moves a 4 KiB label in, so without a
                // per-entry rewind 5000 calls would need about 20 MiB.
                const label = 'y'.repeat(4096);
                let state = program.platformInit();
                const checks: string[] = [];
                for (let call = 0; call < 5000; call++) {
                    // A checked-error entry returns an outcome object; Int state is a BigInt.
                    state = program.platformStep(state, call % 2 ? label : 'inc').value;
                }
                checks.push(String(state));
                checks.push(program.platformDescribe(state));
                return checks;
            });
            // 2500 increments from 10; the long label leaves the state unchanged.
            expect(result).toEqual(['2510', 'state is 2510']);
        } finally {
            await page.close();
        }
    });

    test('a checked error is a value, and the instance serves the next call', async () => {
        const page = await openPage();
        try {
            const result = await page.evaluate(async () => {
                const { harness } = globalThis as any;
                const { loader, bytes } = await harness.load(
                    '/stepper/host/wasm/laminar_generated',
                    'program.wasm',
                );
                const program = loader.instantiate(bytes);
                const out: unknown[] = [];
                out.push(harness.attempt(() => program.platformStep(22n, 'reject')));
                out.push(harness.attempt(() => program.platformStep(22n, 'inc')));
                out.push(harness.attempt(() => program.platformStep(22n, 'reject')));
                out.push(harness.attempt(() => program.platformDescribe(23n)));
                return out;
            });
            const rejected = {
                returned: {
                    status: 'declared-error',
                    error: { tag: 'Rejected', items: ['refused 22'] },
                },
            };
            expect(result).toEqual([
                rejected,
                { returned: { status: 'ok', value: '23n' } },
                rejected,
                { returned: 'state is 23' },
            ]);
        } finally {
            await page.close();
        }
    });

    test('a trap fails that instance for good; a fresh instance still works', async () => {
        const page = await openPage();
        try {
            const result = await page.evaluate(async () => {
                const { harness } = globalThis as any;
                const { loader, bytes } = await harness.load(
                    '/stepper/host/wasm/laminar_generated',
                    'program.wasm',
                );
                const trapped = loader.instantiate(bytes);
                const out: any[] = [];
                // A 1 MiB label cannot fit the 512 KiB arena.
                out.push(harness.attempt(() => trapped.platformStep(1n, 'x'.repeat(1024 * 1024))));
                out.push(harness.attempt(() => trapped.platformInit()));
                out.push(harness.attempt(() => trapped.platformStep(1n, 'inc')));
                out.push(harness.attempt(() => loader.instantiate(bytes).platformInit()));
                return out;
            });
            expect(result[0].thrown.status).toBe('fatal');
            expect(result[1].thrown.status).toBe('lifecycle');
            expect(result[2].thrown.status).toBe('lifecycle');
            expect(result[3]).toEqual({ returned: '10n' });
        } finally {
            await page.close();
        }
    });

    test('invalid arguments are invalid-value and fail the instance', async () => {
        const page = await openPage();
        try {
            const result = await page.evaluate(async () => {
                const { harness } = globalThis as any;
                const { loader, bytes } = await harness.load(
                    '/stepper/host/wasm/laminar_generated',
                    'program.wasm',
                );
                const program = loader.instantiate(bytes);
                const out: any[] = [];
                // Int is a BigInt at the boundary; a plain number is not accepted.
                out.push(harness.attempt(() => program.platformStep(1, 'inc')));
                out.push(harness.attempt(() => program.platformInit()));
                const second = loader.instantiate(bytes);
                out.push(harness.attempt(() => second.platformStep(1n, 7)));
                const third = loader.instantiate(bytes);
                out.push(harness.attempt(() => third.platformStep(2n ** 63n, 'inc')));
                return out;
            });
            expect(result[0].thrown.status).toBe('invalid-value');
            expect(result[1].thrown.status).toBe('lifecycle');
            expect(result[2].thrown.status).toBe('invalid-value');
            expect(result[3].thrown.status).toBe('invalid-value');
        } finally {
            await page.close();
        }
    });

    test('a throwing host operation is host-fault; malformed host results are invalid-value', async () => {
        const page = await openPage();
        try {
            const result = await page.evaluate(async () => {
                const { harness } = globalThis as any;
                const { loader, bytes } = await harness.load('/hosted', 'program.wasm');
                const ok = (value: unknown) => ({ status: 'ok', value });
                const out: any[] = [];
                // A well-behaved host, then a declared error from the host, on one instance.
                let mode: 'ok' | 'reject' = 'ok';
                const program = loader.createProgram(bytes, {
                    gate: (n: bigint) =>
                        mode === 'ok'
                            ? ok(n + 1n)
                            : {
                                  status: 'declared-error',
                                  error: { tag: 'Rejected', items: ['no'] },
                              },
                });
                out.push(harness.attempt(() => program.gated(1n)));
                mode = 'reject';
                out.push(harness.attempt(() => program.gated(2n)));
                mode = 'ok';
                out.push(harness.attempt(() => program.gated(3n)));
                // The host throws.
                const throwing = loader.createProgram(bytes, {
                    gate: () => {
                        throw new Error('database is on fire');
                    },
                });
                out.push(harness.attempt(() => throwing.gated(1n)));
                out.push(harness.attempt(() => throwing.gated(1n)));
                // The host returns something that is not an outcome, or an unknown error tag.
                const garbage = loader.createProgram(bytes, { gate: () => 42 });
                out.push(harness.attempt(() => garbage.gated(1n)));
                const badTag = loader.createProgram(bytes, {
                    gate: () => ({ status: 'declared-error', error: { tag: 'Nope', items: [] } }),
                });
                out.push(harness.attempt(() => badTag.gated(1n)));
                const thenable = loader.createProgram(bytes, {
                    gate: () => Promise.resolve(ok(1n)),
                });
                out.push(harness.attempt(() => thenable.gated(1n)));
                return out;
            });
            expect(result[0]).toEqual({ returned: { status: 'ok', value: '2n' } });
            expect(result[1]).toEqual({
                returned: { status: 'declared-error', error: { tag: 'Rejected', items: ['no'] } },
            });
            expect(result[2]).toEqual({ returned: { status: 'ok', value: '4n' } });
            expect(result[3].thrown.status).toBe('host-fault');
            expect(result[3].thrown.message).toContain('database is on fire');
            expect(result[4].thrown.status).toBe('lifecycle');
            expect(result[5].thrown.status).toBe('invalid-value');
            expect(result[6].thrown.status).toBe('invalid-value');
            expect(result[7].thrown.status).toBe('invalid-value');
        } finally {
            await page.close();
        }
    });

    test('the shared recursive transcript at the 1000-level cap, in a real browser', async () => {
        const page = await openPage();
        try {
            const text = await page.evaluate(
                async ({ max }) => {
                    const { harness } = globalThis as any;
                    const { loader, bytes } = await harness.load(
                        '/recursive/host/laminar_generated',
                        'program.wasm',
                    );
                    const driverUrl = '/recursive/driver.mjs';
                    const driver = await import(driverUrl);
                    const compiled = await WebAssembly.compile(bytes);
                    return (driver as any).transcript(loader.createProgram, compiled, max);
                },
                { max: LM_WIRE_MAX_DEPTH },
            );
            expect(text).toBe(EXPECTED);
        } finally {
            await page.close();
        }
    }, 120_000);

    test('the recursion probe: 1000 levels fit Chromium (V8) with headroom', async () => {
        const page = await openPage();
        try {
            const report = await page.evaluate(async () => {
                const { harness } = globalThis as any;
                const { loader, bytes } = await harness.load('/probe', 'program.wasm');
                const input = await (await fetch('/probe/input.json')).json();
                const probeUrl = '/probe/probe.mjs';
                const { runProbe } = await import(probeUrl);
                return (runProbe as any)({ loader, bytes, ...input });
            });
            console.log(
                `[wasm-direct-browser] ${userAgent} recursion probe: ${JSON.stringify(report)}`,
            );
            expectProbeFits(report);
        } finally {
            await page.close();
        }
    }, 120_000);
});
