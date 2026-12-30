// Direct Wasm for a bundled-platform application: prepare the platform with its
// `wasm-direct-browser` adapter, validate the boundary and emit the binary and loader module text.
// The worker has no toolchain, no authored host code and no filesystem, so this is boundary
// emission only. Worker-safe: no DOM, no React and no Node imports.
import { createBoundaryTargets } from '../src/boundary/target.ts';
import { emitBoundary } from '../src/boundary/emit/index.ts';
import type { BoundaryProfile, ValidatedBoundary } from '../src/boundary/types.ts';
import { planWasmBoundary, wasmBoundaryTarget } from '../src/backends/wasm/boundary.ts';
import { emitWasm } from '../src/backends/wasm/emit.ts';
import { printWasm } from '../src/backends/wasm/print.ts';
import { prepareProgram } from '../src/optimized-ir/optimize.ts';
import type { OptimizedProgram } from '../src/optimized-ir/optimized-ir.ts';
import type { ConcreteProgram } from '../src/concrete-ir/concrete-ir.ts';
import { CompileError } from '../src/frontend.ts';
import type { CheckOptions } from '../src/check-options.ts';
import { loadPlatformConfig } from '../src/platform/manifest.ts';
import {
    bundledPlatformProject,
    playgroundMainPath,
    prepareBundledPlatform,
    selectedBundledPlatform,
} from './bundled-platforms.ts';

const profile: BoundaryProfile = 'wasm-direct-browser';
const targets = createBoundaryTargets([wasmBoundaryTarget]);

/** One hosted operation the generated loader requires, by canonical definition and loader symbol. */
export type PlatformWasmHost = {
    readonly definition: string;
    readonly symbol: string;
};

export type PlatformWasmProgram = {
    /** The compiled `program.wasm` binary. */
    readonly wasm: Uint8Array;
    /** The self-contained ESM loader module text (its `createProgram` builds one instance). */
    readonly loader: string;
    /** Every declared hosted operation the loader expects `createProgram`'s operations to provide. */
    readonly hosts: readonly PlatformWasmHost[];
};

export type PlatformWasmInspection = {
    readonly optimized: OptimizedProgram;
    readonly concrete: ConcreteProgram;
    readonly wat: string;
};

/** True when the bundled platform in `source` declares a `wasm-direct-browser` adapter. */
export function hasPlatformWasmAdapter(source: string, path = playgroundMainPath): boolean {
    const bundled = selectedBundledPlatform(source, path);
    if (bundled === undefined) return false;
    const { config } = bundledPlatformProject(bundled);
    return loadPlatformConfig(config).adapters.some((adapter) => adapter.profile === profile);
}

/**
 * Prepare the bundled-platform application with its `wasm-direct-browser` adapter and validate
 * its boundary. Errors in the boundary are a `CompileError` with the boundary diagnostics, as in
 * `emitPlatformSource`.
 */
function preparePlatformWasmBoundary(
    source: string,
    path: string,
    options: Pick<CheckOptions, 'typeErrors' | 'onTypeErrors'>,
) {
    const bundled = selectedBundledPlatform(source, path);
    if (bundled === undefined)
        throw new CompileError(
            'backend',
            'unsupported-platform',
            'wasm cannot emit a platform application here',
        );
    // No entry call is appended: the wasm adapter exports its own by-value entries.
    const project = prepareBundledPlatform({ id: path, path, text: source }, bundled, {
        ...options,
        profile,
    });
    // The adapter's assembly declaration carries the arena bound (`maxMemoryPages`). The bundled
    // coordinator supplies no host files, so only the declaration is needed for boundary emission.
    project.spec.assembly = {
        root: project.platform.root,
        profile,
        declaration: {
            module: 'host/wasm',
            entry: 'driver.mjs',
            ...(project.operations.length ? { operations: 'host.mjs' } : {}),
            ...(project.adapter.assembly ?? {}),
        },
    };
    const validated = project.validate();
    if (!validated.ok)
        throw new CompileError(
            'build',
            'boundary',
            validated.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n'),
        );
    return { project, boundary: validated.value };
}

/** The direct Wasm arena bound of a validated boundary, if its assembly declaration sets one. */
function wasmMaxMemoryPages(boundary: ValidatedBoundary): number | undefined {
    const assembly = boundary.assemblySection;
    if (assembly?.profile !== 'wasm-direct-node' && assembly?.profile !== 'wasm-direct-browser')
        return undefined;
    return assembly.section.maxMemoryPages;
}

/**
 * Prepare the bundled-platform application in `source` with its `wasm-direct-browser` adapter,
 * validate the boundary and emit its binary and loader, optimized. Errors in the boundary are a
 * `CompileError` with the boundary diagnostics, as in `emitPlatformSource`.
 */
export function emitPlatformWasm(
    source: string,
    options: Pick<CheckOptions, 'typeErrors' | 'onTypeErrors'> & {
        /** The document's authored virtual path; defaults to `/playground/main.lm`. */
        path?: string;
    } = {},
): PlatformWasmProgram {
    const { path = playgroundMainPath, ...prepare } = options;
    const { project, boundary } = preparePlatformWasmBoundary(source, path, prepare);
    const emitted = emitBoundary(boundary, targets, {
        // The playground always optimizes direct Wasm; the adapter supplies the larger arena.
        optimization: { optimize: true },
        optimizationMemo: project.moduleOptions.optimization,
    });
    const wasm = emitted.files.find((file) => file.path.endsWith('/program.wasm'));
    const loader = emitted.files.find((file) => file.path.endsWith('/loader.mjs'));
    if (!wasm || !loader)
        throw new Error('wasm platform emission did not produce program.wasm and loader.mjs');
    return {
        wasm: wasm.bytes,
        loader: loader.text,
        hosts: boundary.operations.map((operation) => ({
            definition: operation.id,
            symbol: operation.binding.symbol,
        })),
    };
}

/**
 * Inspect the boundary program `emitPlatformWasm` runs: its optimized and concrete IR and its
 * WAT, optimized with the adapter's arena bound. Worker-safe like emission.
 */
export function inspectPlatformWasm(
    source: string,
    options: Pick<CheckOptions, 'typeErrors' | 'onTypeErrors'> & {
        /** The document's authored virtual path; defaults to `/playground/main.lm`. */
        path?: string;
    } = {},
): PlatformWasmInspection {
    const { path = playgroundMainPath, ...prepare } = options;
    const { project, boundary } = preparePlatformWasmBoundary(source, path, prepare);
    const optimization = { optimize: true } as const;
    const optimizationMemo = project.moduleOptions.optimization;
    // The optimizer memo is shared, so this and the plan's lowering use the same optimized units.
    const optimized = prepareProgram(boundary.program, optimization, optimizationMemo);
    const planned = planWasmBoundary(boundary, { optimization, optimizationMemo });
    let wat = '';
    emitWasm(planned.concrete, {
        boundary: planned.boundary,
        maxMemoryPages: wasmMaxMemoryPages(boundary),
        onLowered: (module) => {
            wat = printWasm(module);
        },
    });
    return { optimized, concrete: planned.concrete, wat };
}
