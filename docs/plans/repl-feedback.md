# REPL feedback fixes

Request: [`docs/tasks/repl-feedback.md`](../tasks/repl-feedback.md).

Six items from playing with the playground REPL. Four are contained fixes (A, B, E, F), one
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
- `examples/platforms/hello-cli/draw.lm` fails `laminar check` before reading the program:
  `usage error [platform/operation-bindings]` on `examples/platforms/image-draw/platform.json`.
  `Canvas.lm` declares `hosted bounds`, and the `ts-browser` adapter binds `Canvas.bounds`,
  but the `c-native`, `go-native` and `wasm-browser` adapters do not.
- `laminarDefaultRun` comes from `src/default-platform.ts:194`, which wraps a no-platform
  file's `main` in a generated `DefaultDriver…run(main)` call. Item C's error names it.
- Main-less files get an implicit `main` from `src/implicit-main.ts`
  ([done plan](../done/implicit-main.md)). Item D replaces that for the REPL.

## Phase A: skip the prompt when the program has finished (simple)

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

## Phase B: readable before/after in the prompt (simple)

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

## Phase C: stale `main` type after the swap (complex)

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
- Defect 2: decide the intended behavior of `main` throwing. Options: (a) the default driver
  accepts any throws row and reports uncaught errors, or (b) keep the strict contract and
  point the diagnostic at the user's `main` (`uncaught-error`) rather than the generated
  call. Recommend (a) if `docs/tasks/allow-toplevel-errors.md` already heads there; check it
  before choosing. Relabel at minimum, as the platform checker already does for
  "required main interface".

Complex because the cause is unknown and spans the session, driver and default platform.

## Phase D: main-less programs run as REPL cells (complex)

A file without `main` should behave as if each top-level expression had been typed into the
REPL, and show each result as a cell, instead of being folded into an implicit `main`.

Design decisions to settle first (write them into this plan before coding):

- Scope: playground only, or also `laminar run`? Recommend playground and the hot CLI
  first; plain `run` keeps printing the last value so scripts stay stable.
- Declarations stay declarations; only top-level expressions become cells. Effects and
  throws in a cell use the REPL's per-cell rules, not a shared `main` row. This also removes
  the cross-expression `throws` merging that item C trips over.
- Reload: replay uses the existing ledger machinery (`replayReplLedger`), so the document's
  expression cells need to be recorded as ledger entries, marked as document-owned so editing
  the document replaces them rather than appending.
- Ordering and failure: cells run in source order; a failing cell is shown and the rest
  still run, matching the REPL.

Sub-phases:

- D1 (complex): extract top-level expressions into cell fragments in the hot session
  loader, with spans for transcript attribution. Keep `implicit-main` for non-REPL targets.
- D2 (simple): render document cells in the transcript with a "from document" marker.
- D3 (complex): reload semantics. Edited or removed expressions replace their cells; the
  proposal prompt lists changes. Interaction with Phase A: nothing to discard when only
  cells change.
- D4 (simple): docs. Update `docs/language-guide.md` and the playground help text.

Do D after A–C so the prompt and reload paths are already clean.

## Phase E: fix `hello-cli/draw.lm` (simple)

Cause is a platform-definition gap, not the program.

- Add `"Canvas.bounds"` bindings to the `c-native`, `go-native` and `wasm-browser` adapters
  in `examples/platforms/image-draw/platform.json`, with implementations under
  `host/c`, `host/go`, `host/wasm-browser` (mirror `host/ts-browser`'s `bounds`).
  Alternative if native bounds are out of scope: drop `bounds` from `Canvas.lm`. Recommend
  implementing it, since the ts-browser side already exists and the contract should be uniform.
- Verify with `bun run laminar check examples/platforms/hello-cli/draw.lm`, then run
  it on the reference and ts targets.
- Add a regression test that checks every shipped example under `examples/platforms/` with
  `check`, so this class of drift fails in CI. Look for an existing examples test before
  adding one.

## Phase F: stop the running/waiting flicker (simple)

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

A, B, E, F are independent; do them in that order. C needs its repro test first. D last.
Each phase gets its own commit. Use targeted tests only (`bun test ./test/<file>.test.ts`),
and run `bun run typecheck` and `bun run format:check` before each commit.

## Open questions

- C: should a program whose `main` throws be an error at all? (See `allow-toplevel-errors`.)
- D: is plain `laminar run` included, or playground and hot CLI only?
