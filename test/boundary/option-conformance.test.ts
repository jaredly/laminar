// Platform unions 07 stage 5: one `Option(t)` corpus, one expected transcript, six profiles.
//
// `Option` is an ordinary nominal sum, so every profile passes it through the same generic path.
// A real host for each profile (a C program, a Go program, a TypeScript driver, a direct Wasm driver
// and the same driver in a Chromium page) builds the same Laminar module through the artifact
// assembler and runs the same script (see option-conformance-corpus.ts), mirroring
// recursive-conformance.test.ts and list-conformance.test.ts:
//
//   - round trips of `Some` and `None` through a hosted operation that takes and returns
//     `Option(String)`, with the host transforming both cases;
//   - `Option(Option(String))`, where `Some(None)` and `None` must stay distinct;
//   - options inside a record (with a list of options), a union payload and a checked-error payload;
//   - an option wrapping a recursive type (`Option(Tree)`) and an option inside one (`Chain`);
//   - invalid host values (bad tags at the outer and inner position, a cyclic tree) refused with
//     the `invalid-value` status;
//   - ownership: the host's storage is changed after the call and the producer's result is read after
//     the call, so it must not depend on either.
//
// Each host prints the same transcript, which is compared against one expected text, so the six
// profiles are compared with one another and not merely each with itself. The native profiles (C
// and Go) run with the Laminar optimizer off and on; C also runs under the address and
// undefined-behavior sanitizers. `ts-browser` imports the built ES module in-process, and
// `wasm-direct-browser` runs the direct loader in a real Chromium page.
//
// A profile whose toolchain is missing is skipped with a visible warning and a test title that says
// UNAVAILABLE; a skip never counts as parity. Set LAMINAR_REQUIRE_OPTION_CONFORMANCE=1 (the dedicated
// CI job) to turn a missing toolchain into a failure.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { detectTarget, detectTsBrowserTarget, detectTsTarget } from '@/src/backend/host.ts';
import {
    assembleArtifact,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
    type EmittedBoundary,
} from '@/src/boundary/index.ts';
import { defaultAssemblyDrivers, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { backendAvailable } from '../backend/backends.ts';
import { findChromium } from '../browser/chromium.ts';
import {
    EXPECTED,
    EXPORTS,
    HOSTED,
    emitDirect,
    fixtureFor,
    pascal,
} from './option-conformance-corpus.ts';
import { OPTION_C_CORPUS, optionCTypes } from './option-conformance-c-host.ts';
import { OPTION_GO_MAIN, optionGoTypes } from './option-conformance-go-host.ts';
import {
    OPTION_DIRECT_DRIVER,
    OPTION_TS_DRIVER,
    OPTION_TS_HOST,
} from './option-conformance-js-host.ts';

setDefaultTimeout(600_000);

const PROFILES = [
    'c-native',
    'go-native',
    'ts-node',
    'ts-browser',
    'wasm-direct-node',
    'wasm-direct-browser',
] as const;
type Profile = (typeof PROFILES)[number];

const roots: string[] = [];
const temp = (prefix: string): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
};

// ---------------------------------------------------------------------------------------------
// Toolchain availability: explicit, visible, and never counted as parity.

const unavailable: Partial<Record<Profile, string>> = {};
if (!backendAvailable('native') || process.platform === 'win32')
    unavailable['c-native'] = 'no C compiler (clang) on PATH';
if (!backendAvailable('go')) unavailable['go-native'] = 'no Go toolchain on PATH';
const chromiumLookup = findChromium();
if (chromiumLookup.status === 'UNAVAILABLE')
    unavailable['wasm-direct-browser'] = `no Chromium: ${chromiumLookup.reason}`;
const required = !!process.env.LAMINAR_REQUIRE_OPTION_CONFORMANCE;
for (const [profile, reason] of Object.entries(unavailable)) {
    if (required)
        throw Error(`LAMINAR_REQUIRE_OPTION_CONFORMANCE: ${profile} is unavailable (${reason})`);
    console.warn(
        `[option-conformance] SKIPPED ${profile}: ${reason}. A skipped profile is not parity.`,
    );
}

// ---------------------------------------------------------------------------------------------
// Emission.

function emit(profile: Profile, optimize: boolean): EmittedBoundary {
    if (profile === 'wasm-direct-node' || profile === 'wasm-direct-browser')
        return emitDirect(profile, optimize);
    const target = {
        'c-native': () => detectTarget('native'),
        'go-native': () => detectTarget('go'),
        'ts-node': () => detectTsTarget(),
        'ts-browser': () => detectTsBrowserTarget(),
    }[profile]();
    const declaration = {
        'c-native': { sources: ['host/c/main.c'] },
        'go-native': { module: 'host/go' },
        'ts-node': { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        'ts-browser': { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
    }[profile];
    const fixture = fixtureFor(
        profile,
        target as never,
        {
            root: '/assembly',
            profile,
            declaration,
        } as never,
    );
    const isC = profile === 'c-native';
    const hosted = (name: string) =>
        isC
            ? `host_h_${name}`
            : profile === 'go-native'
              ? `Op${pascal(name)}`
              : `host${pascal(name)}`;
    const exported = (name: string) =>
        isC ? `app_${name}` : profile === 'go-native' ? `Run${pascal(name)}` : `app${pascal(name)}`;
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: hosted(HOSTED[n]!),
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: exported(EXPORTS[n]!),
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}

const fileText = (emitted: EmittedBoundary, path: string): string =>
    emitted.files.find((entry) => entry.path === path)?.text ??
    (() => {
        throw Error(`No emitted file ${path}`);
    })();

// ---------------------------------------------------------------------------------------------
// Assembly and execution.

const encoder = new TextEncoder();
const file = (path: string, text: string) => ({ path, bytes: encoder.encode(text) });

function hostFiles(profile: Profile, emitted: EmittedBoundary) {
    switch (profile) {
        case 'c-native':
            return [
                file(
                    'host/c/main.c',
                    OPTION_C_CORPUS(
                        optionCTypes(fileText(emitted, 'host/c/laminar_generated/bindings.h')),
                    ),
                ),
            ];
        case 'go-native':
            return [
                file('host/go/go.mod', 'module host\n\ngo 1.24\n'),
                file('host/go/go.sum', ''),
                file(
                    'host/go/main.go',
                    OPTION_GO_MAIN(
                        optionGoTypes(
                            fileText(
                                emitted,
                                'host/host/go/laminar_generated/bindings/bindings.go',
                            ),
                        ),
                    ),
                ),
            ];
        case 'ts-node':
        case 'ts-browser':
            return [
                file('host/ts/host.ts', OPTION_TS_HOST),
                file('host/ts/driver.ts', OPTION_TS_DRIVER(profile === 'ts-node')),
            ];
        case 'wasm-direct-node':
        case 'wasm-direct-browser':
            return [];
    }
}

function build(profile: 'c-native' | 'go-native' | 'ts-node' | 'ts-browser', optimize: boolean) {
    const emitted = emit(profile, optimize);
    const destination = join(temp(`option-conformance-${profile}-`), 'artifact');
    const result = assembleArtifact(
        emitted,
        {
            destination,
            inputs: memoryInputMaterializer({ files: hostFiles(profile, emitted) }),
            resolver: localToolchainResolver,
            environment: {
                PATH: process.env.PATH ?? '',
                HOME: process.env.HOME ?? '',
                TMPDIR: process.env.TMPDIR ?? tmpdir(),
            } as NodeJS.ProcessEnv,
            ...(profile === 'c-native'
                ? {
                      optimization: optimize ? (2 as const) : (0 as const),
                      sanitizers: ['address', 'undefined'] as const,
                  }
                : {}),
        },
        defaultAssemblyDrivers,
    );
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { artifact: result.value, destination };
}

/** The generated direct loader, written to disk and imported, with the shared driver beside it. */
async function directTranscript(optimize: boolean): Promise<string> {
    const root = temp('option-conformance-wasm-direct-');
    for (const entry of emitDirect('wasm-direct-node', optimize).files) {
        const path = join(root, entry.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, entry.bytes);
    }
    writeFileSync(join(root, 'driver.mjs'), OPTION_DIRECT_DRIVER);
    const loader = await import(
        pathToFileURL(join(root, 'host/laminar_generated/loader.mjs')).href
    );
    const driver = await import(pathToFileURL(join(root, 'driver.mjs')).href);
    const compiled = new WebAssembly.Module(
        readFileSync(join(root, 'host/laminar_generated/program.wasm')),
    );
    return driver.transcript(loader.createProgram, compiled);
}

// ---------------------------------------------------------------------------------------------
// `wasm-direct-browser`: the same loader and driver, in a Chromium page served from this process.

const contentTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.wasm': 'application/wasm',
    '.json': 'application/json',
};

let browserSession:
    | Promise<{
          browser: Browser;
          origin: string;
          site: string;
          server: ReturnType<typeof Bun.serve>;
      }>
    | undefined;

/** One browser and one server for the whole file, started on first use with both optimizer products. */
function openBrowserSession() {
    browserSession ??= (async () => {
        if (chromiumLookup.status !== 'found') throw Error('no Chromium');
        const site = temp('option-conformance-site-');
        for (const optimize of [false, true]) {
            const dir = join(site, optimize ? 'opt' : 'noopt');
            for (const entry of emitDirect('wasm-direct-browser', optimize).files) {
                mkdirSync(dirname(join(dir, entry.path)), { recursive: true });
                writeFileSync(join(dir, entry.path), entry.bytes);
            }
            writeFileSync(join(dir, 'driver.mjs'), OPTION_DIRECT_DRIVER);
        }
        writeFileSync(
            join(site, 'index.html'),
            '<!doctype html><meta charset="utf-8"><title>option</title>',
        );
        const server = Bun.serve({
            port: 0,
            hostname: '127.0.0.1',
            fetch(request) {
                const path = new URL(request.url).pathname;
                const target = join(site, path);
                // Only files inside the built site, with no way out through "..".
                if (path.includes('..') || !target.startsWith(site) || !existsSync(target))
                    return new Response('not found', { status: 404 });
                return new Response(Bun.file(target), {
                    headers: {
                        'content-type': contentTypes[extname(target)] ?? 'application/octet-stream',
                    },
                });
            },
        });
        const browser = await chromium.launch({
            executablePath: chromiumLookup.executable,
            headless: true,
        });
        return { browser, origin: `http://127.0.0.1:${server.port}`, site, server };
    })();
    return browserSession;
}

async function browserTranscript(optimize: boolean): Promise<string> {
    const { browser, origin } = await openBrowserSession();
    const page = await browser.newPage();
    try {
        page.on('pageerror', (error) => {
            throw error;
        });
        await page.goto(`${origin}/index.html`);
        return await page.evaluate(
            async (dir: string) => {
                const driver = await import(`${dir}/driver.mjs`);
                const loader = await import(`${dir}/host/laminar_generated/loader.mjs`);
                const bytes = new Uint8Array(
                    await (await fetch(`${dir}/host/laminar_generated/program.wasm`)).arrayBuffer(),
                );
                const compiled = await WebAssembly.compile(bytes);
                return driver.transcript(loader.createProgram, compiled);
            },
            `/${optimize ? 'opt' : 'noopt'}`,
        );
    } finally {
        await page.close();
    }
}

/** The transcript one profile's host produces. */
async function transcriptOf(profile: Profile, optimize: boolean): Promise<string> {
    if (profile === 'wasm-direct-node') return directTranscript(optimize);
    if (profile === 'wasm-direct-browser') return browserTranscript(optimize);
    const { artifact, destination } = build(profile, optimize);
    if (profile === 'ts-browser') {
        const module = await import(
            pathToFileURL(join(destination, 'dist/host/ts/driver.js')).href
        );
        return (module as { transcript(): string }).transcript();
    }
    const run = runArtifact(artifact, { environment: process.env });
    if (!run.ok) throw Error(JSON.stringify(run.diagnostics, null, 2));
    if (run.status !== 0)
        throw Error(`${profile} exited ${run.status}\n${run.stdout}\n${run.stderr}`);
    return run.stdout;
}

// ---------------------------------------------------------------------------------------------

const executed: string[] = [];
describe('option conformance: one transcript on every profile', () => {
    for (const profile of PROFILES) {
        const reason = unavailable[profile];
        for (const optimize of [false, true])
            it.skipIf(!!reason)(
                `${profile}${reason ? ` [UNAVAILABLE: ${reason}; not parity]` : ''} prints the shared transcript (optimizer ${optimize ? 'on' : 'off'})`,
                async () => {
                    expect(await transcriptOf(profile, optimize)).toBe(EXPECTED);
                    executed.push(`${profile}:${optimize ? 'opt' : 'noopt'}`);
                },
            );
    }

    it('records exactly which profiles ran', () => {
        const ran = new Set(executed.map((entry) => entry.split(':')[0]));
        const expected = PROFILES.filter((profile) => !unavailable[profile]);
        // Parity is only claimed for the profiles that really executed.
        expect([...ran].sort()).toEqual([...expected].sort());
        if (Object.keys(unavailable).length)
            console.warn(
                `[option-conformance] parity checked on ${expected.join(', ')}; NOT checked on ${Object.keys(unavailable).join(', ')}`,
            );
    });
});

afterAll(async () => {
    if (browserSession) {
        const { browser, server } = await browserSession;
        await browser.close();
        server.stop(true);
    }
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
