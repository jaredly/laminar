/**
 * Record field defaults across the reference, native, Go and TypeScript backends, plus
 * publication (docs/done/record-field-defaults-plan.md, stage 4).
 *
 * The value samples run on every backend selected by `LAMINAR_BACKENDS`; native builds both
 * sanitized `-O0` and plain `-O2` (see `expectRun`). Cross-module construction is compiled for
 * every selected backend, and the publication checks read the checked interfaces directly.
 */
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import {
    backendAvailable,
    executionEnabled,
    expectRun,
    selectedBackends,
} from './backend/backends.ts';
import { recordDefaultSamples } from './backend/record-default-samples.ts';
import { MemoryModuleHost, analyzeProgram, checkProgram } from '../src/modules.ts';
import { CompileError, checkSource, compileSource, compileTs } from './backend/checked-source.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';
import { detectTarget } from '../src/backend/host.ts';
import { buildCompiled } from '../src/build.ts';
import { buildTs } from '../src/backends/ts/build.ts';
import { moduleOptions } from './backend/module-fixtures.ts';

for (const backend of selectedBackends())
    describe.skipIf(!backendAvailable(backend))(`record defaults on ${backend}`, () => {
        for (const sample of recordDefaultSamples)
            it(sample.name, () => expectRun(backend, sample.source, sample), 120_000);
    });

describe('record defaults: errors do not fall back', () => {
    const code = (source: string) => {
        try {
            checkSource(source);
        } catch (error) {
            if (error instanceof CompileError) return error.code;
            throw error;
        }
        return 'ok';
    };
    it('still requires an omitted field without a default', () => {
        expect(code('type C := {a: Int = 1, b: Int}\n{ C.{a: 2} }')).toBe('type-mismatch');
    });
    it('never falls back for an explicit value that does not check', () => {
        expect(code('type C := {a: Int = 1, b: Int}\n{ C.{a: true, b: 2} }')).toBe('type-mismatch');
    });
    it('refuses to rely on a default through a spread', () => {
        expect(
            code(`type P := {x: Int = 1, y: Int}
fn f(r: {z: Int}): P { P.{...r, y: 9} }
f({z: 5})`),
        ).toBe('default-spread');
    });
});

const openModule = `type Open := {
    width: U32 = 800,
    height: U32 = 600,
    title: String = "Untitled",
    color: Open.Color = Open.Color.Green,
    inner: Open.Inner = Open.Inner.{a: 3},
    opt: Option(Int) = Some(7),
    list: List(Int) = [1, 2],
}
impl Open {
    type Color := [Red, Green, Blue]
    type Inner := { a: Int = 1, b: Int = 2 }
}`;

const opaqueModule = `type opaque Hidden := {n: Int = 6, m: Int}
impl Hidden {
    fn reveal(value: Hidden) { let Hidden.{n, m: _} = value
 n }
    fn make() { Hidden.{m: 1} }
}`;

const crossModuleFiles = { '/app/Open.lm': openModule, '/app/Hidden.lm': opaqueModule };
const crossModuleSource = `import Open as O
type Wrap := { inner: O.Inner = O.Inner.{a: 9}, required: Bool }
{ let settings = O.{width: 1024}
  let wrap = Wrap.{required: true}
  (settings.width, settings.height, settings.title,
   match settings.color { O.Color.Red -> 0; O.Color.Green -> 1; O.Color.Blue -> 2 },
   settings.inner.a, settings.inner.b,
   match settings.opt { None -> 0; Some(x) -> x }, settings.list,
   wrap.inner.a, wrap.inner.b) }`;
const crossModuleExpected = [1024, 600, 'Untitled', 1, 3, 2, 7, [1, 2], 9, 2];

const analysis = (text: string, files: Record<string, string>) =>
    analyzeProgram(
        { id: '/app/main.lm', path: '/app/main.lm', text },
        { host: new MemoryModuleHost(files) },
    );

describe('record defaults: publication', () => {
    it('publishes non-opaque defaults and keeps opaque ones compiler-only', () => {
        const checked = analysis('import Open\nimport Hidden\n1', crossModuleFiles);
        const interfaceOf = (path: string) =>
            [...checked.interfaces].find(([unit]) => unit.source.path === path)![1];
        const open = interfaceOf('/app/Open.lm');
        const openIdentity = declarationIdentity('/app/Open.lm', ['Open']);
        const colorIdentity = declarationIdentity('/app/Open.lm', ['Open', 'Color']);
        const innerIdentity = declarationIdentity('/app/Open.lm', ['Open', 'Inner']);
        const published = open.checked.types.get(openIdentity)!;
        expect(published.kind).toBe('nominal');
        if (published.kind === 'nominal')
            expect(published.defaults).toEqual({
                width: { kind: 'int', text: '800', scalar: 'U32' },
                height: { kind: 'int', text: '600', scalar: 'U32' },
                title: { kind: 'string', value: 'Untitled' },
                color: { kind: 'constructor', type: colorIdentity, tag: 'Green', args: [] },
                inner: {
                    kind: 'constructor',
                    type: innerIdentity,
                    tag: innerIdentity,
                    args: [
                        {
                            kind: 'record',
                            fields: [
                                { name: 'a', value: { kind: 'int', text: '3', scalar: 'Int' } },
                                { name: 'b', value: { kind: 'int', text: '2', scalar: 'Int' } },
                            ],
                        },
                    ],
                },
                opt: { kind: 'option', value: { kind: 'int', text: '7', scalar: 'Int' } },
                list: {
                    kind: 'list',
                    items: [
                        { kind: 'int', text: '1', scalar: 'Int' },
                        { kind: 'int', text: '2', scalar: 'Int' },
                    ],
                },
            });

        const hidden = interfaceOf('/app/Hidden.lm');
        const hiddenIdentity = declarationIdentity('/app/Hidden.lm', ['Hidden']);
        // Importers see only an abstract identity; the canonical defaults stay in the
        // compiler-only implementation metadata.
        const visible = hidden.checked.types.get(hiddenIdentity)!;
        expect(visible.kind).toBe('abstract');
        expect((visible as { defaults?: unknown }).defaults).toBeUndefined();
        const implementation = hidden.checked.implementation!.types.get(hiddenIdentity)!;
        expect(implementation.kind === 'nominal' && implementation.defaults).toEqual({
            n: { kind: 'int', text: '6', scalar: 'Int' },
        });
    });

    it('keeps an opaque type unconstructible outside its owner', () => {
        expect(() => analysis('import Hidden\nHidden.{m: 1}', crossModuleFiles)).toThrow(
            CompileError,
        );
    });

    it('lets a downstream module observe a changed default after a rebuild', () => {
        const program = (width: number) =>
            checkProgram(
                {
                    id: '/app/main.lm',
                    path: '/app/main.lm',
                    text: 'import Settings\n{ let s = Settings.{height: 1}\n s.width }',
                },
                {
                    host: new MemoryModuleHost({
                        '/app/Settings.lm': `type Settings := { width: U32 = ${width}, height: U32 = 600 }`,
                    }),
                },
            );
        expect(executeTypedProgram(program(800))).toBe(800);
        expect(executeTypedProgram(program(801))).toBe(801);
    });
});

for (const name of ['native', 'go'] as const)
    describe.skipIf(!executionEnabled(name))(`cross-module defaults on ${name}`, () => {
        for (const [label, flags] of [
            ['sanitized', { sanitize: true }],
            ['optimized', { optimize: true }],
        ] as const)
            it(`fills omissions in an importing module (${label})`, () => {
                const target = detectTarget(name);
                const compiled = compileSource(crossModuleSource, {
                    ...moduleOptions(crossModuleFiles),
                    target,
                });
                const built = buildCompiled(compiled, target, flags);
                try {
                    const result = spawnSync(built.command, built.args, {
                        encoding: 'utf8',
                        timeout: 30_000,
                    });
                    expect(result.stderr).toBe('');
                    expect(result.status).toBe(0);
                    expect(JSON.parse(result.stdout.trim())).toEqual(crossModuleExpected);
                } finally {
                    rmSync(built.directory, { recursive: true, force: true });
                }
            });
    });

describe.skipIf(!selectedBackends().includes('ts'))('cross-module defaults on ts', () => {
    it('fills omissions in an importing module on Bun and Node', () => {
        const entry = compileTs(
            checkSource(crossModuleSource, moduleOptions(crossModuleFiles)),
        ).code;
        const built = buildTs([{ name: 'cross_module_defaults', source: entry }]);
        try {
            for (const run of built.runs) {
                expect(run.stdout).toBe('');
                expect(run.result).toEqual({ result: crossModuleExpected });
            }
        } finally {
            built.cleanup();
        }
    }, 120_000);
});
