// wasm-direct-node is deliberately absent: recursive nominals need ABI 2 and the stage 3 iterative
// conversion (wasm-platform-integration-plan.md).
// Platform unions 04 stage 9: one small corpus, one transcript, six profiles, for recursive types and
// nominal sums.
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
// Each host prints the same transcript, which is compared against one expected text, so the six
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
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    assembleArtifact,
    buildBoundaryFixture,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
    type EmittedBoundary,
} from '../../src/boundary/index.ts';
import {
    detectTarget,
    detectTsBrowserTarget,
    detectTsTarget,
    detectWasmBrowserTarget,
} from '../../src/backend/host.ts';
import { backendAvailable } from '../backend/backends.ts';
import { spawnSync } from 'node:child_process';
import { C_CORPUS, C_MAIN, C_WASM, WASM_JS, cTypes } from './recursive-conformance-c-host.ts';
import { GO_MAIN, goTypes } from './recursive-conformance-go-host.ts';
import { TS_DRIVER, TS_HOST } from './recursive-conformance-ts-host.ts';

setDefaultTimeout(600_000);

const PROFILES = [
    'c-native',
    'go-native',
    'ts-node',
    'emscripten-node',
    'ts-browser',
    'wasm-browser',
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
// The corpus. Types declared in an impl are public; the checked-error alias names `Lookup.Tree`.

const CORPUS = `type HostError = [Broken(String), Bad(Lookup.Tree)]
type Lookup := {}
impl Lookup {
    type Tree := [Leaf(Int), Branch(List(Tree))]
    type Chain := [End, Link(Int, Chain)]
    type A := [X(Int), Y(B)]
    type B := [Z, W(A)]
    type Msg := [Add(String), Done, Remove(Int)]
    type Node(m) := [Text(String), Column(List(Node(m))), Button(String, m)]
    tree :: (Tree) => Tree
    fn tree(t) { t }
    view :: (Node(Msg)) => Node(Msg)
    fn view(n) { n }
    failing :: (Int) ={HostError}> Tree
    fn failing(n) { Leaf(n) }
}

appTree :: (Lookup.Tree) => Lookup.Tree
fn appTree(t) { Lookup.tree(t) }
appChain :: (Lookup.Chain) => Lookup.Chain
fn appChain(c) { c }
appGrow :: (Lookup.Chain) => Lookup.Chain
fn appGrow(c) { Lookup.Chain.Link(0, c) }
appMutual :: (Lookup.A) => Lookup.A
fn appMutual(a) { a }
appSide :: (Lookup.B) => Lookup.B
fn appSide(b) { b }
appMsg :: (Lookup.Msg) => Lookup.Msg
fn appMsg(m) { m }
appView :: (Lookup.Node(Lookup.Msg)) => Lookup.Node(Lookup.Msg)
fn appView(n) { Lookup.view(n) }
appFailing :: (Int) => [Fine(Lookup.Tree), Bad(Lookup.Tree), Broke(String)]
fn appFailing(n) {
    try { Fine(Lookup.failing(n)) } catch {
        Bad(t) -> Bad(t)
        Broken(m) -> Broke(m)
    }
}
`;

const HOSTED = ['tree', 'view', 'failing'];
const EXPORTS = ['tree', 'chain', 'grow', 'mutual', 'side', 'msg', 'view', 'failing'];
const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/** The script every host runs, and the one transcript every profile must print. */
const EXPECTED = [
    'tree [1 [] [2 [3]] 4] -> [2 [] [3 [4]] 5]',
    'tree host storage freed and producer released after the call: result intact',
    'tree leaf 7 -> 8',
    'tree [] -> []',
    'tree 20000 leaves -> 20000 leaves, first 1, last 20000',
    'mutual X(7) -> X(7)',
    'mutual Y(Z) -> Y(Z)',
    'mutual Y(W(X(8))) -> Y(W(X(8)))',
    'mutual Y(W(Y(W(X(9))))) -> Y(W(Y(W(X(9)))))',
    'side W(X(5)) -> W(X(5))',
    'side Z -> Z',
    'msg Add(milk) -> Add(milk)',
    'msg Done -> Done',
    'msg Remove(7) -> Remove(7)',
    'view Column(Text(title), Button(add, Add(milk)), Column(Button(remove, Remove(7))), Column())',
    '  -> Column(Text(title!), Button(add!, Add(milk)), Column(Button(remove!, Remove(7))), Column())',
    'chain 0 links -> 0 links',
    'chain 5 links -> 5 links',
    'chain 999 links -> 999 links',
    'chain 1000 links -> refused',
    'chain 100000 links -> refused',
    'grow 998 links -> 999 links',
    'grow 999 links -> refused',
    'tree 999 nested branches -> 999 nested branches, leaf 8',
    'tree 1000 nested branches -> refused',
    'tree 100000 nested branches -> refused',
    'tree that lists itself -> refused',
    'chain whose link is itself -> refused',
    'failing 1 -> Bad([1 [2 []] 1])',
    'failing 2 -> Broke(boom)',
    'failing 8 -> Fine(8)',
    'failing 4 -> Bad(999 nested branches)',
    'failing 3 -> refused',
    '',
].join('\n');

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
    }[profile]();
    const assembly = {
        'c-native': { sources: ['host/c/main.c'] },
        'emscripten-node': { sources: ['host/c/main.c'] },
        'go-native': { module: 'host/go' },
        'ts-node': { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        'ts-browser': { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' },
        'wasm-browser': { sources: ['host/c/wasm.c'], module: 'host/js', entry: 'index.js' },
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
        assembly: { root: '/assembly', profile, declaration: assembly },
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
    return emitBoundary(checked.value, { optimization: { optimize } });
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

/** The transcript one profile's host produces from a built artifact. */
async function transcriptOf(profile: Profile, optimize: boolean): Promise<string> {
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
