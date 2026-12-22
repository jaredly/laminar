Cache computed constant values across compilations, so hot reload doesn't re-evaluate them.

Follow-up to [computed constants](computed-consts.md). Our compile caches cover checking, lowering,
optimizing and emitting, but not constant evaluation: `finalizeConstants` (`src/finalize-constants.ts`)
runs every initializer again on every compile. The unit cache only records which values each rewritten
unit was made from, so that later phases don't go stale.

Goal: recompiling after an edit evaluates only the constants whose result could have changed.

- `evaluateConstants` already takes `known` values and skips evaluating them (test programs use this).
  What's missing is keeping values between compilations.
- Keep values in the compile session (`UnitIRCache`), keyed by everything that can change them: the
  constant's unit, every function and constant it can reach transitively, the types used to encode the
  result, the integer settings and the evaluation budgets. The per-unit content keys are a starting
  point. A unit with no content key makes the constant uncacheable.
- Reuse is sound because evaluation has no effects, host access, clock or randomness. Don't cache
  failures.
- Check that the reachability walk catches every way the typed IR can refer to another definition.
  A missed edge means a stale value.
- The web playground already compiles through a session. CLI `run --hot-reload` / `--repl` appears to
  create none (`sessionOf` is only used for the other commands in `cli/laminar.ts`), so it needs one.
  Confirm this first.
- A reloaded program may still rebuild a cached value in its new image. That is fine: it must not
  rerun the initializer.
- In memory is enough for this task. Persisting values to disk, so separate CLI commands reuse them,
  is a possible follow-up.

Tests: an unrelated edit evaluates nothing; editing a transitive helper or an imported constant
re-evaluates only the affected constants; a warm hot reload session sees the new values.

[Implementation plan](../plans/cache-computed-consts.md)
