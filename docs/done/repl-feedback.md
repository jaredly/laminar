# REPL feedback fixes

## Remaining

Phases A to E and D2 to D4 are done. What D1 and D3 left undone:

- Compiled targets (`run`, `build`, `emit`, `test` on native, go, ts, wasm, js) and `laminar test`
  still fold the expressions into an implicit `main`. Lowering cells to an entry sequence needs a
  per-cell failure-isolation design and a way to show values without the reference evaluator.
- The TS hot engine has no cells, so a document with a value-typed or broken expression still
  fails there.
- Explicit-platform applications still use the implicit `main`.
- `implicit-main.ts` is not retired.
- Ledger deviation: document cells are not `ReplFragment` ledger entries; ownership is the
  session's cell list and the transcript `origin` (see D3).

Request: [`docs/tasks/repl-feedback.md`](../tasks/repl-feedback.md).

Five items from playing with the playground REPL. Three are contained fixes (A, B, E), one
is a bug that needs a reproduction before a fix (C), and one is a design change (D). Phases are
ordered so the small fixes land first; D is last because it changes what a "program" is.

## Findings so far

- The reload prompt is `ReloadPopover` in `web/ReplPanel.tsx:107`. `hot-full` renders
  "Restart and discard state?" and prints each disagreement as `name: old → new`. The
  disagreements come from `#disagreements` in `src/hot/session.ts:680` (and its twin in
  `src/hot/ts-session.ts:430`); types are rendered with `readableSignature`.
- Program status flows `HotStatus` (`src/hot/protocol.ts:36`) → `driverStatus` in
  `web/hot-driver.ts:114`. `idle` is the status after `document-complete`.
- `suspended` is shown as "Waiting for the platform" (`web/ReplPane.tsx:10`,
  `web/console-view.tsx:11`). `HotDriver.#suspend` sets `suspended` whenever the platform
  reducer's `terminal()` returns nothing for the request, and `#reply` sets `running`
  again right after the answer. A game that suspends on every frame therefore toggles
  `running` ↔ `suspended` many times a second.
- `laminarDefaultRun` comes from `src/default-platform.ts:194`, which wraps a no-platform
  file's `main` in a generated `DefaultDriver…run(main)` call. Item C's error names it.
- Main-less files get an implicit `main` from `src/implicit-main.ts`
  ([done plan](implicit-main.md)). Item D replaces that for the REPL.

## Phase A: skip the prompt when the program has finished (simple) (done)

If the program is `idle` (finished, nothing suspended), there is no state to discard, so a
`hot-full` swap should apply directly.

- Find where the driver turns a `hot-full` check into a proposal (`web/hot-driver.ts`, near
  `checkSwap`) and, when `#programStatus === 'idle'` and no cell is pending, commit without
  setting `proposal`.
- Keep the prompt when the program is `running`, `input`, `key` or `suspended`.
- Still show drops: if the swap would drop REPL cells, that is a different prompt
  (`hot-drop` / reload) and stays.
- Mirror it in the CLI (`src/hot/cli.ts:223`): skip the `[y/N]` question when the session
  has exited.
- Tests: a driver-level test for each status. Add to the existing hot-driver tests.

Design decision: auto-reload only skips the confirmation; it still reports the restart in the
transcript so a reload is never silent.

## Phase B: readable before/after in the prompt (simple) (done)

Replace `name: old → new` with a stacked layout, since signatures contain `->` themselves:

```
main
  prev: () -> ()
  new:  () -> () throws {Hie: ()}
```

- Edit the `disagreements.map` block in `web/ReplPanel.tsx:150`; use `<dl>` or two labelled
  rows in a `<code>` block so the columns align. Add CSS next to `.repl-reload-cell`.
- Change `renderDisagreements` in `src/hot/cli.ts:107` to the same shape.
- A missing side prints `—` as today (a definition added or removed).
- Tests: update the existing CLI string tests; add a small React render test if the panel has
  one, otherwise cover the CLI.

## Phase C: stale `main` type after the swap (complex) (done)

Repro (from the task): blank playground, `fn main() {()}`, run; change the body to
`{throw Foo}`; Continue; the run silently does nothing; click Run and get
`throws-mismatch` at `laminarDefaultRun`.

Two defects are mixed together:

1. After "Continue" the session reports success but never reruns. Expected: restart, rerun,
   and show the type error (or the uncaught `Foo`) in the console.
2. The type error is reported against generated code the user never wrote. The default driver
   was fixed to a `main` that throws `IoError`; the new `main` throws `Foo`, and the
   mismatch is in the call `Driver.run(main)`.

Steps:

- Write a failing test first. Reproduce with `bun run laminar run` on the same two-step
  edit through `HotSession`, then through `HotDriver`, to find which layer drops the run.
  Likely candidates: the `hot-full` branch not restarting the document after the commit, or
  `checkSwap` accepting a document that later fails `loadDocument`.
- Defect 1: after a committed `hot-full` swap, run the new document and surface any check
  failure through the normal diagnostics path.
- Defect 2 (decided): a `main` that throws is not an error in non-strict mode. The default
  driver accepts any throws row from `main` and reports an uncaught error at run time. Strict
  mode (`--type-errors strict`, and `check`) keeps rejecting it, with the diagnostic pointed at
  the user's `main` (`uncaught-error`) rather than the generated `Driver.run(main)` call.
  Check `docs/tasks/allow-toplevel-errors.md` for overlap before implementing.

Complex because the cause is unknown and spans the session, driver and default platform.

Outcome: the swap was not stale. `HotDriver.reload` never installed a document settle, so a
restarted run's end (result or error) was dropped, and `#adoptReload` then marked the document
`finished`. Both reload paths now pass `#endHotDocument`. The non-strict default driver already
accepted a throwing `main` (`allow-toplevel-errors` landed, see `docs/done/`); the defect left was
the strict diagnostic, now `uncaught-error` at the user's `main` (`uncaughtMain` in
`src/platform.ts`, for every platform, not just the default one). The hot worker also now flushes
buffered output before reporting a failure.

## Phase D: main-less programs run as REPL cells (complex)

A file without `main` should behave as if each top-level expression had been typed into the
REPL, and show each result as a cell, instead of being folded into an implicit `main`.

Design decisions to settle first (write them into this plan before coding):

- Scope (decided): applies everywhere, including plain `laminar run`, `build`, `emit` and
  `test`, not just the playground and hot CLI. Each top-level expression runs as a cell, and
  its result is printed in order. This replaces the last-value-only printing of scripts, so
  update the script examples and tests that rely on it.
- Declarations stay declarations; only top-level expressions become cells. Effects and
  throws in a cell use the REPL's per-cell rules, not a shared `main` row. This also removes
  the cross-expression `throws` merging that item C trips over.
- Reload: replay uses the existing ledger machinery (`replayReplLedger`), so the document's
  expression cells need to be recorded as ledger entries, marked as document-owned so editing
  the document replaces them rather than appending.
- Ordering and failure: cells run in source order; a failing cell is shown and the rest
  still run, matching the REPL.

Sub-phases:

- D1 (complex) (partly done): extract top-level expressions into cell fragments in the hot
  session loader, with spans for transcript attribution. Once all targets use cells, retire `src/implicit-main.ts`; compiled targets need the cells lowered to an entry sequence.

  Landed:
  - `src/document-cells.ts`: `splitDocumentCells(source)` returns the document's declarations
    (each expression blanked in place, so offsets and line numbers still match the authored text)
    and one `DocumentCell { id: 'doc-N', text, span }` per top-level expression. A document is
    eligible only if it parses cleanly, has expressions and nothing binds `main`; otherwise it is
    checked as written, so the platform's `unreachable-top-level-expression` and conflict
    diagnostics are unchanged. The item classifiers (`isTopLevelExpression`, `definesMain`,
    `namesMain`) moved here and `implicit-main.ts` imports them; `placeInDocument` maps a cell's
    diagnostic positions back to the document.
  - `checkPlaygroundSource(..., { cells: true })` (default-platform documents only) checks the
    blanked declarations and returns `cells` and `checkSource`. The session checks every REPL and
    document cell on top of `checkSource`, so a broken expression cannot fail the declarations
    or the other cells.
  - Hot session: `HotProgramInfo.cells` / `checkSource`. The cells are the document's entry (the
    platform's empty `main` is not run). Each runs in source order as a REPL cell and may wait
    for input and has no step budget. A cell's failure is its outcome, and the rest still run.
    New `HotStep` `{ kind: 'cell', cell, outcome }`; `complete` follows the last cell.
  - Surfaces: the hot CLI/REPL (`renderDocumentCell`: values as `value : Type`, a unit result
    not shown, failures placed at the document line, exit status 1 if any cell failed, REPL
    prompt continues after the cells), `laminar run --target reference` on a default-platform
    document (delegates to the hot runner with `watch: false`; falls back to the checked path
    for `--source-root`, `--ints`, `--type-errors strict`, a lockfile, or imports that leave the
    document's directory, which the hot runner's mount cannot see), and the web hot worker
    (cell results go to the transcript as entries; see D2). Tests: `test/document-cells.test.ts`.

  Decisions made:
  - Cells run as the hot session's own entry rather than being ledger fragments. Ledger
    ownership is D3's job.
  - The cell checker no longer prints deferred type errors to stderr in the hot CLI: the same
    error is the cell's outcome when it runs.

  Not done (still D1):
  - `implicit-main.ts` stays. Compiled targets (`run`/`build`/`emit`/`test` on native, go, ts,
    wasm, js), explicit-platform applications (`demo-io`, `text-game`, ...), the TS hot engine and
    `laminar test` still fold the expressions into an implicit `main`. Lowering cells to an entry
    sequence there needs a per-cell failure-isolation design (a failing cell must not stop the
    rest, but a compiled `main` has one throws row) and a way to show a cell's value without a
    reference evaluator. Standalone (`--no-default-platform`) scripts keep the last-value print;
    in default-platform mode nothing printed values, so no example or test relied on it.
  - The web checker worker's strict check first runs as before (expressions folded into an
    implicit `main`). Only when that fails and the document is eligible does
    `checkPlaygroundDocument` check it again with `cells: true`, holding the document to its
    declarations; the prepared reply then carries no checked program, so the hot worker checks the
    document itself in its cell shape. A value-typed or broken expression therefore reaches the
    transcript through Run, with failing cells placed at their document lines. The cache key
    includes `cells`. Not covered: the `ts` hot engine has no cells, so on it such a document
    still fails when the runner checks it folded.
  - A hot swap replaces queued cells (D3).
- D2 (simple) (done): render document cells in the transcript with a "from document" marker.

  Landed:
  - `HotDocumentCellEvent` (`{ kind: 'document-cell', cell: { id, text, line }, outcome }`) in
    `src/hot/protocol.ts`. The web hot worker sends it for each cell, flushing the console first,
    and no longer prints the cell's value as a console line. Diagnostics are placed in the
    document by `placeDocumentOutcome` (`src/document-cells.ts`), which the CLI also uses.
  - `HotDriverEnd` `{ kind: 'document-cell' }` reaches the document's settle callback; the
    document has not ended.
  - `ReplSession` appends each one as a transcript entry with `origin: { kind: 'document', line }`
    (`ReplCellEntry`). Prompt cell numbers are unchanged. A unit result shows the input alone.
  - `ReplPanel`: a "From document, line N" marker above the entry; document diagnostics read
    `line N:C` rather than `cell …`.
  - Tests: `test/document-cells.test.ts` (worker events, a failing cell placed at its line and
    the document still completing), `test/web-hot-session.test.ts` (origin entries, prompt
    numbering).

  The web checker gap this exposed (a non-unit or broken expression rejected before the run)
  is closed; see the D1 notes. Test: `test/web-hot-session.test.ts` (value and failing cells).
- D3 (complex) (done): reload semantics. Edited or removed expressions replace their cells; the
  proposal prompt lists changes. Interaction with Phase A: nothing to discard when only
  cells change.

  Landed:
  - `matchDocumentCells` (`src/document-cells.ts`) lines the running document's expressions up
    with a candidate's by text (a longest common subsequence). Same text keeps the cell; leftovers
    between kept cells pair off in order as edits; the rest are removed or added.
  - Hot session: cells have ids that are stable across swaps (a kept cell keeps its id, an edited
    or added one gets a fresh `doc-N`), and a `started` set instead of a cursor, so the queue is
    "the cells not started yet". `checkSwap` returns `cells: HotCellChange[]` (added, edited with
    its old text, removed, each with a document line); `applySwap` adopts the candidate's cells and
    returns `cells: HotCellSwap` (`changes`, `stale` ids, `layout` of ids and lines, `resumed`).
    A swap replaces queued cells. If the document had already finished and now has unstarted
    cells it starts again for them (`resumed`), then completes again. An edited or removed cell that
    is running finishes unreported (`superseded`). A stopped document does not revive.
  - Web: the worker forwards `cells` on `swap-checked` and `swapped` and pumps after a resumed
    swap; `HotDriver` keeps the ended document's settle and reinstates it for a resumed swap.
    `ReplSession` removes the transcript entries of stale cells, renumbers the lines of kept
    ones, places a replacement's result at its expression's position among the document entries,
    and drops every document entry when the document restarts (`Run`, `hot-full`), so a rerun
    replaces rather than appends. Proposals carry `cells`, and `ReloadPopover` lists them (prev
    and new text) next to drops and disagreements. When only cells change there is no proposal
    (nothing is discarded); the reload is announced as `Definitions reloaded; document cells 1
    edited, 1 added`.
  - Hot CLI: `:reload` and safe-point reloads report `document cells: ...` and run the queued
    cells (also for a finished document in `--repl` mode).
  - Tests: `test/document-cells.test.ts` (matching, session swap before and after the document
    finished, queued replacement, a document gaining expressions, a stopped document, the CLI),
    `test/web-hot-session.test.ts` (edit, remove/add, declarations only, proposal listing and
    Continue, restart replacing instead of appending).

  Decisions and deviations:
  - Document cells are not stored as `ReplFragment` ledger entries. An expression cell declares
    nothing, so there is nothing for `replayReplLedger` to replay, and the session already re-runs
    the document's cells from the document on a `start`/`fullReload`. Ownership is the session's
    cell list (ids, started set) plus the transcript entry's `origin`, which is what editing
    replaces.
  - A replacement's result goes where its expression sits, not at the end of the transcript.
  - Not covered: the `ts` hot engine has no cells; a swap that turns a running `main` program into
    a main-less one (or the reverse) keeps the running program and ignores the cells; the
    superseded running-cell path has no test.
- D4 (simple) (done): docs. Update `docs/language-guide.md` and the playground help text.

  Landed: the language guide's entry-point paragraph describes main-less bundled-platform files
  as cells in the reference evaluator (playground Reference interpreter, hot CLI, `run --target
  reference`), lists the cases that still fold into an implicit `main` (compiled targets,
  `laminar test`, reference runs with strict/`--source-root`/`--ints`/lockfile/out-of-directory
  imports, the playground TypeScript backend), and the implicit-`main` rule notes the cell
  exception. The REPL empty state (`web/ReplPanel.tsx`) and the REPL starter's header comment
  say the same for the Reference interpreter.

Do D after A–C so the prompt and reload paths are already clean.

## Phase E: stop the running/waiting flicker (simple) (done)

Snake suspends on each frame's timed key read or draw; the status flips
`running` → `suspended` → `running` several times a second.

- First confirm which suspension: text-game's `terminal()` should map `timed key` to `key`
  (`examples/platforms/text-game/host/browser/state.ts`). Any op it returns nothing for shows
  "Waiting for the platform".
- Fix at the driver: a suspension the driver answers itself (`#reply`) must not publish
  `suspended` if the answer is immediate, and the `running` → `suspended` publish should be
  debounced (show "Waiting for the platform" only after about 250 ms). Prefer fixing in
  `#suspend`/`#reply` in `web/hot-driver.ts` and applying the same rule in
  `web/repl-driver.ts:486`.
- Tests: a driver test that drives 50 immediate suspend/reply cycles and asserts the
  published status never leaves `running`.

## Order and verification

A, B, E are independent; do them in that order. C needs its repro test first. D last.
Each phase gets its own commit. Use targeted tests only (`bun test ./test/<file>.test.ts`),
and run `bun run typecheck` and `bun run format:check` before each commit.

No open questions remain.
