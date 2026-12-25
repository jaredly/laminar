import type { SemanticType } from '@/src/frontend/elaborated.ts';
import type { FocusFact, ViewOwnership } from '@/src/optimized-ir/focus.ts';

/** Target storage choices are deliberately separate from semantic shape permission.
 * Public tuples and tagged payloads are readonly and can be shared by snapshots.
 * Owning a language place proves private ownership of its JS object: writes assign in place, so the
 * backend never puts one object in two owned places (shared values are immutable, `dup` copies, and a
 * shared value a host sees is frozen in debug builds). A host that lends what it keeps is the exception. */
export function focusBacking(fact: FocusFact | undefined, debug: boolean) {
    if (debug || !fact?.identityShaped) return 'runtime' as const;
    return 'functional' as const;
}

/** Lowering descriptors, never a new public lens ABI. Functional focuses keep a
 * lexical payload and an ordered reconstruction; runtime lenses own opaque host
 * replace/finish effects. Paths here are physical TS paths, after semantic mapping. */
export type SymbolicView =
    | {
          kind: 'root';
          root: string;
          path: readonly (string | number)[];
          read: SemanticType;
          ownership?: ViewOwnership;
      }
    | {
          kind: 'focus';
          place: string;
          read: SemanticType;
          write: SemanticType;
          ownership: ViewOwnership;
          close: string;
          adapter?: { name: string; source: string };
      }
    | {
          kind: 'aggregate';
          children: readonly SymbolicView[];
          items: readonly string[];
          tag?: string;
          borrowed?: boolean;
          ownership?: ViewOwnership;
      }
    | { kind: 'runtime'; value: string; ownership?: ViewOwnership };
