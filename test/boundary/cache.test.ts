// The rich transcript runs here on the C and Go hosts only: artifact-cache identity for direct Wasm
// is covered by the `maxMemoryPages` tests in test/wasm/platform-compound.test.ts and by
// test/platforms/wasm-direct.test.ts; wasm-direct-node has no foreign host source to cache.
import { afterEach, describe, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    assembleArtifact,
    emitBoundary,
    localToolchainResolver,
    memoryInputMaterializer,
    runArtifact,
    writeEmittedArtifact,
    type AssemblyResult,
    type BuildOptions,
    type EmittedBoundary,
} from '@/src/boundary/index.ts';
import { defaultAssemblyDrivers, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { computeAssemblyFingerprint } from '@/src/boundary/assemble/fingerprint.ts';
import { backendAvailable } from '../backend/backends.ts';
import { buildRich } from './rich.ts';
import { C_HOST } from './rich-c-host.ts';
import { GO_MAIN } from './rich-go-host.ts';
import { goNativeTarget } from './helpers.ts';

const roots: string[] = [];
const temp = () => {
    const root = mkdtempSync(join(tmpdir(), 'boundary-cache-'));
    roots.push(root);
    return root;
};
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const bytes = (text: string) => new TextEncoder().encode(text);
const good = (result: AssemblyResult) => {
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
    return result.value;
};

function fixture(profile: 'c-native' | 'go-native', extra = 'one') {
    const fixture = buildRich(profile, profile === 'go-native' ? goNativeTarget : undefined);
    fixture.spec.assembly = {
        root: '/assembly',
        profile,
        declaration:
            profile === 'c-native'
                ? {
                      sources: ['host/main.c'],
                      sourceRoots: ['host'],
                      includeRoots: ['include'],
                      assets: [{ source: 'help.txt', destination: 'assets/help.txt' }],
                  }
                : {
                      module: 'host',
                      assets: [{ source: 'help.txt', destination: 'assets/help.txt' }],
                  },
        bindings: 'bindings.json',
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    const emitted = emitBoundary(checked.value, defaultBoundaryTargets, {
        additionalFingerprints: [{ id: 'extra', fingerprint: extra }],
    });
    const map: Record<string, string> = {
        'bindings.json': emitted.files.find((f) => f.path.endsWith('bindings.json'))!.text,
        'help.txt': 'help from artifact',
    };
    if (profile === 'c-native')
        Object.assign(map, {
            'host/main.c': C_HOST,
            'include/nested/unused.h': '#define VALUE 1\n',
        });
    else
        Object.assign(map, {
            'host/go.mod': 'module host\n\ngo 1.24\n\nrequire example.com/fixture v1.0.0\n',
            'host/vendor/modules.txt':
                '# example.com/fixture v1.0.0\n## explicit; go 1.24\nexample.com/fixture\n',
            'host/vendor/example.com/fixture/value.go': 'package fixture\nconst Value = 1\n',
            'host/go.sum': '',
            'host/main.go': GO_MAIN,
        });
    return { emitted, map };
}
const inputs = (map: Record<string, string>) =>
    memoryInputMaterializer({
        files: Object.entries(map).map(([path, text]) => ({ path, bytes: bytes(text) })),
    });
function options(
    root: string,
    map: Record<string, string>,
    overrides: Partial<BuildOptions> = {},
): BuildOptions {
    return {
        destination: join(root, Math.random().toString(16).slice(2)),
        inputs: inputs(map),
        environment: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
        cache: { mode: 'enabled', directory: join(root, 'cache') },
        ...overrides,
    };
}

describe('stage 4 complete assembly cache', () => {
    for (const profile of ['c-native', 'go-native'] as const)
        it(`${profile}: restores every companion and runs the cached product`, () => {
            if (!backendAvailable(profile === 'c-native' ? 'native' : 'go')) return;
            const root = temp(),
                { emitted, map } = fixture(profile);
            const resolver: BuildOptions['resolver'] = (request) => ({
                ...localToolchainResolver(request),
                cacheable: true,
            });
            const build = () =>
                good(
                    assembleArtifact(
                        emitted,
                        options(root, map, { resolver }),
                        defaultAssemblyDrivers,
                    ),
                );
            const first = build();
            expect(first.cacheStatus).toBe('miss');
            const restored = build();
            expect(restored.cacheStatus).toBe('hit');
            expect(restored.description).toEqual(first.description);
            for (const file of restored.files)
                expect(existsSync(join(restored.root, file.path))).toBe(true);
            expect(readFileSync(join(restored.root, 'assets/help.txt'), 'utf8')).toBe(
                'help from artifact',
            );
            const run = runArtifact(restored);
            expect(run.ok).toBe(true);
            if (run.ok) {
                expect(run.status).toBe(0);
                expect(run.stdout).toBe('OK\n');
            }
            const entry = join(root, 'cache', first.assemblyFingerprint.slice(7));
            const companion = first.files.find((f) => f.role === 'binding')!.path;
            rmSync(join(entry, companion));
            expect(build().cacheStatus).toBe('miss');
            writeFileSync(join(entry, 'assets/help.txt'), 'corrupt');
            expect(build().cacheStatus).toBe('miss');
            chmodSync(join(entry, 'bin/program'), 0o644);
            expect(build().cacheStatus).toBe('miss');
            writeFileSync(join(entry, 'artifact.json'), '{}');
            expect(build().cacheStatus).toBe('miss');
        }, 180000);

    it('bypasses unresolved implicit tool inputs even when caching is requested', () => {
        if (!backendAvailable('native')) return;
        const root = temp(),
            { emitted, map } = fixture('c-native');
        const result = good(assembleArtifact(emitted, options(root, map), defaultAssemblyDrivers));
        expect(result.cacheStatus).toBe('bypassed');
        expect(existsSync(join(root, 'cache'))).toBe(false);
    });

    for (const profile of ['c-native', 'go-native'] as const)
        it(`${profile}: independently fingerprints complete host trees, assets and generated inputs without probing tools`, () => {
            const root = temp(),
                { emitted, map } = fixture(profile);
            const emit = (nextMap = map, next = emitted, overrides: Partial<BuildOptions> = {}) =>
                good(
                    writeEmittedArtifact(
                        next,
                        options(root, nextMap, {
                            resolver: () => {
                                throw Error('probe');
                            },
                            ...overrides,
                        }),
                        defaultAssemblyDrivers,
                    ),
                );
            const first = emit();
            expect(first.cacheStatus).toBe('miss');
            expect(emit().cacheStatus).toBe('hit');
            for (const path of Object.keys(map)) {
                // go.mod must remain structurally valid; comments still change its bytes.
                const changed = emit({
                    ...map,
                    [path]:
                        map[path] +
                        (path.endsWith('.mod')
                            ? '\n// change\n'
                            : path.endsWith('.go')
                              ? '\n// change\n'
                              : '\n'),
                });
                expect(changed.assemblyFingerprint).not.toBe(first.assemblyFingerprint);
                expect(changed.cacheStatus).toBe('miss');
            }
            expect(emit(map, fixture(profile, 'two').emitted).assemblyFingerprint).not.toBe(
                first.assemblyFingerprint,
            );
            const checkedFixture = buildRich(
                profile,
                profile === 'go-native' ? goNativeTarget : undefined,
            );
            const checked = checkedFixture.validate();
            if (!checked.ok) throw Error('fixture failed');
            const ordinary = emitBoundary(checked.value, defaultBoundaryTargets, {
                optimization: { optimize: false },
            });
            const optimized = emitBoundary(checked.value, defaultBoundaryTargets, {
                optimization: { optimize: true },
            });
            expect(ordinary.loweringFingerprint).not.toBe(optimized.loweringFingerprint);
            expect(
                emitBoundary(checked.value, defaultBoundaryTargets, {
                    compilerFingerprint: 'other-compiler',
                }).loweringFingerprint,
            ).not.toBe(optimized.loweringFingerprint);
            expect(emit(map, emitted, { optimization: 3 }).assemblyFingerprint).not.toBe(
                first.assemblyFingerprint,
            );
            expect(emit(map, emitted, { sanitizers: ['address'] }).assemblyFingerprint).not.toBe(
                first.assemblyFingerprint,
            );
            expect(
                emit(map, emitted, {
                    knownToolchain: { id: 'other', fingerprint: 'sha256:' + 'a'.repeat(64) },
                }).assemblyFingerprint,
            ).not.toBe(first.assemblyFingerprint);
            expect(
                emit(map, emitted, {
                    environment: {
                        PATH: process.env.PATH,
                        HOME: process.env.HOME,
                        SOURCE_DATE_EPOCH: '100',
                    },
                }).assemblyFingerprint,
            ).not.toBe(first.assemblyFingerprint);
        });

    it('invalidates each target, ABI, binding/generator, toolchain, SDK and options component', () => {
        const base = {
            profile: 'c-native',
            targetKey: 'target',
            abiVersion: 1,
            generatorVersion: 1,
            abiFingerprint: 'abi',
            emitted: [{ path: 'generated/bindings.json', role: 'binding', sha256: 'binding' }],
            hostInputs: [{ path: 'vendor/module', sha256: 'vendor' }],
            assets: [],
            toolchain: { id: 'cc', fingerprint: 'cc1' },
            sdk: { id: 'sdk', fingerprint: 'sdk1' },
            mode: 'build' as const,
            optimization: 0,
            sanitizers: [],
            environmentFingerprint: 'env',
        };
        const original = computeAssemblyFingerprint(base);
        for (const change of [
            { targetKey: 'other' },
            { abiVersion: 2 },
            { generatorVersion: 2 },
            { abiFingerprint: 'shape' },
            { emitted: [{ path: 'generated/bindings.json', role: 'binding', sha256: 'new' }] },
            { hostInputs: [{ path: 'vendor/module', sha256: 'new' }] },
            { toolchain: { id: 'cc', fingerprint: 'cc2' } },
            { sdk: { id: 'sdk', fingerprint: 'sdk2' } },
            { cacheSalt: 'new' },
            { buildFlags: ['-changed-effective-flag'] },
            { optimization: 3 },
            { sanitizers: ['undefined'] },
            { environmentFingerprint: 'new' },
        ])
            expect(computeAssemblyFingerprint({ ...base, ...change })).not.toBe(original);
    });
});
