# Checked runtime errors: implementation log

## Phase 1 — contracts and audit

- Added the public structural payload registry and row builder in
  `src/runtime-errors.ts` (15 labels, no second effect mechanism).
- Added the explicit/implicit failure ledger, including 148 initial explicit
  diagnostic/check sites and the 115-file lower-bound migration surface.
- Verified every proposed payload through checking, reference catch execution,
  union erasure, and C/Go emission: `bun test test/runtime-errors.test.ts`,
  15 passed, 45 assertions.
- Initial full `bun test` baseline: 4731 passed, 552 skipped, 48 failed, one
  snapshot failure. Existing failures include missing probes for newer runtime
  imports, a debug printer snapshot, a generated-list size expectation, and Zig
  cache permission failures. Baseline log: `/tmp/laminar-traps-baseline.log`.
  Later Zig runs will use a writable temporary cache.
- All toolchains are present. No runtime behavior has changed in this phase.

## Phase 2 — exception plumbing and boundaries

- Replaced signature recovery's synthetic panic body with direct validation and
  publication of the declared contract. No executable recovery primitive exists.
- Tests now have a typed TestPassed/TestFailed(error) boundary. Both runners can
  report a checked error and continue; arbitrary user errors remain structured
  values through compiled result printing.
- Immediate reference natives and suspended input requests can return checked
  failures. HostReply preserves string replies and adds an explicit error reply.
- C/Go native entries now honor their error ABIs on success and failure, including
  direct entry dispatch. A temporarily overridden panic signature proves native
  failure propagation before public signature migration.
- Zig supports checked errors for its capture-free plain-data subset: outcome
  ABIs, throw/try/case, partial catch propagation, and indirect calls. Its previous
  unsupported lenses, heap payloads, captures, and scalar types remain explicit
  unsupported-zig diagnostics; they cannot fall back to unchecked emission.
- Verification: 379 focused tests passed (4 execution-gated skips); 28 execution
  tests passed across native-error, compiled-test-runner, and Zig suites. C native
  fixtures ran with sanitizers. TypeScript checking and diff whitespace checks pass.
  Zig tests used temporary caches to avoid the baseline permission failure.
- Detailed compiled source metadata and assertion rendering are still tracked for
  the assertion/runner migration; legacy fatal failures keep their old diagnostics
  until their signatures change.

## Phase 3 — scalar and explicit checked failures

- Native signatures now declare DivisionByZero (conservatively at Float too),
  NegativeShift, IntConversion, InvalidCharCode, InvalidRandomBound, Panic, and
  AssertionFailed. All use the existing inferred error row and cleanup rules.
- Reference/C/Go adapters preflight scalar failures and return typed error values.
  Assertion failures dispose comparison operands; panic transfers its string.
  Removed the fatal assertion/panic helpers and TrapCode/trapLine exports.
- Typed-IR verification independently rejects imports that omit a native's required
  errors or alter a payload, including checking labels after union erasure.
- Added 30 focused scalar regressions covering all word widths, discarded results,
  payloads, NaN/infinity behavior, integer wrapping, and forged native signatures.
  Native/Go execution: 82 passed, including sanitized and optimized native builds.
  Zig: 8 checked-scalar/error execution tests passed. Focused contracts/native/
  scalar suite: 50 passed, 4 execution-gated skips. TypeScript checking passes.
- The full migration scan currently has 4703 passing, 556 skipped, 131 failing
  tests (log `/tmp/laminar-phase3-full.log`). Legacy callers/tests that assumed
  nonthrowing primitives must be migrated in phase 7, including examples,
  numeric fixtures, assertion diagnostics, and old runtime-import probes. This
  is not a green full-suite checkpoint and no final completion is claimed.
- Compiled assertion payloads are currently generic messages; reference payloads
  retain compared values. Uniform rich rendering and source metadata remain an
  explicit diagnostic completion item before phase 8 finishes.

## Phase 4 — vectors and total view cleanup

- Added checked negative array length, index, swap, and slice bounds failures.
  Bounds are validated before mutation; consumed array initializers are disposed
  on failure and borrowed parents are restored before caller unwinding.
- Slice returns a fixed lens. Indexing, size, duplication, swaps, nested slices,
  and byte writing accept quantified lens permissions. Whole-view assignment,
  move-out, and passing a view to a replacing function are rejected.
- Fixed permissions were previously dropped by import lowering, and inferred
  lens parameters always demanded replaceability. Preserved quantified permissions
  through elaboration, imports, instantiation, and specialization; operations that
  need whole storage constrain those parameters to replaceable.
- Native lens entry wrappers now support checked focus acquisition and slice
  header lifetime. C frees a returned slice header in a total restoration callback;
  Go's escaped header is managed by GC. Parent completion still belongs to caller.
- Verification: 25 vector checks/executions passed, including native sanitizers and
  optimized builds, swaps that fail without mutation, nested views, and unwinding.
  120 typed-IR/scalar/contract/native regressions passed (4 gated skips).
  TypeScript checking passes. Rich assertion diagnostics and legacy corpus
  migration remain tracked; no green full-suite claim is made yet.
- Implementation decision: reused fixed lens capabilities instead of introducing
  a new public view data type. This preserves Vector element APIs while enforcing
  the required identity/extent restriction through calls.

## Phase 5 — host failures and handle validation

- Filesystem, stdout/stdin/key input, and Go networking now declare IoError.
  Invalid bytes, ports, and live wrong-kind/stale handles use their typed errors.
  Byte validation precedes opening/truncating files; borrowed byte vectors remain
  available after failed writes. EOF, key timeout, and repeated close stay normal.
- C checks short I/O, flush and close failures, path representation limits, and
  terminal setup/restoration. Go checks writes/reads and propagates terminal errors;
  send completes all bytes or reports failure with partial writes left visible.
  recv returns available bytes first and reports errors when a read produces none.
- Reference adapters translate only host callback failures, preserving missing
  service and implementation diagnostics. Node stdout now writes synchronously
  and handles short writes; key input no longer hides host errors.
- Fixed a source-reachable table bug: a forged network close could remove a typed
  channel handle. Wrong-kind close now rejects without removing that channel.
- Fixed unwind insertion for locally handled errors inside lens cleanup. Cleanups
  remain nonthrowing at their outer boundary; their internal tries get independent
  unwind paths rather than inheriting the producer's live stack.
- Verification: host tests cover missing/unwritable files, byte validation without
  truncation, borrowed restoration, stdout, EOF/key input, errors caught during
  cleanup, invalid Go handles/ports, and channel preservation. Reference/C/Go
  execution and native sanitizer/optimized checks pass. Native cleanup fixtures:
  9 execution tests passed. TypeScript checking and whitespace checks pass.
- Legacy corpus cleanups must now handle logging/close errors explicitly (phase 7).
  This phase does not weaken throw-in-cleanup or hide I/O failures globally.

## Phase 6 — whole-pattern coverage and restoration invariants

- Added a bounded, memoized whole-pattern matrix engine with independent source
  and typed-IR adapters. Matches, plain/lens bindings and parameters, and temporary
  cleanup patterns must cover their input type. Product correlations, Bool,
  recursive nominal families, wrapper records, and unconstrained record rows are
  handled without scalar singleton inference.
- Catch residual rows and `...rest` exclusions now use collective payload
  coverage. Partial payload handlers retain their constructor in the throws row.
- Fixed erased remainder conversions by deriving constructor exclusions from
  verified preceding arms. Facts follow only owned whole-value bindings/moves;
  writes invalidate them and joins conservatively forget them. Clone/serialization
  requires no trusted exhaustive annotation and there is no unchecked fallback.
- Independently reject forged replaceability on nominal multi-constructor lenses.
  Audited constructor/scattered tag and pattern-shape guards against fixed lens
  permissions, same-shape focus restoration, constructor signatures/arity, and
  coverage. Retained defensive diagnostics for invalid IR/compiler bugs.
- Migrated pattern-specific tests from runtime trap expectations to static
  rejection. Positive cleanup fixtures bind irrefutable values and inspect them
  explicitly; borrowed type-changing fixtures cover their whole input.
- Verification: 256 focused pattern/restoration tests passed; the final additional
  pure/dual mode test passed (36 tests in its file). Reference/C/Go checked-runtime
  execution: 233 passed; final C/Go pattern execution: 59 passed. Zig checked-error
  execution: 8 passed. TypeScript checking and whitespace checks pass.
- Reproduced the full phase-5 checkpoint from a clean `git archive HEAD` in a
  temporary directory: 4307 passed, 556 skipped, 548 failed, 6 failed snapshots.
  Final phase-6 full run: 4341 passed, 555 skipped, 548 failed, the same 6 failed
  snapshots. The sets of failing test names are identical. Logs:
  `/tmp/laminar-phase5-checkpoint.log` and
  `/tmp/laminar-phase6-verified-full.log`. The final additive mode regression was
  run separately after full-suite discovery. This is not a green repository.
- Updated language docs, pattern proposal, ledger, and handoff. Resource budgets,
  broad legacy caller migration, rich compiled diagnostics, and trap-runner
  cleanup remain unimplemented phase 7–8 work.

## Remaining work

Phases 7–8 remain: checked capacity and managed allocation accounting, migration
of callers/tests/examples/cleanups, uniform rich assertion/source diagnostics,
legacy trap-contract removal, and final ledger/corpus reconciliation. The overall
no-language-traps migration is incomplete.
