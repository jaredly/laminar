// Reviewable version-1 schema fixtures: complete manifests, maps, facades and inventories.
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    emitBoundary,
    memoryInputMaterializer,
    parseArtifactDescription,
    writeEmittedArtifact,
} from '@/src/boundary/index.ts';
import { defaultAssemblyDrivers, defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildRich } from './rich.ts';
import { goNativeTarget } from './helpers.ts';
import { withoutContentHashes } from './stable-snapshot.ts';
const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
describe('version-1 host binding and artifact contract snapshots', () => {
    for (const profile of ['c-native', 'go-native'] as const)
        it(profile, () => {
            const fixture = buildRich(
                profile,
                profile === 'go-native' ? goNativeTarget : undefined,
            );
            const declaration =
                profile === 'c-native'
                    ? {
                          sources: ['host/main.c'],
                          sourceRoots: ['host'],
                          includeRoots: [],
                          assets: [{ source: 'help.txt', destination: 'assets/help.txt' }],
                      }
                    : {
                          module: 'host',
                          assets: [{ source: 'help.txt', destination: 'assets/help.txt' }],
                      };
            fixture.spec.assembly = {
                root: '/assembly',
                profile,
                declaration,
                bindings: 'bindings.json',
            };
            const checked = fixture.validate();
            if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
            const emitted = emitBoundary(checked.value, defaultBoundaryTargets);
            const root = mkdtempSync(join(tmpdir(), 'boundary-contracts-'));
            roots.push(root);
            const bindings = emitted.files.find((f) => f.path.endsWith('bindings.json'))!.text;
            const host =
                profile === 'c-native'
                    ? { 'host/main.c': 'int main(void) { return 0; }\n' }
                    : {
                          'host/main.go': 'package main\nfunc main(){}\n',
                          'host/go.mod': 'module host\n\ngo 1.24\n',
                          'host/go.sum': '',
                      };
            const files = { ...host, 'bindings.json': bindings, 'help.txt': 'help' };
            const result = writeEmittedArtifact(
                emitted,
                {
                    destination: join(root, 'artifact'),
                    inputs: memoryInputMaterializer({
                        files: Object.entries(files).map(([path, text]) => ({
                            path,
                            bytes: new TextEncoder().encode(text!),
                        })),
                    }),
                    environment: {},
                },
                defaultAssemblyDrivers,
            );
            if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
            const executable = {
                path: 'bin/program',
                role: 'executable',
                sha256: '0'.repeat(64),
                executable: true,
            };
            const built = {
                ...result.value.description,
                state: 'built',
                files: [...result.value.files, executable],
                execution: { command: 'bin/program', args: [], cwd: '.' },
                requirements: {
                    toolchain: {
                        id: profile === 'c-native' ? 'clang' : 'go',
                        fingerprint: 'sha256:' + '0'.repeat(64),
                    },
                    runtime: ['native'],
                },
            };
            expect(parseArtifactDescription(built).ok).toBe(true);
            const contract = {
                declaration,
                bindings: JSON.parse(bindings),
                facade: emitted.files.find((f) =>
                    f.path.endsWith(profile === 'c-native' ? 'bindings.h' : 'bindings.go'),
                )!.text,
                recipe: emitted.recipe,
                emitted: result.value.description,
                built,
            };
            expect(withoutContentHashes(contract)).toMatchSnapshot();
        });
});

describe('nominal sum gate', () => {
    // Platform unions 04 stage 1: nominal sums validate behind an internal flag, and the flag
    // changes nothing else about a boundary's emitted contract.
    for (const profile of ['c-native', 'go-native'] as const)
        it(`${profile}: the flag leaves the emitted files byte-identical`, () => {
            const emit = (allow: boolean) => {
                const fixture = buildRich(
                    profile,
                    profile === 'go-native' ? goNativeTarget : undefined,
                );
                fixture.spec.allowNominalSums = allow;
                const checked = fixture.validate();
                if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
                return emitBoundary(checked.value, defaultBoundaryTargets).files.map((file) => [
                    file.path,
                    file.text,
                ]);
            };
            expect(emit(true)).toEqual(emit(false));
        });
});
