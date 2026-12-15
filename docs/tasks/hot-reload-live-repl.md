Design and build **hot reloading** as a runtime architecture, and make the REPL a client of it.

## The problem today

The web REPL is not connected to the running program. Each prompt cell is checked against the
accepted declarations and then compiled and run in a _fresh worker_; the previous worker, including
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
   expression applied _to the live system_. If it calls a function that calls a stateful
   platform-host function, the platform's state changes, and the platform pane (web) shows it
   immediately. Cell output does not wipe the console; it appends. Submitting a cell does not stop
   the program.
4. **Usable from the command line, not only the playground.** Any Laminar program can be compiled
   or run "with repl enabled"; it then starts the platform (server, game, whatever) _and_ drops the
   user into a CLI REPL attached to the same running instance. Hot reload is available from the
   same channel (re-read the file, or accept edits), with the same type-agreement rule and a
   terminal confirmation prompt for a full reload. The web playground is one front end to this
   mechanism, not a special case.

## Decisions (settled)

1. **Unit of swap: top-level definitions.** Under `--hot-reload` (and `--repl`, which is hot reload
   plus the CLI REPL), top-level calls indirect through a **definition table**. Programs built
   without either flag pay nothing.
2. **Table entries are keyed by name _and type fingerprint_.** A call site resolves to the entry
   matching the signature it was compiled against. Old code (a frame still running, or a closure
   created earlier) therefore keeps resolving the old version if a signature changed, instead of
   calling a new function with the wrong shape. New code sees only the current version. Old versions
   stay alive while any frame or closure references them.
3. **What counts as state, and when a swap is refused.**
   - Platform-private host state (demo-io file map, sockets, a tea-ui canvas) is never affected by a
     swap: if the platform's code is unchanged, nothing a swap does can reach it.
   - Program values the host holds (retained values by reference, e.g. tea-ui's `Model`) are typed by
     program types. A change to the type of anything the host holds changes the program contract, so
     it is **always a full reload**, gated on user confirmation.
   - Top-level values are pure (there are no mutable top-level definitions). On a swap, a top-level
     whose source or dependencies changed is re-evaluated; the rest are kept. No agreement problem.
   - **Closures and lenses** (wherever they live: host-held values, REPL values, suspended stacks)
     keep their old code and captured environment (they are versioned, never rewritten), so a swap
     cannot break them.
   - **In-flight frames** (including a program suspended in `getInput`/`waitKey`) finish on their old
     code; the swap applies to later calls. Values on those frames whose types changed are the
     disagreement case.
   - Agreement predicate: a swap is allowed iff every live root (host-held program values, retained
     values, closure environments, stack values) has an unchanged structural, recursive type
     fingerprint. Otherwise it is a full reload with a message naming the types that disagree.
4. **Reload and cells are negotiated with the platform.** The platform's host adapter owns a poll
   hook (working name `hotReloadIfReady`) called at its safe points; it applies a pending swap and
   drains queued REPL cells, in one batch. No thread-stealing protocol. A platform that blocks in
   `getInput`/`waitKey` must poll while it waits. If a pending **reload** is not picked up within
   ~500 ms, the user is offered a forced (full) reload; a pending **cell** instead offers cancel,
   since forcing a restart to run a cell would be too destructive. A cell fault reports an error and
   the program keeps running.
5. **REPL definitions live in a separate table**, visible to other REPL definitions and cells but
   never to normally-run program code. They can reference program definitions. They replace the
   declaration-ledger-as-source-text model. Open for the design phase: whether a REPL definition may
   shadow a program definition of the same name; and when a swap changes a program definition a REPL
   definition uses, REPL definitions are rechecked, kept if they still check, otherwise dropped
   after confirmation (today's reload-popover semantics).
6. **Platform code changing is always a full reload.** There is no host-participation or
   state-schema interface for platform authors; the only host interaction is the poll hook plus the
   contract fingerprint check above.
7. **CLI flags.** `--hot-reload` enables hot reloading with no CLI REPL; `--repl` enables both.
   Per-engine staging, the control channel and the safety stance (local-only, explicitly enabled)
   are as described below.

## Remaining design questions (a design phase comes first)

This is a runtime-design task, so write `docs/plans/hot-reload.md` per the repo's development cycle
(phases marked simple/complex, design decisions called out) before implementing. The decisions above
are inputs, not up for redesign. The plan must still resolve:

- **Definition-table cost and shape per backend.** How call sites are bound (indirection, relinking
  per module, function table), and what that costs on the hot path. (Performance matters, but not at
  the price of a convoluted design.) Version retention and collection of old table entries.
- **Fingerprint definition.** Exactly what is hashed (structure, nominal identity, effects/throws on
  function types?) so "types agree" is checkable and stable across edits that do not change a type.
- **The poll hook's concrete interface** per adapter profile (browser worker, Node TS, Wasm, native),
  and how `default-platform` and `demo-io` loops adopt it.
- **Cell semantics.** Linking a cell against the current table at the poll point, results and
  diagnostics, `Stop`, and the open REPL-table questions in decision 5.
- **Per-engine story.** Reference evaluator first (it owns its environment), then TS (module
  re-evaluation with a definition table), then Wasm (a function table plus an imported memory layout;
  type agreement is a layout agreement), then native via a hot-patch/dlopen-style mechanism, or
  declare native out of scope with a clear reason. A backend without hot support must fail with an
  explicit "not hot-reloadable on this backend" diagnostic and fall back to full reload, never
  silently diverge.
- **Control channel.** One protocol (messages: `load`/`swap`, `eval`, `status`, `confirm-reload`,
  events: output, platform events, diagnostics) that both the web driver and a CLI use. Over an
  in-process worker message port for the browser; over stdio/a local socket for a CLI REPL attached
  to a running binary. The web `ReplDriver`/`ReplSession` should become a thin client of the same
  protocol rather than owning separate semantics.
- **CLI details.** Subcommand/flag spelling beyond `--hot-reload`/`--repl`, attaching to an
  already-running build, line editing and multi-line input (reuse the web's
  `parseSource(...).complete` rule), where program stdout goes relative to the prompt, and how a
  server that ignores stdin coexists with a REPL.
- **Safety.** A REPL attached to a running server is a remote-code-execution surface. Local-only and
  explicitly enabled (a flag at build/run time, never ambient); document it.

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
