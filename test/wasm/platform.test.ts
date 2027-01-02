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
import { wasmTarget } from '@/src/backend/target.ts';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import { generateWasmLoader } from '@/src/backends/wasm/loader.ts';
import { displayFloat } from '@/src/frontend/display.ts';
import {
    readOutcomeFrame,
    readWireValue,
    writeArgumentFrame,
    writeErrorOutcomeFrame,
    writeOutcomeFrame,
    type WasmBoundary,
    type WasmScalarKind,
    type WasmWireDefinition,
    type WasmWireUnion,
    type WireScope,
    type WasmWireValue,
} from '@/src/backends/wasm/bridge.ts';
import {
    assembleArtifact,
    emitBoundary,
    memoryInputMaterializer,
    runArtifact,
    type CachePolicy,
    type ValidatedBoundary,
    type Validation,
} from '@/src/boundary/index.ts';
import { defaultAssemblyDrivers, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { planWasmBoundary } from '@/src/backends/wasm/boundary.ts';
import { buildBoundaryFixture, type BuildBoundaryFixtureInput } from '@/test/boundary/fixture.ts';
import { buildArtifact, emitArtifact, prepareProject, runProject } from '@/src/platform-project.ts';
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

function echoBoundary(maxMemoryPages?: number): ValidatedBoundary {
    return validateWasm(
        {
            root: '/app/main.lm',
            modules: { '/app/main.lm': ECHO_SOURCE },
            operations: [],
            exports: ECHO_EXPORTS.map((name) => ({ name })),
            ...(maxMemoryPages !== undefined
                ? {
                      assembly: {
                          root: '/assembly',
                          profile: 'wasm-direct-node' as const,
                          declaration: {
                              module: 'host/wasm',
                              entry: 'driver.mjs',
                              maxMemoryPages,
                          },
                      },
                  }
                : {}),
        },
        { exports: [...ECHO_EXPORTS] },
    );
}

const CONSOLE_MODULE = (throws = false) => `type Console = {}
impl Console {
    ${throws ? 'alias OutputError = [OutputFailed]' : ''}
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

const TWO_OPERATION_CONSOLE = `type Console = {}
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
    /** The generated loader's type-directed codec, a mirror of bridge.ts. */
    readonly __bridge: {
        encodedSize(type: WasmWireValue, value: unknown): number;
        writeWireValue(type: WasmWireValue, value: unknown, view: DataView, offset: number): number;
        readWireValue(
            type: WasmWireValue,
            view: DataView,
            offset: number,
            limit: number,
        ): { value: unknown; next: number };
        writeArgumentFrame(
            parameters: readonly WasmWireValue[],
            values: readonly unknown[],
        ): Uint8Array;
        writeOutcomeFrame(result: WasmWireValue, value: unknown): Uint8Array;
        writeErrorOutcomeFrame(errors: WasmWireUnion, error: unknown): Uint8Array;
        readOutcomeFrame(
            result: WasmWireValue,
            errors: WasmWireUnion | undefined,
            view: DataView,
            offset: number,
            limit: number,
        ): unknown;
    };
};

let importCounter = 0;

/** Generate the binary and loader for a boundary, write them, and import the loader module. */
async function factoryFor(boundary: ValidatedBoundary, patch: Partial<WasmBoundary> = {}) {
    const plan = planWasmBoundary(boundary);
    const wasm = emitWasm(plan.concrete, { boundary: plan.boundary });
    // `patch` changes only what the loader embeds (the codec fuzz gives it recursive definitions
    // the guest has no entries for); the binary is the planned one.
    const files = generateWasmLoader(
        { ...plan.boundary, ...patch },
        {
            abiVersion: boundary.abiVersion,
            targetKey: boundary.targetKey,
            generatorVersion: boundary.generatorVersion,
            loweringFingerprint: 'sha256:test',
        },
    );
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
        const emitted = emitBoundary(boundary, defaultBoundaryTargets, {
            optimization: { optimize: false },
        });
        const paths = emitted.files.map((file) => file.path);
        expect(paths).toEqual(
            expect.arrayContaining([
                'host/wasm/laminar_generated/program.wasm',
                'host/wasm/laminar_generated/loader.mjs',
                'host/wasm/laminar_generated/loader.d.ts',
                'host/wasm/laminar_generated/program-bindings.json',
                'build/recipe.json',
            ]),
        );
        const wasm = emitted.files.find(
            (file) => file.path === 'host/wasm/laminar_generated/program.wasm',
        )!;
        expect(
            emitted.files.find((file) => file.path === 'host/wasm/laminar_generated/program.wasm')!
                .role,
        ).toBe('source');
        expect(WebAssembly.validate(wasm.bytes)).toBe(true);
        // The inventory hash is over the exact bytes, not their UTF-8 decoding.
        expect(wasm.sha256).toBe(createHash('sha256').update(wasm.bytes).digest('hex'));

        expect(emitted.recipe.profile).toBe('wasm-direct-node');
        if (emitted.recipe.profile !== 'wasm-direct-node') return;
        expect(emitted.recipe.output).toBe('executable');
        expect(emitted.recipe.module).toBe('host/wasm');
        expect(emitted.recipe.entry).toBe('driver.mjs');
        expect(emitted.recipe.operations).toBe('host.mjs');
        expect(emitted.recipe.executable).toBe('host/wasm/driver.mjs');
        expect(emitted.recipe.bindings).toBe('host/wasm/laminar_generated/program-bindings.json');
        expect(emitted.recipe.bridgeVersion).toBe(4);
        expect(emitted.recipe.inputs).toEqual({ module: 'host/wasm' });

        const bindings = JSON.parse(
            emitted.files.find(
                (file) => file.path === 'host/wasm/laminar_generated/program-bindings.json',
            )!.text,
        ) as {
            abiVersion: number;
            bridgeVersion: number;
            exports: { symbol: string; thunk: string; entry: number }[];
        };
        expect(bindings.abiVersion).toBe(1);
        expect(bindings.bridgeVersion).toBe(4);
        expect(bindings.exports[0]).toEqual({ symbol: 'answer', thunk: 'entry_0', entry: 0 });

        const declarations = emitted.files.find(
            (file) => file.path === 'host/wasm/laminar_generated/loader.d.ts',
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
        const emitted = emitBoundary(boundary, defaultBoundaryTargets);
        const destination = join(tempRoot('wasm-assemble'), 'artifact');
        const result = assembleArtifact(
            emitted,
            {
                destination,
                inputs: memoryInputMaterializer({
                    files: [{ path: 'host/wasm/driver.mjs', bytes: encode('export {};\n') }],
                }),
                resolver: () => {
                    throw Error('the direct Wasm profile must not probe a toolchain');
                },
                optimization: 0,
                cache: { mode: 'disabled' },
            },
            defaultAssemblyDrivers,
        );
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
        const off = emitBoundary(echoBoundary(), defaultBoundaryTargets, {
            optimization: { optimize: false },
        });
        const on = emitBoundary(echoBoundary(), defaultBoundaryTargets, {
            optimization: { optimize: true },
        });
        for (const emitted of [off, on]) {
            expect(emitted.inventory.map((entry) => entry.path)).toContain(
                'host/laminar_generated/program.wasm',
            );
            expect(WebAssembly.validate(emitted.files[0]!.bytes)).toBe(true);
        }
        expect(off.loweringFingerprint).not.toBe(on.loweringFingerprint);
    });

    it('includes maxMemoryPages in the lowering identity', () => {
        const small = emitBoundary(echoBoundary(8), defaultBoundaryTargets, {
            optimization: { optimize: true },
        });
        const again = emitBoundary(echoBoundary(8), defaultBoundaryTargets, {
            optimization: { optimize: true },
        });
        const large = emitBoundary(echoBoundary(1024), defaultBoundaryTargets, {
            optimization: { optimize: true },
        });
        expect(small.loweringFingerprint).toBe(again.loweringFingerprint);
        expect(small.loweringFingerprint).not.toBe(large.loweringFingerprint);
        // Both the emitted recipe and loader-stamped recipe carry the same identity.
        expect(small.recipe.loweringFingerprint).toBe(small.loweringFingerprint);
        const recipe = JSON.parse(
            small.files.find((file) => file.path === 'build/recipe.json')!.text,
        ) as { loweringFingerprint: string };
        expect(recipe.loweringFingerprint).toBe(small.loweringFingerprint);
        // The binary differs too: the module's declared maximum is the lowered bound.
        const wasmOf = (emitted: typeof small) =>
            emitted.files.find((file) => file.path.endsWith('/program.wasm'))!.bytes;
        expect(Buffer.from(wasmOf(small)).equals(Buffer.from(wasmOf(large)))).toBe(false);
    });
});

describe('wasm-direct-node: generated loader', () => {
    it('shows numbers as JavaScript does, in an interpolation and in an assertion', async () => {
        const names = ['show', 'nested', 'whole', 'compare'];
        const factory = await factoryFor(
            validateWasm(
                {
                    root: '/app/main.lm',
                    modules: {
                        '/app/main.lm': `show :: (Float) => String
fn show(value) { "\${value}" }
nested :: (Float) => String
fn nested(value) { "<\${(value, (1, value))}>" }
whole :: (Int, U64) => String
fn whole(a, b) { "\${a} \${b}" }
compare :: (Float) => String
fn compare(value) {
    try {
        assertEqual(value, 0.25)
        ""
    } catch { AssertionFailed(text) -> text }
}
`,
                    },
                    operations: [],
                    exports: names.map((name) => ({ name })),
                },
                { exports: names },
            ),
        );
        for (const value of [NaN, Infinity, -Infinity, -0, 0, 1, -1.5, 1e21, 5e-324, 0.1 + 0.2]) {
            const text = String(value);
            expect(factory.make().show(value)).toBe(text);
            expect(factory.make().nested(value)).toBe(`<(${text}, (1, ${text}))>`);
            expect(factory.make().compare(value)).toBe(
                `assertEqual failed\n  actual:   ${displayFloat(value)}\n  expected: 0.25`,
            );
        }
        expect(factory.make().whole(-(2n ** 63n), 2n ** 64n - 1n)).toBe(
            '-9223372036854775808 18446744073709551615',
        );
    });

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

    it('keeps the generated codec byte-for-byte with bridge.ts on scalars', async () => {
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
        const errors: WasmWireUnion = {
            tag: 'union',
            cases: [{ name: 'Boom', discriminator: 1, payload: [] }],
            layout: '',
        };
        const declared = factory.mod.__bridge.writeErrorOutcomeFrame(errors, { tag: 'Boom' });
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
// Differential fuzz: the generated loader's recursive codec against bridge.ts

const FUZZ_SEED = 0x5eed2024;
const FUZZ_ITERATIONS = 400;

/** mulberry32: a tiny deterministic generator so a failing case reproduces from the seed. */
function seeded(seed: number) {
    let state = seed >>> 0;
    const next = (): number => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (bound: number): number => Math.floor(next() * bound);
    const pick = <T>(items: readonly T[]): T => items[int(items.length)]!;
    return { next, int, pick, chance: (p: number) => next() < p };
}
type Rng = ReturnType<typeof seeded>;

const SCALARS: readonly WasmScalarKind[] = ['unit', 'bool', 'u8', 'u32', 'int', 'u64', 'float'];
const NAMES = ['a', 'b', 'tag', 'x', '__proto__', 'héllo', 'Tag', 'N0', 'constructor', 'e'];

// Recursive definitions the loader under fuzz embeds: list recursion, direct recursion, mutual
// recursion and a recursive record, with a deliberately small cap so the depth refusal is hit.
const fuzzInt: WasmWireValue = { tag: 'scalar', scalar: 'int', layout: 'l' };
const fuzzRef = (id: number): WasmWireValue => ({ tag: 'ref', id, layout: 'l' });
const FUZZ_DEFINITIONS: readonly WasmWireDefinition[] = [
    {
        tag: 'union',
        layout: 'l',
        cases: [
            {
                name: 'Branch',
                discriminator: 1,
                payload: [{ tag: 'vector', element: fuzzRef(0), container: 'list', layout: 'l' }],
            },
            { name: 'Leaf', discriminator: 2, payload: [fuzzInt] },
        ],
    },
    {
        tag: 'union',
        layout: 'l',
        cases: [
            { name: 'End', discriminator: 1, payload: [] },
            { name: 'Link', discriminator: 2, payload: [fuzzInt, fuzzRef(1)] },
        ],
    },
    {
        tag: 'union',
        layout: 'l',
        cases: [
            { name: 'X', discriminator: 1, payload: [fuzzInt] },
            { name: 'Y', discriminator: 2, payload: [fuzzRef(3)] },
        ],
    },
    {
        tag: 'union',
        layout: 'l',
        cases: [
            { name: 'W', discriminator: 1, payload: [fuzzRef(2)] },
            { name: 'Z', discriminator: 2, payload: [] },
        ],
    },
    {
        tag: 'record',
        layout: 'l',
        nominal: 'Rose',
        fields: [
            {
                name: 'kids',
                type: { tag: 'vector', element: fuzzRef(4), container: 'vector', layout: 'l' },
            },
            { name: 'value', type: fuzzInt },
        ],
    },
];
const FUZZ_SCOPE: WireScope = { definitions: FUZZ_DEFINITIONS, maxDepth: 12 };

function genType(rng: Rng, depth: number): WasmWireValue {
    const choice = rng.int(depth <= 0 ? 4 : 9);
    switch (choice) {
        case 3:
            if (depth <= 0) return fuzzRef(rng.int(FUZZ_DEFINITIONS.length));
            break;
        case 8:
            return fuzzRef(rng.int(FUZZ_DEFINITIONS.length));
    }
    switch (choice) {
        case 0:
            return { tag: 'scalar', scalar: rng.pick(SCALARS), layout: 'l' };
        case 1:
            return { tag: 'string', layout: 'l' };
        case 2:
            return { tag: 'bytes', layout: 'l' };
        case 3:
        case 4: {
            const names = [...NAMES].sort(() => rng.next() - 0.5).slice(0, rng.int(4));
            return {
                tag: 'record',
                fields: names.map((name) => ({ name, type: genType(rng, depth - 1) })),
                layout: 'l',
            };
        }
        case 5:
        case 6: {
            const names = [...NAMES].sort(() => rng.next() - 0.5).slice(0, 1 + rng.int(3));
            const discriminators = names.map((_, index) => index + 1).sort(() => rng.next() - 0.5);
            return {
                tag: 'union',
                cases: names.map((name, index) => ({
                    name,
                    discriminator: discriminators[index]!,
                    payload: Array.from({ length: rng.int(3) }, () => genType(rng, depth - 1)),
                })),
                layout: 'l',
            };
        }
        default:
            // The container never reaches the wire or the loader's JS codec; both must agree.
            return {
                tag: 'vector',
                element: genType(rng, depth - 1),
                container: rng.int(2) ? 'list' : 'vector',
                layout: 'l',
            };
    }
}

const STRINGS = ['', 'abc', 'héllo ☃', '\u{1F600}', '﻿bom', 'nul\u0000x'];
const FLOATS = [0, -0, 1.5, -2.25, NaN, Infinity, -Infinity, 5e-324];

/** Does a case reach a recursive value (so a fuel-starved generator should avoid it)? */
const reachesRef = (type: WasmWireValue): boolean =>
    type.tag === 'ref' ||
    (type.tag === 'record' && type.fields.some((field) => reachesRef(field.type))) ||
    (type.tag === 'union' &&
        type.cases.some((entry) => entry.payload.some((payload) => reachesRef(payload)))) ||
    (type.tag === 'vector' && reachesRef(type.element));

/** `fuel` bounds recursion: it drops by one per `ref`, and an empty tank picks terminal shapes. */
function genValue(rng: Rng, type: WasmWireValue, fuel = 5): unknown {
    switch (type.tag) {
        case 'ref':
            return genValue(rng, FUZZ_DEFINITIONS[type.id]!, fuel - 1);
        case 'scalar':
            switch (type.scalar) {
                case 'unit':
                    return null;
                case 'bool':
                    return rng.chance(0.5);
                case 'u8':
                    return rng.int(256);
                case 'u32':
                    return rng.pick([0, 1, 0xffffffff, rng.int(2 ** 31)]);
                case 'int':
                    return rng.pick([
                        -(2n ** 63n),
                        2n ** 63n - 1n,
                        0n,
                        BigInt(rng.int(1000) - 500),
                    ]);
                case 'u64':
                    return rng.pick([0n, 2n ** 64n - 1n, BigInt(rng.int(100000))]);
                case 'float':
                    return rng.pick(FLOATS);
            }
            return undefined;
        case 'string':
            return rng.pick(STRINGS);
        case 'bytes':
            return Uint8Array.from({ length: rng.int(6) }, () => rng.int(256));
        case 'record': {
            const record: Record<string, unknown> = {};
            for (const field of type.fields)
                Object.defineProperty(record, field.name, {
                    value: genValue(rng, field.type, fuel),
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
            return record;
        }
        case 'union': {
            const open =
                fuel > 0
                    ? type.cases
                    : type.cases.filter((entry) => !entry.payload.some(reachesRef));
            const found = rng.pick(open.length ? open : type.cases);
            return found.payload.length
                ? {
                      tag: found.name,
                      items: found.payload.map((payload) => genValue(rng, payload, fuel)),
                  }
                : rng.chance(0.5)
                  ? { tag: found.name }
                  : { tag: found.name, items: [] };
        }
        case 'vector':
            return Array.from({ length: fuel > 0 ? rng.int(4) : 0 }, () =>
                genValue(rng, type.element, fuel),
            );
    }
}

const WRONG = [
    null,
    undefined,
    'x',
    1,
    -1,
    2 ** 40,
    1n,
    -1n,
    2n ** 64n,
    true,
    [],
    [1, 2],
    {},
    { tag: 'zzz' },
    { tag: 'a', items: [1, 2, 3, 4] },
    new Uint8Array(2),
    '\ud800',
    () => 1,
];

/** Replace one randomly chosen node of a value with something of the wrong shape. */
function corruptValue(rng: Rng, value: unknown): unknown {
    const walk = (node: unknown): unknown => {
        if (rng.chance(0.35) || node === null || typeof node !== 'object')
            return rng.chance(0.15) ? corruptShape(node) : rng.pick(WRONG);
        if (node instanceof Uint8Array) return rng.chance(0.5) ? Array.from(node) : node;
        if (Array.isArray(node)) {
            if (!node.length) return rng.pick(WRONG);
            const copy = [...node];
            const index = rng.int(copy.length);
            if (rng.chance(0.2)) delete copy[index];
            else copy[index] = walk(copy[index]);
            return copy;
        }
        const keys = Reflect.ownKeys(node);
        if (!keys.length) return rng.pick(WRONG);
        const copy: Record<string | symbol, unknown> = { ...node };
        const key = rng.pick(keys);
        const mode = rng.int(4);
        if (mode === 0) delete copy[key];
        else if (mode === 1) copy.extraneous = 1;
        else copy[key] = walk(copy[key]);
        return copy;
    };
    return walk(value);
}

const corruptShape = (node: unknown): unknown =>
    Array.isArray(node)
        ? { length: node.length }
        : typeof node === 'object'
          ? [node]
          : { value: node };

function corruptFrame(rng: Rng, frame: Uint8Array): Uint8Array {
    const bytes = Uint8Array.from(frame);
    switch (rng.int(5)) {
        case 0:
            return bytes.slice(0, rng.int(bytes.length + 1));
        case 1: {
            const extended = new Uint8Array(bytes.length + 1 + rng.int(4));
            extended.set(bytes);
            return extended;
        }
        case 2:
            if (bytes.length) bytes[rng.int(bytes.length)] ^= 1 << rng.int(8);
            return bytes;
        case 3: {
            // Overwrite an arbitrary u32 (a count, length or discriminator) with an extreme value.
            if (bytes.length >= 4)
                new DataView(bytes.buffer).setUint32(
                    rng.int(bytes.length - 3),
                    rng.pick([0, 1, 0xffffffff, 0x80000000, 2 ** 24 + 1, bytes.length + 1]),
                    true,
                );
            return bytes;
        }
        default:
            for (let index = 0; index < 1 + rng.int(3); index++)
                if (bytes.length) bytes[rng.int(bytes.length)] = rng.int(256);
            return bytes;
    }
}

type Attempt<T> = { ok: true; value: T } | { ok: false };
const attempt = <T>(run: () => T): Attempt<T> => {
    try {
        return { ok: true, value: run() };
    } catch {
        return { ok: false };
    }
};
const same = (left: unknown, right: unknown): boolean => {
    try {
        expect(left).toEqual(right);
        return true;
    } catch {
        return false;
    }
};

describe('wasm-direct-node: generated loader codec vs bridge.ts (differential fuzz)', () => {
    it('agrees byte-for-byte on valid values and on every rejection', async () => {
        const { mod } = await factoryFor(echoBoundary(), {
            definitions: FUZZ_DEFINITIONS,
            maxDepth: FUZZ_SCOPE.maxDepth,
        });
        const loader = mod.__bridge;
        const rng = seeded(FUZZ_SEED);
        let rejectedValues = 0;
        let rejectedFrames = 0;
        let acceptedCorrupt = 0;
        let recursiveTypes = 0;
        for (let iteration = 0; iteration < FUZZ_ITERATIONS; iteration++) {
            const type = genType(rng, 3);
            if (reachesRef(type)) recursiveTypes++;
            const value = genValue(rng, type);
            const context = `seed ${FUZZ_SEED} iteration ${iteration}`;

            // Valid value: identical argument frame, identical outcome frames, identical decode.
            const want = writeArgumentFrame([type], [value], FUZZ_SCOPE);
            const got = loader.writeArgumentFrame([type], [value]);
            expect(Buffer.from(got).equals(Buffer.from(want)), context).toBe(true);
            expect(loader.encodedSize(type, value), context).toBe(want.length);
            const view = new DataView(want.buffer);
            const decodedByLoader = loader.readWireValue(type, view, 0, want.length);
            const decodedByBridge = readWireValue(type, view, 0, want.length, FUZZ_SCOPE);
            expect(decodedByLoader, context).toEqual(decodedByBridge);
            expect(decodedByLoader.next, context).toBe(want.length);
            const ok = writeOutcomeFrame(type, value, FUZZ_SCOPE);
            expect(Buffer.from(loader.writeOutcomeFrame(type, value)).equals(Buffer.from(ok))).toBe(
                true,
            );
            expect(
                loader.readOutcomeFrame(type, undefined, new DataView(ok.buffer), 0, ok.length),
            ).toEqual(
                readOutcomeFrame(
                    type,
                    undefined,
                    new DataView(ok.buffer),
                    0,
                    ok.length,
                    FUZZ_SCOPE,
                ),
            );
            const errors: WasmWireUnion = {
                tag: 'union',
                layout: 'e',
                cases: [
                    { name: 'Plain', discriminator: 1, payload: [] },
                    { name: 'Carry', discriminator: 2, payload: [type] },
                ],
            };
            const errorValue = { tag: 'Carry', items: [value] };
            const wantError = writeErrorOutcomeFrame(errors, errorValue, FUZZ_SCOPE);
            expect(
                Buffer.from(loader.writeErrorOutcomeFrame(errors, errorValue)).equals(
                    Buffer.from(wantError),
                ),
                context,
            ).toBe(true);
            expect(
                loader.readOutcomeFrame(
                    type,
                    errors,
                    new DataView(wantError.buffer),
                    0,
                    wantError.length,
                ),
                context,
            ).toEqual(
                readOutcomeFrame(
                    type,
                    errors,
                    new DataView(wantError.buffer),
                    0,
                    wantError.length,
                    FUZZ_SCOPE,
                ),
            );

            // Corrupted host value: both sides accept or both reject; accepted frames agree.
            const bad = corruptValue(rng, value);
            const badWant = attempt(() => writeArgumentFrame([type], [bad], FUZZ_SCOPE));
            const badGot = attempt(() => loader.writeArgumentFrame([type], [bad]));
            expect(badGot.ok, `${context}: value acceptance`).toBe(badWant.ok);
            if (badWant.ok && badGot.ok)
                expect(Buffer.from(badGot.value).equals(Buffer.from(badWant.value))).toBe(true);
            if (!badWant.ok) rejectedValues++;

            // Corrupted frame: identical rejection, and identical value and cursor when accepted.
            for (let round = 0; round < 3; round++) {
                const frame = corruptFrame(rng, want);
                const frameView = new DataView(frame.buffer);
                const limit = rng.chance(0.2) ? rng.int(frame.length + 1) : frame.length;
                const reference = attempt(() =>
                    readWireValue(type, frameView, 0, limit, FUZZ_SCOPE),
                );
                const generated = attempt(() => loader.readWireValue(type, frameView, 0, limit));
                expect(generated.ok, `${context}: frame acceptance`).toBe(reference.ok);
                if (reference.ok && generated.ok) {
                    expect(generated.value, context).toEqual(reference.value);
                    acceptedCorrupt++;
                } else rejectedFrames++;
                const outcome = attempt(() =>
                    readOutcomeFrame(type, errors, frameView, 0, frame.length, FUZZ_SCOPE),
                );
                const generatedOutcome = attempt(() =>
                    loader.readOutcomeFrame(type, errors, frameView, 0, frame.length),
                );
                expect(generatedOutcome.ok, `${context}: outcome acceptance`).toBe(outcome.ok);
                if (outcome.ok && generatedOutcome.ok)
                    expect(same(generatedOutcome.value, outcome.value), context).toBe(true);
            }
        }
        // The fuzz must actually exercise rejection, not only the happy path.
        expect(rejectedValues).toBeGreaterThan(FUZZ_ITERATIONS / 10);
        expect(rejectedFrames).toBeGreaterThan(FUZZ_ITERATIONS / 10);
        expect(acceptedCorrupt).toBeGreaterThan(0);
        // ... and a real share of the types must have been recursive.
        expect(recursiveTypes).toBeGreaterThan(FUZZ_ITERATIONS / 8);
    });

    it('agrees on the recursion cap: exactly maxDepth levels pass, one more is refused', async () => {
        const { mod } = await factoryFor(echoBoundary(), {
            definitions: FUZZ_DEFINITIONS,
            maxDepth: FUZZ_SCOPE.maxDepth,
        });
        const loader = mod.__bridge;
        const chain = fuzzRef(1);
        const chainOf = (levels: number): unknown => {
            let value: unknown = { tag: 'End' };
            for (let n = levels - 1; n >= 1; n--)
                value = { tag: 'Link', items: [BigInt(n), value] };
            return value;
        };
        const cap = FUZZ_SCOPE.maxDepth;
        for (const levels of [1, cap - 1, cap]) {
            const want = writeArgumentFrame([chain], [chainOf(levels)], FUZZ_SCOPE);
            expect(
                Buffer.from(loader.writeArgumentFrame([chain], [chainOf(levels)])).equals(
                    Buffer.from(want),
                ),
            ).toBe(true);
            const view = new DataView(want.buffer);
            expect(loader.readWireValue(chain, view, 0, want.length)).toEqual(
                readWireValue(chain, view, 0, want.length, FUZZ_SCOPE),
            );
        }
        for (const levels of [cap + 1, cap * 50]) {
            expect(
                attempt(() => writeArgumentFrame([chain], [chainOf(levels)], FUZZ_SCOPE)).ok,
            ).toBe(false);
            expect(attempt(() => loader.writeArgumentFrame([chain], [chainOf(levels)])).ok).toBe(
                false,
            );
            // The same value as bytes: a frame deeper than the cap is refused on read.
            const frame = new Uint8Array((levels - 1) * 12 + 4);
            const view = new DataView(frame.buffer);
            for (let n = 0; n < levels - 1; n++) {
                view.setUint32(n * 12, 2, true);
                view.setBigInt64(n * 12 + 4, BigInt(n + 1), true);
            }
            view.setUint32((levels - 1) * 12, 1, true);
            expect(attempt(() => readWireValue(chain, view, 0, frame.length, FUZZ_SCOPE)).ok).toBe(
                false,
            );
            expect(attempt(() => loader.readWireValue(chain, view, 0, frame.length)).ok).toBe(
                false,
            );
        }
        // A value that contains itself is a deep value: the cap ends it.
        const cyclic: { tag: string; items: unknown[] } = { tag: 'Link', items: [1n, undefined] };
        cyclic.items[1] = cyclic;
        expect(attempt(() => writeArgumentFrame([chain], [cyclic], FUZZ_SCOPE)).ok).toBe(false);
        expect(attempt(() => loader.writeArgumentFrame([chain], [cyclic])).ok).toBe(false);
        // A ref past the table is a malformed type, not a crash.
        expect(attempt(() => loader.encodedSize(fuzzRef(99), {})).ok).toBe(false);
    });

    it('rejects claimed-count attacks identically and without allocating the claim', async () => {
        const { mod } = await factoryFor(echoBoundary());
        const loader = mod.__bridge;
        const scalar = (kind: WasmScalarKind): WasmWireValue => ({
            tag: 'scalar',
            scalar: kind,
            layout: 'l',
        });
        const record: WasmWireValue = {
            tag: 'record',
            layout: 'l',
            fields: [
                { name: 'n', type: scalar('int') },
                { name: 's', type: { tag: 'string', layout: 'l' } },
            ],
        };
        const types: WasmWireValue[] = [
            { tag: 'string', layout: 'l' },
            { tag: 'bytes', layout: 'l' },
            { tag: 'vector', element: scalar('u8'), container: 'vector', layout: 'l' },
            { tag: 'vector', element: scalar('int'), container: 'vector', layout: 'l' },
            { tag: 'vector', element: record, container: 'vector', layout: 'l' },
            { tag: 'vector', element: scalar('unit'), container: 'vector', layout: 'l' },
            {
                tag: 'vector',
                container: 'vector',
                layout: 'l',
                element: {
                    tag: 'vector',
                    element: scalar('unit'),
                    container: 'vector',
                    layout: 'l',
                },
            },
            {
                tag: 'vector',
                element: { tag: 'record', fields: [], layout: 'l' },
                container: 'vector',
                layout: 'l',
            },
        ];
        for (const type of types)
            for (const claim of [0xffffffff, 0x7fffffff, 2 ** 24 + 1, 1000, 3]) {
                // A tiny frame (the count and at most a few bytes) that claims a huge payload.
                const frame = new Uint8Array(8);
                new DataView(frame.buffer).setUint32(0, claim, true);
                const view = new DataView(frame.buffer);
                const reference = attempt(() => readWireValue(type, view, 0, frame.length));
                const generated = attempt(() => loader.readWireValue(type, view, 0, frame.length));
                expect(generated.ok, `${type.tag} claim ${claim}`).toBe(reference.ok);
                if (claim > 1000 && type.tag !== 'string' && type.tag !== 'bytes')
                    expect(generated.ok, `${type.tag} claim ${claim} must reject`).toBe(false);
                if (reference.ok && generated.ok) expect(generated.value).toEqual(reference.value);
            }
        // A nested claim: a vector of vectors whose inner count lies about the remaining bytes.
        const nested: WasmWireValue = {
            tag: 'vector',
            container: 'vector',
            layout: 'l',
            element: { tag: 'vector', element: scalar('int'), container: 'vector', layout: 'l' },
        };
        const frame = new Uint8Array(12);
        new DataView(frame.buffer).setUint32(0, 1, true);
        new DataView(frame.buffer).setUint32(4, 0xffffffff, true);
        const view = new DataView(frame.buffer);
        expect(attempt(() => readWireValue(nested, view, 0, frame.length)).ok).toBe(false);
        expect(attempt(() => loader.readWireValue(nested, view, 0, frame.length)).ok).toBe(false);
    });
});

// ---------------------------------------------------------------------------------------------
// Compound entries, outcomes, declarations and aliasing on a real binary

const COMPOUND_ROW = '{id: Int, tag: String}';
const COMPOUND_SOURCE = `alias HostError = [Broken(String), Pair(Int, String), Plain]
type Lookup = {}
impl Lookup {
    sum :: (Vector(Int)) => Int
    fn sum(values) { 0 }
    twin :: () => {a: Vector(Int), b: Vector(Int)}
    fn twin() { {a: [::], b: [::]} }
    rows :: () => Vector(${COMPOUND_ROW})
    fn rows() { [::] }
    blob :: () => Vector(U8)
    fn blob() { [::] }
    failing :: (Int) ={HostError}> Int
    fn failing(n) { n }
}

echo_row :: (${COMPOUND_ROW}) => ${COMPOUND_ROW}
fn echo_row(value) { value }
echo_bytes :: (Vector(U8)) => Vector(U8)
fn echo_bytes(value) { value }
echo_two :: (Vector(Int), Vector(Int)) => {a: Vector(Int), b: Vector(Int)}
fn echo_two(a, b) { {a: a, b: b} }
sum_two :: (Vector(Int), Vector(Int)) => Int
fn sum_two(a, b) { Lookup.sum(a) + Lookup.sum(b) }
rows_entry :: () => Vector(${COMPOUND_ROW})
fn rows_entry() { Lookup.rows() }
twin_entry :: () => {a: Vector(Int), b: Vector(Int)}
fn twin_entry() { Lookup.twin() }
blob_entry :: () => Vector(U8)
fn blob_entry() { Lookup.blob() }
checked :: (Int) ={HostError}> Int
fn checked(n) { Lookup.failing(n) }
caught :: (Int) => String
fn caught(n) {
    try {
        let value = Lookup.failing(n)
        "fine"
    } catch {
        Broken(message) -> message
        Pair(_, text) -> text
        Plain -> "plain"
    }
}
plain :: (Int) => Int
fn plain(n) { n }
`;
const COMPOUND_HOSTED = ['sum', 'twin', 'rows', 'blob', 'failing'];
const COMPOUND_EXPORTS = [
    'echo_row',
    'echo_bytes',
    'echo_two',
    'sum_two',
    'rows_entry',
    'twin_entry',
    'blob_entry',
    'checked',
    'caught',
    'plain',
];

function compoundBoundary(): ValidatedBoundary {
    return validateWasm(
        {
            root: '/app/main.lm',
            modules: { '/app/Lookup.lm': COMPOUND_SOURCE, '/app/main.lm': 'import Lookup\n()' },
            operations: COMPOUND_HOSTED.map((name) => ({
                module: '/app/Lookup.lm',
                name: `Lookup.${name}`,
                ownerId: 'fixture',
            })),
            exports: COMPOUND_EXPORTS.map((name) => ({ name })),
            effectAliases: boundaryEffectAliases,
        },
        { hosted: COMPOUND_HOSTED, exports: COMPOUND_EXPORTS },
    );
}

type Ops = Record<string, (...args: unknown[]) => unknown>;
const ok = (value: unknown) => ({ status: 'ok', value });
const noHosts = (): Ops => ({
    sum: () => ok(0n),
    twin: () => ok({ a: [], b: [] }),
    rows: () => ok([]),
    blob: () => ok(new Uint8Array()),
    failing: (n) => ok(n),
});

describe('wasm-direct-node: compound entries and host results', () => {
    it('round-trips records, bytes and vectors through entries as fresh values', async () => {
        const factory = await factoryFor(compoundBoundary());
        const row = { id: -(2n ** 63n), tag: 'héllo ☃' };
        const echoed = factory.make(noHosts()).echo_row(row);
        expect(echoed).toEqual(row);
        expect(echoed).not.toBe(row);
        const bytes = Uint8Array.from([0, 1, 255, 7]);
        const back = factory.make(noHosts()).echo_bytes(bytes) as Uint8Array;
        expect(back).toBeInstanceOf(Uint8Array);
        expect(Array.from(back)).toEqual([0, 1, 255, 7]);
        expect(back).not.toBe(bytes);
        expect(factory.make(noHosts()).echo_bytes(new Uint8Array())).toEqual(new Uint8Array());
        // A subarray view is encoded by its own bytes, not the whole backing buffer.
        const window = Uint8Array.from([9, 8, 7, 6, 5]).subarray(1, 4);
        expect(Array.from(factory.make(noHosts()).echo_bytes(window) as Uint8Array)).toEqual([
            8, 7, 6,
        ]);
        // Number arrays are not bytes, and a record needs exactly its declared fields.
        expect(statusOf(() => factory.make(noHosts()).echo_bytes([1, 2]))).toBe('invalid-value');
        expect(statusOf(() => factory.make(noHosts()).echo_row({ id: 1n }))).toBe('invalid-value');
        expect(
            statusOf(() => factory.make(noHosts()).echo_row({ id: 1n, tag: 'x', extra: 1 })),
        ).toBe('invalid-value');
    });

    it('returns the plain value for an empty row and an outcome object for a non-empty one', async () => {
        const factory = await factoryFor(compoundBoundary());
        expect(factory.make(noHosts()).plain(5n)).toBe(5n);
        const program = factory.make(noHosts());
        expect(program.checked(4n)).toEqual({ status: 'ok', value: 4n });
        expect(factory.make({ ...noHosts(), failing: () => ok(7n) }).checked(1n)).toEqual({
            status: 'ok',
            value: 7n,
        });
        const declared = (error: unknown) => () => ({ status: 'declared-error', error });
        expect(
            factory.make({ ...noHosts(), failing: declared({ tag: 'Plain' }) }).checked(0n),
        ).toEqual({ status: 'declared-error', error: { tag: 'Plain' } });
        expect(
            factory
                .make({
                    ...noHosts(),
                    failing: declared({ tag: 'Pair', items: [-7n, 'x\u0000'] }),
                })
                .checked(0n),
        ).toEqual({ status: 'declared-error', error: { tag: 'Pair', items: [-7n, 'x\u0000'] } });
    });

    it('finishes the instance after a declared error instead of poisoning it', async () => {
        const factory = await factoryFor(compoundBoundary());
        const program = factory.make({
            ...noHosts(),
            failing: () => ({ status: 'declared-error', error: { tag: 'Broken', items: ['no'] } }),
        });
        expect(program.checked(1n)).toEqual({
            status: 'declared-error',
            error: { tag: 'Broken', items: ['no'] },
        });
        let caught: { status?: string; state?: string } | undefined;
        try {
            program.plain(1n);
        } catch (error) {
            caught = error as { status?: string; state?: string };
        }
        expect(caught?.status).toBe('lifecycle');
        expect(caught?.state).toBe('finished');
        // A thrown (failed) instance reports a different state.
        const failed = factory.make({ ...noHosts(), failing: () => ok('bad') });
        expect(statusOf(() => failed.checked(1n))).toBe('invalid-value');
        try {
            failed.plain(1n);
        } catch (error) {
            caught = error as { status?: string; state?: string };
        }
        expect(caught?.state).toBe('failed');
    });

    it('catches a payload error inside Laminar and rejects malformed host errors', async () => {
        const factory = await factoryFor(compoundBoundary());
        const declared = (error: unknown) => ({
            ...noHosts(),
            failing: () => ({ status: 'declared-error', error }),
        });
        expect(factory.make(declared({ tag: 'Broken', items: ['boom'] })).caught(0n)).toBe('boom');
        expect(factory.make(declared({ tag: 'Pair', items: [1n, 'two'] })).caught(0n)).toBe('two');
        expect(factory.make(declared({ tag: 'Plain' })).caught(0n)).toBe('plain');
        expect(factory.make(declared({ tag: 'Plain', items: [] })).caught(0n)).toBe('plain');
        const bad: unknown[] = [
            { tag: 'Nope' },
            { tag: 'Broken' },
            { tag: 'Broken', items: [] },
            { tag: 'Broken', items: ['a', 'b'] },
            { tag: 'Broken', items: [1n] },
            { tag: 'Pair', items: [1, 'x'] },
            { tag: 'Plain', items: ['x'] },
            { tag: 7 },
            'Plain',
            null,
            [],
        ];
        for (const error of bad)
            expect(
                statusOf(() => factory.make(declared(error)).caught(0n)),
                JSON.stringify(error, (_, v) => (typeof v === 'bigint' ? `${v}n` : v)),
            ).toBe('invalid-value');
        // Thenables are refused whether they carry an ok or an error.
        for (const result of [
            Promise.resolve(ok(1n)),
            Promise.resolve({ status: 'declared-error', error: { tag: 'Plain' } }),
            { status: 'ok', value: 1n, then: () => {} },
        ])
            expect(
                statusOf(() => factory.make({ ...noHosts(), failing: () => result }).caught(0n)),
            ).toBe('invalid-value');
        // An operation with no error row cannot return a declared error.
        expect(
            statusOf(() =>
                factory
                    .make({
                        ...noHosts(),
                        sum: () => ({ status: 'declared-error', error: { tag: 'Plain' } }),
                    })
                    .sum_two([1n], [2n]),
            ),
        ).toBe('invalid-value');
    });

    it('emits recursive declarations with real error rows and entry outcomes', async () => {
        const { files } = await factoryFor(compoundBoundary());
        const d = files.declarations;
        expect(d).toContain('export type HostOk<T>');
        expect(d).toContain('export type HostError<E extends string');
        // The hosted failing operation carries the real error row, with payload items.
        expect(d).toMatch(
            /failing\(parameter0: bigint\): HostOk<bigint> \| HostError<"Broken", readonly \[string\]> \| HostError<"Pair", readonly \[bigint, string\]> \| HostError<"Plain">;/,
        );
        // Entries with a row resolve to the outcome union; others return the value itself.
        expect(d).toMatch(/checked\(parameter0: bigint\): HostOk<bigint> \| HostError</);
        expect(d).toContain('plain(parameter0: bigint): bigint;');
        expect(d).toContain('echo_bytes(parameter0: Uint8Array): Uint8Array;');
        expect(d).toContain('sum(parameter0: ReadonlyArray<bigint>): HostOk<bigint>;');
        expect(d).toContain('echo_row(parameter0: { readonly id: bigint; readonly tag: string }');
        // The generated declarations compile as TypeScript.
        const directory = tempRoot('wasm-decl');
        writeFileSync(join(directory, 'loader.d.mts'), d);
        writeFileSync(
            join(directory, 'use.ts'),
            `import { createProgram, type Program } from './loader.mjs';
declare const program: Program;
const outcome = program.checked(1n);
if (outcome.status === 'ok') { const n: bigint = outcome.value; void n; }
else if (outcome.error.tag === 'Pair') { const [a, b]: readonly [bigint, string] = outcome.error.items; void a; void b; }
else if (outcome.error.tag === 'Plain') { const only: { readonly tag: 'Plain' } = outcome.error; void only; }
const total: bigint = program.plain(1n);
const bytes: Uint8Array = program.echo_bytes(new Uint8Array());
void total; void bytes; void createProgram;
`,
        );
        const tsc = spawnSync(
            process.execPath,
            [
                join(import.meta.dir, '../../node_modules/typescript/bin/tsc'),
                '--noEmit',
                '--ignoreConfig',
                '--strict',
                '--target',
                'es2022',
                '--module',
                'esnext',
                '--moduleResolution',
                'bundler',
                '--allowImportingTsExtensions',
                '--skipLibCheck',
                '--types',
                'node',
                '--typeRoots',
                join(import.meta.dir, '../../node_modules/@types'),
                join(directory, 'use.ts'),
            ],
            { encoding: 'utf8' },
        );
        expect(`${tsc.stdout}${tsc.stderr}`).toBe('');
        expect(tsc.status).toBe(0);
    });
});

describe('wasm-direct-node: aliasing and ownership at the boundary', () => {
    it('does not let the host mutate an argument after the call into the guest result', async () => {
        const factory = await factoryFor(compoundBoundary());
        const row = { id: 1n, tag: 'before' };
        const bytes = Uint8Array.from([1, 2, 3]);
        const echoedRow = factory.make(noHosts()).echo_row(row);
        const echoedBytes = factory.make(noHosts()).echo_bytes(bytes) as Uint8Array;
        row.tag = 'after';
        row.id = 99n;
        bytes[0] = 77;
        expect(echoedRow).toEqual({ id: 1n, tag: 'before' });
        expect(Array.from(echoedBytes)).toEqual([1, 2, 3]);
    });

    it('lets a host mutate what it received without the guest seeing it', async () => {
        const factory = await factoryFor(compoundBoundary());
        const received: bigint[][] = [];
        const program = factory.make({
            ...noHosts(),
            sum: (values) => {
                const array = values as bigint[];
                received.push(array);
                const total = array.reduce((a, b) => a + b, 0n);
                array.fill(1000n);
                array.push(5n);
                return ok(total);
            },
        });
        const shared = [1n, 2n, 3n];
        // The same array is passed as both arguments: each hosted call decodes its own copy.
        expect(program.sum_two(shared, shared)).toBe(12n);
        expect(received.length).toBe(2);
        expect(received[0]).not.toBe(received[1]);
        expect(shared).toEqual([1n, 2n, 3n]);
    });

    it('keeps the same array passed twice independent in the result', async () => {
        const factory = await factoryFor(compoundBoundary());
        const shared = [1n, 2n];
        const result = factory.make(noHosts()).echo_two(shared, shared) as {
            a: bigint[];
            b: bigint[];
        };
        expect(result.a).toEqual([1n, 2n]);
        expect(result.b).toEqual([1n, 2n]);
        expect(result.a).not.toBe(result.b);
        result.a.push(3n);
        expect(result.b).toEqual([1n, 2n]);
        expect(shared).toEqual([1n, 2n]);
    });

    it('accepts one shared host array or object in two result positions', async () => {
        const factory = await factoryFor(compoundBoundary());
        const shared = [4n, 5n];
        const twin = factory.make({ ...noHosts(), twin: () => ok({ a: shared, b: shared }) })
            .twin_entry as () => { a: bigint[]; b: bigint[] };
        const result = twin();
        expect(result).toEqual({ a: [4n, 5n], b: [4n, 5n] });
        expect(result.a).not.toBe(result.b);
        expect(result.a).not.toBe(shared);
        const row = { id: 3n, tag: 'shared' };
        const rows = factory
            .make({ ...noHosts(), rows: () => ok([row, row, row]) })
            .rows_entry() as { id: bigint; tag: string }[];
        expect(rows).toEqual([row, row, row]);
        expect(rows[0]).not.toBe(rows[1]);
        rows[0]!.tag = 'changed';
        expect(rows[1]!.tag).toBe('shared');
        // A host may also mutate a result after returning it; the guest already has its copy.
        const live = [1n, 2n];
        const retained = factory.make({
            ...noHosts(),
            twin: () => ok({ a: live, b: live }),
        });
        const first = retained.twin_entry() as { a: bigint[] };
        live.push(9n);
        expect(first.a).toEqual([1n, 2n]);
    });

    it('returns bytes that are not a view of linear memory', async () => {
        const factory = await factoryFor(compoundBoundary());
        // Capture the instance the loader creates so the test can grow and scribble on memory.
        const OriginalInstance = WebAssembly.Instance;
        let captured: WebAssembly.Instance | undefined;
        class CapturingInstance extends OriginalInstance {
            constructor(module: WebAssembly.Module, imports?: WebAssembly.Imports) {
                super(module, imports);
                captured = this;
            }
        }
        let program: ProgramInstance;
        try {
            WebAssembly.Instance = CapturingInstance as typeof WebAssembly.Instance;
            program = factory.make({ ...noHosts(), blob: () => ok(Uint8Array.from([1, 2, 3, 4])) });
        } finally {
            WebAssembly.Instance = OriginalInstance;
        }
        const memory = captured!.exports.memory as WebAssembly.Memory;
        const beforeBuffer = memory.buffer;
        const result = program.blob_entry() as Uint8Array;
        expect(Array.from(result)).toEqual([1, 2, 3, 4]);
        expect(result.buffer).not.toBe(beforeBuffer);
        expect(result.buffer.byteLength).toBe(result.length);
        expect(result.byteOffset).toBe(0);
        // Grow memory (detaching the old buffer) and overwrite all of it: the copy is unaffected.
        memory.grow(2);
        new Uint8Array(memory.buffer).fill(0xee);
        expect(Array.from(result)).toEqual([1, 2, 3, 4]);
        // Mutating the copy does not reach memory either.
        result[0] = 42;
        expect(new Uint8Array(memory.buffer)[0]).toBe(0xee);
    });

    it('copies a decoded Uint8Array out of a growing memory buffer in the codec', async () => {
        const { mod } = await factoryFor(echoBoundary());
        const type: WasmWireValue = { tag: 'bytes', layout: 'l' };
        const frame = writeArgumentFrame([type], [Uint8Array.from([5, 6, 7])]);
        const memory = new WebAssembly.Memory({ initial: 1, maximum: 4 });
        new Uint8Array(memory.buffer).set(frame, 128);
        const read = mod.__bridge.readWireValue(
            type,
            new DataView(memory.buffer),
            128,
            128 + frame.length,
        ) as { value: Uint8Array };
        memory.grow(1);
        new Uint8Array(memory.buffer).fill(0);
        expect(Array.from(read.value)).toEqual([5, 6, 7]);
        expect(read.value.buffer).not.toBe(memory.buffer);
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

const CONSOLE_LM = `type Console = {}
impl Console {
    effect Stdout
    alias OutputError = [OutputFailed]
    hosted line :: (String) ={OutputError, !Stdout}> ()
}
`;

const DRIVER_LM = `import Console

type Driver = {}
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
import { createProgram } from './laminar_generated/loader.mjs';
import { consoleLine } from './host.mjs';

const source = readFileSync(new URL('./laminar_generated/program.wasm', import.meta.url));
const program = createProgram(source, { consoleLine });
try {
    process.exitCode = Number(program.platformRun());
} catch (error) {
    process.stderr.write(String(error && error.message ? error.message : error) + '\\n');
    process.exitCode = 70;
}
`;

const HOST_MJS = `export function consoleLine(text) {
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
        schemaVersion: 2,
        id: 'local:wasm-direct',
        modules: ['Console', 'Driver'],
        entries: ['platformRun'],
        linkImports: ['Driver'],
        adapters: {
            'wasm-direct-node': {
                abiVersion: options.abiVersion ?? 1,
                product: 'executable',
                assembly: {
                    module: 'host/wasm',
                    entry: 'driver.mjs',
                    operations: 'host.mjs',
                },
            },
        },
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
                'host/wasm/laminar_generated/program.wasm',
                'host/wasm/laminar_generated/loader.mjs',
                'host/wasm/laminar_generated/loader.d.ts',
                'host/wasm/laminar_generated/program-bindings.json',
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
