// The mode a program is compiled in, and the strictness of reported type errors. Shared by the
// module graph, the unit checker and the front-end APIs, which must not import one another.
import { CompileError } from '../core/errors.ts';
import { declaredMode, modes, policyFor, type Mode, type Policy } from './mode.ts';

export type TypeErrorMode = 'strict' | 'defer';

/** A usage error about the file's header pragmas, marked at the file's first character. */
export function pragmaError(source: string, code: string, message: string): CompileError {
    return CompileError.of(source, [
        {
            stage: 'usage',
            code,
            message,
            primary: { span: { start: 0, end: 1 } },
            related: [],
            help: [],
        },
    ]);
}

/** The error for an `ints` pragma that names no integer policy. */
export const unknownIntsError = (source: string, invalid: string): CompileError =>
    pragmaError(source, 'unknown-ints', `Unknown integer policy "${invalid}"`);

/**
 * The mode a program is compiled in: the `// laminar: <mode>` pragma, else the requested mode,
 * else `pure`. A pragma that disagrees with the requested mode is an error, because the two
 * languages are never mixed.
 */
export function resolvePolicy(source: string, requested?: Mode): Policy {
    const declared = declaredMode(source);
    if (declared && typeof declared === 'object')
        throw pragmaError(
            source,
            'unknown-mode',
            `Unknown mode "${declared.invalid}"; expected ${modes.join(' or ')}`,
        );
    if (declared && requested && declared !== requested)
        throw pragmaError(
            source,
            'mode-mismatch',
            `The file declares ${declared} mode but ${requested} mode was requested`,
        );
    return policyFor(declared ?? requested ?? 'pure');
}
