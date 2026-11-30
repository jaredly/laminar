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

## Remaining work

Phases 3–8 remain: native/boundary exception plumbing (including Zig), scalar
and explicit failures, vectors/total cleanup, host errors, exhaustive patterns,
resource accounting/user migration, and legacy trap removal. Do not interpret
phase 1's tests as evidence that current native traps are catchable.
