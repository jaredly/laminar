import type { TypedProgram } from '@/src/typed-ir/typed-ir.ts';
import { lowerTs } from './lower.ts';
import type { TsOptions } from './lower/module.ts';
import * as runtime from './runtime.ts';
import * as numeric from './numeric.ts';

export type CompiledProgram = {
    main: (host?: unknown) => unknown;
    startProgram: (host?: unknown) => Generator<unknown, unknown, unknown>;
};

/**
 * Type-free program source for a host that already has the runtime module. The embedding
 * host supplies every runtime and numeric export as a free variable, so no transpiler is
 * needed at run time.
 */
export function compileTsJavaScript(
    program: TypedProgram,
    options: TsOptions = {},
    /** Operations a platform's hosted calls resolve to, by the symbols in `options.hostOperations`. */
    hostOperations: Record<string, unknown> = {},
) {
    const lowered = lowerTs(program, { ...options, javascript: true });
    const values: Record<string, unknown> = { ...runtime, ...numeric };
    const names = Object.keys(values);
    const factory = new Function(
        ...names,
        '__laminar_host',
        `${lowered.code}\nreturn {main, startProgram};`,
    ) as (...args: unknown[]) => CompiledProgram;
    return { ...lowered, program: factory(...names.map((name) => values[name]), hostOperations) };
}
