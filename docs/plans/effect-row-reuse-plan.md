# Share effect rows between a platform contract and its driver

Implements [Name and reuse effect rows across a platform contract and driver](../done/tasks/effect-row-reuse.md).

## Design decisions

- **Use named rows, not effect polymorphism.** A closed named row plus a named function signature is
  enough to state each go-chat row once: effects are named in one alias, the callback alias uses it,
  and the wrapper and contract refer to the same aliases. Closed rows keep the rule that every
  stored function type states its effects and that the contract proves every reported effect is
  declared. Open-row unification through callback parameters is left as a separate follow-up; this
  plan may only improve its mismatch diagnostic if a test exposes confusion.
- **Effect-set aliases resolve to canonical effect identities.** An alias body may list associated
  effects from several modules (`[Db.Access, Log.Write]`) and other effect-set aliases, including
  qualified ones (`Driver.SessionEffects`). Resolve each term to the declared effect's canonical
  identity, not its written text, so imports and short names cannot merge unrelated effects.
  Reject cycles, unknown effects and effects visible only through a private module. Existing
  `alias Output = [Stdout]`, associated aliases such as `!Db.AccessSet`, and `alias Error = [...]`
  error rows keep their meaning.
- **One signature alias for the whole callback and contract entry.** A type alias may name a
  function type whose effect suffix uses an effect-set alias. A `requires` entry may name a
  qualified exported alias from an exposed platform module, for example
  `session :: Driver.Session`. The contract elaborates that alias in the platform's exported scope,
  then compares the application's published value with the resulting closed scheme as it does
  today; no imports are added to the contract header.
- **No widening.** A wrapper's row must still cover every effect of the callback it invokes;
  naming a row is purely sharing the spelling, not deducing or hiding effects.

## Phase 1 — Effect-set aliases across modules (complex)

- Extend the grammar and checker so an effect-set alias body accepts qualified associated effect
  terms and references to other effect-set aliases, in `src/frontend/laminar.cst` and
  `src/frontend/infer/annotations.ts` (`namedEffects`/`effectSet`), regenerating the parser.
- Resolve aliases recursively to canonical effect identities through the module graph, with cycle
  detection; make alias names usable everywhere `!...` appears, including mixed
  `={needs, throws, !effects}>` rows, `where` requirements, type alias bodies and function type
  aliases. Include resolved identities in check caches and diagnostics.
- Tests covering multi-module associated effects, nested aliases, cycles, unknown or private
  effects, duplicate spellings, open rows and existing alias forms; keep unknown-effect,
  undeclared-effect and provenance diagnostics accurate.

## Phase 2 — Qualified signature aliases in contract requirements (simple)

- Allow a `requires` value entry's annotation to name a qualified exported type or function alias
  from an exposed platform module in `src/platform/contract.ts` and requirement elaboration
  (`src/platform/requirements.ts`), resolving it against the platform package's exported symbols.
- Report clear diagnostics for an unknown module, private or non-exported alias, alias that is not
  a function type, and contract mismatch; keep existing `requires` diagnostics and duplicate
  binding checks.
- Add platform contract tests: a requirement naming an alias with an effect-set row succeeds, a
  mismatched application still fails at its definition, and an unimported alias resolves without
  changing application scope.

## Phase 3 — Adopt in go-chat and document (simple)

- Rewrite `examples/platforms/go-chat/platform/Driver.lm` so `SetupEffects` and `SessionEffects`
  (or equivalent names) are declared once, `Setup`/`Session` callback aliases use them, and
  `start`/`connect` refer to the callback alias and the effect alias. Rewrite `platform.lm`'s
  `requires` entries to use `Driver.Setup` and `Driver.Session`.
- Confirm the setup and session rows each appear once across `platform.lm` and `Driver.lm`, that
  `laminar check --target go` passes, and that `bun test ./test/platforms/go-chat.test.ts` passes.
- Update the language guide and cheatsheet wording for named effect rows and contract aliases.

## Verification

Run `bun test ./test/effects.test.ts ./test/effect-provenance.test.ts ./test/effects-ir.test.ts`,
the platform contract tests, `bun run laminar check --target go` on go-chat, and the go-chat
integration test. Check that removing an effect from a wrapper still fails contract checking.
