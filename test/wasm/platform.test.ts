// Phase 1b of the direct Wasm platform integration: emit a binary + generated loader inventory,
// assemble it without a compiler, and drive the generated loader from Bun and Node. The real
// project API is exercised against a synthetic `wasm-direct-node` platform package.
import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { wasmTarget } from '../../src/backend/target.ts';
import { emitWasm } from '../../src/backends/wasm/emit.ts';
import { generateWasmLoader } from '../../src/backends/wasm/loader.ts';
import {
    readOutcomeFrame,
    writeArgumentFrame,
    writeErrorOutcomeFrame,
    writeOutcomeFrame,
    type WasmBoundary,
    type WasmScalarKind,
    type WasmWireUnion,
    type WasmWireValue,
} from '../../src/backends/wasm/bridge.ts';
import {
    assembleArtifact,
    buildBoundaryFixture,
    emitBoundary,
    memoryInputMaterializer,
    planWasmBoundary,
    runArtifact,
    type BuildBoundaryFixtureInput,
    type CachePolicy,
    type ValidatedBoundary,
    type Validation,
} from '../../src/boundary/index.ts';
import {
    buildArtifact,
    emitArtifact,
    prepareProject,
    runProject,
} from '../../src/platform-project.ts';
import { boundaryEffectAliases } from '../boundary/helpers.ts';

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const tempRoot = (label: string): string => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), `laminar-${label}-`)));
    roots.push(root);
    return root;
};

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

// ---------------------------------------------------------------------------------------------
// Boundary fixtures

type Symbols = { readonly hosted?: readonly string[]; readonly exports?: readonly string[] };

function validateWasm(
    input: Omit<BuildBoundaryFixtureInput, 'profile' | 'target' | 'abiVersion'>,
    symbols: Symbols = {},
): ValidatedBoundary {
    const fixture = buildBoundaryFixture({
        ...input,
        profile: 'wasm-direct-node',
        target: wasmTarget(),
        abiVersion: 1,
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, index) => ({
                operation: operation.id,
                symbol: symbols.hosted?.[index] ?? `host_${index}`,
            })),
            exports: fixture.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: symbols.exports?.[index] ?? `app_${index}`,
            })),
        },
    };
    const result: Validation<ValidatedBoundary> = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, undefined, 2));
    return result.value;
}

const ECHO_SOURCE = `echo :: (String) => String
fn echo(value) { value }

identityInt :: (Int) => Int
fn identityInt(value) { value }

identityU64 :: (U64) => U64
fn identityU64(value) { value }

identityFloat :: (Float) => Float
fn identityFloat(value) { value }

answer :: () => Int
fn answer() { 42 }
`;

const ECHO_EXPORTS = ['echo', 'identityInt', 'identityU64', 'identityFloat', 'answer'] as const;

function echoBoundary(): ValidatedBoundary {
    return validateWasm(
        {
            root: '/app/main.lm',
            modules: { '/app/main.lm': ECHO_SOURCE },
            operations: [],
            exports: ECHO_EXPORTS.map((name) => ({ name })),
        },
        { exports: [...ECHO_EXPORTS] },
    );
}

const CONSOLE_MODULE = (throws = false) => `type Console := {}
impl Console {
    ${throws ? 'type OutputError = [OutputFailed]' : ''}
    line :: (String) ={${throws ? 'OutputError, ' : ''}!Stdout}> ()
    fn line(text) { () }
}`;

const HOSTED_RUN = `import Console
run :: () => Int
fn run() {
    Console.line("direct")
    let operation = Console.line
    operation("indirect")
    7
}
`;

function hostedBoundary(source = HOSTED_RUN, throws = false): ValidatedBoundary {
    return validateWasm(
        {
            root: '/app/main.lm',
            modules: { '/app/Console.lm': CONSOLE_MODULE(throws), '/app/main.lm': source },
            operations: [{ module: '/app/Console.lm', name: 'Console.line', ownerId: 'fixture' }],
            exports: [{ name: 'run' }],
            effectAliases: boundaryEffectAliases,
        },
        { hosted: ['line'], exports: ['run'] },
    );
}

const TWO_OPERATION_CONSOLE = `type Console := {}
impl Console {
    line :: (String) ={!Stdout}> ()
    fn line(text) { () }
    flush :: () ={!Stdout}> ()
    fn flush() { () }
}`;

function twoOperationBoundary(): ValidatedBoundary {
    return validateWasm(
        {
            root: '/app/main.lm',
            modules: {
                '/app/Console.lm': TWO_OPERATION_CONSOLE,
                '/app/main.lm': `import Console
run :: () => Int
fn run() {
    Console.line("x")
    0
}
`,
            },
            operations: [
                { module: '/app/Console.lm', name: 'Console.line', ownerId: 'fixture' },
                { module: '/app/Console.lm', name: 'Console.flush', ownerId: 'fixture' },
            ],
            exports: [{ name: 'run' }],
            effectAliases: boundaryEffectAliases,
        },
        { hosted: ['line', 'flush'], exports: ['run'] },
    );
}

// ---------------------------------------------------------------------------------------------
// Generated artifacts

type ProgramInstance = { readonly bridgeVersion: number } & Record<
    string,
    (...args: unknown[]) => unknown
>;

type LoaderModule = {
    readonly BRIDGE_VERSION: number;
    readonly createProgram: (
        source: Uint8Array | ArrayBuffer | WebAssembly.Module,
        operations: Record<string, (...args: unknown[]) => unknown>,
        options?: { stdin?: () => string | Uint8Array },
    ) => ProgramInstance;
    /** The generated loader keeps a flat scalar/string codec; `kindOf` maps a wire type to it. */
    readonly __bridge: {
        fixedWidth(kind: string): number | undefined;
        encodedSize(kind: string, value: unknown): number;
        writeArgumentFrame(
            parameters: readonly WasmWireValue[],
            values: readonly unknown[],
        ): Uint8Array;
        writeOutcomeFrame(kind: string, value: unknown): Uint8Array;
        readOutcomeFrame(kind: string, view: DataView, offset?: number, limit?: number): unknown;
    };
};

let importCounter = 0;

/** Generate the binary and loader for a boundary, write them, and import the loader module. */
async function factoryFor(boundary: ValidatedBoundary) {
    const plan = planWasmBoundary(boundary);
    const wasm = emitWasm(plan.concrete, { boundary: plan.boundary });
    const files = generateWasmLoader(plan.boundary, {
        abiVersion: boundary.abiVersion,
        targetKey: boundary.targetKey,
        generatorVersion: boundary.generatorVersion,
        loweringFingerprint: 'sha256:test',
    });
    const directory = tempRoot('wasm-loader');
    writeFileSync(join(directory, 'loader.mjs'), files.loader);
    writeFileSync(join(directory, 'program.wasm'), wasm);
    const url = pathToFileURL(join(directory, 'loader.mjs')).href + `?v=${importCounter++}`;
    const mod = (await import(url)) as LoaderModule;
    return {
        directory,
        plan,
        wasm,
        files,
        mod,
        make: (
            operations: Record<string, (...args: unknown[]) => unknown> = {},
            options?: { stdin?: () => string | Uint8Array },
        ) => mod.createProgram(wasm, operations, options),
    };
}

const statusOf = (run: () => unknown): unknown => {
    try {
        run();
        return 'no-error';
    } catch (error) {
        return (error as { status?: unknown }).status;
    }
};

describe('wasm-direct-node: emitted inventory', () => {
    it('emits the binary, loader, declarations, binding map and recipe', () => {
        const boundary = validateWasm(
            {
                root: '/app/main.lm',
                modules: { '/app/main.lm': ECHO_SOURCE },
                operations: [],
                exports: [{ name: 'answer' }],
                assembly: {
                    root: '/assembly',
                    profile: 'wasm-direct-node',
                    declaration: {
                        module: 'host/wasm',
                        entry: 'driver.mjs',
                        operations: 'host.mjs',
                    },
                },
            },
            { exports: ['answer'] },
        );
        const emitted = emitBoundary(boundary, { optimization: { optimize: false } });
        const paths = emitted.files.map((file) => file.path);
        expect(paths).toEqual(
            expect.arrayContaining([
                'laminar_generated/program.wasm',
                'laminar_generated/loader.mjs',
                'laminar_generated/loader.d.ts',
                'laminar_generated/program-bindings.json',
                'build/recipe.json',
            ]),
        );
        const wasm = emitted.files.find((file) => file.path === 'laminar_generated/program.wasm')!;
        expect(
            emitted.files.find((file) => file.path === 'laminar_generated/program.wasm')!.role,
        ).toBe('source');
        expect(WebAssembly.validate(wasm.bytes)).toBe(true);
        // The inventory hash is over the exact bytes, not their UTF-8 decoding.
        expect(wasm.sha256).toBe(createHash('sha256').update(wasm.bytes).digest('hex'));

        expect(emitted.recipe.kind).toBe('wasm-direct-node');
        if (emitted.recipe.kind !== 'wasm-direct-node') return;
        expect(emitted.recipe.profile).toBe('wasm-direct-node');
        expect(emitted.recipe.output).toBe('executable');
        expect(emitted.recipe.module).toBe('host/wasm');
        expect(emitted.recipe.entry).toBe('driver.mjs');
        expect(emitted.recipe.operations).toBe('host.mjs');
        expect(emitted.recipe.executable).toBe('host/wasm/driver.mjs');
        expect(emitted.recipe.bindings).toBe('laminar_generated/program-bindings.json');
        expect(emitted.recipe.bridgeVersion).toBe(2);
        expect(emitted.recipe.inputs).toEqual({ module: 'host/wasm' });

        const bindings = JSON.parse(
            emitted.files.find((file) => file.path === 'laminar_generated/program-bindings.json')!
                .text,
        ) as {
            abiVersion: number;
            bridgeVersion: number;
            exports: { symbol: string; thunk: string; entry: number }[];
        };
        expect(bindings.abiVersion).toBe(1);
        expect(bindings.bridgeVersion).toBe(2);
        expect(bindings.exports[0]).toEqual({ symbol: 'answer', thunk: 'entry_0', entry: 0 });

        const declarations = emitted.files.find(
            (file) => file.path === 'laminar_generated/loader.d.ts',
        )!.text;
        expect(declarations).toContain('export declare function createProgram');
        expect(declarations).toContain('answer(): bigint;');
    });

    it('assembles without resolving a toolchain', () => {
        const boundary = validateWasm(
            {
                root: '/app/main.lm',
                modules: { '/app/main.lm': ECHO_SOURCE },
                operations: [],
                exports: [{ name: 'answer' }],
                assembly: {
                    root: '/assembly',
                    profile: 'wasm-direct-node',
                    declaration: { module: 'host/wasm', entry: 'driver.mjs' },
                },
            },
            { exports: ['answer'] },
        );
        const emitted = emitBoundary(boundary);
        const destination = join(tempRoot('wasm-assemble'), 'artifact');
        const result = assembleArtifact(emitted, {
            destination,
            inputs: memoryInputMaterializer({
                files: [{ path: 'host/wasm/driver.mjs', bytes: encode('export {};\n') }],
            }),
            resolver: () => {
                throw Error('the direct Wasm profile must not probe a toolchain');
            },
            optimization: 0,
            cache: { mode: 'disabled' },
        });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.description.kind).toBe('node-script');
        expect(result.value.description.execution).toEqual({
            command: 'host/wasm/driver.mjs',
            args: [],
            cwd: '.',
        });
        expect(result.value.description.requirements.toolchain.id).toBe('laminar-wasm');
        expect(result.value.description.requirements.toolchain.fingerprint).toMatch(/^sha256:/);
        expect(readFileSync(join(destination, 'host/wasm/driver.mjs'), 'utf8')).toStartWith(
            '#!/usr/bin/env node\n',
        );
    });

    it('optimizes on and off with the same artifact shape', () => {
        const off = emitBoundary(echoBoundary(), { optimization: { optimize: false } });
        const on = emitBoundary(echoBoundary(), { optimization: { optimize: true } });
        for (const emitted of [off, on]) {
            expect(emitted.inventory.map((entry) => entry.path)).toContain(
                'laminar_generated/program.wasm',
            );
            expect(WebAssembly.validate(emitted.files[0]!.bytes)).toBe(true);
        }
        expect(off.loweringFingerprint).not.toBe(on.loweringFingerprint);
    });
});

describe('wasm-direct-node: generated loader', () => {
    it('runs a parameterized string entry and an exact Int result', async () => {
        const factory = await factoryFor(echoBoundary());
        const text = 'héllo ☃ \u{1F600} x';
        expect(factory.make().echo(text)).toBe(text);
        expect(factory.make().answer()).toBe(42n);
    });

    it('round-trips exact Int/U64 endpoints, Float edges and tricky Unicode', async () => {
        const factory = await factoryFor(echoBoundary());
        const intMin = -(2n ** 63n);
        const intMax = 2n ** 63n - 1n;
        const u64Max = 2n ** 64n - 1n;
        expect(factory.make().identityInt(intMin)).toBe(intMin);
        expect(factory.make().identityInt(intMax)).toBe(intMax);
        expect(factory.make().identityU64(0n)).toBe(0n);
        expect(factory.make().identityU64(u64Max)).toBe(u64Max);
        expect(Number.isNaN(factory.make().identityFloat(NaN) as number)).toBe(true);
        expect(factory.make().identityFloat(Infinity)).toBe(Infinity);
        expect(factory.make().identityFloat(-Infinity)).toBe(-Infinity);
        expect(Object.is(factory.make().identityFloat(-0), -0)).toBe(true);
        const tricky = '﻿nul\u0000byte\nend';
        expect(factory.make().echo(tricky)).toBe(tricky);
        // A leading BOM is content, not a transport marker, and survives both directions.
        const bom = '﻿leading';
        expect(factory.make().echo(bom)).toBe(bom);
    });

    it('rejects value input mistakes before touching the guest', async () => {
        const factory = await factoryFor(echoBoundary());
        // 64-bit values require bigints, never rounded JS numbers, and strings reject unpaired
        // surrogates rather than silently replacing them.
        expect(statusOf(() => factory.make().identityInt(3))).toBe('invalid-value');
        expect(statusOf(() => factory.make().identityU64(-1n))).toBe('invalid-value');
        expect(statusOf(() => factory.make().echo('\ud800'))).toBe('invalid-value');
        // A conversion failure poisons the instance that saw it.
        const program = factory.make();
        expect(statusOf(() => program.identityU64(-1n))).toBe('invalid-value');
        expect(statusOf(() => program.echo('x'))).toBe('lifecycle');
    });

    it('calls a hosted operation directly and indirectly', async () => {
        const factory = await factoryFor(hostedBoundary());
        const calls: string[] = [];
        const program = factory.make({
            line: (text) => {
                calls.push(text as string);
                return { status: 'ok', value: null };
            },
        });
        expect(program.run()).toBe(7n);
        expect(calls).toEqual(['direct', 'indirect']);
    });

    it('maps a declared error caught by Laminar', async () => {
        const factory = await factoryFor(
            hostedBoundary(
                `import Console
run :: () => Int
fn run() {
    try {
        Console.line("fail")
        0
    } catch {
        OutputFailed -> 74
    }
}
`,
                true,
            ),
        );
        const program = factory.make({
            line: () => ({ status: 'declared-error', error: { tag: 'OutputFailed' } }),
        });
        expect(program.run()).toBe(74n);
    });

    it('validates all declared operations at creation, including unused ones', async () => {
        const factory = await factoryFor(twoOperationBoundary());
        expect(() => factory.make({})).toThrow(/line/);
        // `flush` is declared but never called; it is still required.
        expect(() => factory.make({ line: () => ({ status: 'ok', value: null }) })).toThrow(
            /flush/,
        );
    });

    it('refuses re-entry without executing or resetting', async () => {
        const factory = await factoryFor(echoBoundary());
        const program = factory.make();
        expect(program.answer()).toBe(42n);
        expect(statusOf(() => program.answer())).toBe('lifecycle');
        expect(statusOf(() => program.echo('x'))).toBe('lifecycle');
        // A separate createProgram call has independent state.
        expect(factory.make().answer()).toBe(42n);
    });

    it('reports a thrown host exception as host-fault', async () => {
        const factory = await factoryFor(hostedBoundary());
        const program = factory.make({
            line: () => {
                throw Error('host exploded');
            },
        });
        let caught: { status?: string; message?: string } | undefined;
        try {
            program.run();
        } catch (error) {
            caught = error as { status?: string; message?: string };
        }
        expect(caught?.status).toBe('host-fault');
        expect(caught?.message).toContain('host exploded');
        // The failure is permanent for this instance.
        expect(statusOf(() => program.run())).toBe('lifecycle');
    });

    it('rejects a malformed host value as invalid-value', async () => {
        const factory = await factoryFor(hostedBoundary());
        const program = factory.make({ line: () => ({ status: 'ok', value: 5 }) });
        expect(statusOf(() => program.run())).toBe('invalid-value');
    });

    it('rejects a host thenable as invalid-value', async () => {
        const factory = await factoryFor(hostedBoundary());
        const program = factory.make({
            line: () => Promise.resolve({ status: 'ok', value: null }),
        });
        expect(statusOf(() => program.run())).toBe('invalid-value');
    });

    it('poisons the instance after a guest trap and reports a fatal outcome', async () => {
        const factory = await factoryFor(echoBoundary());
        const program = factory.make();
        // The default arena is 256 pages (16 MiB); an 18 MiB argument frame makes the guest's
        // allocator trap before the entry executes.
        const huge = 'x'.repeat(18 * 1024 * 1024);
        let caught: { status?: string; message?: string; trapCode?: number } | undefined;
        try {
            program.echo(huge);
        } catch (error) {
            caught = error as { status?: string; message?: string; trapCode?: number };
        }
        expect(caught?.status).toBe('fatal');
        expect(caught?.message).toContain('Laminar trap 1');
        expect(statusOf(() => program.answer())).toBe('lifecycle');
    });

    it('checks the loader/bundle bridge version and required exports', async () => {
        const factory = await factoryFor(echoBoundary());
        // An empty module has no bridge exports and must fail before any entry.
        const empty = new WebAssembly.Module(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
        expect(() => factory.mod.createProgram(empty, {})).toThrow(/required export|compatible/);
        expect(() => factory.mod.createProgram(new Uint8Array([1, 2, 3]), {})).toThrow(
            /invalid WebAssembly/,
        );
    });

    it('keeps the generated codec byte-for-byte with bridge.ts', async () => {
        const factory = await factoryFor(echoBoundary());
        const parameters: WasmWireValue[] = [
            { tag: 'string', layout: 's' },
            { tag: 'scalar', scalar: 'u64', layout: 'u' },
            { tag: 'scalar', scalar: 'float', layout: 'f' },
            { tag: 'scalar', scalar: 'u8', layout: 'b' },
        ];
        const values = ['hé\0﻿', 2n ** 64n - 1n, -0, 255];
        const generated = factory.mod.__bridge.writeArgumentFrame(parameters, values);
        const reference = writeArgumentFrame(parameters, values);
        expect(Buffer.from(generated).equals(Buffer.from(reference))).toBe(true);

        // The generated loader's flat codec is keyed by the stage-1 wire kinds; bridge.ts is
        // type-directed. The cross-check maps each node to the kind the loader encodes.
        const kindOf = (type: WasmWireValue): string =>
            type.tag === 'scalar' ? type.scalar : 'string';
        const scalar = (scalar: WasmScalarKind): WasmWireValue => ({
            tag: 'scalar',
            scalar,
            layout: '',
        });
        const cases: [WasmWireValue, unknown][] = [
            [scalar('unit'), null],
            [scalar('bool'), true],
            [scalar('bool'), false],
            [scalar('u8'), 0],
            [scalar('u8'), 255],
            [scalar('u32'), 0xffffffff],
            [scalar('int'), -(2n ** 63n)],
            [scalar('int'), 2n ** 63n - 1n],
            [scalar('u64'), 2n ** 64n - 1n],
            [scalar('float'), -0],
            [scalar('float'), Infinity],
            [scalar('float'), -Infinity],
            [scalar('float'), NaN],
            [{ tag: 'string', layout: '' }, '﻿x\u0000y'],
        ];
        for (const [type, value] of cases) {
            const kind = kindOf(type);
            const got = factory.mod.__bridge.writeOutcomeFrame(kind, value);
            const want = writeOutcomeFrame(type, value);
            expect(Buffer.from(got).equals(Buffer.from(want))).toBe(true);
            const decoded = factory.mod.__bridge.readOutcomeFrame(
                kind,
                new DataView(want.buffer),
                0,
                want.length,
            );
            expect(decoded).toEqual(
                readOutcomeFrame(type, undefined, new DataView(want.buffer), 0, want.length),
            );
        }
        // A nullary declared error encodes as just its four-byte discriminator, exactly as the
        // loader's flat 'declared-error' frame does.
        const errors: WasmWireUnion = {
            tag: 'union',
            cases: [{ name: 'Boom', discriminator: 1, payload: [] }],
            layout: '',
        };
        const declared = factory.mod.__bridge.writeOutcomeFrame('declared-error', 1);
        const wantDeclared = writeErrorOutcomeFrame(errors, { tag: 'Boom' });
        expect(Buffer.from(declared).equals(Buffer.from(wantDeclared))).toBe(true);
    });

    it('runs the same generated loader under Node', async () => {
        const factory = await factoryFor(hostedBoundary());
        const driver = join(factory.directory, 'driver.mjs');
        writeFileSync(
            driver,
            `import { readFileSync } from 'node:fs';
import { createProgram } from './loader.mjs';
const program = createProgram(readFileSync(new URL('./program.wasm', import.meta.url)), {
    line(text) {
        process.stdout.write('line:' + text + '\\n');
        return { status: 'ok', value: null };
    },
});
process.stdout.write('result:' + String(program.run()) + '\\n');
`,
        );
        const child = spawnSync('node', [driver], { encoding: 'utf8' });
        expect(child.status).toBe(0);
        expect(child.stdout).toBe('line:direct\nline:indirect\nresult:7\n');
    });
});

// ---------------------------------------------------------------------------------------------
// Real project API against a synthetic platform package

const APP = `app { pf: platform "../pf" }
import pf.Console

fn main() {
    Console.line("hello from wasm — ünïcode")
}
`;

const PLATFORM_LM = `platform "local:wasm-direct"
requires { main :: () ={Console.OutputError, !Console.Stdout}> () }
exposes [Console, Driver]
`;

const CONSOLE_LM = `type Console := {}
impl Console {
    effect Stdout
    type OutputError = [OutputFailed]
    hosted line :: (String) ={OutputError, !Stdout}> ()
}
`;

const DRIVER_LM = `import Console

type Driver := {}
impl Driver {
    // The application callback is closed over by the linking wrapper.
    run :: (() ={Console.OutputError, !Console.Stdout}> ()) ={!Console.Stdout}> Int
    fn run(entry) {
        try {
            entry()
            0
        } catch {
            OutputFailed -> 74
        }
    }
}
`;

const ENTRY_LM = `platformRun :: () ={!Console.Stdout}> Int
fn platformRun() { Driver.run(main) }

()`;

const DRIVER_MJS = `import { readFileSync } from 'node:fs';
import { createProgram } from '../../laminar_generated/loader.mjs';
import { line } from './host.mjs';

const source = readFileSync(new URL('../../laminar_generated/program.wasm', import.meta.url));
const program = createProgram(source, { line });
try {
    process.exitCode = Number(program.platformRun());
} catch (error) {
    process.stderr.write(String(error && error.message ? error.message : error) + '\\n');
    process.exitCode = 70;
}
`;

const HOST_MJS = `export function line(text) {
    if (process.argv.includes('--fail-output'))
        return { status: 'declared-error', error: { tag: 'OutputFailed' } };
    process.stdout.write(text + '\\n');
    return { status: 'ok', value: null };
}
`;

function platformWorkspace(options: { host?: string; abiVersion?: number } = {}) {
    const root = tempRoot('wasm-platform-project');
    const pf = join(root, 'pf');
    mkdirSync(join(pf, 'host/wasm'), { recursive: true });
    mkdirSync(join(root, 'app'));
    const manifest = {
        schemaVersion: 1,
        id: 'local:wasm-direct',
        root: '.',
        modules: ['Console', 'Driver'],
        entries: ['platformRun'],
        link: { imports: ['Driver'], source: 'entry.lm' },
        adapters: [
            {
                id: 'local:wasm-direct/wasm-direct-node',
                profile: 'wasm-direct-node',
                abiVersion: options.abiVersion ?? 1,
                operations: { 'Console.line': 'line' },
                exports: { platformRun: 'platformRun' },
                product: 'executable',
                assembly: {
                    module: 'host/wasm',
                    entry: 'driver.mjs',
                    operations: 'host.mjs',
                },
            },
        ],
    };
    writeFileSync(join(pf, 'platform.json'), JSON.stringify(manifest, null, 2));
    writeFileSync(join(pf, 'platform.lm'), PLATFORM_LM);
    writeFileSync(join(pf, 'Console.lm'), CONSOLE_LM);
    writeFileSync(join(pf, 'Driver.lm'), DRIVER_LM);
    writeFileSync(join(pf, 'entry.lm'), ENTRY_LM);
    writeFileSync(join(pf, 'host/wasm/driver.mjs'), DRIVER_MJS);
    writeFileSync(join(pf, 'host/wasm/host.mjs'), options.host ?? HOST_MJS);
    const file = join(root, 'app/main.lm');
    writeFileSync(file, APP);
    const text = readFileSync(file, 'utf8');
    return {
        root,
        pf,
        file,
        text,
        hostPath: join(pf, 'host/wasm/host.mjs'),
        request: () => ({
            file,
            text,
            sourceId: file,
            target: 'wasm',
            typeErrors: 'strict' as const,
        }),
        destination: (name: string) => join(root, name),
    };
}

const throwingResolver = () => {
    throw Error('the direct Wasm profile must not probe a toolchain');
};

const noCache: CachePolicy = { mode: 'disabled' };
const cli = (...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dir, '../../cli/laminar.ts'), ...args], {
        encoding: 'utf8',
        env: { ...process.env, LAMINAR_BUILD_CACHE: '0' },
    });

describe('wasm-direct-node: project build and run', () => {
    it('builds and runs the app with a Unicode line and exits 0', () => {
        const workspace = platformWorkspace();
        const project = prepareProject(workspace.request());
        const run = runProject(project, { resolver: throwingResolver, cache: noCache });
        expect(run.stdout).toBe('hello from wasm — ünïcode\n');
        expect(run.status).toBe(0);
    });

    it('maps --fail-output to the checked error and exit 74 with no stdout', () => {
        const workspace = platformWorkspace();
        const project = prepareProject(workspace.request());
        const run = runProject(project, {
            resolver: throwingResolver,
            cache: noCache,
            args: ['--fail-output'],
        });
        expect(run.stdout).toBe('');
        expect(run.status).toBe(74);
    });

    for (const optimize of [false, true]) {
        it(`runs with optimize=${optimize}`, () => {
            const workspace = platformWorkspace();
            const project = prepareProject(workspace.request());
            const run = runProject(project, {
                optimize,
                resolver: throwingResolver,
                cache: noCache,
            });
            expect(run.stdout).toBe('hello from wasm — ünïcode\n');
            expect(run.status).toBe(0);
        });
    }

    it('builds a node-script artifact and runs it through runArtifact', () => {
        const workspace = platformWorkspace();
        const project = prepareProject(workspace.request());
        const built = buildArtifact(project, {
            destination: workspace.destination('built'),
            resolver: throwingResolver,
            cache: noCache,
        });
        expect(built.description.state).toBe('built');
        expect(built.description.kind).toBe('node-script');
        expect(built.description.execution).toEqual({
            command: 'host/wasm/driver.mjs',
            args: [],
            cwd: '.',
        });
        const run = runArtifact(built, { args: [] });
        expect(run.ok).toBe(true);
        if (!run.ok) return;
        expect(run.stdout).toBe('hello from wasm — ünïcode\n');
        expect(run.status).toBe(0);
    });

    it('stages on emit without running the host', () => {
        const workspace = platformWorkspace();
        const project = prepareProject(workspace.request());
        const emitted = emitArtifact(project, {
            destination: workspace.destination('emitted'),
            cache: noCache,
        });
        expect(emitted.description.state).toBe('emitted');
        expect(emitted.description.execution).toBeUndefined();
        const paths = emitted.files.map((file) => file.path);
        expect(paths).toEqual(
            expect.arrayContaining([
                'laminar_generated/program.wasm',
                'laminar_generated/loader.mjs',
                'laminar_generated/loader.d.ts',
                'laminar_generated/program-bindings.json',
                'build/recipe.json',
            ]),
        );
        // Emit neither imports nor makes the host runnable.
        expect(readFileSync(join(emitted.root, 'host/wasm/driver.mjs'), 'utf8')).not.toStartWith(
            '#!',
        );
    });

    it('keys the cache by host source and reuses an identical build', () => {
        const workspace = platformWorkspace();
        const cache: CachePolicy = { mode: 'enabled', directory: join(workspace.root, 'cache') };
        const first = buildArtifact(prepareProject(workspace.request()), {
            destination: workspace.destination('cache-1'),
            resolver: throwingResolver,
            cache,
        });
        expect(first.cacheStatus).toBe('miss');
        const second = buildArtifact(prepareProject(workspace.request()), {
            destination: workspace.destination('cache-2'),
            resolver: throwingResolver,
            cache,
        });
        expect(second.cacheStatus).toBe('hit');

        writeFileSync(workspace.hostPath, `${HOST_MJS}\n// changed host source\n`);
        const third = buildArtifact(prepareProject(workspace.request()), {
            destination: workspace.destination('cache-3'),
            resolver: throwingResolver,
            cache,
        });
        expect(third.cacheStatus).toBe('miss');
        expect(third.assemblyFingerprint).not.toBe(first.assemblyFingerprint);
    });

    it('checks without importing the host', () => {
        const workspace = platformWorkspace({
            host: `throw new Error('the host module must never be imported by check');\n${HOST_MJS}`,
        });
        const checked = cli('check', workspace.file, '--target', 'wasm');
        expect(checked.status).toBe(0);
        expect(checked.stdout).toBe(`${workspace.file}: ok\n`);
    });

    it('rejects an ABI 2 adapter when running', () => {
        const workspace = platformWorkspace({ abiVersion: 2 });
        const run = cli('run', workspace.file, '--target', 'wasm');
        expect(run.status).not.toBe(0);
        expect(`${run.stdout}\n${run.stderr}`).toMatch(/ABI 1|unsupported-abi/);
    });
});
