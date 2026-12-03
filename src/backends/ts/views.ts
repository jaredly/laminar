import type { SemanticType } from '../../frontend/elaborated.ts';
import type { FocusFact, ViewOwnership } from '../../optimized-ir/focus.ts';

/** Target storage choices are deliberately separate from semantic shape permission.
 * Public tuples and tagged payloads are readonly and can be shared by snapshots.
 * Owning a language place does not prove private ownership of its JS object. */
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
