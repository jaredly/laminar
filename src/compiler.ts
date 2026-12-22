// Browser-safe compilation is also available without the native build helpers.
export * from './compiler-core.ts';
export { buildCompiled } from './build.ts';
import { lowerTs } from './backends/ts/lower.ts';
import { runtimeSource, runtimeSupportFiles } from './backends/ts/build.ts';
import { runtimeExportNames } from './backends/ts/runtimeExportNames.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
export { CompileError, checkSource, resolvePolicy } from './frontend.ts';
export type { CompileStage, SourceLocation } from './frontend.ts';
export type { TsExport, TsOptions } from './backends/ts/lower.ts';

/** Compile generic TypedProgram directly to standalone TypeScript. */
export function compileTs(
    program: TypedProgram,
    options: import('./backends/ts/lower.ts').TsOptions = {},
) {
    const lowered = lowerTs(program, { runtimeExports: runtimeExportNames(), ...options });
    return {
        program,
        optimized: lowered.optimized,
        language: 'ts' as const,
        // Type-free embedding code expects the caller to supply the runtime module.
        code: options.javascript ? lowered.code : runtimeSource() + '\n' + lowered.code,
        /** Files the emitted code imports; write them next to the module (empty for `javascript`). */
        supportFiles: (options.javascript ? {} : runtimeSupportFiles()) as Record<string, string>,
        castCount: lowered.castCount,
    };
}
