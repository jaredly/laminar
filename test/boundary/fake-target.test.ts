// The boundary target registry, proven without any backend. A stub `BoundaryTarget` registered
// under `c-native` is the only target, so if `emitBoundary` reached into a backend this file would
// not import one and the emission would fail. Everything else in the emitted product: the
// fingerprints, `bindings.json`, the inventory, `build/recipe.json`, the exports and the shared
// recipe fields: must be composed by the neutral driver in `src/boundary/emit/index.ts`.
//
// Nothing here imports `src/backends/`, `src/concrete-ir/`, `src/optimized-ir/` or
// `src/specialize/`, nor the composition root; the imports are the public boundary surface plus
// the test fixture.
import { describe, expect, it } from 'bun:test';
import { createBoundaryTargets, emitBoundary, type EmitOptions } from '@/src/boundary/index.ts';
import type { BoundaryTarget } from '@/src/boundary/target.ts';
import { textFile } from '@/src/boundary/emit/files.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { buildFixture, bindingFile } from './helpers.ts';

const HOST_MODULE = `type Host = {}
impl Host {
    echo :: (String) => String
    fn echo(text) { text }
}
`;

const MAIN_MODULE = `import Host

greet :: (String) => String
fn greet(text) { Host.echo(text) }
`;

describe('emitBoundary with a fake target', () => {
    it('composes the neutral parts of the product around the target output', () => {
        const fixture = buildFixture({
            root: '/app/main.lm',
            modules: {
                '/app/Host.lm': HOST_MODULE,
                '/app/main.lm': MAIN_MODULE,
            },
            operations: [{ module: '/app/Host.lm', name: 'Host.echo', ownerId: 'fake' }],
            exports: [{ name: 'greet' }],
            profile: 'c-native',
            target: contractCheckTarget('c-native'),
            assembly: {
                root: '/assembly',
                profile: 'c-native',
                declaration: {
                    sources: ['host/main.c'],
                    sourceRoots: ['.'],
                    includeRoots: ['include'],
                },
            },
        });
        fixture.spec.bindings = bindingFile(fixture);
        const result = fixture.validate();
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        const boundary = result.value;

        const ran: string[] = [];
        const stub: BoundaryTarget = {
            profiles: ['c-native'],
            emit(checked, ctx) {
                ran.push(checked.profile);
                const files = [
                    textFile('host/laminar_generated/fake.c', 'source', '/* fake */\n'),
                    textFile('host/laminar_generated/fake.h', 'binding', '#pragma once\n'),
                ];
                return {
                    files,
                    recipe: {
                        schemaVersion: ctx.sharedRecipe.schemaVersion,
                        profile: 'c-native',
                        targetKey: ctx.sharedRecipe.targetKey,
                        abiVersion: ctx.sharedRecipe.abiVersion,
                        generatorVersion: ctx.sharedRecipe.generatorVersion,
                        abiFingerprint: ctx.sharedRecipe.abiFingerprint,
                        loweringFingerprint: ctx.sharedRecipe.loweringFingerprint,
                        output: 'executable',
                        module: 'host',
                        bindings: 'host/laminar_generated/bindings.json',
                        executable: 'bin/app',
                        sources: ['host/laminar_generated/fake.c'],
                        sourceRoots: ['host/laminar_generated', 'host'],
                        includeRoots: ['host/laminar_generated', 'include'],
                        assets: ctx.sharedRecipe.assets,
                        generated: ctx.generatedInputs(files),
                        additionalFingerprints: ctx.sharedRecipe.additionalFingerprints,
                    },
                };
            },
        };
        const options: EmitOptions = {
            optimization: { optimize: false },
            additionalFingerprints: [{ id: 'fake-input', fingerprint: 'sha256:def' }],
            schemaArtifacts: [
                { path: 'laminar_generated/schema.ts', text: 'export const v = 1;\n' },
            ],
        };
        const emitted = emitBoundary(boundary, createBoundaryTargets([stub]), options);

        expect(ran).toEqual(['c-native']);
        // The neutral driver stages the schema prefix before the target's files and the recipe.
        expect(emitted.files.map((file) => file.path)).toEqual([
            'host/laminar_generated/schema.ts',
            'host/laminar_generated/fake.c',
            'host/laminar_generated/fake.h',
            'build/recipe.json',
        ]);
        expect(emitted.inventory).toEqual(
            emitted.files.map((file) => ({
                path: file.path,
                role: file.role,
                sha256: file.sha256,
                bytes: file.bytes.length,
            })),
        );
        expect(emitted.inventory.map((entry) => entry.role)).toEqual([
            'source',
            'source',
            'binding',
            'recipe',
        ]);
        // Exports and fingerprints are the driver's, not the target's.
        expect(emitted.profile).toBe('c-native');
        expect(emitted.targetKey).toBe(boundary.targetKey);
        expect(emitted.abiFingerprint).toBe(boundary.abiFingerprint);
        expect(emitted.loweringFingerprint).toMatch(/^sha256:[0-9a-f]+$/);
        expect(emitted.loweringFingerprint).not.toBe(emitted.abiFingerprint);
        expect(emitted.exports).toEqual(['app_0']);
        expect(emitted.adapterId).toBe(boundary.adapterId ?? 'c-native');

        // `build/recipe.json` includes schemas in its generated inventory.
        const recipeFile = emitted.files.at(-1)!;
        expect(recipeFile.path).toBe('build/recipe.json');
        expect(recipeFile.text).toBe(JSON.stringify(emitted.recipe, null, 2) + '\n');
        expect(emitted.recipe).toMatchObject({
            schemaVersion: 1,
            profile: 'c-native',
            targetKey: boundary.targetKey,
            abiVersion: boundary.abiVersion,
            generatorVersion: boundary.generatorVersion,
            abiFingerprint: boundary.abiFingerprint,
            loweringFingerprint: emitted.loweringFingerprint,
            output: 'executable',
            module: 'host',
            bindings: 'host/laminar_generated/bindings.json',
            executable: 'bin/app',
            assets: [],
            additionalFingerprints: [{ id: 'fake-input', fingerprint: 'sha256:def' }],
            generated: [
                { path: 'host/laminar_generated/schema.ts', role: 'source' },
                { path: 'host/laminar_generated/fake.c', role: 'source' },
                { path: 'host/laminar_generated/fake.h', role: 'binding' },
            ],
        });
        expect(emitted.recipe.loweringFingerprint).toBe(emitted.loweringFingerprint);
        for (const generated of emitted.recipe.generated) {
            const file = emitted.files.find((entry) => entry.path === generated.path)!;
            expect(generated.sha256).toBe(file.sha256);
        }
    });

    it('refuses a profile no target claims', () => {
        const never: BoundaryTarget = {
            profiles: [],
            emit: () => ({ files: [], recipe: null as never }),
        };
        const fixture = buildFixture({
            root: '/app/main.lm',
            modules: {
                '/app/Host.lm': HOST_MODULE,
                '/app/main.lm': MAIN_MODULE,
            },
            operations: [{ module: '/app/Host.lm', name: 'Host.echo', ownerId: 'fake' }],
            exports: [{ name: 'greet' }],
            profile: 'go-native',
            target: contractCheckTarget('go-native'),
        });
        fixture.spec.bindings = bindingFile(fixture, {
            hostedSymbols: ['HostEcho'],
            exportSymbols: ['Greet'],
        });
        const result = fixture.validate();
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        expect(() =>
            emitBoundary(result.value, createBoundaryTargets([never]), {
                optimization: { optimize: false },
            }),
        ).toThrow('No boundary target registered for profile go-native');
    });

    it('refuses two targets claiming one profile', () => {
        const claims = (profile: 'c-native'): BoundaryTarget => ({
            profiles: [profile],
            emit: () => ({ files: [], recipe: null as never }),
        });
        expect(() => createBoundaryTargets([claims('c-native'), claims('c-native')])).toThrow(
            'Duplicate boundary target for profile c-native',
        );
    });
});
