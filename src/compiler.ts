// Browser-safe compilation is also available without the native build helpers.
export * from './compiler-core.ts';
export { buildCompiled } from './build.ts';
import { lowerTs } from './backends/ts/lower.ts';
import { runtimeSource } from './backends/ts/build.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
export { CompileError, checkSource, resolvePolicy } from './frontend.ts';
export type { CompileStage, SourceLocation } from './frontend.ts';
export type { TsExport, TsOptions } from './backends/ts/lower.ts';

/** Compile generic TypedProgram directly to standalone TypeScript. */
export function compileTs(
    program: TypedProgram,
    options: import('./backends/ts/lower.ts').TsOptions = {},
) {
    const lowered = lowerTs(program, options);
    return {
        program,
        language: 'ts' as const,
        code: runtimeSource() + '\n' + lowered.code,
        castCount: lowered.castCount,
    };
}
