import { CompileError } from '../core/errors.ts';

export type TypeErrorMode = 'strict' | 'defer';

/**
 * Whether a mistake with this code cannot be deferred to the run. A trap can stand in for
 * code that is wrong, but not for what the program may not ask of its host, and a constant
 * that does is evaluated while compiling, before there is any run.
 */
export const isUnrecoverable = (code: string): boolean =>
    code.startsWith('platform/') || code === 'unknown-effect' || code === 'effect-in-constant';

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
