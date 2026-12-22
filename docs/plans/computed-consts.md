# Compile-time computed constants

Task: [computed constants](../tasks/computed-consts.md). Status: proposed.

## Design decisions

- `const name = expression` works at file scope and in `impl` blocks; the grammar already accepts an expression. Keep value annotations, qualification, forward references, and the distinction between a constant and a place.
- Evaluate every constant in the linked program once per compilation, even if unused. Use the reference evaluator before optimization or target selection can affect evaluation. Never execute top-level expression cells, tests, or application entry points during this pass.
- An initializer may call pure functions and mutate local scratch storage. It must have no effects or unsupplied dependencies, even when the application has a platform. In strict checking (`check`, `--type-errors strict`, and API defaults), reject calls whose checked throw row is not provably empty, even inside a local `catch`; reject escaping explicit throws too. A helper whose public contract is non-throwing may handle its own exceptions. In deferred mode, checked exceptions follow normal `try` semantics, but one escaping an initializer aborts compilation.
- Store immutable, typed data rather than evaluator objects or runtime thunks. Preserve fresh owned reads in dual mode: mutating a vector obtained from a constant cannot affect another read. Support existing literal shapes and representation-independent polymorphic data such as `[]`; diagnose results that need runtime type evidence or contain closures, lenses, linear values, or host resources. General constant folding and compact static aggregate storage are follow-ups.

## Phase 1 — Check initializer expressions (complex)

- In `src/frontend/impls.ts`, drop the const-only `notLiteral` gate, not `nonLiteral` itself: nominal field defaults still use it. Preserve scope resolution, constant-place diagnostics, `impl` handling, and import/export identities. Keep the direct-reference `recursive-constant` check; the evaluator will catch re-entrant reads through helpers that the frontend graph cannot see.
- Keep the synthetic function internally for initializer inference and existing group scheduling. In `src/frontend/infer.ts` and `src/frontend/infer/effects.ts`, check settled, instantiated call contracts, including operators and higher-order calls. Extend `effect-in-constant` to reject unresolved effect rows; require an empty outer needs row. Pass strict/defer from `CheckOptions`, not from language mode, and key checked caches on that policy. Effect violations must not become recoverable runtime thunks under deferral.
- Add frontend coverage in `test/impl.test.ts`: replace literal-only negatives with successful pure computations or the relevant type errors. Keep annotation, ownership, scope, and direct-cycle tests. Cover effectful and potentially throwing calls in both strict and defer modes, including caught calls, concrete pure callback instantiations, and open rows.

## Phase 2 — Evaluate and encode constants (complex)

- Mark constant definitions and emit explicit constant reads keyed by canonical definition ID and instantiated value type in `src/typed-ir/lower-typed.ts`. Keep the initializer bodies private to the evaluation input. Reuse the evaluator's normal call, cleanup, and throw logic in `src/eval-typed.ts`; return raw typed values before reporting conversions.
- Register ordinary function definitions, then force constants in a stable order. Memoize by definition ID with an evaluating/done state and report the read chain on re-entry. Budget evaluation steps and result materialization; fail at the initializer on budget exhaustion, an uncaught throw, or a reached deferred type trap. Keep the underlying source location as a related span when available.
- Run in a hostless evaluator mode: retain only the checked identities needed to resolve pure primitives, never grant host callbacks or foreign operations, and explicitly reject effectful or nondeterministic primitives, scheduler operations, and host requests. Missing callbacks alone are insufficient: `random` currently falls back to the clock.
- Encode raw values using their semantic types and existing scalar encodings. Preserve exact scalar bits, record labels, nominal constructor identity, structural tags, and list/vector distinctions recursively. Verify that polymorphic payloads can be instantiated without evaluating again; reject unsupported payloads with a const diagnostic rather than serializing evaluator internals.

## Phase 3 — Feed all compiler paths the same values (complex)

- Finalize constants at the shared checked-to-typed boundary around `lowerCheckedProgram` in `src/module-check.ts`. Route `checkProgramTests` through the same finalizer and reuse production values across test roots. Cover the direct `checkTypedFile` path and platform/browser and hot/cell entry points; keep `analyzeProgram` available for editor/provenance inspection that does not need executable IR.
- Replace constant reads with typed literal/construction IR before `prepareProgram` and drop initializer-only units. This lets the optimizer see scalar literals and makes aggregate reads rebuild independent storage with existing constructors. Verify that no pending reads or initializer definitions reach reference execution or the TS, linear/JS, C, Go, or Wasm lanes. Do not implement an evaluator per target.
- Memoize evaluated payloads only within the linked compilation initially. Make sure materialized IR and its fingerprints cannot stay stale when a transitive helper or imported constant changes without changing its type. Reuse the same payload across cells and target emission; test edits in a warm session.

## Phase 4 — Verify and document (simple)

- Add `test/computed-consts.test.ts` with shared target cases for scalar folding visibility, nested aggregate fidelity, and fresh mutable reads. Also cover forward and imported references, helper-mediated cycles, a nonterminating initializer, unreferenced failures, strict/defer behavior, and compile-time isolation from startup code and host services. Exercise a constants-only file in `laminar check` and make sure CLI `run`/`test` report failures before running program code.
- Run the focused const and `impl` regressions, `bun run typecheck`, and the matching TS, direct Wasm, linear/JS, native C, and Go slices. Preview `bun run test:changed --dry-run`; do not run the full suite. Update the “Constants and tests” section of `docs/language-guide.md` with a computed example and the evaluation, ownership, and error rules.
