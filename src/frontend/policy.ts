// The mode a program is compiled in, and the strictness of reported type errors. Shared by the
// module graph, the unit checker and the front-end APIs, which must not import one another.
import { CompileError } from '../core/errors.ts';
import { declaredMode, modes, policyFor, type Mode, type Policy } from './mode.ts';

export type TypeErrorMode = 'strict' | 'defer';

/**
 * The mode a program is compiled in: the `// laminar: <mode>` pragma, else the requested mode,
 * else `pure`. A pragma that disagrees with the requested mode is an error, because the two
 * languages are never mixed.
 */
export function resolvePolicy(source: string, requested?: Mode): Policy {
    const declared = declaredMode(source);
    if (declared && typeof declared === 'object')
        throw new CompileError(
            'usage',
            'unknown-mode',
            `Unknown mode "${declared.invalid}"; expected ${modes.join(' or ')}`,
        );
    if (declared && requested && declared !== requested)
        throw new CompileError(
            'usage',
            'mode-mismatch',
            `The file declares ${declared} mode but ${requested} mode was requested`,
        );
    return policyFor(declared ?? requested ?? 'pure');
}
