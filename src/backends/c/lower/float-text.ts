import type { Expr } from '@/src/backend/imperative/code.ts';
import type { FloatDisplayKind } from '@/src/specialize/float-display.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';

/**
 * The String that the recorded function of `kind` gives for a Float. It is called with no
 * environment, and the caller owns the result: it appends it, or drops it. The verifier makes sure
 * that the program has the function whenever it shows a Float, so the lookup cannot fail for a
 * valid program.
 */
export function floatText(low: CLowering, kind: FloatDisplayKind, value: Expr): Expr {
    const id = low.layouts.program.floatDisplay?.[kind];
    if (id === undefined) return unsupported(`A Float is shown without its ${kind} function`);
    return low.code.cc`${low.names.use(low.names.codes.get(id)!)}(NULL, ${value})`;
}
