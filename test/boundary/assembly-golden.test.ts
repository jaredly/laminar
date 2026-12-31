// Golden snapshots of assembly output in emission mode, one case per profile family, plus the
// tool-free direct Wasm builds. These snapshots track staged paths and artifact descriptions;
// `withoutContentHashes` leaves hashes out, except `abiFingerprint`. Review each change to paths
// or inventories before updating a snapshot.
//
// Every case passes `environment: {}`, `optimization: { optimize: false }` and the fixed
// `check-only` target from `contractCheckTarget`, so nothing host-dependent (toolchain versions,
// absolute output directories, developer environments) reaches the snapshot.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    assembleArtifact,
    emitBoundary,
    memoryInputMaterializer,
    writeEmittedArtifact,
    type AssemblyFile,
    type AssemblyResult,
    type BoundaryProfile,
    type EmittedBoundary,
    type InputMaterializer,
} from '@/src/boundary/index.ts';
import { defaultAssemblyDrivers, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { boundaryEffectAliases } from './helpers.ts';
import { withoutContentHashes } from './stable-snapshot.ts';

// The C flags depend on the platform, and the assembly fingerprint covers them.
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeAll(() => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
});
afterAll(() => {
    Object.defineProperty(process, 'platform', platform);
});

const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temp(prefix: string): string {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    return root;
}

const encoder = new TextEncoder();
const bytes = (text: string): Uint8Array => encoder.encode(text);

const SCALAR_MODULE = `type Lookup = {}
impl Lookup {
    plain :: (mut Int) => mut Int
    fn plain(mut n) { n }
}

appPlain :: (mut Int) => mut Int
fn appPlain(mut n) { Lookup.plain(n) }
`;

const ALL_PROFILES: readonly BoundaryProfile[] = [
    'c-native',
    'go-native',
    'ts-node',
    'ts-browser',
    'wasm-direct-node',
    'wasm-direct-browser',
];

const ASSETS = [{ source: 'data/help.txt', destination: 'assets/help.txt' }];

/** The per-profile assembly declaration, chosen to exercise each profile's staging branches. */
const DECLARATIONS: Record<BoundaryProfile, unknown> = {
    'c-native': {
        sources: ['host/c/main.c'],
        sourceRoots: ['host/c'],
        includeRoots: ['host/c/include'],
        assets: ASSETS,
    },
    'c-android': {
        sources: ['host/c/main.c'],
        sourceRoots: ['host/c'],
        includeRoots: ['host/c/include'],
        assets: ASSETS,
    },
    'go-native': {
        module: 'host/go',
        assets: ASSETS,
    },
    'ts-node': {
        module: 'host/ts',
        entry: 'driver.ts',
        operations: 'host.ts',
        assets: ASSETS,
    },
    'ts-browser': {
        module: 'host/ts',
        entry: 'driver.ts',
        operations: 'host.ts',
        assets: ASSETS,
    },
    'wasm-direct-node': {
        module: 'host/wasm',
        entry: 'driver.mjs',
        operations: 'host.mjs',
        assets: ASSETS,
    },
    'wasm-direct-browser': {
        module: 'host/wasm',
        entry: 'driver.mjs',
        operations: 'host.mjs',
        assets: ASSETS,
    },
};

function assemblyFiles(profile: BoundaryProfile, bindings: string): AssemblyFile[] {
    const common: AssemblyFile[] = [
        { path: 'host/bindings.json', bytes: bytes(bindings) },
        { path: 'data/help.txt', bytes: bytes('help from artifact') },
    ];
    if (profile === 'c-native' || profile === 'c-android')
        return [
            {
                path: 'host/c/main.c',
                bytes: bytes('#include "helper.h"\nint main(void) { return 0; }\n'),
            },
            { path: 'host/c/include/helper.h', bytes: bytes('#define GOLDEN 1\n') },
            ...common,
        ];
    if (profile === 'go-native')
        return [
            {
                path: 'host/go/go.mod',
                bytes: bytes('module host\n\ngo 1.24\n\nrequire example.com/fixture v1.0.0\n'),
            },
            { path: 'host/go/go.sum', bytes: bytes('') },
            { path: 'host/go/main.go', bytes: bytes('package main\nfunc main() {}\n') },
            {
                path: 'host/go/vendor/modules.txt',
                bytes: bytes(
                    '# example.com/fixture v1.0.0\n## explicit; go 1.24\nexample.com/fixture\n',
                ),
            },
            {
                path: 'host/go/vendor/example.com/fixture/value.go',
                bytes: bytes('package fixture\nconst Value = 1\n'),
            },
            ...common,
        ];
    if (profile === 'ts-node' || profile === 'ts-browser')
        return [
            { path: 'host/ts/driver.ts', bytes: bytes('export {};\n') },
            { path: 'host/ts/host.ts', bytes: bytes('export {};\n') },
            ...common,
        ];
    return [
        { path: 'host/wasm/driver.mjs', bytes: bytes('export {};\n') },
        { path: 'host/wasm/host.mjs', bytes: bytes('export {};\n') },
        ...common,
    ];
}

function buildCase(profile: BoundaryProfile): {
    emitted: EmittedBoundary;
    inputs: InputMaterializer;
} {
    const fixture = buildBoundaryFixture({
        effectAliases: boundaryEffectAliases,
        root: '/app/main.lm',
        modules: {
            '/app/main.lm': 'import Lookup\n()',
            '/app/Lookup.lm': SCALAR_MODULE,
        },
        operations: [{ module: '/app/Lookup.lm', name: 'Lookup.plain', ownerId: 'golden' }],
        exports: [{ name: 'appPlain' }],
        profile,
        target: contractCheckTarget(profile),
        assembly: {
            root: '/assembly',
            profile,
            declaration: DECLARATIONS[profile],
            bindings: 'host/bindings.json',
        },
    });
    const go = profile === 'go-native';
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: [
                {
                    operation: fixture.operations[0]!.id,
                    symbol: go ? 'Op0' : 'host_0',
                },
            ],
            exports: [
                {
                    definition: fixture.exports[0]!.definition,
                    symbol: go ? 'App0' : 'app_0',
                },
            ],
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics, null, 2));
    const emitted = emitBoundary(checked.value, defaultBoundaryTargets, {
        optimization: { optimize: false },
    });
    const bindings = emitted.files.find((file) => file.path.endsWith('bindings.json'))!.text;
    return {
        emitted,
        inputs: memoryInputMaterializer({ files: assemblyFiles(profile, bindings) }),
    };
}

function completed(result: AssemblyResult) {
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return result.value;
}

const summary = (
    profile: BoundaryProfile,
    mode: 'emit' | 'build',
    result: ReturnType<typeof completed>,
) => ({
    profile,
    mode,
    cacheStatus: result.cacheStatus,
    assemblyFingerprint: result.assemblyFingerprint,
    description: result.description,
});

describe('boundary assembly golden output', () => {
    for (const profile of ALL_PROFILES) {
        it(`${profile}: writeEmittedArtifact`, () => {
            const { emitted, inputs } = buildCase(profile);
            const destination = join(temp('assembly-golden-'), 'artifact');
            const result = writeEmittedArtifact(
                emitted,
                {
                    destination,
                    inputs,
                    environment: {},
                },
                defaultAssemblyDrivers,
            );
            expect(
                withoutContentHashes(summary(profile, 'emit', completed(result))),
            ).toMatchSnapshot();
        });
    }

    // The direct Wasm profiles compile nothing, so `assembleArtifact` needs no toolchain: Node
    // builds the launcher, and the browser product stays an imported module.
    for (const profile of ['wasm-direct-node', 'wasm-direct-browser'] as const) {
        it(`${profile}: assembleArtifact`, () => {
            const { emitted, inputs } = buildCase(profile);
            const destination = join(temp('assembly-golden-'), 'artifact');
            const result = assembleArtifact(
                emitted,
                {
                    destination,
                    inputs,
                    environment: {},
                    resolver: () => {
                        throw Error('direct Wasm builds must not probe a toolchain');
                    },
                },
                defaultAssemblyDrivers,
            );
            expect(
                withoutContentHashes(summary(profile, 'build', completed(result))),
            ).toMatchSnapshot();
        });
    }
});
