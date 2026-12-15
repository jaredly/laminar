Design and build **hot reloading** as a runtime architecture, and make the REPL a client of it.

## The problem today

The web REPL is not connected to the running program. Each prompt cell is checked against the
accepted declarations and then compiled and run in a *fresh worker*; the previous worker, including
the document run, is discarded first (`#begin` in `web/repl-driver.ts`). Declarations carry across
cells only as source text. So:

- A cell that calls a function which touches platform-host state (a game's board, a server's
  connections, files written so far) sees none of the running state, and cannot change it.
- Submitting a cell kills a running program (a game, a server) and blanks the console.
- "Reload" is a restart with the old declarations re-checked (`ReloadPopover`: drop whole cells whose
  declarations no longer check). Nothing survives it.
- The same limitation applies to the CLI: `laminar run` has no way to talk to a program that is
  running.

`docs/plans/web-repl.md` explicitly deferred "persistent runtime `let` bindings or mutation across
cells" as needing "a separate design covering ownership, live lenses/closures, rollback, and state
transfer across workers or backends". This task is that design.

## Desired behavior

1. **Hot-swap definitions in a running system.** While a program runs (a server, a game, a
   platform loop), editing the source replaces definitions in place, with the platform's host state
   and the program's own retained state intact. This succeeds when the types agree.
2. **Type disagreement is a full reload, gated on the user.** If the new definitions change the type
   of something live state depends on (hosted state, a retained model, a global the running code
   holds), hot-swap is refused. The user is told what disagrees and must confirm a full restart
   (state is discarded). Cancel keeps the running system and the old definitions. This generalizes
   today's reload popover from "which cells to drop" to "what state would be lost".
3. **The REPL evaluates in the context of the running system.** A cell is a new definition or
   expression applied *to the live system*. If it calls a function that calls a stateful
   platform-host function, the platform's state changes, and the platform pane (web) shows it
   immediately. Cell output does not wipe the console; it appends. Submitting a cell does not stop
   the program.
4. **Usable from the command line, not only the playground.** Any Laminar program can be compiled
   or run "with repl enabled"; it then starts the platform (server, game, whatever) *and* drops the
   user into a CLI REPL attached to the same running instance. Hot reload is available from the
   same channel (re-read the file, or accept edits), with the same type-agreement rule and a
   terminal confirmation prompt for a full reload. The web playground is one front end to this
   mechanism, not a special case.

## Architecture questions to answer (a design phase comes first)

This is a runtime-design task, so write `docs/plans/hot-reload.md` per the repo's development cycle
(phases marked simple/complex, design decisions called out) before implementing. The plan must
resolve at least:

- **What is the unit of swap?** Probably top-level definitions (functions, consts, types, impls).
  How are call sites bound so a swap takes effect: indirection through a definition table, relinking
  per module, or something else? What does it cost on the hot path, per backend? (Performance
  matters, but not at the price of a convoluted design.)
- **What is "state", and how is agreement checked?** Enumerate live state: platform-host state,
  retained values held by the host by reference (ABI 3 / `platform-retained-value-bindings`), top-level
  values, closures and lenses captured by running code, suspended continuations (a program blocked
  in `getInput`/`waitKey`). Define a *type fingerprint* for each so "types still agree" is a precise,
  checkable predicate, including transitive agreement for types reachable from state. Decide what
  happens to closures created from old code.
- **How does a cell run in the live system?** Check it against the *current* definition table, link it
  into the running instance, call it on the program's own thread of control. Resolve interaction with
  an executing program: is a cell queued until the program yields (at suspension points), run on a
  separate fiber, or interleaved only at safe points? What do `Stop` and traps in a cell do to the
  running system (a cell fault should not kill the program)?
- **Cross-cell bindings.** Do REPL `let` bindings become definitions in the table (and therefore
  survive hot reloads when their types agree)? This subsumes the deferred "persistent runtime `let`"
  question, and should replace the declaration-ledger-as-source-text model rather than sit beside it.
  Prefer the clean design over compatibility with the current ledger.
- **Per-engine story.** Reference evaluator, compiled TypeScript, direct Wasm (and C/Go native for
  the CLI) have different linking models. Likely staging: reference first (it owns its environment),
  then TS (re-evaluate the module with a definition table), then Wasm (a function table plus an
  imported memory layout; type agreement is a layout agreement), then native via a hot-patch/dlopen
  style mechanism, or declare native out of scope for this task with a clear reason. A backend
  without hot support must fail with an explicit "not hot-reloadable on this backend" diagnostic
  and fall back to full reload, never silently diverge.
- **Control channel.** One protocol (messages: `load`/`swap`, `eval`, `status`, `confirm-reload`,
  events: output, platform events, diagnostics) that both the web driver and a CLI use. Over an
  in-process worker message port for the browser; over stdio/a local socket for a CLI REPL attached
  to a running binary. The web `ReplDriver`/`ReplSession` should become a thin client of the same
  protocol rather than owning separate semantics.
- **Platform host participation.** Hosts own state the compiler cannot see (the demo-io file map, a
  tea-ui model, a server socket). They need a way to say "my state survives a swap" and to declare
  their state's schema for the agreement check; otherwise any swap is a full reload. Look at how
  retained values and the `Model`/`Msg` shape of tea-ui and the `Driver` of the stepper platform
  already keep state in the host, and keep the interface that platform authors implement small.
- **CLI surface.** For example `laminar run app.lm --repl` and/or `laminar repl app.lm`, plus a way
  to attach to an already-running build. Decide the flag and subcommand names, the line-editing and
  multi-line input behavior (reuse the web's `parseSource(...).complete` rule), where the program's
  own stdout goes relative to the prompt, and how a server that ignores stdin coexists with a REPL.
- **Safety.** A REPL attached to a running server is a remote-code-execution surface. Default to a
  local-only, explicitly enabled channel (a flag at build/run time, not ambient), and document it.

## Acceptance scenarios

Write these as automated tests where the engine allows, and as scripted browser/CLI checks
otherwise:

1. **Web, game.** Run `snake.lm`; in the REPL call a function that moves/changes game state; the
   platform pane updates without restarting the game. Edit the source to change a function body: the
   game keeps running with the new behavior and the same score and board.
2. **Web, files.** A program writes `out.txt` via demo-io; a REPL cell that writes another file shows
   up in the Files list while the program is still running; the console is not cleared.
3. **Type change.** Change the type of a retained model or hosted state: hot swap is refused, the
   popover names the affected state, Cancel keeps the system running with old definitions, Confirm
   restarts. Same flow in the CLI with a terminal prompt.
4. **Cell fault.** A cell that traps reports the error and the program keeps running.
5. **CLI server.** `laminar run server.lm --repl` serves requests while the prompt is open; a cell
   changes a handler or a counter and the next request reflects it, with no restart.
6. **Backends.** The same scenarios on reference and TS; Wasm either passes or emits the explicit
   unsupported-hot diagnostic. Native backends decided and documented.

## Interim and relation to other work

- A small stop-gap is independent of this task: do not clear the console on prompt cells (only on a
  document Run/reload). It is cosmetic until this lands, because each cell is still a separate run.
- Builds on [web-repl](../plans/web-repl.md), [repl-improvements](../plans/repl-improvements.md)
  (platform panes, browser platform registry; the pane state reducers there are the web half of
  "platform state survives a swap"), and the retained-values work in
  [06](06-retained-values-and-handles.md). Effects direction (see memory/project notes): DI first,
  abort later, no resume; this task does not need resumable effects, but a suspended
  `getInput`/`waitKey` is live state that a swap must handle.
- Out of scope: distributed/multi-node hot reload, persisting state across process restarts, and
  hot reload of the platform definition itself (a platform change is always a full reload).
