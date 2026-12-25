// The assembly defaults of `platform.json` (docs/plans/platform-config-conventions-plan.md,
// decision 4): each field an adapter omits takes its default, per field, in the coordinator.
import { afterAll, describe, expect, it } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tsTarget } from '@/src/backend/target.ts';
import {
    defaultAssemblyDeclaration,
    prepareProject,
    type PlatformProjectRequest,
} from '@/src/platform-project.ts';
import type { BoundaryProfile } from '@/src/boundary/types.ts';

const repoRoot = realpathSync(join(import.meta.dir, '../..'));
const demoIo = join(repoRoot, 'examples/platforms/demo-io');

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('default assembly declarations', () => {
    const withOperations = { foreignOperations: true, abiVersion: 1 };

    it('defaults each profile to its host layout', () => {
        expect(defaultAssemblyDeclaration({ profile: 'c-native', ...withOperations })).toEqual({
            sources: ['host/c/main.c'],
        });
        expect(defaultAssemblyDeclaration({ profile: 'go-native', ...withOperations })).toEqual({
            module: 'host/go',
        });
        const tsNode = { module: 'host/ts', entry: 'driver.ts', operations: 'host.ts' };
        expect(defaultAssemblyDeclaration({ profile: 'ts-node', ...withOperations })).toEqual(
            tsNode,
        );
        expect(defaultAssemblyDeclaration({ profile: 'ts-browser', ...withOperations })).toEqual({
            module: 'host/ts-browser',
            entry: 'index.ts',
            operations: 'host.ts',
        });
        for (const profile of ['wasm-direct-node', 'wasm-direct-browser'] as BoundaryProfile[])
            expect(defaultAssemblyDeclaration({ profile, ...withOperations })).toEqual({
                module: 'host/wasm',
                entry: 'driver.mjs',
                operations: 'host.mjs',
            });
    });

    it('defaults one omitted field while the stated fields keep their values', () => {
        expect(
            defaultAssemblyDeclaration({
                profile: 'ts-node',
                ...withOperations,
                declaration: { entry: 'main.ts' },
            }),
        ).toEqual({ module: 'host/ts', entry: 'main.ts', operations: 'host.ts' });
        expect(
            defaultAssemblyDeclaration({
                profile: 'c-native',
                abiVersion: 2,
                foreignOperations: false,
                declaration: { pkgConfig: ['sdl2'] },
            }),
        ).toEqual({ sources: ['host/c/main.c'], pkgConfig: ['sdl2'] });
        expect(
            defaultAssemblyDeclaration({
                profile: 'wasm-direct-node',
                ...withOperations,
                declaration: { maxMemoryPages: 8 },
            }),
        ).toEqual({
            module: 'host/wasm',
            entry: 'driver.mjs',
            operations: 'host.mjs',
            maxMemoryPages: 8,
        });
    });

    it('gives an ABI 3 platform no operations module', () => {
        for (const profile of ['ts-node', 'ts-browser'] as BoundaryProfile[])
            expect(
                defaultAssemblyDeclaration({ profile, abiVersion: 3, foreignOperations: true }),
            ).not.toHaveProperty('operations');
    });

    it('gives a platform without hosted operations no operations module', () => {
        for (const profile of [
            'ts-node',
            'ts-browser',
            'wasm-direct-node',
            'wasm-direct-browser',
        ] as BoundaryProfile[])
            expect(
                defaultAssemblyDeclaration({ profile, abiVersion: 1, foreignOperations: false }),
            ).not.toHaveProperty('operations');
    });

    it('names the missing default file and the field that overrides it', () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'assembly-defaults-')));
        roots.push(root);
        cpSync(demoIo, root, {
            recursive: true,
            filter: (path) => !path.includes('laminar_generated'),
        });
        rmSync(join(root, 'host/ts/driver.ts'));
        const file = join(root, 'apps/conformance.lm');
        const request: PlatformProjectRequest = {
            file,
            text: readFileSync(file, 'utf8'),
            sourceId: file,
            target: 'ts',
            typeErrors: 'strict',
            resolveTarget: () => tsTarget('assembly-defaults'),
        };
        expect(() => prepareProject(request)).toThrow(
            /host\/ts\/driver\.ts not found; set "entry" in the ts-node adapter's "assembly"/,
        );
    });
});
