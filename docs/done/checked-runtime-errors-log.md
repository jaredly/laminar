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

## Phase 7 — resource limits and caller migration (partial checkpoint)

- Added `src/resource-limits.ts` (supported collection length and per-allocation
  byte limits) and `src/entry-boundary.ts`. The boundary wraps a corpus entry so
  its checked failure is reported as data (`CorpusFailed`) distinct from every
  successful result (`CorpusReturned`). Tests use it through
  `test/backend/checked-entry.ts`; production entry points are unchanged.
- `Vector.array(n, x)` now raises `ResourceLimit` before allocating when the length or
  byte count is beyond the supported limit, in the reference evaluator and in the
  C and Go native wrappers. `InvalidArrayLength` still covers negative lengths.
  Covered by `test/checked-resources.test.ts` (reference, native, Go, and Go and
  wasm compilation).
- The compiled test runner no longer replays a failed test on the reference
  evaluator to recover its message. Process failures are reported as
  `execution-failure` with the program's own stderr (`test/compiled-failure-outcomes.test.ts`).
  Assertion results of the test protocol now map to `panic`, `assert`, and
  `assert-equal` codes without a stderr parser.
- Go lowering: a discarded vector `size` no longer leaves an unused local. Its
  length is declared lazily; raised copies are marked pure so unused copies are
  pruned, which keeps the demand-driven output tests passing.
- Migrated callers and tests to explicit handling or checked entries:
  `test/go/{dead-values,demand,control-flow,simplify,direct-calls,lens-staging,
  redundant-writes,writeback}.test.ts`, `test/c/{print,branch-print,output-shape,
  lens-staging}.test.ts`, `test/owned-lenses.test.ts`. Lens cleanups that print now
  catch `IoError` inside the cleanup, as the cleanup rule requires. Partial matches
  in fixtures are asserted as static rejections, not runtime traps.
  `test/flow.test.lm` now has an explicit `_ -> 0` arm for the string match, which
  the new coverage correctly rejected; the corpus snapshot is updated for its line shift.
  Stale C expectations gained the `#include <errno.h>` emitted by the committed
  host phase.
- Verification (targeted only; the full suite was not run):
  `bunx --no-install tsc --noEmit` passes. With `LAMINAR_BACKENDS=reference,native,go
  LAMINAR_EXEC=1`, `test/go/`, `test/c/`, `test/owned-lenses.test.ts`,
  `test/ownership.test.ts`, `test/tail-calls.test.ts`, `test/throws-random.test.ts`,
  `test/byte-buffers.test.ts`, `test/channels.test.ts`, `test/examples.test.ts`,
  `test/corpus.test.ts`, `test/numeric-execution.test.ts`: 3871 passed, 0 failed.
  The earlier targeted set (checked scalars/vectors/host/native errors, runtime
  errors, pattern coverage, container operations, pointers, checked resources
  and entries): 4003 passed, 0 failed.

Not done in this checkpoint:

- Managed allocation budgets, emergency error capacity, and implicit allocation
  accounting (strings, copies, lists, boxes, closures). C capacity/allocation sites
  still `abort()`: `src/backends/c/strings.ts` (string growth), the allocation guards
  in `src/backends/c/lower.ts`, and their ledger rows marked phase 7.
- ResourceLimit for other backends' representation limits (Zig, TypeScript/Wasm).
- Migration of the remaining examples, benchmarks, corpus files, and host exports
  beyond those the targeted suites exercise. A whole-suite comparison is still required.
- Rich assertion diagnostics: compiled assertions still lack compared values and source metadata.
- Phase 8 cleanup: the trap contract helpers are gone from `src`, but the C numeric
  guards (`src/backends/c/numbers.ts`) and many C/Go invariant `abort()`/`panic`
  sites still need classification in the ledger. Language, backend, and dependent-type
  docs still describe the old trap contract.

## Phase 7 — out-of-memory reporting and migration follow-ups (partial)

- C implicit allocation failures go through `laminar_out_of_memory`: message on
  stderr, stdout flushed, exit status 71. Covers the allocator, string builder
  growth and the `charList` scratch buffer, and guards size arithmetic that could
  wrap. `test/c/out-of-memory.test.ts` forces both paths by compiling the output
  against an allocator that refuses large requests (needs `LAMINAR_EXEC=1`).
- Deleted raw C helpers that ran only for a native without an error ABI, which
  the registry's throws rows rule out: print, write, getInput, waitKey,
  readBytes, writeFile, writeBytes, and the direct `[]`, `swapElements` and
  `slice` focus paths with `vectorUnsliced`.
- The reference reports an allocation `RangeError` as `out-of-memory`. Only the
  classifier is tested; no test drives a real exhaustion through the evaluator.
- Capacity audit: no new `ResourceLimit` site (see the ledger's implicit paths).
- Migrated `examples/guess-my-number.lm`, which phase 7 had missed, and the
  partial match in `test/testing-execution.test.ts`. All 14 examples check; the
  eight non-interactive-or-scripted ones run on native and Go; the four servers
  and two games build for Go but were not run there. Benchmark sources check as
  `build.ts` assembles them.

Still failing: the two `laminar test: <backend> > reports what the reference
evaluator does` cases in `test/testing-execution.test.ts`. With the fixture
migrated, they now fail only on compiled assertion diagnostics (below).

Assertion diagnostics, investigated but not implemented:

- Location: the reference reports the origin passed to `onRaise`. Compiled
  programs need only record that origin ID (set at a `throw`, cleared by a
  failing native and then set by its invoke); the runner already holds the typed
  program and can map it with `backendError`.
- Values: record erasure turns records into tuples, so concrete layouts have no
  field names. Matching the reference's rendering needs a display shape carried
  from before erasure through specialization, erasure, concrete lowering and the
  verifiers. This is an IR contract change that needs a design decision.

Not checked: test files outside the targeted lists have not been run since the
signature change. A per-file sweep was blocked by the session's permission mode.

## Remaining work

Phase 7: finish checking the corpus, and compiled assertion diagnostics. Phase 8:
classify the remaining C/Go invariant guards, update the remaining trap wording
in the language, dependent-type and backend plan docs, and reconcile the ledger.
The overall no-language-traps migration is incomplete.

## Phase A — compiled assertion values

- `src/display-shape.ts` derives a display shape from each specialized `assertEqual` instance's
  operand type and pairs it with the layout (`displayPlan`). C, Go and direct Wasm generate
  render helpers from that plan. The shape is part of a native member's identity, so natives that
  differ only in it are not merged, and the IR verifiers check it against the operand layouts.
- The pinned compiled differences and the compiled expectation in the module fixtures are gone.
  Runtime vectors cover records, recursive and nominal types, lists, words, escapes, opaque
  markers, generic helpers and the native as a value.
- The generic TS target now writes lists as `[a, b]` and keeps the point of Floats in nominal
  payloads. Inside a generic function it still cannot; see the plan. `js`/`linear` and Lean do
  not implement `assertEqual`.
- Seen and left alone: `test/module-backends.test.ts`, "native host consumes an imported generic
  nominal handle through root private exports", fails with and without this change. Wasm
  interpolation quotes strings inside tuples as JSON, not as source, and the platform loader
  writes non-finite and negative-zero Floats as JSON objects.

## Phase B — compiled error locations

- The compiled test runner builds with `recordRaises`. The C and Go programs then keep the origin
  of the error in flight in one global and print it on stderr after each test's result; the runner
  locates it as the reference does (`locateRaise`). Other builds emit what they did before.
- A `throw` and a failing native record after their unwind. An `invoke` also records before the
  call, since its callee may be a native; a callee that throws records over it. A failed `invoke`
  keeps the origin across its unwind, whose cleanups may raise and catch errors of their own.
- Test builds do not forward a caught error past the handler's `throw`, so that a rethrow records.
- Known limit: Go tasks run in parallel and share the global, so a task that raises while a
  failing test is unwinding can give the location. C has no tasks.
- `test/testing-execution.test.ts` now compares locations, excerpts and file names between the
  reference, native and Go, including across two modules.

## Phase C — guards and dead helpers

The ledger was rewritten by class of site, with no pending rows. No source program reached a C, Go,
reference or Wasm invariant guard. Attempts to replace a fixed slice view through larger lenses and
indirect calls are now regression tests in `test/checked-vectors.test.ts`.

Deleted: the Go raw host paths (sockets, files, `random`, `waitKey`, unchecked vector lens natives),
the C `random`, `waitKey` and file paths with their POSIX headers and reserved names, and the linear
JS `getInput` and `writeFile` natives. The dead reference, TypeScript and Wasm cases for the same
names remain. Wasm trap 1 now reports out of memory.

Open exceptions, recorded in the ledger: the default TypeScript profile's `int-range` trap (needs
an owner decision), no message for C stack exhaustion, direct Wasm console failures not raising
`IoError`, and boundary transfer limits.

## Console failures in direct Wasm, and C stack exhaustion

- The direct Wasm `write_string` import now takes a newline flag and returns zero or the host's
  failure message; `read_line` returns the line, or the message with the low bit set. The `run.ts`
  runner catches its host's exceptions there, and passes `BackendDiagnostic`s on. An end of input
  stays the empty line.
- Standalone C executables link `stack-guard.c`, a second translation unit, so its POSIX headers
  take no names from the program. It runs on an alternate stack, claims only a fault about the
  stack limit below `main`'s start, keeps a handler that is already there (sanitizers), prints
  `laminar: stack exhaustion: recursion is too deep` and exits 71. Libraries and hosted builds do
  not link it.
- Updated the direct Wasm golden hashes and cost baselines.

## Phase D — documentation

- The [language guide](../language-guide.md#runtime-failures) has one section stating the end claim:
  domain failures are checked errors with labels and payloads from `src/runtime-errors.ts`, and
  the exceptions match the ledger (host memory, stack exhaustion, default `ts` `Int` range, transfer
  limits). The cheatsheet, feature matrix and TypeScript backend doc link to it.
- Checked against the compiler: `Float` `/` and `%` declare `DivisionByZero` (the conservative
  typing from phase 3), and a `Float` division by zero still yields infinity. The guide says so.
  The default `ts` target stops with `LaminarTrap: Int exceeds the safe range; use exact integers`
  for an empty throws row, exit 70, while the reference target wraps.
- Reviewed and left unchanged: the `trap` IR notes in the optimized and linear IR docs, the Wasm
  backend doc (its traps are the fatal `trap` and the arena limit), the host-boundary and platform
  docs, the hot-reload note, and the dependent-types plan, which already has no trap effect.
- Not changed: `docs/done/` history. The phase D list names the backend contract, which lives there
  and was left as written. Its resource-limit section already states the memory-exhaustion decision.
- Not verified: the native-backend section of the platform guide, under tea-ui, says host stdout and
  read failures are fatal (exit 70) on every adapter. It describes that platform's adapters, so it
  was left as written. It should be checked against the platform's declared operations.

## Phase E — final verification

CI run `52512973914` ("Compiler backends") on `4dd7ec0` passed all 25 jobs. Test counts, summed over
shards from the job logs:

| Jobs | Pass | Skip | Fail |
| --- | --- | --- | --- |
| regression (5 shards) | 14101 | 1233 | 0 |
| execution, Go (6 shards) | 14053 | 699 | 0 |
| execution, native (6 shards) | 13921 | 724 | 0 |
| direct-wasm | 1412 | 0 | 0 |
| direct-wasm-browser | 25 | 0 | 0 |
| typescript (2 shards) | 722 | 0 | 0 |
| platform-extensibility (2 jobs) | 494 | 1 | 0 |
| playground-build | 3 | 0 | 0 |

The algorithms job reports 104 passed in its own format.

The default `ts` target's `Int` range is filed as a [task](../tasks/ts-int-range-trap.md). The other
exceptions in the [ledger](checked-runtime-errors-ledger.md) are host limits.
