# Checked runtime errors: session handoff

Written 2026-11-30. The user requested this handoff to continue in another session.
Updated after the phase 7 checkpoint. Phase 7 is partially implemented (see the
log's "Phase 7" section); phase 8 has not started. Do not report the whole migration
as finished.

## Objective and authorization

Convert all current language runtime traps to the existing checked exceptions, or
prevent their source paths statically, with the eventual removal of traps as a
language behavior. The user approved implementing the plan and specifically asked
for **a commit after each phase**. Phases 1–6 are implemented; the phase 6 commit
includes this updated handoff.

Repository: `/Users/jared/clone/exploration/laminar/ts` (the parent `laminar`
directory is not a Git repository). Current branch: `ts-backend-plan`.

Read these first:

- [Implementation plan](../plans/checked-runtime-errors-plan.md)
- [Implementation log](../plans/checked-runtime-errors-log.md)
- [Failure ledger](../plans/checked-runtime-errors-ledger.md)
- [Pattern exhaustiveness proposal](pattern-matching-exhaustiveness.md)

The supplied AGENTS instructions require Semble for implementation discovery:
`mcp__semble__search` with this repository path, then read the returned location.
Use literal `rg` only when auditing all occurrences. Do not spawn agents unless
new user/repository/skill instructions explicitly authorize delegation.

## Committed phases

| Phase | Commit | Result |
| --- | --- | --- |
| 1 | `88cd511` | Public structural payload registry, failure ledger, plan, contract tests |
| 2 | `4810dec` | Native error ABIs, checked test boundaries, signature recovery without panic, suspended host failures, Zig plain-data error support |
| 3 | `894d61e` | Checked scalar domain errors, panic/assertions, required native-error verification |
| 4 | `84f594a` | Checked vector failures, fixed slice capabilities and their preservation through calls/specialization |
| 5 | `9ab2f48` | Checked host errors, handle validation, synchronous Node output, caught errors inside cleanup |
| 6 | `6fb8406` | Whole-pattern coverage, catch residuals, independent IR branch facts and restoration validation |
| 7 (partial) | Commit after this update | Array ResourceLimit, checked-entry boundary, compiled runner without reference replay, Go size-local pruning, migrated Go/C/owned-lens tests and one flow fixture |

The log has detailed validation for each. Highlights:

- Phase 3: 82 scalar C/Go execution checks passed (sanitized and optimized C),
  plus 8 Zig checked-error execution tests.
- Phase 4: 25 vector checks/executions passed; 120 typed-IR/scalar/contract/native
  regressions passed, 4 execution-gated skips.
- Phase 5: 43 host checks/executions passed across reference/C/Go; 9 native-error
  execution tests passed, including lens cleanup.
- TypeScript checking passed at the committed phase 5 checkpoint.

**The overall suite is not green.** Migrating existing callers and tests is still
required. The initial baseline, before behavior changes, was 4731 passed, 552
skipped, 48 failed (including old missing runtime-import probes, a debug snapshot,
list code-size expectation, and Zig cache permission failures). A phase 3 full run
was 4703 passed, 556 skipped, 131 failed. Do not label all current failures as
pre-existing or automatically update expectations without examining them.

## Completed phase 6

Whole-pattern coverage is implemented in `src/pattern-coverage.ts`, with independent
source and typed-IR adapters. It checks ordinary cases/focuses, bindings,
parameters, and cleanup patterns, preserving product correlations and bounded
recursive analysis. Source wrapper patterns use their backing shape, including
implicit wrapper-record patterns and unconstrained empty record patterns.

Catch residuals and `...rest` use collective payload coverage. Generated remainder
conversions now verify after erasure: constructor exclusions are independently
derived from earlier arms, retained only through owned whole-value bindings/moves,
invalidated by writes, and conservatively forgotten at joins. No trusted exhaustive
flag or unchecked fallback was introduced. Forged IR regressions cover missing
arms, refutable bindings/parameters/focuses, mutable invalidation, serialized erased
rest conversions, and falsely replaceable multi-constructor lenses.

The formerly failing nested-rest and checked-vector slice-unwind cases now pass.
Reference/C/Go checked-runtime execution: 233 passed. Dedicated C/Go pattern
execution: 59 passed. Focused pattern/restoration suites: 256 passed. Zig checked
errors: 8 passed. TypeScript checking passes. See the implementation log for the
final full-suite comparison against a fresh phase-5 checkout.

Pattern-specific legacy tests and fixtures now require source rejection of partial
patterns, or use irrefutable cleanup bindings. Runtime guards remain defensive
invariants, with the audit recorded in the ledger. No phase 7 allocation/budget
contract has been implemented in this continuation.

## Important implementation decisions already made

- Errors are structural unions in the ordinary throws row. No second trap effect.
- `/` and `%` conservatively declare DivisionByZero for Float too; actual Float
  execution retains IEEE behavior. Do not erase a source obligation only after
  specialization.
- `runtime-errors.ts` defines 15 public payload shapes. Registry signatures in
  `runtime-imports.ts` derive their rows from the import error contracts. Typed-IR
  verification rejects native signatures missing required labels/payloads.
- Slice uses fixed lens permissions instead of a new public View data type.
  Quantified permissions are carried by `SemanticFlow.replaceability`, normalized
  to `replaceable: false` or ordinary storage during instantiation/specialization.
  Inferred lens parameters start with an unknown permission; whole-value
  operations constrain it to replaceable. Keep these permissions through every
  transformation.
- C/Go native wrappers return through existing error ABIs. Old direct intrinsic
  fast paths are disabled where they would bypass errors. Native slice wrappers
  manage returned header lifetime; borrowed-parent completion remains caller-owned.
- Tests return typed TestPassed/TestFailed(error) results; both runners consume
  that protocol. Ordinary top-level expressions still cannot throw.
- Signature recovery validates the contract directly; it no longer fabricates a
  panic body or exposes a nonthrowing bottom primitive.
- Cleanups still cannot let errors escape. `insertUnwind` now separately walks
  `aslens.cleanup`, so internally caught errors get correct unwind paths.
- Missing capabilities/host implementations, invalid IR, budgets/timeouts,
  scheduler deadlock, and process-wide host exhaustion remain distinct tool/run
  outcomes as specified by the plan.
- Go network handles and channels share a host table. Wrong-kind network close
  must reject without deleting a channel. Regression coverage was added.

## Remaining phases 7 and 8

Phase 7 checkpoint: targeted suites pass (see the log). The list below is what is
still open.

Still open (not implemented):

- Checked capacity/byte-count overflow and ResourceLimit contracts, including
  backend representation limits. Managed allocation budgets/emergency error
  capacity are still a design/implementation requirement, not an existing
  guarantee. Account for implicit allocation in strings, copies, lists, boxes,
  vectors and closures. Go/JS host-wide OOM is not generally recoverable.
- Migrate examples, benchmarks, corpus, tests, tasks, cleanups, callbacks and
  exports to explicit handling or propagation. Do not blanket-catch failures as
  success or weaken linear/empty-lens rules. Cleanup logging/close policies need
  explicit nonthrowing handling.
- Rich uniform assertion diagnostics: reference AssertionFailed messages retain
  compared values; compiled C/Go messages currently only say `assertEqual failed`.
  Compiled checked failures also need useful source metadata. This is explicitly
  incomplete. Do not delete useful reference diagnostics merely to make tests
  agree.
- Remove obsolete trap stderr parsing/reference rerun behavior and dead raw host
  helper paths; update backend/language docs and related future backend plans.
  Some old C/Go numeric/host helper guards remain behind checked wrappers and
  must be audited/classified, not silently counted as converted.
- Reconcile every ledger entry, verify the final corpus and target coverage, and
  make the final no-language-traps claim only with evidence. Zig checked errors
  currently support its existing capture-free plain-data subset; unsupported
  lenses, captures and heap payloads still fail explicitly at compile time.

## Commands and logs

From the `ts` repository root:

```sh
bunx --no-install tsc --noEmit
bun test test/pattern-coverage.test.ts
LAMINAR_BACKENDS=reference,native,go bun test test/checked-scalars.test.ts
LAMINAR_BACKENDS=reference,native,go bun test test/checked-vectors.test.ts
LAMINAR_BACKENDS=reference,native,go bun test test/checked-host.test.ts
LAMINAR_EXEC=1 bun test test/native-errors.test.ts
ZIG_GLOBAL_CACHE_DIR=/tmp/laminar-zig-global ZIG_LOCAL_CACHE_DIR=/tmp/laminar-zig-local bun test test/zig/checked-errors.test.ts
```

Clang, Go, Zig and Emscripten are installed. Use temporary Zig caches to avoid
sandbox failures in the user's cache directory. Run the final full suite with
those cache variables, and report unavailable or failed checks honestly.

Useful current-session logs (temporary, may not survive another machine/session):
`/tmp/laminar-traps-baseline.log`, `/tmp/laminar-phase3-full.log`,
`/tmp/laminar-checked-host-exec.log`, `/tmp/laminar-host-cleanup-exec.log`,
`/tmp/laminar-pattern-coverage.log`, `/tmp/laminar-coverage-regressions.log`.

## Unrelated workspace edits — preserve

The following files appeared/changed concurrently and were not authored as part
of this migration. Do not stage, revert, or overwrite them:

- `Dev Log.md`
- `docs/nominal-types-and-type-modules.md`
- `docs/plans/mergesort-lowering-plan.md`
- `docs/plans/mutual-recursion-plan.md`
- `docs/plans/value-passing-backend-plan.md`

Use explicit paths when committing. The phase 6 commit includes this handoff and
only migration-owned changes; the unrelated files above remain uncommitted.
