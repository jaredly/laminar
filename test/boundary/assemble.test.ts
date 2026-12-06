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
import { dirname, join } from 'node:path';
import {
    assembleArtifact,
    diskInputMaterializer,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    parseArtifactDescription,
    runArtifact,
    validateAssemblyManifest,
    writeEmittedArtifact,
    writeLibrarySourceArtifact,
    type AssemblyInput,
    type EmittedBoundary,
} from '../../src/boundary/index.ts';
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

const C_MANIFEST = `
schema_version = 1

[targets.c-native]
sources = ["host/c/main.c", "host/c/asset.c"]
source_roots = ["host/c"]
include_roots = ["host/c/include"]
bindings = "host/c/bindings.json"
assets = [{ source = "data/help.txt", destination = "assets/help.txt" }]
output = "executable"
`;

const GO_MANIFEST = `
schema_version = 1

[targets.go-native]
module = "host/go"
bindings = "host/go/bindings.json"
assets = [{ source = "data/help.txt", destination = "assets/help.txt" }]
`;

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
    return emitBoundary(result.value);
}

function manifest(text: string, profile: 'c-native' | 'go-native' = 'c-native') {
    return validateAssemblyManifest(
        { root: '/assembly', profile, manifest: { path: 'assembly.toml', text } },
        profile,
    );
}

describe('assembly manifest validation', () => {
    it('parses the C section, defaults source_roots and defaults output to executable', () => {
        const result = manifest(`
schema_version = 1
[targets.c-native]
sources = ["host/c/main.c"]
bindings = "host/c/bindings.json"
`);
        expect(result.ok).toBe(true);
        if (result.ok && result.value.section.kind === 'c-native') {
            expect(result.value.section.sourceRoots).toEqual(['host/c']);
            expect(result.value.section.includeRoots).toEqual([]);
            expect(result.value.section.assets).toEqual([]);
            expect(result.value.section.output).toBe('executable');
        }
    });

    it('parses the Go section and ignores the other profile table', () => {
        const result = manifest(GO_MANIFEST, 'go-native');
        expect(result.ok).toBe(true);
        if (result.ok && result.value.section.kind === 'go-native') {
            expect(result.value.section.module).toBe('host/go');
            expect(result.value.section.output).toBe('executable');
        }
    });

    it('rejects unknown fields, wrong types and duplicate keys', () => {
        expect(
            manifest(`schema_version = 1
[targets.c-native]
sources = ["host/c/main.c"]
bindings = "host/c/bindings.json"
mystery = "x"
`).ok,
        ).toBe(false);
        expect(
            manifest(`schema_version = 1
[targets.c-native]
sources = 3
bindings = "host/c/bindings.json"
`).ok,
        ).toBe(false);
        expect(
            manifest(`schema_version = 1
schema_version = 1
[targets.c-native]
sources = ["host/c/main.c"]
bindings = "host/c/bindings.json"
`).ok,
        ).toBe(false);
        expect(
            manifest(`schema_version = 1
[targets.c-native]
sources = ["host/c/main.c"]
bindings = "host/c/bindings.json"
[targets.c-native]
sources = ["host/c/main.c"]
`).ok,
        ).toBe(false);
    });

    it('rejects fields belonging to the other profile', () => {
        expect(
            manifest(`schema_version = 1
[targets.c-native]
sources = ["host/c/main.c"]
bindings = "host/c/bindings.json"
module = "host/go"
`).ok,
        ).toBe(false);
        expect(
            manifest(
                `schema_version = 1
[targets.go-native]
module = "host/go"
bindings = "host/go/bindings.json"
sources = ["x.c"]
`,
                'go-native',
            ).ok,
        ).toBe(false);
    });

    it('rejects absolute, escaping, duplicate and case-folding input paths', () => {
        for (const source of ['/abs/main.c', '../main.c', 'host/c/./main.c']) {
            const result = manifest(`schema_version = 1
[targets.c-native]
sources = ["${source}"]
source_roots = ["host/c"]
bindings = "host/c/bindings.json"
`);
            expect(result.ok).toBe(false);
        }
        expect(
            manifest(`schema_version = 1
[targets.c-native]
sources = ["host/c/A.c", "host/c/a.c"]
source_roots = ["host/c"]
bindings = "host/c/bindings.json"
`).ok,
        ).toBe(false);
        expect(
            manifest(`schema_version = 1
[targets.c-native]
sources = ["host/c/main.c", "host/c/main.c"]
source_roots = ["host/c"]
bindings = "host/c/bindings.json"
`).ok,
        ).toBe(false);
    });

    it('rejects sources outside declared roots and asset destinations outside assets/', () => {
        expect(
            manifest(`schema_version = 1
[targets.c-native]
sources = ["other/main.c"]
source_roots = ["host/c"]
bindings = "host/c/bindings.json"
`).ok,
        ).toBe(false);
        expect(
            manifest(`schema_version = 1
[targets.c-native]
sources = ["host/c/main.c"]
bindings = "host/c/bindings.json"
assets = [{ source = "x.txt", destination = "other/x.txt" }]
`).ok,
        ).toBe(false);
        expect(
            manifest(`schema_version = 1
[targets.c-native]
sources = ["host/c/main.c"]
bindings = "host/c/bindings.json"
assets = [
  { source = "a.txt", destination = "assets/a.txt" },
  { source = "b.txt", destination = "assets/a.txt" }
]
`).ok,
        ).toBe(false);
    });

    it('rejects an unsupported output kind', () => {
        expect(
            manifest(`schema_version = 1
[targets.c-native]
sources = ["host/c/main.c"]
bindings = "host/c/bindings.json"
output = "shared-library"
`).ok,
        ).toBe(false);
    });
});

describe('stage 3 native assembly gate', () => {
    it('assembles, inventories and runs the rich C fixture with host sources and assets', () => {
        if (!backendAvailable('native')) return;
        const emitted = validateRich('c-native', {
            root: '/assembly',
            profile: 'c-native',
            manifest: { path: 'assembly.toml', text: C_MANIFEST },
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
        const result = assembleArtifact(emitted, {
            destination,
            inputs,
            resolver: localToolchainResolver,
            environment: buildEnvironment(),
            optimization: 1,
            sanitizers: ['address', 'undefined'],
        });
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
        expect(paths).toContain('generated/program.c');
        expect(paths).toContain('generated/bindings.c');
        expect(paths).toContain('host/host/c/main.c');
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
            root: '/assembly',
            profile: 'go-native',
            manifest: { path: 'assembly.toml', text: GO_MANIFEST },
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
        const result = assembleArtifact(emitted, {
            destination,
            inputs,
            resolver: localToolchainResolver,
            environment: buildEnvironment(),
        });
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
            root: '/assembly',
            profile: 'c-native',
            manifest: { path: 'assembly.toml', text: C_MANIFEST },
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
        const result = writeEmittedArtifact(emitted, {
            destination,
            inputs,
            // Emission must never probe or invoke tools.
            resolver: () => {
                throw Error('emission must not invoke a toolchain');
            },
            environment: buildEnvironment(),
        });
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
            root: '/assembly',
            profile: 'c-native',
            manifest: { path: 'assembly.toml', text: C_MANIFEST },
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
        const result = assembleArtifact(emitted, {
            destination,
            inputs,
            resolver: localToolchainResolver,
            environment: buildEnvironment(),
        });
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
            root: '/assembly',
            profile: 'c-native',
            manifest: { path: 'assembly.toml', text: C_MANIFEST },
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
        const first = assembleArtifact(emitted, {
            destination: join(temp('laminar-artifact-'), 'a'),
            inputs: makeInputs(),
            resolver: localToolchainResolver,
            environment: buildEnvironment(),
        });
        const second = assembleArtifact(emitted, {
            destination: join(temp('laminar-artifact-'), 'b'),
            inputs: makeInputs(),
            resolver: localToolchainResolver,
            environment: buildEnvironment(),
        });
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
            root: '/assembly',
            profile: 'c-native',
            manifest: { path: 'assembly.toml', text: C_MANIFEST },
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
        const result = assembleArtifact(emitted, {
            destination,
            inputs,
            resolver: localToolchainResolver,
            environment: buildEnvironment(),
        });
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
            root: '/assembly',
            profile: 'c-native',
            manifest: { path: 'assembly.toml', text: C_MANIFEST },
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
        const result = assembleArtifact(emitted, {
            destination,
            inputs: diskInputMaterializer(root),
            resolver: localToolchainResolver,
            environment: buildEnvironment(),
        });
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(result.diagnostics.some((entry) => /symlink/i.test(entry.message))).toBe(true);
        expect(existsSync(destination)).toBe(false);
    });

    it('rejects external Go dependencies without vendoring before invoking Go', () => {
        const emitted = validateRich('go-native', {
            root: '/assembly',
            profile: 'go-native',
            manifest: { path: 'assembly.toml', text: GO_MANIFEST },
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
        const result = assembleArtifact(emitted, {
            destination,
            inputs,
            resolver: () => {
                throw Error('the Go toolchain must not run when dependencies are missing');
            },
            environment: buildEnvironment(),
        });
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(
                result.diagnostics.some((entry) => entry.code === 'assembly/go-vendor-required'),
            ).toBe(true);
        expect(existsSync(destination)).toBe(false);
    });

    it('rejects compiler/module injection variables from an explicit environment', () => {
        const emitted = validateRich('c-native', {
            root: '/assembly',
            profile: 'c-native',
            manifest: { path: 'assembly.toml', text: C_MANIFEST },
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
        const result = writeEmittedArtifact(emitted, {
            destination,
            inputs,
            environment: { ...buildEnvironment(), CFLAGS: '-include /tmp/evil.h' },
        });
        expect(result.ok).toBe(false);
        if (!result.ok)
            expect(
                result.diagnostics.some(
                    (entry) => entry.code === 'assembly/unsupported-build-environment',
                ),
            ).toBe(true);
        expect(existsSync(destination)).toBe(false);
    });

    it('retains a failed tool staging directory and never publishes built', () => {
        if (!backendAvailable('native')) return;
        const emitted = validateRich('c-native', {
            root: '/assembly',
            profile: 'c-native',
            manifest: { path: 'assembly.toml', text: C_MANIFEST },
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
        const result = assembleArtifact(emitted, {
            destination,
            inputs,
            resolver: localToolchainResolver,
            environment: buildEnvironment(),
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.stagingPath).toBeTruthy();
            expect(existsSync(result.stagingPath!)).toBe(true);
            expect(result.diagnostics.some((entry) => entry.category === 'tool')).toBe(true);
            expect(existsSync(join(result.stagingPath!, 'artifact.json'))).toBe(false);
        }
        expect(existsSync(destination)).toBe(false);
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
                { path: 'generated/program.c', role: 'source', sha256: zero, executable: false },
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
