// Hermetic pkg-config libraries on the c-native assembler. A tiny static archive and throwaway
// `.pc` files live in a temp directory passed via `PKG_CONFIG_PATH`, so the integration cases need
// only clang, ar and pkg-config (no system library). A missing tool is reported as UNAVAILABLE, a
// visible skip, never a silent pass.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
    accessSync,
    constants,
    mkdirSync,
    mkdtempSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import {
    assembleArtifact,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
    validateAssemblyDeclaration,
    writeEmittedArtifact,
} from '@/src/boundary/index.ts';
import { defaultAssemblyDrivers, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { parsePkgConfigFlags, pkgConfigSystemCFlags } from '@/src/backends/c/assembly.ts';
import { buildRich } from './rich.ts';
import { C_HOST } from './rich-c-host.ts';

setDefaultTimeout(120_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temp(prefix: string): string {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
}

const encoder = new TextEncoder();
const bytes = (text: string): Uint8Array => encoder.encode(text);

function which(command: string): string | undefined {
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
        if (!dir) continue;
        const candidate = join(dir, command);
        try {
            accessSync(candidate, constants.X_OK);
            return candidate;
        } catch {
            /* keep searching */
        }
    }
    return undefined;
}

const clangPath = which('clang');
const arPath = which('ar');
const pkgConfigPath = which('pkg-config');
const unavailable =
    !clangPath || !arPath || !pkgConfigPath
        ? `missing ${[!clangPath && 'clang', !arPath && 'ar', !pkgConfigPath && 'pkg-config']
              .filter(Boolean)
              .join(', ')}`
        : undefined;
if (unavailable)
    console.warn(
        `[native-libraries] UNAVAILABLE tools: ${unavailable}. The pkg-config build cases did not run.`,
    );
const toolSuite = unavailable ? describe.skip : describe;

function declaration(value: unknown, profile: 'c-native' | 'go-native' | 'ts-node' = 'c-native') {
    return validateAssemblyDeclaration({ root: '/assembly', profile, declaration: value }, profile);
}

describe('pkgConfig manifest validation', () => {
    it('accepts a non-empty list of unique module names on c-native', () => {
        const result = declaration({
            sources: ['host/c/main.c'],
            pkgConfig: ['sdl2', 'zlib', 'libfoo-1.2+git'],
        });
        expect(result.ok).toBe(true);
        if (result.ok && result.value.profile === 'c-native')
            expect(result.value.section.pkgConfig).toEqual(['sdl2', 'zlib', 'libfoo-1.2+git']);
    });

    it('leaves pkgConfig absent when the declaration omits it', () => {
        const result = declaration({ sources: ['host/c/main.c'] });
        expect(result.ok).toBe(true);
        if (result.ok && result.value.profile === 'c-native')
            expect(result.value.section.pkgConfig).toBeUndefined();
    });

    it('rejects wrong types, empty lists and invalid module names', () => {
        const sources = ['host/c/main.c'];
        for (const pkgConfig of [
            'sdl2',
            [],
            [1],
            [''],
            ['sdl 2'],
            ['sdl/2'],
            ['/opt/sdl2'],
            ['sdl2', 'sdl2'],
        ])
            expect(declaration({ sources, pkgConfig }).ok).toBe(false);
    });

    it('rejects pkgConfig on go-native and ts-node with profile-fields', () => {
        const go = declaration({ module: 'host/go', pkgConfig: ['sdl2'] }, 'go-native');
        expect(go.ok).toBe(false);
        if (!go.ok)
            expect(
                go.diagnostics.some(
                    (entry) =>
                        entry.code === 'assembly/profile-fields' &&
                        entry.message.includes('pkgConfig'),
                ),
            ).toBe(true);
        const ts = declaration(
            { module: 'host/ts', entry: 'driver.ts', pkgConfig: ['sdl2'] },
            'ts-node',
        );
        expect(ts.ok).toBe(false);
        if (!ts.ok)
            expect(
                ts.diagnostics.some(
                    (entry) =>
                        entry.code === 'assembly/profile-fields' &&
                        entry.message.includes('pkgConfig'),
                ),
            ).toBe(true);
    });
});

describe('pkg-config flag parsing', () => {
    it('handles shell-style quoting and backslash escapes', () => {
        expect(
            parsePkgConfigFlags(
                `-I"/tmp/a b/include" -DFOO=1 -DBAR='x y' -I/tmp/c\\ d/inc -DBAZ="q\\"r"`,
            ),
        ).toEqual(['-I/tmp/a b/include', '-DFOO=1', '-DBAR=x y', '-I/tmp/c d/inc', '-DBAZ=q"r']);
    });

    it('converts -I<dir> and -I <dir> to -isystem pairs and keeps other flags', () => {
        expect(
            pkgConfigSystemCFlags(['-I/a', '-I', '/b c', '-DX=1', '-isystem', '/existing']),
        ).toEqual(['-isystem', '/a', '-isystem', '/b c', '-DX=1', '-isystem', '/existing']);
    });
});

const HEADER = `#ifndef LMHERMETIC_H
#define LMHERMETIC_H
static int lmhermetic_unused_helper(void) {
    int unused = 1;
    return 7;
}
int lmhermetic_value(void);
#endif
`;

const HOST_PRELUDE = `#include <lmhermetic.h>
#include <stdlib.h>
__attribute__((constructor)) static void laminar_check_library(void) {
    if (lmhermetic_value() != 42) _Exit(9);
}
`;

const MODULE = 'lmhermetic';

function writePcFile(pcDirectory: string, prefix: string, version: string): void {
    writeFileSync(
        join(pcDirectory, `${MODULE}.pc`),
        `prefix=${prefix}
exec_prefix=\${prefix}
libdir=\${prefix}/lib
includedir=\${prefix}/include

Name: Laminar hermetic test
Description: Hermetic pkg-config test library
Version: ${version}
Cflags: -I\${includedir}
Libs: -L\${libdir} -l${MODULE}
`,
    );
}

function makeLibrary(root: string, version = '1.0.0') {
    const prefix = join(root, 'pkg');
    const includeDir = join(prefix, 'include');
    const libDir = join(prefix, 'lib');
    const pcDirectory = join(root, 'pc');
    mkdirSync(includeDir, { recursive: true });
    mkdirSync(libDir, { recursive: true });
    mkdirSync(pcDirectory, { recursive: true });
    writeFileSync(join(includeDir, `${MODULE}.h`), HEADER);
    const source = join(root, `${MODULE}.c`);
    writeFileSync(source, `int ${MODULE}_value(void) { return 42; }\n`);
    const object = join(root, `${MODULE}.o`);
    const archive = join(libDir, `lib${MODULE}.a`);
    const compiled = spawnSync(clangPath!, ['-c', source, '-o', object], { encoding: 'utf8' });
    if (compiled.status !== 0)
        throw Error(`clang failed to build the test archive: ${compiled.stderr}`);
    const archived = spawnSync(arPath!, ['rcs', archive, object], { encoding: 'utf8' });
    if (archived.status !== 0)
        throw Error(`ar failed to build the test archive: ${archived.stderr}`);
    writePcFile(pcDirectory, prefix, version);
    return { includeDir, pcDirectory };
}

function buildEnvironment(pkgConfigDirectory: string, path = process.env.PATH): NodeJS.ProcessEnv {
    const keep =
        /^(PATH|HOME|TMPDIR|TMP|TEMP|LANG|LC_[A-Z]*|SDKROOT|DEVELOPER_DIR|MACOSX_DEPLOYMENT_TARGET)$/;
    const environment = Object.fromEntries(
        Object.entries(process.env).filter(([key, value]) => value !== undefined && keep.test(key)),
    ) as NodeJS.ProcessEnv;
    environment.PATH = path ?? environment.PATH ?? '';
    environment.PKG_CONFIG_PATH = pkgConfigDirectory;
    return environment;
}

function emittedWithPkgConfig(modules: readonly string[] | undefined) {
    const fixture = buildRich('c-native');
    fixture.spec.assembly = {
        root: '/assembly',
        profile: 'c-native',
        declaration: {
            sources: ['host/c/main.c'],
            sourceRoots: ['host/c'],
            ...(modules ? { pkgConfig: modules } : {}),
        },
        bindings: 'host/c/bindings.json',
    };
    const validated = fixture.validate();
    if (!validated.ok) throw Error(JSON.stringify(validated.diagnostics, null, 2));
    return emitBoundary(validated.value, defaultBoundaryTargets);
}

function hostInputs(emitted: ReturnType<typeof emittedWithPkgConfig>) {
    const bindings = emitted.files.find((file) => file.path.endsWith('bindings.json'))!;
    return memoryInputMaterializer({
        files: [
            { path: 'host/c/main.c', bytes: bytes(`${HOST_PRELUDE}\n${C_HOST}`) },
            { path: 'host/c/bindings.json', bytes: bindings.bytes },
        ],
    });
}

function build(
    emitted: ReturnType<typeof emittedWithPkgConfig>,
    destination: string,
    environment: NodeJS.ProcessEnv,
) {
    return assembleArtifact(
        emitted,
        {
            destination,
            inputs: hostInputs(emitted),
            resolver: localToolchainResolver,
            environment,
        },
        defaultAssemblyDrivers,
    );
}

describe('pkgConfig emission', () => {
    it('stages the recipe without invoking pkg-config', () => {
        const root = temp('laminar-native-libs-');
        const emptyBin = join(root, 'bin');
        mkdirSync(emptyBin);
        const emitted = emittedWithPkgConfig([MODULE]);
        const destination = join(root, 'artifact');
        const result = writeEmittedArtifact(
            emitted,
            {
                destination,
                inputs: hostInputs(emitted),
                environment: buildEnvironment(join(root, 'no-pc-files'), emptyBin),
            },
            defaultAssemblyDrivers,
        );
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        expect(result.value.description.state).toBe('emitted');
        expect(result.value.files.some((file) => file.path === 'bin/program')).toBe(false);
    });
});

toolSuite('pkg-config native libraries', () => {
    it('compiles through -isystem, links the archive and runs the executable', () => {
        const root = temp('laminar-native-libs-');
        const { includeDir, pcDirectory } = makeLibrary(root);
        const emitted = emittedWithPkgConfig([MODULE]);
        if (emitted.recipe.profile !== 'c-native') throw Error('expected a C recipe');
        expect(emitted.recipe.pkgConfig).toEqual([MODULE]);

        // Premise: the header's warnings fail under -I, and -isystem suppresses them.
        const probeSource = join(root, 'probe.c');
        writeFileSync(
            probeSource,
            `#include <${MODULE}.h>\nint main(void) { return ${MODULE}_value(); }\n`,
        );
        const userHeader = spawnSync(
            clangPath!,
            [
                '-std=c11',
                '-Wall',
                '-Wextra',
                '-Werror',
                '-pedantic',
                '-c',
                probeSource,
                `-I${includeDir}`,
                '-o',
                join(root, 'probe-user.o'),
            ],
            { encoding: 'utf8' },
        );
        expect(userHeader.status).not.toBe(0);
        const systemHeader = spawnSync(
            clangPath!,
            [
                '-std=c11',
                '-Wall',
                '-Wextra',
                '-Werror',
                '-pedantic',
                '-c',
                probeSource,
                '-isystem',
                includeDir,
                '-o',
                join(root, 'probe-system.o'),
            ],
            { encoding: 'utf8' },
        );
        expect(systemHeader.stderr).toBe('');
        expect(systemHeader.status).toBe(0);

        const environment = buildEnvironment(pcDirectory);
        const destination = join(root, 'artifact');
        const result = build(emitted, destination, environment);
        if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
        expect(result.value.description.state).toBe('built');
        const run = runArtifact(result.value, { environment });
        if (!run.ok) throw Error(JSON.stringify(run.diagnostics, null, 2));
        expect(run.status).toBe(0);
        expect(run.stdout).toBe('OK\n');
    });

    it('reports a missing module as assembly/library-missing naming it', () => {
        const root = temp('laminar-native-libs-');
        const { pcDirectory } = makeLibrary(root);
        const missing = 'laminar-missing-module';
        const emitted = emittedWithPkgConfig([missing]);
        const result = build(emitted, join(root, 'artifact'), buildEnvironment(pcDirectory));
        expect(result.ok).toBe(false);
        if (!result.ok) {
            const diagnostic = result.diagnostics.find(
                (entry) => entry.code === 'assembly/library-missing',
            );
            expect(diagnostic).toBeDefined();
            expect(diagnostic?.message).toContain(missing);
        }
    });

    it('reports missing pkg-config as assembly/tool-missing naming it', () => {
        const root = temp('laminar-native-libs-');
        const { pcDirectory } = makeLibrary(root);
        const emitted = emittedWithPkgConfig([MODULE]);
        // A PATH directory containing clang but no pkg-config, whatever the host layout is.
        const binDirectory = join(root, 'bin');
        mkdirSync(binDirectory);
        symlinkSync(clangPath!, join(binDirectory, 'clang'));
        const environment = buildEnvironment(pcDirectory, binDirectory);
        const result = build(emitted, join(root, 'artifact'), environment);
        expect(result.ok).toBe(false);
        if (!result.ok) {
            const diagnostic = result.diagnostics.find(
                (entry) => entry.code === 'assembly/tool-missing',
            );
            expect(diagnostic).toBeDefined();
            expect(diagnostic?.message).toContain('pkg-config');
        }
    });

    it('changes the assembly fingerprint when a module version changes', () => {
        const root = temp('laminar-native-libs-');
        const { pcDirectory } = makeLibrary(root, '1.0.0');
        const emitted = emittedWithPkgConfig([MODULE]);
        const environment = buildEnvironment(pcDirectory);
        const first = build(emitted, join(root, 'first'), environment);
        if (!first.ok) throw Error(JSON.stringify(first.diagnostics, null, 2));
        const same = build(emitted, join(root, 'second'), environment);
        if (!same.ok) throw Error(JSON.stringify(same.diagnostics, null, 2));
        expect(same.value.assemblyFingerprint).toBe(first.value.assemblyFingerprint);

        writePcFile(pcDirectory, join(root, 'pkg'), '2.0.0');
        const upgraded = build(emitted, join(root, 'third'), environment);
        if (!upgraded.ok) throw Error(JSON.stringify(upgraded.diagnostics, null, 2));
        expect(upgraded.value.assemblyFingerprint).not.toBe(first.value.assemblyFingerprint);
    });
});
