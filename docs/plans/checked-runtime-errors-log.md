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

## Remaining work

Phases 2–8 remain: native/boundary exception plumbing (including Zig), scalar
and explicit failures, vectors/total cleanup, host errors, exhaustive patterns,
resource accounting/user migration, and legacy trap removal. Do not interpret
phase 1's tests as evidence that current native traps are catchable.
