// Platform unions 04 stage 9: one small corpus, one transcript, seven profiles, for recursive types
// and nominal sums. `wasm-direct-node` joined in wasm platform stage 3 phase 6: its recursive
// nominals are named wire definitions with a depth argument (see the engine measurements below).
//
// A real host for each profile (a C program, a Go program, a TypeScript driver, and the C and
// JavaScript hosts of the two Emscripten profiles) builds the same Laminar module through the
// artifact assembler and runs the same script, mirroring `union-conformance.test.ts` and
// `list-conformance.test.ts`:
//
//   - `Tree := [Leaf(Int), Branch(List(Tree))]` (a recursive union through a list, the task's
//     done-when) through a hosted operation that rebuilds it, with the host's own storage freed and
//     the producer's storage released before the result is read, the empty branch, a leaf, and a
//     branch of 20000 children;
//   - direct recursion (`Chain := [End, Link(Int, Chain)]`) and mutual recursion (`A`/`B`);
//   - a nominal sum with and without payloads (`Msg := [Add(String), Done, Remove(Int)]`);
//   - the generic recursive `Node(Msg)` (the tea-ui view shape) as parameter and result;
//   - the depth cap (`LM_WIRE_MAX_DEPTH`, 1000 levels, the outermost recursive value being level 1):
//     exactly at the cap accepted, one over and far over refused, in both directions (a program
//     that grows a value past the cap), and a host-built cyclic value refused instead of looped on;
//   - a recursive value in a checked-error payload next to a real error, valid, at the cap and over it.
//
// Each host prints the same transcript, which is compared against one expected text, so the seven
// profiles are compared with one another and not merely each with itself. Browser profiles have no
// executable: `ts-browser` imports the built ES module and `wasm-browser` instantiates the
// Emscripten module and asks it for the transcript (the repository's existing browser harness).
//
// A profile whose toolchain is missing is skipped with a visible warning and a test title that
// says UNAVAILABLE; a skip never counts as parity. Set LAMINAR_REQUIRE_RECURSIVE_CONFORMANCE=1
// (the dedicated CI job) to turn a missing toolchain into a failure. The native profiles (C, Go and
// the Emscripten pair) run with the Laminar optimizer off and on; C also runs under the address
// and undefined-behavior sanitizers with the matching C optimization level.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { wasmTarget } from '@/src/backend/target.ts';
import {
    assembleArtifact,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
    type EmittedBoundary,
} from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';
import {
    detectTarget,
    detectTsBrowserTarget,
    detectTsTarget,
    detectWasmBrowserTarget,
} from '@/src/backend/host.ts';
import { backendAvailable } from '../backend/backends.ts';
import { spawnSync } from 'node:child_process';
import { C_CORPUS, C_MAIN, C_WASM, WASM_JS, cTypes } from './recursive-conformance-c-host.ts';
import { GO_MAIN, goTypes } from './recursive-conformance-go-host.ts';
import { TS_DRIVER, TS_HOST } from './recursive-conformance-ts-host.ts';
import { DIRECT_DRIVER } from './recursive-conformance-direct-host.ts';
import { CORPUS, EXPECTED, EXPORTS, HOSTED, pascal } from './recursive-conformance-corpus.ts';
import {
    PROBE_MODULE,
    buildProbeBundle,
    expectProbeFits,
    type ProbeReport,
} from '../wasm/recursion-probe.ts';
import { LM_WIRE_MAX_DEPTH } from '@/src/backend/boundary-wire.ts';

setDefaultTimeout(600_000);

const PROFILES = [
    'c-native',
    'go-native',
    'ts-node',
    'emscripten-node',
    'ts-browser',
    'wasm-browser',
    'wasm-direct-node',
] as const;
type Profile = (typeof PROFILES)[number];

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
};

// ---------------------------------------------------------------------------------------------
// Toolchain availability: explicit, visible, and never counted as parity.

const hasEmcc = spawnSync('emcc', ['--version']).status === 0;
const unavailable: Partial<Record<Profile, string>> = {};
if (!backendAvailable('native') || process.platform === 'win32')
    unavailable['c-native'] = 'no C compiler (clang) on PATH';
if (!backendAvailable('go')) unavailable['go-native'] = 'no Go toolchain on PATH';
if (!hasEmcc) {
    unavailable['emscripten-node'] = 'no Emscripten (emcc) on PATH';
    unavailable['wasm-browser'] = 'no Emscripten (emcc) on PATH';
}
const required = !!process.env.LAMINAR_REQUIRE_RECURSIVE_CONFORMANCE;
for (const [profile, reason] of Object.entries(unavailable)) {
    if (required)
        throw Error(`LAMINAR_REQUIRE_RECURSIVE_CONFORMANCE: ${profile} is unavailable (${reason})`);
    console.warn(
        `[recursive-conformance] SKIPPED ${profile}: ${reason}. A skipped profile is not parity.`,
    );
}

// ---------------------------------------------------------------------------------------------
// Emission.

function emit(profile: Profile, optimize: boolean): EmittedBoundary {
    const target = {
        'c-native': () => detectTarget('native'),
        'go-native': () => detectTarget('go'),
        'ts-node': () => detectTsTarget(),
        'emscripten-node': () => detectTarget('wasm32'),
        'ts-browser': () => detectTsBrowserTarget(),
        'wasm-browser': () => detectWasmBrowserTarget(),
        'wasm-direct-node': () => wasmTarget(),
    }[profile]();
    const assembly = {
        'c-native': { sources: ['host/c/main.c'] },
        'emscripten-node': { sources: ['host/c/main.c'] },
        'go-native': { module: 'host/go' },
        'ts-node': { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        'ts-browser': { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        'wasm-browser': { sources: ['host/c/wasm.c'], module: 'host/js', entry: 'index.js' },
        // The direct profile has no assembly in this in-process fixture: the loader is imported.
        'wasm-direct-node': undefined,
    }[profile];
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': CORPUS },
        operations: HOSTED.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name: `app${pascal(name)}` })),
        profile,
        target,
        ...(assembly ? { assembly: { root: '/assembly', profile, declaration: assembly } } : {}),
    });
    const isC =
        profile === 'c-native' || profile === 'emscripten-node' || profile === 'wasm-browser';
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
    emitted.files.find((file) => file.path === path)?.text ??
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
        case 'emscripten-node': {
            const types = cTypes(fileText(emitted, 'generated/bindings.h'));
            return [file('host/c/corpus.h', C_CORPUS(types)), file('host/c/main.c', C_MAIN)];
        }
        case 'wasm-browser': {
            const types = cTypes(fileText(emitted, 'generated/bindings.h'));
            return [
                file('host/c/corpus.h', C_CORPUS(types)),
                file('host/c/wasm.c', C_WASM),
                file('host/js/index.js', WASM_JS),
            ];
        }
        case 'go-native': {
            const types = goTypes(fileText(emitted, 'laminar_generated/bindings/bindings.go'));
            return [
                file('host/go/go.mod', 'module host\n\ngo 1.24\n'),
                file('host/go/go.sum', ''),
                file('host/go/main.go', GO_MAIN(types)),
            ];
        }
        case 'wasm-direct-node':
            return [];
        case 'ts-node':
        case 'ts-browser':
            return [
                file('host/ts/host.ts', TS_HOST),
                file('host/ts/driver.ts', TS_DRIVER(profile === 'ts-node')),
            ];
    }
}

function build(profile: Profile, optimize: boolean) {
    const emitted = emit(profile, optimize);
    const destination = join(temp(`recursive-conformance-${profile}-`), 'artifact');
    const result = assembleArtifact(emitted, {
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
            : profile === 'emscripten-node' || profile === 'wasm-browser'
              ? { optimization: optimize ? (2 as const) : (0 as const) }
              : {}),
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { emitted, artifact: result.value, destination };
}

/** The generated loader, written to disk and imported, with the shared driver beside it. */
async function directTranscript(optimize: boolean): Promise<string> {
    const root = temp('recursive-conformance-wasm-direct-');
    for (const entry of emit('wasm-direct-node', optimize).files) {
        const path = join(root, entry.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, entry.bytes);
    }
    writeFileSync(join(root, 'driver.mjs'), DIRECT_DRIVER);
    const loader = await import(pathToFileURL(join(root, 'laminar_generated/loader.mjs')).href);
    const driver = await import(pathToFileURL(join(root, 'driver.mjs')).href);
    const compiled = new WebAssembly.Module(
        readFileSync(join(root, 'laminar_generated/program.wasm')),
    );
    return driver.transcript(loader.createProgram, compiled, LM_WIRE_MAX_DEPTH);
}

/** The transcript one profile's host produces from a built artifact. */
async function transcriptOf(profile: Profile, optimize: boolean): Promise<string> {
    if (profile === 'wasm-direct-node') return directTranscript(optimize);
    const { artifact, destination } = build(profile, optimize);
    if (profile === 'ts-browser') {
        const module = await import(
            pathToFileURL(join(destination, 'dist/host/ts/driver.js')).href
        );
        return (module as { transcript(): string }).transcript();
    }
    if (profile === 'wasm-browser') {
        const module = await import(pathToFileURL(join(destination, 'dist/index.js')).href);
        const corpus = await (
            module as { createCorpus(): Promise<{ transcript(): string }> }
        ).createCorpus();
        return corpus.transcript();
    }
    const run = runArtifact(artifact, { environment: process.env });
    if (!run.ok) throw Error(JSON.stringify(run.diagnostics, null, 2));
    if (run.status !== 0)
        throw Error(`${profile} exited ${run.status}\n${run.stdout}\n${run.stderr}`);
    return run.stdout;
}

// ---------------------------------------------------------------------------------------------

const executed: string[] = [];
describe('recursive conformance: one transcript on every profile', () => {
    for (const profile of PROFILES) {
        const reason = unavailable[profile];
        for (const optimize of [false, true])
            it.skipIf(!!reason)(
                `${profile}${reason ? ` [UNAVAILABLE: ${reason}; not parity]` : ''} prints the shared transcript (optimizer ${optimize ? 'on' : 'off'})`,
                async () => {
                    const transcript = await transcriptOf(profile, optimize);
                    expect(transcript).toBe(EXPECTED);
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
                `[recursive-conformance] parity checked on ${expected.join(', ')}; NOT checked on ${Object.keys(unavailable).join(', ')}`,
            );
    });
});

// ---------------------------------------------------------------------------------------------
// Engine proof for `wasm-direct-node` (stage 3 phase 6): the 1000-level contract must fit the
// engine's call stack, not just pass in Bun (JavaScriptCore). Node (V8) runs the shared transcript
// and the recursion probe against a bundle whose cap is raised far above any stack.
//
// SPIKE RESULT (Node 24.13, V8 13.6, default 984 KiB stack, optimizer on; the Chromium page measures
// the same probe in test/platforms/wasm-direct-browser.test.ts, with identical rungs on Chromium
// 158). "holds" is the last rung of a 1.5x ladder from 1000 levels that ran to completion, "fails
// at" the first that overflowed:
//
//     shape               side   frames/level   holds   fails at   bytes/level (984 KiB stack)
//     Chain (union)       guest        1         3375     5063       200 to 300
//     Chain (union)       JS           1         2250     3375       300 to 450
//     Tree (union+list)   guest        2         3375     5063       200 to 300 (two frames)
//     Tree (union+list)   JS           2         1500     2250       450 to 670 (two frames)
//
// So 1000 levels fit with at least 1.5x headroom on V8, in the worst shape, cold (a JIT-optimized
// codec uses less stack, so warm headroom is larger). The guest costs one Wasm frame per union or
// list of the nominal (the depth is an argument, not state); the loader costs one JavaScript frame
// per union, record or list. The loader's codec was first one large function per operation (with
// a frame per ref): 2 to 4 frames per level and only about 1250 Tree levels (1.25x), too little
// headroom, so it is now one small function per shape called through a table with refs followed
// inline (src/backends/wasm/loader.ts). The wire cap therefore stays at LM_WIRE_MAX_DEPTH (1000)
// on the direct profiles: no lowered cap, diagnostic or docs exception was needed.
const nodePath = Bun.which('node');
describe.skipIf(!nodePath)('recursive conformance: wasm-direct-node on V8 (Node)', () => {
    const run = (directory: string, script: string): string => {
        const result = spawnSync(nodePath!, [join(directory, script)], {
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
        });
        if (result.status !== 0)
            throw Error(`node exited ${result.status}\n${result.stdout}\n${result.stderr}`);
        return result.stdout;
    };

    for (const optimize of [false, true])
        it(`prints the shared transcript at the 1000-level cap (optimizer ${optimize ? 'on' : 'off'})`, () => {
            const root = temp('recursive-conformance-node-');
            for (const entry of emit('wasm-direct-node', optimize).files) {
                const path = join(root, entry.path);
                mkdirSync(dirname(path), { recursive: true });
                writeFileSync(path, entry.bytes);
            }
            writeFileSync(join(root, 'driver.mjs'), DIRECT_DRIVER);
            writeFileSync(
                join(root, 'run.mjs'),
                `import * as loader from './laminar_generated/loader.mjs';
import { transcript } from './driver.mjs';
import { readFileSync } from 'node:fs';
const source = new WebAssembly.Module(readFileSync(new URL('./laminar_generated/program.wasm', import.meta.url)));
process.stdout.write(transcript(loader.createProgram, source, ${LM_WIRE_MAX_DEPTH}));
`,
            );
            expect(run(root, 'run.mjs')).toBe(EXPECTED);
        });

    it('holds the cap with headroom: the recursion probe on V8', () => {
        const bundle = buildProbeBundle();
        const root = temp('recursive-conformance-probe-');
        writeFileSync(join(root, 'loader.mjs'), bundle.loader);
        writeFileSync(join(root, 'program.wasm'), bundle.wasm);
        writeFileSync(join(root, 'probe.mjs'), PROBE_MODULE);
        writeFileSync(join(root, 'input.json'), JSON.stringify(bundle.input));
        writeFileSync(
            join(root, 'run.mjs'),
            `import * as loader from './loader.mjs';
import { runProbe } from './probe.mjs';
import { readFileSync } from 'node:fs';
const bytes = readFileSync(new URL('./program.wasm', import.meta.url));
const input = JSON.parse(readFileSync(new URL('./input.json', import.meta.url), 'utf8'));
process.stdout.write(JSON.stringify(runProbe({ loader, bytes, ...input })));
`,
        );
        const report = JSON.parse(run(root, 'run.mjs')) as ProbeReport;
        console.log(`[recursive-conformance] V8 recursion probe: ${JSON.stringify(report)}`);
        expectProbeFits(report);
    });
});
