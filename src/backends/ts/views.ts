import type { SemanticType } from '@/src/frontend/elaborated.ts';
import type { FocusFact } from '@/src/optimized-ir/focus.ts';

/**
 * How an arm of a match through a lens reaches the parts that its pattern names.
 *
 * - `pointer`: each is a slot of the matched object, which the arm reads and writes in place.
 * - `rebuilt`: the arm leaves another type than it matched. It works on a copy of the parts, and its
 *   end builds one new value from them and writes that to where the old one was.
 *
 * Writing in place is safe because owning a language place proves private ownership of its JS object:
 * the backend never puts one object in two owned places (shared values are immutable, `dup` copies,
 * and a shared value a host sees is frozen in debug builds). A host may lend only what it owns.
 */
export function focusBacking(fact: FocusFact | undefined): 'pointer' | 'rebuilt' {
    return fact?.identityShaped ? 'pointer' : 'rebuilt';
}

/** Where one name of a pattern is: a slot of an object, or all that a lens is of. */
export type FocusField = {
    /** The path of the field in the arm's view, which the typed IR uses. */
    readonly view: readonly number[];
} & (
    | {
          /** The text of the object, which stays the same one while the arm runs. */
          readonly object: string;
          readonly key: string | number;
      }
    | {
          /** The lens, which the arm's end finishes if anything has to. */
          readonly lens: string;
      }
);

/** What lowering knows about a lens or a place. It never outlives the function that it is in. */
export type SymbolicView =
    /** A lens on `path` of the place `root`. The path is a physical one, after semantic mapping. */
    | {
          readonly kind: 'root';
          readonly root: string;
          readonly path: readonly (string | number)[];
          readonly read: SemanticType;
      }
    /** The view of an arm that points into what it matched. */
    | {
          readonly kind: 'focus';
          readonly type: SemanticType;
          readonly fields: readonly FocusField[];
      }
    /** A tuple of lenses, or a constructor of them. */
    | { readonly kind: 'aggregate'; readonly items: readonly string[]; readonly tag?: string };
