// Asking the checker whether a definition may stand where a signature is required, without
// checking any source: the question a platform asks of the application that implements it.
import { Group, Inferencer } from './infer.ts';
import type { TypeDefinitions } from './infer.ts';
import { TypeDiagnostic, type Mismatch, type Scheme } from './types.ts';

export type Compatibility =
    | { compatible: true }
    | {
          compatible: false;
          /** The checker's own diagnostic, as it would report a bad call argument. */
          error: TypeDiagnostic;
          /** Where the two types differ, if they differ by shape rather than by a rule. */
          mismatch?: Mismatch;
      };

export type CompatibilityOptions = {
    /** Defer mode: a function value may throw cases its parameter's row does not list. */
    allowEntryThrows?: boolean;
    /** The type definitions that the schemes' type names refer to. */
    types?: TypeDefinitions;
};

/**
 * Whether a value whose type is `actual` may be passed as a parameter of the function type
 * `required`: the call `f(actual)` with `f :: (required) => ()`. `actual` is an instance of
 * `required` (it may be more general), and may do more than `required` says: it is accepted
 * with extra effects or thrown errors, and with fewer than `required` lists. Arity, result and
 * parameter types, and the modes of parameters must agree.
 *
 * Both are schemes the checker published, such as the root unit's interface and the result of
 * elaborating a signature in its scope, so no source is checked and no graph is analyzed.
 * A variable of `required` stands for whatever the value needs, as in the declaration of
 * a function that takes the parameter.
 */
export function isCompatible(
    actual: Scheme,
    required: Scheme,
    options: CompatibilityOptions = {},
): Compatibility {
    const inferencer = new Inferencer(
        new Group({
            values: new Map([
                ['actual', actual],
                ['required', required],
            ]),
            types: options.types,
        }),
        undefined,
        { allowEntryThrows: options.allowEntryThrows },
    );
    try {
        inferencer.acceptsAsArgument('actual', 'required');
        return { compatible: true };
    } catch (error) {
        if (!(error instanceof TypeDiagnostic)) throw error;
        return {
            compatible: false,
            error,
            ...(error.mismatch ? { mismatch: error.mismatch } : {}),
        };
    }
}
