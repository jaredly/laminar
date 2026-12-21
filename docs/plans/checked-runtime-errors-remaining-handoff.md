# Checked runtime errors: handoff for the remaining work

Written 2026-11-30. Supersedes the "Remaining phases 7 and 8" section of
[the earlier handoff](../done/checked-runtime-errors-handoff.md). Read the
[implementation plan](checked-runtime-errors-plan.md) and the
[implementation log](checked-runtime-errors-log.md) first.

## Status

**Update:** items 1 and 2 are done. Item 3 is partly done, item 4 is investigated
only, and items 5 and 6 are open apart from the failure wording in the backend
contract and the plan's phase 7 text. See the last phase 7 entry in the
[implementation log](checked-runtime-errors-log.md). The list below is as first
written.

- Phases 1–6 are committed. Phase 7 is partially committed in `97009f4`
  ("Check array resource limits and migrate callers (phase 7, partial)").
- Committed phase 7 work: `array` length/byte limits raise `ResourceLimit` before
  allocating (reference, C, Go); the checked-entry boundary
  (`src/entry-boundary.ts`, `test/backend/checked-entry.ts`); the compiled test
  runner no longer replays failures on the reference evaluator; Go lowering
  prunes unused raised copies and discarded vector sizes; Go, C, owned-lens, and
  one flow fixture migrated.
- Verified: `bunx --no-install tsc --noEmit` passes. Targeted suites with
  `LAMINAR_BACKENDS=reference,native,go LAMINAR_EXEC=1` pass (3871 and 4003
  tests in the two runs recorded in the log). **The full suite has not been run**
  and must not be claimed green.
- Working tree was clean after the commit.

## Decision: implicit allocation failure aborts with a message

The owner has accepted this decision, so it is no longer open:

- Implicit allocations (strings, string building, copies, lists, boxes, closure
  environments, vector growth, and runtime buffers) are **not** checked language
  errors and do not get a managed allocation budget or emergency error reserve.
- When the host runs out of memory during such an allocation, the program stops
  with a clear, specific message on stderr and a non-zero exit status. A bare
  `abort()` or a NULL dereference is not acceptable. The message should name the
  operation (for example `out of memory while growing a string`) and say that
  memory was exhausted.
- **Capacity limits stay checked.** A request the backend cannot represent
  (length, element count, or byte count beyond the supported limit, including
  overflowing `size_t` arithmetic) raises `ResourceLimit(String)` before any
  allocation. Only genuine host exhaustion aborts.
- Consequently the end claim for the migration is: no source-reachable *domain*
  or *representation* failure traps; host memory exhaustion is an external
  execution failure with a diagnostic message. Document that wording in the
  language/backend docs and in the plan's phase 7 and 8 text, which still ask for
  an allocation budget. This doc is the decision record; update the plan when
  you touch it.

Non-goals: Go and JS host-wide OOM are not recoverable through the language ABI;
do not try to make them so.

## Remaining work, in order

### 1. Out-of-memory reporting in compiled backends

Replace bare `abort()` and unchecked allocation results with one reporting path
per backend.

- **C.** Add a helper (for example `laminar_out_of_memory(const char *operation)`)
  that writes `laminar: out of memory during <operation>` to stderr, flushes
  stdout, and exits with a distinct non-zero status (choose one, document it).
  Route all sites through it:
  - `src/backends/c/lower.ts`: `allocate_context` callers (around lines 769, 804,
    883, 898, 1152, 1305, 1511, 1707, 1736, 1884, 2014), `malloc`/`realloc` at
    1140, 1287, 1332, and the `abort()` guards near 1141, 1272–1370, 2642,
    2895, 4526, 4546.
  - `src/backends/c/strings.ts:109` (string builder growth) and
    `src/backends/c/numbers.ts` (check callers first).
  - Add a test that forces the failure (for example via a size that passes the
    `ResourceLimit` check but exceeds available memory, or a test-only hook if one
    is added) and asserts the message and non-zero status. If no reliable trigger
    exists, test the helper directly in a C fixture under `test/c/`.
- **Go.** Go allocation failure is process-fatal and not recoverable; keep the
  runtime's behavior, but make sure the capacity checks come first (already done
  for arrays). Document this in the backend docs; no code change expected.
- **Reference (TS).** JS `RangeError` from allocation: wrap only the runtime
  entry so it reports the same message class ("out of memory during …") rather
  than a raw stack. Do not convert it into a language error.

Done when: no C output path calls `abort()` for allocation, and a deliberate
failure prints the agreed message.

### 2. Capacity checks for the remaining collection and size paths

The ledger rows marked "resource capacity/budget (phase 7)" are the list. Each
needs either a `ResourceLimit` check before allocation or a note that it is a
pure implementation guard.

- C byte-count arithmetic: `strings.ts` builder doubling (`capacity *= 2` can
  overflow `size_t`); `lower.ts` `capacity * sizeof` / `length * sizeof` products
  (around 769, 804, 898, 1140, 1305, 1332, 1736). Check `count * sizeof(T)` for
  overflow before multiplying, using the same limits as `src/resource-limits.ts`.
- Other lengths: string length and list/vector construction paths in
  `src/eval-typed.ts` and in both backends. Only add a check where a valid source
  program can reach a size the backend cannot represent. Prefer a shared helper
  over copies of the constant.
- Mirror the array check in any backend that gains a native `array` path.

Tests: `test/checked-resources.test.ts` already has the pattern (reference, native,
Go, and Go/wasm compilation). Extend it for each new `ResourceLimit` site, and
keep small-value behavior tested (`Vector.size(~v)` still returns 3 for `Vector.array(3, 7)`).

### 3. Migrate the rest of the corpus and callers

Still to do. Find them with `rg` for the affected imports and by running targeted
suites, not the full suite:

- Test files not yet run after the signature change. Start from the list of
  failing suites produced by:
  `LAMINAR_BACKENDS=reference,native,go LAMINAR_EXEC=1 bun test <file>`
  one directory at a time, and fix only the files that fail.
- Examples and benchmarks (`examples/*.lm`, `bench/`). Examples already gained
  checked entries; confirm each one still runs.
- Host exports and tasks: check `throw-in-task` and nonthrowing exports. Keep the
  rule: a task handles its own failures; an export uses an explicit adapter.

Rules for migration (from the plan, unchanged):
- Do not blanket-catch failures as success.
- Do not weaken linear or empty-lens rules.
- Cleanups that do I/O catch their own `IoError` inside the cleanup.
- Replace `x := f(x)` only with a safe borrowed read, compute, then replace.

### 4. Assertion diagnostics

- Reference `AssertionFailed` keeps compared values; compiled C/Go only say
  `assertEqual failed`. Add rendered actual/expected values to compiled messages,
  using the same display rules as the reference (`src/frontend/display.ts`).
- Compiled failures need source location metadata. Investigate how the reference
  attaches `origin`; compiled code needs an equivalent string table or a
  location argument. Keep the test output format unchanged for passing tests.
- Do not delete reference diagnostics to make tests agree.

### 5. Phase 8: remove the legacy trap contract

- Confirmed gone from `src`/`test`: `trapLine`, `TrapCode`, `runTrap`, and the
  `laminar trap [...]` stderr parser.
- Still to classify in the ledger (`docs/plans/checked-runtime-errors-ledger.md`):
  - C `abort()` in `src/backends/c/numbers.ts` (lines around 30, 67, 72, 134,
    160). These sit behind checked wrappers; confirm they are unreachable from
    checked source, then mark them as invariant guards.
  - C/Go invariant guards in `src/backends/c/lower.ts` and
    `src/backends/go/lower.ts` (`panic("unreachable")`, unmatched-case guards,
    tag-mismatch guards). Verify each is unreachable or record it.
  - Go `panic("not a channel handle")` at about lines 1121 and 1133: confirm that
    the forged-handle paths are checked.
- Delete dead raw host helper paths once their last caller is gone.
- Update the docs: the backend contract, the language docs (`docs/type-inference.md`
  errors section), and `dependent-types.md` (supersede the separate trap effect with
  checked errors and future proof-based elimination). Mark completed historical
  plans as history. Update the TS, Wasm, Zig, and thread plans where they mention
  traps.

### 6. Final reconciliation

- Walk the ledger; every row needs a disposition: checked, static prevention,
  invariant guard, or external execution failure (including OOM).
- Write the final "no language traps" statement in the plan and the docs, with the
  OOM exception from the decision above.
- Run targeted verification, then a full-suite run only when you choose to; record
  its exact pass/fail counts, and list any failures with their causes.

## Commands

From the `ts` repository root:

```sh
bunx --no-install tsc --noEmit
LAMINAR_BACKENDS=reference,native,go LAMINAR_EXEC=1 bun test test/checked-resources.test.ts test/checked-entry.test.ts test/compiled-failure-outcomes.test.ts
LAMINAR_BACKENDS=reference,native,go LAMINAR_EXEC=1 bun test test/go/ test/c/
ZIG_GLOBAL_CACHE_DIR=/tmp/laminar-zig-global ZIG_LOCAL_CACHE_DIR=/tmp/laminar-zig-local bun test test/zig/checked-errors.test.ts
```

Use targeted `bun test` runs. The repository's test guidance asks for targeted runs,
not the full suite. Run long suites in the background and read their output file.

Use temporary Zig cache directories as shown above to avoid permission failures in
the user's cache directory.

## Unrelated workspace state

Before committing, check `git status`. The earlier unrelated edits
(`Dev Log.md`, `docs/nominal-types-and-type-modules.md`, and the `borrowed-iterators`,
`mutual-recursion`, and `value-passing-backend` plans) are committed in `a2bd9bb`.
Stage with explicit paths. Some test files were observed changing on disk during
the phase 7 work, possibly from a formatter or another process. Re-read a file
before editing it, and check `git diff` before committing.
