import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTarget } from '@/src/backend/host.ts';
import {
    assembleArtifact,
    localToolchainResolver,
    runArtifact,
    writeEmittedArtifact,
    type BoundaryProfile,
} from '@/src/boundary/index.ts';
import {
    CLI_CONTRACT,
    emitLocalCli,
    exampleApplication,
    prepareLocalCli,
} from '@/examples/platforms/portable-cli/prototype.ts';
import { defaultAssemblyDrivers } from '@/src/boundary-targets.ts';
import { backendAvailable } from '../backend/backends.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';

const temporary: string[] = [];
afterEach(() => {
    for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
const destination = () => {
    const root = mkdtempSync(join(tmpdir(), 'laminar-platform-phase1-'));
    temporary.push(root);
    return join(root, 'artifact');
};

function checked(profile: BoundaryProfile) {
    const result = prepareLocalCli({
        profile,
        resolveTarget: () => (profile === 'c-native' ? cNativeTarget : goNativeTarget),
        typeErrors: 'strict',
    });
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
    return result.value.boundary;
}

describe('platform phase 1 local contract', () => {
    it('preserves application source, public nominal identities, operation signatures and wrapper roots across adapters', () => {
        const c = checked('c-native');
        const go = checked('go-native');
        expect(c.operations.map((op) => op.id)).toEqual(go.operations.map((op) => op.id));
        expect(c.operations.map((op) => op.signature)).toEqual(
            go.operations.map((op) => op.signature),
        );
        expect(c.program.typeAliases).toBeDefined();
        expect(c.program.typeAliases).toEqual(go.program.typeAliases);
        expect(c.roots.map((root) => root.definition)).toEqual(
            go.roots.map((root) => root.definition),
        );
        expect(c.operations[0].ownerId).toBe(CLI_CONTRACT.id);
        expect(c.operations[0].errors.cases.map((c) => c.name)).toEqual(['OutputFailed']);
        expect(c.operations[0].effects?.names).toEqual([
            '@package%2Flocal%253Aportable-cli%2FConsole%2Elm@Console.Stdout',
        ]);
        expect(c.operations[0].effects).toEqual(go.operations[0].effects);
        expect(c.roots[0].errors.cases).toEqual([]); // Driver catches the host failure.
        expect(c.effects.get(c.roots[0].definition)).toBeDefined();
        expect(exampleApplication()).toContain('fn main()');
        expect(c.program.units.some((unit) => unit.id === c.operations[0].id)).toBe(false);
    });

    it('rejects C selection for the Go-only variant before target probing or emission', () => {
        let probes = 0;
        const result = emitLocalCli({
            profile: 'c-native',
            platform: 'go-only',
            resolveTarget: () => {
                probes++;
                throw Error('must not invoke a tool');
            },
        });
        expect(probes).toBe(0);
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.diagnostics[0].code).toBe('platform/unsupported-adapter');
            expect(result.diagnostics[0].message).toContain('go-native');
        }
    });

    it('accepts the Go-only adapter and emits complete artifacts without a foreign toolchain', () => {
        const prepared = emitLocalCli({
            profile: 'go-native',
            platform: 'go-only',
            resolveTarget: () => goNativeTarget,
        });
        if (!prepared.ok) throw Error(JSON.stringify(prepared.diagnostics));
        const artifact = writeEmittedArtifact(
            prepared.value.emitted,
            {
                destination: destination(),
                inputs: prepared.value.inputs,
                resolver: () => {
                    throw Error('must not invoke a tool');
                },
            },
            defaultAssemblyDrivers,
        );
        if (!artifact.ok) throw Error(JSON.stringify(artifact));
        expect(artifact.value.description.state).toBe('emitted');
        expect(artifact.value.description.adapterId).toBe('local:go-only-cli/go-native');
        expect(artifact.value.files.some((f) => f.path.endsWith('/main.go'))).toBe(true);
    });

    it('requires the application main to fit the callback contract', () => {
        expect(() =>
            prepareLocalCli({
                profile: 'go-native',
                resolveTarget: () => goNativeTarget,
                typeErrors: 'strict',
                application: 'main :: (Int) => Int\nfn main(value) { value }',
            }),
        ).toThrow();
    });
});

for (const profile of ['c-native', 'go-native'] as const) {
    for (const optimize of [false, true]) {
        it.skipIf(!backendAvailable(profile === 'c-native' ? 'native' : 'go'))(
            `${profile}, optimize=${optimize}: same application succeeds and catches checked host failure`,
            () => {
                const prepared = emitLocalCli({
                    profile,
                    optimize,
                    resolveTarget: () => detectTarget(profile === 'c-native' ? 'native' : 'go'),
                    typeErrors: 'strict',
                });
                if (!prepared.ok) throw Error(JSON.stringify(prepared.diagnostics));
                const artifact = assembleArtifact(
                    prepared.value.emitted,
                    {
                        destination: destination(),
                        inputs: prepared.value.inputs,
                        resolver: localToolchainResolver,
                    },
                    defaultAssemblyDrivers,
                );
                if (!artifact.ok) throw Error(JSON.stringify(artifact));
                const success = runArtifact(artifact.value);
                if (!success.ok) throw Error(JSON.stringify(success.diagnostics));
                expect(success.status).toBe(0);
                expect(success.stdout).toBe('hello from Laminar — C and Go\n');
                expect(success.stderr).toBe('');
                const failure = runArtifact(artifact.value, { args: ['--fail-output'] });
                if (!failure.ok) throw Error(JSON.stringify(failure.diagnostics));
                expect(failure.status).toBe(74);
                expect(failure.stdout).toBe('');
                expect(failure.stderr).toBe('');
            },
            120000,
        );
    }
}
