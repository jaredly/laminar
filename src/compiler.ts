// Browser-safe compilation is also available without the native build helpers.
export * from './compiler-core.ts';
export { buildCompiled } from './build.ts';
import { lowerTs } from './backends/ts/lower.ts';
import { runtimeSource, runtimeSupportFiles } from './backends/ts/build.ts';
import { selectRuntimeGroups } from './backends/ts/runtime-groups.ts';
import { runtimeExportNames } from './backends/ts/runtimeExportNames.ts';
import type { TypedProgram } from './typed-ir/typed-ir.ts';
export { CompileError, checkSource } from './frontend.ts';
export type { CompileStage, SourceLocation } from './frontend.ts';
export type { TsExport, TsOptions } from './backends/ts/lower/module.ts';

/**
 * Compile generic TypedProgram directly to standalone TypeScript.
 *
 * The module carries the full runtime and exports all of it, unless `runtime` is `minimal`: then
 * the parts the program does not use are left out, with their exports. That is for an application,
 * which decides for itself what else its module has to offer. `javascript` output has no runtime.
 */
export function compileTs(
    program: TypedProgram,
    options: import('./backends/ts/lower/module.ts').TsOptions & {
        runtime?: 'full' | 'minimal';
    } = {},
) {
    const { runtime = 'full', ...lowering } = options;
    const lowered = lowerTs(program, { runtimeExports: runtimeExportNames(), ...lowering });
    const groups = runtime === 'minimal' ? selectRuntimeGroups(lowered.runtimeNames) : undefined;
    const label = groups ? `// Minimal Laminar runtime: ${['core', ...groups].join(', ')}\n` : '';
    return {
        program,
        optimized: lowered.optimized,
        language: 'ts' as const,
        // Type-free embedding code expects the caller to supply the runtime module.
        code: options.javascript
            ? lowered.code
            : label + runtimeSource('.ts', groups) + '\n' + lowered.code,
        /** Files the emitted code imports; write them next to the module (empty for `javascript`). */
        supportFiles: (options.javascript ? {} : runtimeSupportFiles()) as Record<string, string>,
        castCount: lowered.castCount,
    };
}
