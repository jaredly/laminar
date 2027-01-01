import { describe, expect, it } from 'bun:test';
import { emitBoundary } from '@/src/boundary/index.ts';
import { compileBoundary, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { emitCBoundarySource } from '@/src/backends/c/boundary.ts';
import { emitTsBoundarySource } from '@/src/backends/ts/boundary.ts';
import { emitGoBoundarySource } from '@/src/backends/go/boundary.ts';
import { runtimeSource } from '@/src/backends/ts/build.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { contractCheckTarget, profileForTarget } from '@/src/platform-target.ts';
import { goNativeTarget } from './helpers.ts';
import { buildRich } from './rich.ts';

const validate = (profile: 'c-native' | 'go-native') => {
    const fixture = buildRich(profile, profile === 'c-native' ? undefined : goNativeTarget);
    const result = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return { fixture, boundary: result.value };
};

const file = (files: readonly { path: string; text: string }[], path: string) =>
    files.find((entry) => entry.path === path)?.text;

describe('boundary source preview with only virtual compiler inputs', () => {
    it.each([
        [
            'native',
            'host_read',
            'run',
            { sources: ['host/main.c'] },
            'host/laminar_generated/program.c',
        ],
        [
            'go',
            'HostRead',
            'Run',
            { module: 'host/go' },
            'host/host/go/laminar_generated/bindings/program.go',
        ],
        [
            'ts',
            'hostRead',
            'run',
            { module: 'host/ts', entry: 'main.ts', operations: 'operations.ts' },
            'host/ts/laminar_generated/program.ts',
        ],
    ] as const)(
        'uses the selected %s adapter and emits the CLI program',
        (command, operation, entry, declaration, path) => {
            const profile = profileForTarget(command);
            const target = contractCheckTarget(profile);
            const source = (path: string, text: string) => ({ id: path, path, text });
            const root = source(
                '/playground/main.lm',
                'app { pf: platform "./pf" }\nimport pf.Host\nfn run() { Host.read() }',
            );
            const contract = source(
                '/playground/pf/platform.lm',
                'platform "fixture"\nrequires { run :: () => Int }\nexposes [Host]',
            );
            const config = source(
                '/playground/pf/platform.json',
                JSON.stringify({
                    schemaVersion: 2,
                    id: 'fixture',
                    modules: ['Host'],
                    entries: ['run'],
                    adapters: {
                        [profile]: {
                            assembly: declaration,
                        },
                    },
                }),
            );
            const host = new MemoryModuleHost({
                '/playground/pf/Host.lm': 'type Host = {}\nimpl Host { hosted read :: () => Int }',
            });
            const checked = preparePlatformProject({
                root,
                contract,
                config,
                host,
                profile,
                target,
                assembly: { root: '/playground/pf', profile, declaration },
            });
            const result = checked.validate();
            if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
            const boundary = result.value;
            const options = { optimization: { optimize: false } };
            const concreteSource =
                command === 'ts'
                    ? undefined
                    : command === 'go'
                      ? emitGoBoundarySource(boundary, options)
                      : emitCBoundarySource(boundary, options);
            const generated =
                concreteSource ?? emitTsBoundarySource(boundary, runtimeSource('.js'), options);
            expect(generated.program).toBe(
                file(emitBoundary(boundary, defaultBoundaryTargets, options).files, path)!,
            );
            expect(generated.program).toContain(operation);
            expect(generated.program).toContain(entry);
            expect(generated.optimized.passesEnabled).toBe(false);
            if (concreteSource) {
                expect(concreteSource.concrete.entries).toHaveLength(1);
                expect(
                    concreteSource.concrete.wrappers.some((wrapper) => wrapper.kind === 'host'),
                ).toBe(true);
            }
            if (command === 'ts') expect(generated.program).toContain('../operations.js');
        },
    );

    it('emits the Go string runtime for a platform build that interpolates a Float', () => {
        const source = (path: string, text: string) => ({ id: path, path, text });
        const root = source(
            '/playground/main.lm',
            'app { pf: platform "./pf" }\nfn text(x: Float): String { "${x}" }\nfn run() { text(1.5) }',
        );
        const contract = source(
            '/playground/pf/platform.lm',
            'platform "fixture"\nrequires { run :: () => String }\nexposes [Host]',
        );
        const config = source(
            '/playground/pf/platform.json',
            JSON.stringify({
                schemaVersion: 2,
                id: 'fixture',
                modules: ['Host'],
                entries: ['run'],
                adapters: { 'go-native': { assembly: { module: 'host/go' } } },
            }),
        );
        const host = new MemoryModuleHost({
            '/playground/pf/Host.lm': 'type Host = {}\nimpl Host { hosted read :: () => Int }',
        });
        const checked = preparePlatformProject({
            root,
            contract,
            config,
            host,
            profile: 'go-native',
            target: contractCheckTarget('go-native'),
            assembly: {
                root: '/playground/pf',
                profile: 'go-native',
                declaration: { module: 'host/go' },
            },
        });
        const result = checked.validate();
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        const generated = emitGoBoundarySource(result.value, { optimization: { optimize: false } });
        expect(generated.program).toMatch(/_display_u40_display\(/);
        expect(generated.program).toMatch(/_display_u40_display = func\(value float64\) string/);
    });
});

describe('emitBoundary: generated file inventory and recipe', () => {
    it('emits C sources, bindings and a declarative recipe under laminar_generated/', () => {
        const { boundary } = validate('c-native');
        const emitted = emitBoundary(boundary, defaultBoundaryTargets, {
            additionalFingerprints: [{ id: 'fixture-input', fingerprint: 'sha256:abc' }],
        });
        const paths = emitted.files.map((entry) => entry.path);
        expect(paths).toContain('laminar_generated/bindings.h');
        expect(paths).toContain('laminar_generated/bindings_internal.h');
        expect(paths).toContain('laminar_generated/bindings.c');
        expect(paths).toContain('laminar_generated/program.c');
        expect(paths).toContain('laminar_generated/bindings.json');
        expect(paths).toContain('build/recipe.json');
        expect(emitted.inventory.every((entry) => /^[a-f0-9]{64}$/.test(entry.sha256))).toBe(true);
        expect(emitted.inventory.every((entry) => entry.bytes > 0)).toBe(true);
        expect(emitted.recipe).toMatchObject({
            schemaVersion: 1,
            profile: 'c-native',
            output: 'executable',
            bindings: 'laminar_generated/bindings.json',
            sourceRoots: ['laminar_generated'],
            includeRoots: ['laminar_generated'],
            additionalFingerprints: [{ id: 'fixture-input', fingerprint: 'sha256:abc' }],
        });
        if (emitted.recipe.profile === 'c-native')
            expect(emitted.recipe.sources).toContain('laminar_generated/program.c');

        const header = file(emitted.files, 'laminar_generated/bindings.h')!;
        expect(header).toContain('typedef struct lm_instance lm_instance;');
        expect(header).toContain('typedef uint32_t lm_status;');
        expect(header).toContain('lm_status lm_create(');
        expect(header).toContain('lm_status lm_destroy(');
        expect(header).toContain('lm_status app_0(');
        expect(header).toContain('lm_host');
        expect(header).toContain('void (*release)(void *context);');
        expect(header).toContain('f_753332'); // source-name comment follows
        expect(header).toContain('/* u32 */');
        const program = file(emitted.files, 'laminar_generated/program.c')!;
        expect(program).toContain('lm_status app_0(');
        // Hosted operations became host calls, never runtime builtins.
        expect(program).toContain('instance->host.host_0');
        expect(program).not.toContain('requireImport');
    });

    it('emits the Go package under laminar_generated/bindings without cgo', () => {
        const { boundary } = validate('go-native');
        const emitted = emitBoundary(boundary, defaultBoundaryTargets);
        const paths = emitted.files.map((entry) => entry.path);
        expect(paths).toContain('laminar_generated/bindings/bindings.go');
        expect(paths).toContain('laminar_generated/bindings/program.go');
        expect(paths).toContain('laminar_generated/bindings/bindings.json');
        expect(paths).toContain('build/recipe.json');
        expect(emitted.recipe).toMatchObject({
            schemaVersion: 1,
            profile: 'go-native',
            output: 'executable',
            bindings: 'laminar_generated/bindings/bindings.json',
        });
        const bindings = file(emitted.files, 'laminar_generated/bindings/bindings.go')!;
        expect(bindings).toContain('package bindings');
        expect(bindings).toContain('type Host interface {');
        expect(bindings).toContain('func New(host Host) (*Instance, *Fatal)');
        expect(bindings).toContain('func (i *Instance) Destroy() *Fatal');
        expect(bindings).toContain('func (i *Instance) Run(');
        expect(bindings).toContain('type LmRunOutcome = Outcome[');
        expect(bindings).toContain('F_753332 uint32 // u32');
        const program = file(emitted.files, 'laminar_generated/bindings/program.go')!;
        for (const source of [bindings, program]) {
            expect(source).not.toContain('import "C"');
            expect(source).not.toContain('cgo');
        }
    });

    it('is deterministic and refuses to emit a different boundary for the same input', () => {
        const { boundary } = validate('c-native');
        const first = emitBoundary(boundary, defaultBoundaryTargets);
        const second = emitBoundary(boundary, defaultBoundaryTargets);
        expect(second.inventory).toEqual(first.inventory);
        expect(second.recipe).toEqual(first.recipe);
        expect(first.files.map((entry) => entry.text)).toEqual(
            second.files.map((entry) => entry.text),
        );
    });

    it('marks hosted operations as host wrappers and roots every export without a caller', () => {
        const { fixture, boundary } = validate('c-native');
        const compiled = compileBoundary(boundary, {});
        const operationIds = new Set(boundary.operations.map((operation) => operation.id));
        const hostWrappers = compiled.concrete.wrappers.filter(
            (wrapper) => wrapper.kind === 'host',
        );
        expect(hostWrappers.length).toBeGreaterThan(0);
        for (const wrapper of hostWrappers)
            expect(operationIds.has((wrapper as { definition: string }).definition)).toBe(true);
        // The root module only evaluates `()`, so every selected wrapper is uncalled Laminar
        // code; explicit rooting is what keeps each entry and its host calls alive.
        expect(fixture.program.units.some((unit) => !unit.definition && unit.entry)).toBe(true);
        expect(compiled.concrete.entries).toHaveLength(boundary.roots.length);
        for (const entry of compiled.concrete.entries)
            expect(compiled.concrete.code.some((code) => code.id === entry)).toBe(true);
        // The boundary table reaches operation IDs directly; no runtime native is invented.
        for (const operation of boundary.operations)
            expect(
                boundary.program.imports.some((entry) => entry.definition === operation.id),
            ).toBe(true);
    });

    it('keeps opaque values out of the wire graph when a checked wrapper exposes a record', () => {
        const { boundary } = validate('c-native');
        const nominals = [...boundary.wireTypes.nodes.values()].flatMap((node) =>
            node.shape.tag === 'record' && node.shape.nominalId ? [node.shape.nominalId] : [],
        );
        expect(nominals.some((name) => name.includes('Secret'))).toBe(false);
        const reveal = boundary.roots.find((root) => root.binding.symbol === 'app_4')!;
        expect(reveal.wire.result).toBeTruthy();
    });
});
