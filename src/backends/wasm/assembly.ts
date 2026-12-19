// The direct Wasm assembly drivers for `wasm-direct-node` and `wasm-direct-browser`: stage the
// declared host module, make the Node launcher runnable and derive a deterministic tool-free
// toolchain identity (docs/plans/boundary-assembly-drivers.md). Nothing is compiled or probed.
import { chmodSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stableHash } from '@/src/stable-hash.ts';
import {
    diag,
    moduleRelative,
    staged,
    type AssemblyDiagnostic,
    type AssemblyDriver,
    type StagedEntry,
} from '@/src/backend/boundary-assemble.ts';
import type { EmittedBoundary } from '@/src/boundary/emit/types.ts';
import { canonicalJson } from '@/src/boundary/fingerprint.ts';
import { collectFile, collectTree, type InputProblem } from '@/src/boundary/assemble/inputs.ts';
import { joinRelative, stageHostPath } from '@/src/boundary/assemble/path.ts';

/**
 * Make the authored direct Wasm driver runnable. There is nothing to compile: the generated
 * loader and `.wasm` module are already staged, so only a shebang and the executable bit are
 * added. Node is needed to execute the host, never to build the artifact.
 */
function invokeWasmDirect(emitted: EmittedBoundary, stage: string): AssemblyDiagnostic | undefined {
    const recipe = emitted.recipe;
    if (recipe.profile !== 'wasm-direct-node')
        throw Error('invokeWasmDirect called for a non-direct-Wasm recipe');
    const output = join(stage, recipe.executable);
    try {
        const stat = lstatSync(output);
        if (!stat.isFile())
            return diag(
                'assembly/tool-failure',
                `Direct Wasm build did not produce ${recipe.executable}`,
                'tool',
            );
        const source = readFileSync(output, 'utf8');
        if (!source.startsWith('#!')) writeFileSync(output, `#!/usr/bin/env node\n${source}`);
        chmodSync(output, 0o755);
    } catch (error) {
        return diag(
            'assembly/tool-failure',
            `Direct Wasm build did not produce ${recipe.executable}: ${(error as Error).message}`,
            'tool',
        );
    }
    return undefined;
}

/**
 * A deterministic toolchain identity for the direct Wasm profile. No tool is probed or invoked:
 * the identity is derived from what the compiler emitted, so a built artifact still satisfies the
 * non-null-fingerprint requirement without claiming an external tool.
 */
function wasmDirectToolchainIdentity(emitted: EmittedBoundary): {
    id: string;
    fingerprint: string;
} {
    return {
        id: 'laminar-wasm',
        fingerprint: `sha256:${stableHash(
            canonicalJson({
                loweringFingerprint: emitted.loweringFingerprint,
                generatorVersion: emitted.generatorVersion,
                bridgeVersion:
                    emitted.recipe.profile === 'wasm-direct-node' ||
                    emitted.recipe.profile === 'wasm-direct-browser'
                        ? emitted.recipe.bridgeVersion
                        : undefined,
                files: emitted.inventory.map((entry) => ({
                    path: entry.path,
                    role: entry.role,
                    sha256: entry.sha256,
                })),
            }),
        )}`,
    };
}

export const wasmAssemblyDriver: AssemblyDriver = {
    profiles: ['wasm-direct-node', 'wasm-direct-browser'],
    toolFree: true,
    toolName: () => 'laminar-wasm',
    toolchainIdentity: wasmDirectToolchainIdentity,
    stage: (emitted, ctx) => {
        const recipe = emitted.recipe;
        if (recipe.profile !== 'wasm-direct-node' && recipe.profile !== 'wasm-direct-browser')
            throw Error('Wasm assembly driver called for a non-direct-Wasm recipe');
        const entries: StagedEntry[] = [];
        const problems: InputProblem[] = [];

        const inputs = recipe.inputs;
        const moduleRoot = inputs?.module;
        const moduleStage = recipe.module;
        if (moduleRoot !== undefined) {
            const tree = collectTree(
                ctx.materializer,
                moduleRoot,
                (inputPath) => joinRelative(moduleStage, moduleRelative(inputPath, moduleRoot)),
                `Wasm host module ${JSON.stringify(moduleRoot)}`,
            );
            problems.push(...tree.problems);
            for (const file of tree.files) {
                const relative = moduleRelative(file.inputPath, moduleRoot);
                if (relative === 'laminar_generated' || relative.startsWith('laminar_generated/')) {
                    problems.push({
                        code: 'assembly/wasm-direct-reserved-input',
                        message: `Host input ${JSON.stringify(
                            file.inputPath,
                        )} is under the reserved laminar_generated/ directory`,
                    });
                    continue;
                }
                entries.push(staged(file.inputPath, file.stagedPath, 'source', file.bytes));
            }
            // The entry and (when declared) the operations module are paths inside the staged
            // host module, not artifact-root paths.
            for (const [label, relative] of [
                ['entry', recipe.entry],
                ['operation module', recipe.operations],
            ] as const) {
                const destination = relative ? joinRelative(moduleStage, relative) : undefined;
                if (destination && !entries.some((entry) => entry.stagedPath === destination))
                    problems.push({
                        code: 'assembly/wasm-direct-missing-module',
                        message: `Wasm ${label} ${JSON.stringify(destination)} is not in the declared host module`,
                    });
            }
            if (inputs?.bindings) {
                const destination = stageHostPath(inputs.bindings);
                if (!entries.some((entry) => entry.stagedPath === destination)) {
                    const file = collectFile(
                        ctx.materializer,
                        inputs.bindings,
                        destination,
                        `binding file ${JSON.stringify(inputs.bindings)}`,
                    );
                    problems.push(...file.problems);
                    if (file.file)
                        entries.push(
                            staged(
                                file.file.inputPath,
                                file.file.stagedPath,
                                'binding',
                                file.file.bytes,
                            ),
                        );
                }
            }
        }
        return { entries, problems };
    },
    build: (emitted, ctx) => {
        if (emitted.recipe.output === 'module') return undefined;
        return invokeWasmDirect(emitted, ctx.stage);
    },
    artifactKind: (emitted, ctx) =>
        ctx.browserProduct
            ? emitted.profile === 'wasm-direct-node'
                ? 'library-source'
                : 'browser-module'
            : emitted.profile === 'wasm-direct-node'
              ? 'node-script'
              : 'native-executable',
    buildFlags: () => ['tsc', '--project', 'tsconfig.json'],
    bridgeVersion: (emitted) =>
        emitted.recipe.profile === 'wasm-direct-node' ||
        emitted.recipe.profile === 'wasm-direct-browser'
            ? emitted.recipe.bridgeVersion
            : undefined,
    untrackedInput: (_emitted, entry) => {
        const text = new TextDecoder().decode(entry.bytes);
        return (
            /\.(?:s|S|syso|o|a)$/.test(entry.stagedPath) || /\/\/go:(?:linkname|cgo_)/.test(text)
        );
    },
};
