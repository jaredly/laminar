import { runtimeImports } from '../runtime-imports.ts';
import { nativeName } from '../definition-names.ts';
import type { CallableMember, ValueRepresentation } from './infer-representations.ts';

const called = new Map(runtimeImports.map((i) => [i.name, i.callsOnce ?? []]));

/** A function that a native is given and calls: `id` names the call, which no instruction does. */
export type NativeCallback = { id: string; type: string };

/**
 * The calls that `callee` makes itself of functions among its `args`, where it is a native. A
 * target that calls such a function does it through the entry for a call without arguments in the
 * function's record, as an indirect call in the program would, so the analysis lists these too.
 */
export const nativeCallbacks = (
    out: string,
    callee: CallableMember | undefined,
    args: readonly ValueRepresentation[],
): NativeCallback[] =>
    callee?.kind !== 'native'
        ? []
        : (called.get(nativeName(callee.definition) ?? '') ?? []).flatMap((n) => {
              const given = args[n];
              return given?.kind === 'callable'
                  ? [{ id: `${out}/calls${n}`, type: given.type }]
                  : [];
          });
