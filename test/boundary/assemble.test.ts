// The rich fixture is assembled with C and Go host sources here. wasm-direct-node is deliberately
// absent: it has no host sources to stage; its rich transcript is in native.test.ts.
// Stage-3 gate: validate assembly manifests, assemble both real native fixtures, run the
// inventories, and reject invalid paths/dependencies/output collisions without publishing.
import { afterEach, describe, expect, it } from 'bun:test';
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    assembleArtifact,
    diskInputMaterializer,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    parseArtifactDescription,
    runArtifact,
    validateAssemblyDeclaration,
    writeEmittedArtifact,
    writeLibrarySourceArtifact,
    type AssemblyInput,
    type EmittedBoundary,
} from '@/src/boundary/index.ts';
import { tsAssemblyDriver } from '@/src/backends/ts/assembly.ts';
import { defaultAssemblyDrivers, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { backendAvailable } from '../backend/backends.ts';
import { goNativeTarget } from './helpers.ts';
import { buildRich } from './rich.ts';
import { C_HOST } from './rich-c-host.ts';
import { GO_MAIN } from './rich-go-host.ts';

const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temp(prefix: string): string {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
}

/** Build-affecting variables only; never inject CFLAGS/GOFLAGS/etc. */
function buildEnvironment(): NodeJS.ProcessEnv {
    const keep =
        /^(PATH|HOME|TMPDIR|TMP|TEMP|LANG|LC_[A-Z]*|GOCACHE|GOROOT|GOPATH|SDKROOT|DEVELOPER_DIR|MACOSX_DEPLOYMENT_TARGET)$/;
    return Object.fromEntries(
        Object.entries(process.env).filter(([key, value]) => value !== undefined && keep.test(key)),
    ) as NodeJS.ProcessEnv;
}

const encoder = new TextEncoder();
const bytes = (text: string): Uint8Array => encoder.encode(text);

const C_DECLARATION = {
    sources: ['host/c/main.c', 'host/c/asset.c'],
    sourceRoots: ['host/c'],
    includeRoots: ['host/c/include'],
    assets: [{ source: 'data/help.txt', destination: 'assets/help.txt' }],
};

const GO_DECLARATION = {
    module: 'host/go',
    assets: [{ source: 'data/help.txt', destination: 'assets/help.txt' }],
};

/** The assembly input a fixture declares for an adapter, with the bindings path supplied. */
function assemblyInput(profile: 'c-native' | 'go-native'): AssemblyInput {
    return {
        root: '/assembly',
        profile,
        declaration: profile === 'c-native' ? C_DECLARATION : GO_DECLARATION,
        bindings: profile === 'c-native' ? 'host/c/bindings.json' : 'host/go/bindings.json',
    };
}

const ASSET_CONSTRUCTOR = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
__attribute__((constructor)) static void laminar_check_asset(void) {
    FILE *file = fopen("assets/help.txt", "rb");
    if (!file) _Exit(7);
    char buffer[64] = {0};
    size_t count = fread(buffer, 1, sizeof buffer - 1, file);
    fclose(file);
    if (count != 18 || strncmp(buffer, "help from artifact", 18) != 0) _Exit(8);
}
`;

function emittedBindings(emitted: EmittedBoundary): Uint8Array {
    const file = emitted.files.find((entry) => entry.path.endsWith('bindings.json'))!;
    return file.bytes;
}

function validateRich(profile: 'c-native' | 'go-native', assembly: AssemblyInput) {
    const fixture = buildRich(profile, profile === 'c-native' ? undefined : goNativeTarget);
    fixture.spec.assembly = assembly;
    const result = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return emitBoundary(result.value, defaultBoundaryTargets);
}

function declaration(value: unknown, profile: 'c-native' | 'go-native' = 'c-native') {
    return validateAssemblyDeclaration({ root: '/assembly', profile, declaration: value }, profile);
}

describe('assembly declaration validation', () => {
    it('validates the C declaration and defaults source roots', () => {
        const result = declaration({ sources: ['host/c/main.c'] });
        expect(result.ok).toBe(true);
        if (result.ok && result.value.profile === 'c-native') {
            expect(result.value.section.sourceRoots).toEqual(['host/c']);
            expect(result.value.section.includeRoots).toEqual([]);
            expect(result.value.section.assets).toEqual([]);
            expect(result.value.section.bindings).toBeUndefined();
        }
    });

    it('accepts a coordinator-supplied bindings path without it appearing in the declaration', () => {
        const result = validateAssemblyDeclaration(
            {
                root: '/assembly',
                profile: 'c-native',
                declaration: { sources: ['host/c/main.c'] },
                bindings: 'laminar_generated/bindings.json',
            },
            'c-native',
        );
        expect(result.ok).toBe(true);
        if (result.ok)
            expect(result.value.section.bindings).toBe('laminar_generated/bindings.json');
    });

    it('validates the Go declaration', () => {
        const result = declaration(GO_DECLARATION, 'go-native');
        expect(result.ok).toBe(true);
        if (result.ok && result.value.profile === 'go-native')
            expect(result.value.section.module).toBe('host/go');
    });

    it('rejects a non-object declaration and unknown fields', () => {
        expect(declaration(42).ok).toBe(false);
        expect(declaration(null).ok).toBe(false);
        expect(declaration(['sources']).ok).toBe(false);
        expect(declaration({ sources: ['host/c/main.c'], mystery: 'x' }).ok).toBe(false);
        expect(declaration({ sources: ['host/c/main.c'], bindings: 'x.json' }).ok).toBe(false);
    });

    it('rejects wrong types', () => {
        expect(declaration({ sources: 3 }).ok).toBe(false);
        expect(declaration({}).ok).toBe(false);
        expect(declaration({ sources: ['host/c/main.c'], assets: 'x' }).ok).toBe(false);
        expect(declaration({ sources: ['host/c/main.c'], assets: [{ source: 1 }] }).ok).toBe(false);
    });

    it('rejects fields belonging to the other profile', () => {
        expect(declaration({ sources: ['host/c/main.c'], module: 'host/go' }).ok).toBe(false);
        expect(declaration({ module: 'host/go', sources: ['x.c'] }, 'go-native').ok).toBe(false);
    });

    it('rejects absolute, escaping, duplicate and case-folding input paths', () => {
        for (const source of ['/abs/main.c', '../main.c', 'host/c/./main.c'])
            expect(declaration({ sources: [source], sourceRoots: ['host/c'] }).ok).toBe(false);
        expect(
            declaration({ sources: ['host/c/A.c', 'host/c/a.c'], sourceRoots: ['host/c'] }).ok,
        ).toBe(false);
        expect(
            declaration({ sources: ['host/c/main.c', 'host/c/main.c'], sourceRoots: ['host/c'] })
                .ok,
        ).toBe(false);
    });

    it('rejects sources outside declared roots and asset destinations outside assets/', () => {
        expect(declaration({ sources: ['other/main.c'], sourceRoots: ['host/c'] }).ok).toBe(false);
        expect(
            declaration({
                sources: ['host/c/main.c'],
                assets: [{ source: 'x.txt', destination: 'other/x.txt' }],
            }).ok,
        ).toBe(false);
        expect(
            declaration({
                sources: ['host/c/main.c'],
                assets: [
                    { source: 'a.txt', destination: 'assets/a.txt' },
                    { source: 'b.txt', destination: 'assets/a.txt' },
                ],
            }).ok,
        ).toBe(false);
    });
});

describe('ts-browser page declaration', () => {
    const browser = (extra: Record<string, unknown>) =>
        validateAssemblyDeclaration(
            {
                root: '/assembly',
                profile: 'ts-browser',
                declaration: { module: 'host/ts-browser', entry: 'index.ts', ...extra },
            },
            'ts-browser',
        );
    const codes = (result: ReturnType<typeof browser>) =>
        result.ok ? [] : result.diagnostics.map((entry) => entry.code);

    it('accepts an .html page inside the module and keeps its normalized path', () => {
        const result = browser({ page: 'pages/index.html' });
        expect(result.ok).toBe(true);
        if (result.ok && result.value.profile === 'ts-browser')
            expect(result.value.section.page).toBe('pages/index.html');
    });

    it('omits the page field when the declaration has none', () => {
        const result = browser({});
        expect(result.ok).toBe(true);
        if (result.ok && result.value.profile === 'ts-browser')
            expect(result.value.section).not.toHaveProperty('page');
    });

    it('rejects a page that is not an .html file, escapes the module, or is not a string', () => {
        for (const page of ['index.htm', 'index.js', 'index', '../index.html', '/abs/index.html'])
            expect(browser({ page }).ok).toBe(false);
        expect(browser({ page: 3 }).ok).toBe(false);
        expect(codes(browser({ page: 'index.js' }))).toContain('assembly/page-extension');
    });

    it('rejects a page on every other profile as an unknown field', () => {
        for (const profile of ['ts-node', 'wasm-direct-node'] as const) {
            const result = validateAssemblyDeclaration(
                {
                    root: '/assembly',
                    profile,
                    declaration: {
                        module: 'host/ts-browser',
                        entry: profile === 'ts-node' ? 'index.ts' : 'index.mjs',
                        page: 'index.html',
                    },
                },
                profile,
            );
            expect(result.ok).toBe(false);
            expect(codes(result as ReturnType<typeof browser>)).toContain('assembly/unknown-field');
        }
    });
});

describe('ts-browser page staging', () => {
    const emittedWithPage = (page?: string) =>
        ({
            recipe: {
                profile: 'ts-browser',
                module: 'host/ts-browser',
                entry: 'host/ts-browser/index.ts',
                ...(page !== undefined ? { page: `host/ts-browser/${page}` } : {}),
                inputs: { module: 'host/ts-browser' },
            },
        }) as unknown as EmittedBoundary;
    const host = (paths: readonly string[]) =>
        memoryInputMaterializer({
            files: paths.map((path) => ({ path, bytes: bytes('') })),
        });

    it('stages the declared page with the module tree', () => {
        const result = tsAssemblyDriver.stage!(emittedWithPage('index.html'), {
            materializer: host(['host/ts-browser/index.ts', 'host/ts-browser/index.html']),
        });
        expect(result.problems).toEqual([]);
        expect(result.entries.map((entry) => entry.stagedPath)).toContain(
            'host/ts-browser/index.html',
        );
    });

    it('reports a declared page that is missing from the module tree', () => {
        const result = tsAssemblyDriver.stage!(emittedWithPage('index.html'), {
            materializer: host(['host/ts-browser/index.ts']),
        });
        expect(result.problems.map((problem) => problem.code)).toContain(
            'assembly/ts-missing-module',
        );
        expect(result.problems.map((problem) => problem.message).join('\n')).toContain('page');
    });

    it('stages nothing extra for a recipe without a page', () => {
        const result = tsAssemblyDriver.stage!(emittedWithPage(), {
            materializer: host(['host/ts-browser/index.ts']),
        });
        expect(result.problems).toEqual([]);
        expect(result.entries.map((entry) => entry.stagedPath)).toEqual([
            'host/ts-browser/index.ts',
        ]);
    });
});

describe('stage 3 native assembly gate', () => {
    it('stages generated C files at the common directory of the host sources', () => {
        const sources = ['native/main.c', 'native/extra/helper.c'];
        const emitted = validateRich('c-native', {
            root: '/assembly',
            profile: 'c-native',
            declaration: { sources },
        });
        expect(emitted.recipe).toMatchObject({
            module: 'native',
            inputs: { module: 'native' },
            bindings: 'native/laminar_generated/bindings.json',
            sources: [
                'native/laminar_generated/program.c',
                'native/laminar_generated/bindings.c',
                ...sources,
            ],
        });
        const result = writeEmittedArtifact(
            emitted,
            {
                destination: join(temp('laminar-layout-'), 'artifact'),
                inputs: memoryInputMaterializer({
                    files: [
                        {
                            path: sources[0]!,
                            bytes: bytes('#include "./laminar_generated/bindings.h"'),
                        },
                        {
                            path: sources[1]!,
                            bytes: bytes('#include "../laminar_generated/bindings.h"'),
                        },
                    ],
                }),
            },
            defaultAssemblyDrivers,
        );
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        expect(result.value.files.map((file) => file.path)).toEqual(
            [...emitted.inventory.map((entry) => entry.path), ...sources].sort(),
        );
    });

    it('assembles, inventories and runs the rich C fixture with host sources and assets', () => {
        if (!backendAvailable('native')) return;
        const emitted = validateRich('c-native', {
            ...assemblyInput('c-native'),
        });
        const cHost = `#include "helper.h"\n${C_HOST}`;
        const inputs = memoryInputMaterializer({
            files: [
                { path: 'host/c/main.c', bytes: bytes(cHost) },
                { path: 'host/c/asset.c', bytes: bytes(ASSET_CONSTRUCTOR) },
                { path: 'host/c/include/helper.h', bytes: bytes('#define LAMINAR_HELPER 1\n') },
                { path: 'host/c/bindings.json', bytes: emittedBindings(emitted) },
                { path: 'data/help.txt', bytes: bytes('help from artifact') },
            ],
        });
        const destination = join(temp('laminar-artifact-'), 'artifact');
        const result = assembleArtifact(
            emitted,
            {
                destination,
                inputs,
                resolver: localToolchainResolver,
                environment: buildEnvironment(),
                optimization: 1,
                sanitizers: ['address', 'undefined'],
            },
            defaultAssemblyDrivers,
        );
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        expect(result.value.description.state).toBe('built');
        expect(result.value.description.kind).toBe('native-executable');
        expect(result.value.description.execution).toEqual({
            command: 'bin/program',
            args: [],
            cwd: '.',
        });
        expect(result.value.description.requirements.toolchain.fingerprint).toMatch(
            /^sha256:[a-f0-9]{64}$/,
        );
        const paths = result.value.files.map((file) => file.path);
        expect(paths).toContain('host/c/laminar_generated/program.c');
        expect(paths).toContain('host/c/laminar_generated/bindings.c');
        expect(paths).toContain('host/c/main.c');
        expect(paths).toContain('build/recipe.json');
        expect(paths).toContain('assets/help.txt');
        expect(paths).toContain('bin/program');
        expect(paths).not.toContain('artifact.json');
        expect(readFileSync(join(destination, 'artifact.json'), 'utf8')).toContain(
            '"state": "built"',
        );

        const run = runArtifact(result.value, { environment: buildEnvironment() });
        if (!run.ok) throw Error(JSON.stringify(run.diagnostics, null, 2));
        expect(run.status).toBe(0);
        expect(run.stdout).toBe('OK\n');
    }, 120000);

    it('assembles, inventories and runs the rich Go fixture from a module root', () => {
        if (!backendAvailable('go')) return;
        const emitted = validateRich('go-native', {
            ...assemblyInput('go-native'),
        });
        const inputs = memoryInputMaterializer({
            files: [
                { path: 'host/go/go.mod', bytes: bytes('module host\n\ngo 1.24\n') },
                { path: 'host/go/go.sum', bytes: bytes('') },
                { path: 'host/go/main.go', bytes: bytes(GO_MAIN) },
                { path: 'host/go/bindings.json', bytes: emittedBindings(emitted) },
                { path: 'data/help.txt', bytes: bytes('help from artifact') },
            ],
        });
        const destination = join(temp('laminar-artifact-'), 'artifact');
        const result = assembleArtifact(
            emitted,
            {
                destination,
                inputs,
                resolver: localToolchainResolver,
                environment: buildEnvironment(),
            },
            defaultAssemblyDrivers,
        );
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        expect(result.value.description.state).toBe('built');
        expect(result.value.description.execution?.command).toBe('bin/program');
        const paths = result.value.files.map((file) => file.path);
        expect(paths).toContain('host/host/go/laminar_generated/bindings/bindings.go');
        expect(paths).toContain('host/host/go/go.mod');
        expect(paths).toContain('assets/help.txt');
        expect(paths).toContain('bin/program');
        const run = runArtifact(result.value, { environment: buildEnvironment() });
        if (!run.ok) throw Error(JSON.stringify(run.diagnostics, null, 2));
        expect(run.status).toBe(0);
        expect(run.stdout).toBe('OK\n');
    }, 180000);

    it('keeps emitted artifacts useful without a foreign compiler', () => {
        const emitted = validateRich('c-native', {
            ...assemblyInput('c-native'),
        });
        const inputs = memoryInputMaterializer({
            files: [
                { path: 'host/c/main.c', bytes: bytes(C_HOST) },
                { path: 'host/c/asset.c', bytes: bytes(ASSET_CONSTRUCTOR) },
                { path: 'host/c/include/helper.h', bytes: bytes('') },
                { path: 'host/c/bindings.json', bytes: emittedBindings(emitted) },
                { path: 'data/help.txt', bytes: bytes('help from artifact') },
            ],
        });
        const destination = join(temp('laminar-artifact-'), 'artifact');
        const result = writeEmittedArtifact(
            emitted,
            {
                destination,
                inputs,
                // Emission must never probe or invoke tools.
                resolver: () => {
                    throw Error('emission must not invoke a toolchain');
                },
                environment: buildEnvironment(),
            },
            defaultAssemblyDrivers,
        );
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        expect(result.value.description.state).toBe('emitted');
        expect(result.value.description.execution).toBeUndefined();
        expect(existsSync(join(destination, 'bin'))).toBe(false);
        const run = runArtifact(result.value);
        expect(run.ok).toBe(false);
        if (!run.ok) expect(run.diagnostics[0]!.code).toBe('assembly/not-runnable');
    });

    it('relocates the whole artifact directory and runs through the execution descriptor', () => {
        if (!backendAvailable('native')) return;
        const emitted = validateRich('c-native', {
            ...assemblyInput('c-native'),
        });
        const inputs = memoryInputMaterializer({
            files: [
                { path: 'host/c/main.c', bytes: bytes(C_HOST) },
                { path: 'host/c/asset.c', bytes: bytes(ASSET_CONSTRUCTOR) },
                { path: 'host/c/include/helper.h', bytes: bytes('') },
                { path: 'host/c/bindings.json', bytes: emittedBindings(emitted) },
                { path: 'data/help.txt', bytes: bytes('help from artifact') },
            ],
        });
        const parent = temp('laminar-artifact-');
        const destination = join(parent, 'artifact');
        const result = assembleArtifact(
            emitted,
            {
                destination,
                inputs,
                resolver: localToolchainResolver,
                environment: buildEnvironment(),
            },
            defaultAssemblyDrivers,
        );
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));

        const relocated = join(temp('laminar-relocated-'), 'moved');
        cpSync(destination, relocated, { recursive: true });
        expect(readFileSync(join(relocated, 'assets/help.txt'), 'utf8')).toBe('help from artifact');

        const moved: typeof result.value = { ...result.value, root: relocated };
        const run = runArtifact(moved, { environment: buildEnvironment() });
        if (!run.ok) throw Error(JSON.stringify(run.diagnostics, null, 2));
        expect(run.status).toBe(0);
        expect(run.stdout).toBe('OK\n');
        expect(run.command).toBe('bin/program');
        expect(run.cwd).toBe('.');
    });

    it('is deterministic for identical inputs', () => {
        if (!backendAvailable('native')) return;
        const emitted = validateRich('c-native', {
            ...assemblyInput('c-native'),
        });
        const makeInputs = () =>
            memoryInputMaterializer({
                files: [
                    { path: 'host/c/main.c', bytes: bytes(C_HOST) },
                    { path: 'host/c/asset.c', bytes: bytes(ASSET_CONSTRUCTOR) },
                    { path: 'host/c/include/helper.h', bytes: bytes('') },
                    { path: 'host/c/bindings.json', bytes: emittedBindings(emitted) },
                    { path: 'data/help.txt', bytes: bytes('help from artifact') },
                ],
            });
        const first = assembleArtifact(
            emitted,
            {
                destination: join(temp('laminar-artifact-'), 'a'),
                inputs: makeInputs(),
                resolver: localToolchainResolver,
                environment: buildEnvironment(),
            },
            defaultAssemblyDrivers,
        );
        const second = assembleArtifact(
            emitted,
            {
                destination: join(temp('laminar-artifact-'), 'b'),
                inputs: makeInputs(),
                resolver: localToolchainResolver,
                environment: buildEnvironment(),
            },
            defaultAssemblyDrivers,
        );
        if (!first.ok || !second.ok) throw Error('assembly failed');
        expect(second.value.assemblyFingerprint).toBe(first.value.assemblyFingerprint);
        // The toolchain may embed host-specific metadata in the executable bytes; the assembly
        // key and inventory paths/roles remain deterministic.
        expect(second.value.description.files.map(({ path, role }) => ({ path, role }))).toEqual(
            first.value.description.files.map(({ path, role }) => ({ path, role })),
        );
    });
});

describe('stage 3 failure paths', () => {
    it('rejects quoted includes that escape the declared roots and publishes nothing', () => {
        const emitted = validateRich('c-native', {
            ...assemblyInput('c-native'),
        });
        const inputs = memoryInputMaterializer({
            files: [
                {
                    path: 'host/c/main.c',
                    bytes: bytes('#include "../outside.h"\nint main(void){return 0;}\n'),
                },
                { path: 'host/c/asset.c', bytes: bytes('') },
                { path: 'host/c/include/helper.h', bytes: bytes('') },
                { path: 'host/c/bindings.json', bytes: emittedBindings(emitted) },
                { path: 'host/outside.h', bytes: bytes('') },
                { path: 'data/help.txt', bytes: bytes('help from artifact') },
            ],
        });
        const destination = join(temp('laminar-artifact-'), 'artifact');
        const result = assembleArtifact(
            emitted,
            {
                destination,
                inputs,
                resolver: localToolchainResolver,
                environment: buildEnvironment(),
            },
            defaultAssemblyDrivers,
        );
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(
                result.diagnostics.some((entry) => entry.code === 'assembly/include-unresolved'),
            ).toBe(true);
        expect(existsSync(destination)).toBe(false);
    });

    it('rejects symlinked inputs', () => {
        if (!backendAvailable('native')) return;
        const emitted = validateRich('c-native', {
            ...assemblyInput('c-native'),
        });
        const root = temp('laminar-inputs-');
        mkdirSync(join(root, 'host/c/include'), { recursive: true });
        mkdirSync(join(root, 'data'), { recursive: true });
        writeFileSync(join(root, 'host/c/asset.c'), ASSET_CONSTRUCTOR);
        writeFileSync(join(root, 'host/c/bindings.json'), emittedBindings(emitted));
        writeFileSync(join(root, 'data/help.txt'), 'help from artifact');
        writeFileSync(join(root, 'outside.c'), 'int main(void){return 0;}\n');
        symlinkSync(join(root, 'outside.c'), join(root, 'host/c/main.c'));

        const destination = join(temp('laminar-artifact-'), 'artifact');
        const result = assembleArtifact(
            emitted,
            {
                destination,
                inputs: diskInputMaterializer(root),
                resolver: localToolchainResolver,
                environment: buildEnvironment(),
            },
            defaultAssemblyDrivers,
        );
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(result.diagnostics.some((entry) => /symlink/i.test(entry.message))).toBe(true);
        expect(existsSync(destination)).toBe(false);
    });

    it('rejects external Go dependencies without vendoring before invoking Go', () => {
        const emitted = validateRich('go-native', {
            ...assemblyInput('go-native'),
        });
        const inputs = memoryInputMaterializer({
            files: [
                {
                    path: 'host/go/go.mod',
                    bytes: bytes('module host\n\ngo 1.24\n\nrequire example.com/x v1.0.0\n'),
                },
                { path: 'host/go/go.sum', bytes: bytes('') },
                { path: 'host/go/main.go', bytes: bytes('package main\nfunc main() {}\n') },
                { path: 'host/go/bindings.json', bytes: emittedBindings(emitted) },
                { path: 'data/help.txt', bytes: bytes('help from artifact') },
            ],
        });
        const destination = join(temp('laminar-artifact-'), 'artifact');
        const result = assembleArtifact(
            emitted,
            {
                destination,
                inputs,
                resolver: () => {
                    throw Error('the Go toolchain must not run when dependencies are missing');
                },
                environment: buildEnvironment(),
            },
            defaultAssemblyDrivers,
        );
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(
                result.diagnostics.some((entry) => entry.code === 'assembly/go-vendor-required'),
            ).toBe(true);
        expect(existsSync(destination)).toBe(false);
    });

    it('rejects compiler/module injection variables from an explicit environment', () => {
        const emitted = validateRich('c-native', {
            ...assemblyInput('c-native'),
        });
        const inputs = memoryInputMaterializer({
            files: [
                { path: 'host/c/main.c', bytes: bytes(C_HOST) },
                { path: 'host/c/asset.c', bytes: bytes(ASSET_CONSTRUCTOR) },
                { path: 'host/c/include/helper.h', bytes: bytes('') },
                { path: 'host/c/bindings.json', bytes: emittedBindings(emitted) },
                { path: 'data/help.txt', bytes: bytes('help from artifact') },
            ],
        });
        const destination = join(temp('laminar-artifact-'), 'artifact');
        const result = writeEmittedArtifact(
            emitted,
            {
                destination,
                inputs,
                environment: { ...buildEnvironment(), CFLAGS: '-include /tmp/evil.h' },
            },
            defaultAssemblyDrivers,
        );
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(
                result.diagnostics.some(
                    (entry) => entry.code === 'assembly/unsupported-build-environment',
                ),
            ).toBe(true);
        expect(existsSync(destination)).toBe(false);
    });

    it('retains a failed build, marked incomplete, and rebuilds over it', () => {
        if (!backendAvailable('native')) return;
        const emitted = validateRich('c-native', {
            ...assemblyInput('c-native'),
        });
        const inputs = memoryInputMaterializer({
            files: [
                { path: 'host/c/main.c', bytes: bytes('int main(void) { this is not C }\n') },
                { path: 'host/c/asset.c', bytes: bytes('') },
                { path: 'host/c/include/helper.h', bytes: bytes('') },
                { path: 'host/c/bindings.json', bytes: emittedBindings(emitted) },
                { path: 'data/help.txt', bytes: bytes('help from artifact') },
            ],
        });
        const destination = join(temp('laminar-artifact-'), 'artifact');
        const result = assembleArtifact(
            emitted,
            {
                destination,
                inputs,
                resolver: localToolchainResolver,
                environment: buildEnvironment(),
            },
            defaultAssemblyDrivers,
        );
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.stagingPath).toBeTruthy();
            expect(existsSync(result.stagingPath!)).toBe(true);
            expect(result.diagnostics.some((entry) => entry.category === 'tool')).toBe(true);
            expect(existsSync(join(result.stagingPath!, 'artifact.json'))).toBe(false);
        }
        expect(existsSync(join(destination, '.laminar-incomplete'))).toBe(true);

        const rebuilt = writeEmittedArtifact(
            emitted,
            { destination, inputs, environment: buildEnvironment() },
            defaultAssemblyDrivers,
        );
        expect(rebuilt.ok).toBe(true);
        expect(existsSync(join(destination, '.laminar-incomplete'))).toBe(false);
    });

    it('rejects non-runnable synthetic inventories and invalid combinations', () => {
        const zero = '0'.repeat(64);
        const synthetic = {
            schemaVersion: 1,
            state: 'emitted',
            kind: 'native-executable',
            profile: 'c-native',
            targetKey: 'x',
            ownerId: 'fixture',
            adapterId: 'fixture',
            abiVersion: 1,
            abiFingerprint: `sha256:${zero}`,
            files: [
                {
                    path: 'laminar_generated/program.c',
                    role: 'source',
                    sha256: zero,
                    executable: false,
                },
            ],
            exports: [],
            requirements: { toolchain: { id: 'clang', fingerprint: null }, runtime: ['native'] },
        };
        const parsed = parseArtifactDescription(synthetic);
        expect(parsed.ok).toBe(true);
        const run = runArtifact(synthetic, { root: temp('laminar-synthetic-') });
        expect(run.ok).toBe(false);
        if (!run.ok) expect(run.diagnostics[0]!.code).toBe('assembly/not-runnable');

        const invalid = parseArtifactDescription({
            ...synthetic,
            execution: { command: 'bin/program', args: [], cwd: '.' },
        });
        expect(invalid.ok).toBe(false);
        const unknown = parseArtifactDescription({ ...synthetic, mystery: true });
        expect(unknown.ok).toBe(false);
    });

    it('represents existing low-level library emission as library-source', () => {
        const result = writeLibrarySourceArtifact({
            destination: join(temp('laminar-library-'), 'library'),
            ownerId: 'legacy:library',
            adapterId: 'legacy:library',
            files: [
                {
                    path: 'library.c',
                    bytes: bytes('int lm_export(void) { return 0; }\n'),
                    role: 'source',
                },
                { path: 'library.h', bytes: bytes('int lm_export(void);\n'), role: 'binding' },
            ],
        });
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        expect(result.value.description.kind).toBe('library-source');
        expect(result.value.description.state).toBe('emitted');
        expect(result.value.description.execution).toBeUndefined();
        expect(parseArtifactDescription(result.value.description).ok).toBe(true);
        const run = runArtifact(result.value);
        expect(run.ok).toBe(false);
    });
});
