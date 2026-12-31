// Stage 3 phase 1 of the direct Wasm platform integration: the loader's lifecycle policy. A
// `repeatable` (embedded) instance serves many entries; a `single` one is unchanged.
//
// Spike result: before the thunk preamble, with the lifecycle guard lifted, nothing observable
// leaked between entries. The loader's `reset()` already rewinds the arena and clears the guest's
// `error` global, the decoder window (`bridge_cursor`/`bridge_end`) is set per frame, a hosted
// call keeps no state across entries, and `recordedTrapCode` is cleared per entry. What the
// thunk did *not* do was own that state itself, so it depended on the loader having called
// `reset()`. The preamble now clears `error` and the decoder window in the thunk (removing it
// leaves every test here passing, so it is defense in depth), and the "thunk runs without the
// loader's reset" test pins that entries chain when driven through the exports directly.
// `rng` is deliberately not reset: a stream of draws should continue across entries.
import { afterAll, describe, expect, it } from 'bun:test';
import {
    mkdtempSync,
    realpathSync,
    rmSync,
    writeFileSync,
    cpSync,
    mkdirSync,
    readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { wasmTarget } from '@/src/backend/target.ts';
import { emitWasm } from '@/src/backends/wasm/emit.ts';
import { generateWasmLoader } from '@/src/backends/wasm/loader.ts';
import { type EntryPolicy, type ValidatedBoundary } from '@/src/boundary/index.ts';
import { planWasmBoundary } from '@/src/backends/wasm/boundary.ts';
import { buildBoundaryFixture, type BuildBoundaryFixtureInput } from '@/test/boundary/fixture.ts';
import { prepareProject, runProject } from '@/src/platform-project.ts';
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

const SOURCE = `alias StepError = [Rejected(String), Negative]
type Hooks = {}
impl Hooks {
    gate :: (Int) ={StepError}> Int
    fn gate(n) { n }
    note :: (String) => ()
    fn note(text) { () }
}

step :: (Int) => Int
fn step(n) { n + 1 }
echo :: (String) => String
fn echo(text) { text }
gated :: (Int) ={StepError}> Int
fn gated(n) { Hooks.gate(n) }
noted :: (String) => String
fn noted(text) {
    Hooks.note("noted")
    text
}
many :: (Int, String) => Int
fn many(n, text) {
    let operation = Hooks.note
    for i in 0..n {
        operation(text)
    }
    n - n
}
caught :: (Int) => Int
fn caught(n) {
    let mut value = try { Hooks.gate(n) } catch { _ -> 7 }
    Hooks.note("after")
    value
}
`;
const HOSTED = ['gate', 'note'];
const EXPORTS = ['step', 'echo', 'gated', 'noted', 'many', 'caught'];

function boundaryFor(entryPolicy?: EntryPolicy): ValidatedBoundary {
    const input: BuildBoundaryFixtureInput = {
        root: '/app/main.lm',
        modules: { '/app/Hooks.lm': SOURCE, '/app/main.lm': 'import Hooks\n()' },
        operations: HOSTED.map((name) => ({
            module: '/app/Hooks.lm',
            name: `Hooks.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name })),
        effectAliases: boundaryEffectAliases,
        profile: 'wasm-direct-node',
        target: wasmTarget(),
        abiVersion: 1,
        ...(entryPolicy ? { entryPolicy } : {}),
    };
    const fixture = buildBoundaryFixture(input);
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, index) => ({
                operation: operation.id,
                symbol: HOSTED[index]!,
            })),
            exports: fixture.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: EXPORTS[index]!,
            })),
        },
    };
    const result = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, undefined, 2));
    return result.value;
}

type Ops = Record<string, (...args: unknown[]) => unknown>;
type Program = Record<string, (...args: any[]) => any>;
type LoaderModule = {
    createProgram: (
        source: Uint8Array | WebAssembly.Module,
        operations: Ops,
    ) => Program & { bridgeVersion: number };
};

const ok = (value: unknown) => ({ status: 'ok', value });
const hosts = (overrides: Ops = {}): Ops => ({
    gate: (n) => ok(n),
    note: () => ok(null),
    ...overrides,
});

let importCounter = 0;

async function build(options: {
    entryPolicy?: EntryPolicy;
    optimize: boolean;
    maxMemoryPages?: number;
}) {
    const boundary = boundaryFor(options.entryPolicy);
    const plan = planWasmBoundary(boundary, { optimization: { optimize: options.optimize } });
    const wasm = emitWasm(plan.concrete, {
        boundary: plan.boundary,
        ...(options.maxMemoryPages ? { maxMemoryPages: options.maxMemoryPages } : {}),
    });
    const files = generateWasmLoader(plan.boundary, {
        abiVersion: boundary.abiVersion,
        targetKey: boundary.targetKey,
        generatorVersion: boundary.generatorVersion,
        loweringFingerprint: 'sha256:test',
    });
    const directory = tempRoot('wasm-repeatable');
    writeFileSync(join(directory, 'loader.mjs'), files.loader);
    const mod = (await import(
        pathToFileURL(join(directory, 'loader.mjs')).href + `?v=${importCounter++}`
    )) as LoaderModule;
    return {
        plan,
        wasm,
        files,
        make: (operations: Ops = hosts()) => mod.createProgram(wasm, operations),
    };
}

const thrown = (run: () => unknown): { status?: string; state?: string; message?: string } => {
    try {
        run();
    } catch (error) {
        return error as { status?: string; state?: string; message?: string };
    }
    throw Error('expected the call to throw');
};

for (const optimize of [false, true]) {
    describe(`wasm-direct-node repeatable lifecycle (optimize ${optimize})`, () => {
        it('compiles the policy into the plan, loader and declarations', async () => {
            const repeatable = await build({ entryPolicy: 'repeatable', optimize });
            expect(repeatable.plan.boundary.entryPolicy).toBe('repeatable');
            expect(repeatable.files.declarations).toContain('This product is repeatable');
            const single = await build({ optimize });
            expect(single.plan.boundary.entryPolicy).toBe('single');
            expect(single.files.declarations).toContain('An instance serves one entry');
            expect(repeatable.files.loader).not.toBe(single.files.loader);
        });

        it('enters the same instance 1000 times on a tiny arena', async () => {
            // Two pages hold the static data plus about 60 KiB of arena. Each call moves a
            // 4 KiB string in and out, so without a per-entry rewind 1000 calls would need
            // several megabytes.
            const built = await build({ entryPolicy: 'repeatable', optimize, maxMemoryPages: 3 });
            const program = built.make();
            const text = 'x'.repeat(4096);
            for (let call = 0; call < 1000; call++) {
                expect(program.step(BigInt(call))).toBe(BigInt(call + 1));
                expect(program.echo(text)).toBe(text);
            }
            // The same budget is exhausted by one oversized entry, which is fatal and permanent.
            const error = thrown(() => program.echo('y'.repeat(256 * 1024)));
            expect(error.status).toBe('fatal');
            expect(thrown(() => program.step(1n)).status).toBe('lifecycle');
        });

        it('serves a declared error and then a success on the same instance', async () => {
            const built = await build({ entryPolicy: 'repeatable', optimize });
            let reject = true;
            const program = built.make(
                hosts({
                    gate: (n) =>
                        reject
                            ? {
                                  status: 'declared-error',
                                  error: { tag: 'Rejected', items: ['no'] },
                              }
                            : ok(n),
                }),
            );
            expect(program.gated(1n)).toEqual({
                status: 'declared-error',
                error: { tag: 'Rejected', items: ['no'] },
            });
            reject = false;
            expect(program.gated(2n)).toEqual({ status: 'ok', value: 2n });
            // A pending-error flag must not leak into an entry that cannot raise.
            reject = true;
            expect(program.gated(3n)).toEqual({
                status: 'declared-error',
                error: { tag: 'Rejected', items: ['no'] },
            });
            expect(program.step(9n)).toBe(10n);
            expect(program.echo('still fine')).toBe('still fine');
        });

        it('keeps many host calls in one entry inside the reusable scratch frame', async () => {
            const built = await build({
                entryPolicy: 'repeatable',
                optimize,
                maxMemoryPages: optimize ? 3 : 16,
            });
            let noteCalls = 0;
            const program = built.make(
                hosts({
                    note: () => {
                        noteCalls++;
                        return ok(null);
                    },
                }),
            );
            const text = '0123456789abcdef0123456789abcdef';
            expect(program.many(2000n, text)).toBe(0n);
            expect(noteCalls).toBe(2000);
            expect(program.many(10n, text)).toBe(0n);
            expect(noteCalls).toBe(2010);
            expect(program.step(4n)).toBe(5n);
        });

        it('catches a declared hosted error and continues in the same repeatable entry', async () => {
            const built = await build({ entryPolicy: 'repeatable', optimize });
            let reject = true;
            let notes = 0;
            const program = built.make(
                hosts({
                    gate: (n) =>
                        reject
                            ? {
                                  status: 'declared-error',
                                  error: { tag: 'Rejected', items: ['no'] },
                              }
                            : ok(n),
                    note: () => {
                        notes++;
                        return ok(null);
                    },
                }),
            );
            expect(program.caught(1n)).toBe(7n);
            expect(notes).toBe(1);
            reject = false;
            expect(program.caught(2n)).toBe(2n);
            expect(notes).toBe(2);
            expect(program.step(8n)).toBe(9n);
        });

        it('stays failed after a trap and names the state', async () => {
            const built = await build({ entryPolicy: 'repeatable', optimize, maxMemoryPages: 3 });
            const program = built.make();
            expect(program.step(1n)).toBe(2n);
            const trap = thrown(() => program.echo('z'.repeat(1024 * 1024)));
            expect(trap.status).toBe('fatal');
            expect(trap.message).toContain('Laminar trap 1');
            for (const call of [() => program.step(1n), () => program.echo('x')]) {
                const refused = thrown(call);
                expect(refused.status).toBe('lifecycle');
                expect(refused.state).toBe('failed');
                expect(refused.message).toContain('the instance is failed');
            }
        });

        it('stays failed after a host fault and after an invalid value', async () => {
            const built = await build({ entryPolicy: 'repeatable', optimize });
            const faulty = built.make(
                hosts({
                    note: () => {
                        throw Error('host exploded');
                    },
                }),
            );
            expect(faulty.step(1n)).toBe(2n);
            expect(thrown(() => faulty.noted('a')).status).toBe('host-fault');
            expect(thrown(() => faulty.step(1n)).state).toBe('failed');

            const invalid = built.make(hosts({ note: () => ok(5) }));
            expect(thrown(() => invalid.noted('a')).status).toBe('invalid-value');
            expect(thrown(() => invalid.step(1n)).state).toBe('failed');

            // An argument the loader cannot encode is also an invalid-value outcome.
            const argument = built.make();
            expect(thrown(() => argument.step(1)).status).toBe('invalid-value');
            expect(thrown(() => argument.step(1n)).state).toBe('failed');
        });

        it('refuses a call made while an entry is running, without executing it', async () => {
            const built = await build({ entryPolicy: 'repeatable', optimize });
            let program!: Program;
            const inner: { status?: string; state?: string }[] = [];
            program = built.make(
                hosts({
                    note: () => {
                        try {
                            program.step(100n);
                        } catch (error) {
                            inner.push(error as { status?: string; state?: string });
                        }
                        return ok(null);
                    },
                }),
            );
            // The host catches the refusal and returns normally, so the outer entry completes.
            expect(program.noted('outer')).toBe('outer');
            expect(inner.map((error) => [error.status, error.state])).toEqual([
                ['lifecycle', 'running'],
            ]);
            expect(program.step(1n)).toBe(2n);

            // A host that lets the refusal escape faults the outer entry (and so fails the instance).
            const escaping = built.make(
                hosts({
                    note: () => {
                        escaping.step(100n);
                        return ok(null);
                    },
                }),
            );
            // The host's exception is a host fault; its cause is the lifecycle refusal.
            const escaped = thrown(() => escaping.noted('x')) as { status?: string; cause?: any };
            expect(escaped.status).toBe('host-fault');
            expect(escaped.cause?.status).toBe('lifecycle');
            expect(escaped.cause?.state).toBe('running');
            expect(thrown(() => escaping.step(1n)).state).toBe('failed');
        });

        it('shares nothing between two instances of the same module', async () => {
            const built = await build({ entryPolicy: 'repeatable', optimize });
            const a = built.make();
            const b = built.make();
            const text = 'shared?';
            expect(a.echo(text)).toBe(text);
            // Failing one instance leaves the other usable, in either order.
            expect(thrown(() => a.step(1)).status).toBe('invalid-value');
            expect(thrown(() => a.step(1n)).state).toBe('failed');
            expect(b.step(1n)).toBe(2n);
            expect(b.echo('b')).toBe('b');
            expect(built.make().step(5n)).toBe(6n);
            // Interleaved calls on two live instances keep separate arenas.
            const c = built.make();
            const d = built.make();
            for (let n = 0n; n < 50n; n++) {
                expect(c.step(n)).toBe(n + 1n);
                expect(d.step(n * 2n)).toBe(n * 2n + 1n);
            }
        });

        it('keeps the single policy exactly as it was', async () => {
            for (const built of [
                await build({ optimize }),
                await build({ entryPolicy: 'single', optimize }),
            ]) {
                const program = built.make();
                expect(program.step(1n)).toBe(2n);
                const refused = thrown(() => program.step(1n));
                expect(refused.status).toBe('lifecycle');
                expect(refused.state).toBe('finished');
                expect(refused.message).toContain('the instance is finished');

                const declared = built.make(
                    hosts({
                        gate: () => ({ status: 'declared-error', error: { tag: 'Negative' } }),
                    }),
                );
                expect(declared.gated(1n)).toEqual({
                    status: 'declared-error',
                    error: { tag: 'Negative' },
                });
                expect(thrown(() => declared.gated(1n)).state).toBe('finished');

                const failed = built.make();
                expect(thrown(() => failed.step(1)).status).toBe('invalid-value');
                expect(thrown(() => failed.step(1n)).state).toBe('failed');
            }
        });

        it('lets a thunk run without the loader having reset the arena or the error flag', async () => {
            // Drive the exports directly: the thunk's own preamble, not the loader, must give
            // every entry a clean `error` flag and decoder window. A declared error leaves the
            // thunk having cleared `error` itself; a second thunk call then needs no reset.
            const built = await build({ entryPolicy: 'repeatable', optimize });
            const module = new WebAssembly.Module(built.wasm);
            const trapped: number[] = [];
            const imports: Record<string, Record<string, unknown>> = {
                laminar: {},
                laminar_host: {},
            };
            for (const entry of WebAssembly.Module.imports(module)) {
                imports[entry.module]![entry.name] =
                    entry.module === 'laminar_host'
                        ? () => {
                              throw Error('unexpected host call');
                          }
                        : entry.name === 'trap'
                          ? (code: number) => trapped.push(code)
                          : () => 0;
            }
            const instance = new WebAssembly.Instance(module, imports as WebAssembly.Imports);
            const exports = instance.exports as Record<string, any>;
            const stepIndex = EXPORTS.indexOf('step');
            const frame = (n: bigint) => {
                const pointer = exports.allocate(8);
                new DataView(exports.memory.buffer).setBigInt64(pointer, n, true);
                return pointer;
            };
            const outcome = (n: bigint) => {
                const pointer = exports[`entry_${stepIndex}`](frame(n), 8);
                const view = new DataView(exports.memory.buffer);
                return {
                    length: view.getUint32(pointer, true),
                    status: view.getUint32(pointer + 4, true),
                    value: view.getBigInt64(pointer + 8, true),
                };
            };
            // Back to back with no reset in between: each entry sets up its own state.
            expect(outcome(1n)).toEqual({ length: 8, status: 0, value: 2n });
            expect(outcome(41n)).toEqual({ length: 8, status: 0, value: 42n });
            exports.reset();
            expect(outcome(7n)).toEqual({ length: 8, status: 0, value: 8n });
            expect(trapped).toEqual([]);
        });
    });
}

// ---------------------------------------------------------------------------------------------
// Project plumbing: `repeatable` is accepted on an embedded wasm-direct-node adapter only.

const examples = join(import.meta.dir, '../../examples/platforms');

function workspace(edit: (adapter: any) => void) {
    const root = tempRoot('wasm-repeatable-project');
    const packageRoot = join(root, 'pf');
    cpSync(join(examples, 'portable-cli'), packageRoot, { recursive: true });
    const path = join(packageRoot, 'platform.json');
    const json = JSON.parse(readFileSync(path, 'utf8'));
    edit(json.adapters['wasm-direct-node']);
    writeFileSync(path, JSON.stringify(json));
    mkdirSync(join(root, 'app'));
    const file = join(root, 'app/main.lm');
    writeFileSync(file, `app { pf: platform "../pf" }\nimport pf.Console\n\nConsole.line("hi")\n`);
    return { file, text: readFileSync(file, 'utf8') };
}

const project = (edit: (adapter: any) => void) => {
    const { file, text } = workspace(edit);
    return prepareProject({
        file,
        text,
        sourceId: file,
        target: 'wasm',
        typeErrors: 'strict',
    });
};

describe('wasm-direct-node entry policy declaration', () => {
    it('accepts `repeatable` on an embedded product and refuses to run it', () => {
        const prepared = project((adapter) => {
            adapter.product = 'embedded';
            adapter.entryPolicy = 'repeatable';
        });
        expect(prepared.profile).toBe('wasm-direct-node');
        expect(prepared.product).toBe('embedded');
        const validated = prepared.validate();
        expect(validated.ok).toBe(true);
        if (validated.ok) expect(validated.value.conventions.entryPolicy).toBe('repeatable');
        expect(() => runProject(prepared)).toThrow(/embedding host/);
    });

    it('rejects `repeatable` on an executable product', () => {
        expect(() =>
            project((adapter) => {
                adapter.entryPolicy = 'repeatable';
            }),
        ).toThrow(/entry-policy|executable product/);
    });

    it('defaults to `single` without a declaration', () => {
        const validated = project(() => {}).validate();
        expect(validated.ok).toBe(true);
        if (validated.ok) expect(validated.value.conventions.entryPolicy).toBe('single');
    });
});
