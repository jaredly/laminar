# Plan: hot reloading and a live-system REPL

Source brief: [hot-reload-live-repl](../tasks/hot-reload-live-repl.md). Settled decisions there are
inputs; this plan resolves the remaining design questions and breaks the work into phases.

Status: implemented (reference web and CLI, TypeScript web; Direct Wasm explicitly unsupported;
native C/Go out of scope).

## What this changes

Today every REPL operation gets a fresh worker and a fresh evaluator. A document run is a
throwaway process: a cell cannot see or change the running program, a submit kills it, and reload
re-checks source text but keeps no state. This plan introduces a **persistent, versioned definition
table** and a **control channel**, so:

- a running document keeps running while definitions are hot-swapped;
- a REPL cell is checked and evaluated against the live tables and the live platform host;
- a type change that a live value depends on is refused, and the user is asked before a full
  restart;
- the same mechanism serves the browser worker and a CLI REPL, which are thin clients of one
  protocol.

## Architecture

### 1. Definition table and fingerprints

Both in-process engines (reference evaluator first, compiled TypeScript second) resolve every
top-level definition through a table instead of a direct link.

```
DefinitionTable: Map<tableKey, DefinitionValue>
tableKey = definitionId + "\0" + schemeFingerprint
```

- `definitionId` is the checker's canonical identity (`unit/definition/<name>` for authored code).
  It is stable across edits that keep the name.
- `schemeFingerprint` is a canonical, recursive fingerprint of the definition's **scheme type**.
  It is produced by `typeKey` (already structural, ignores property insertion order) with two
  normalisations: type variables are alpha-renamed by their position in `quantified`, and effects
  are ignored (data shape, not what a function performs). `needs` and `throws` are included: a
  changed error payload or dependency record is a contract change.
- A call site resolves the entry whose fingerprint matches the signature it was compiled against.
  For the reference evaluator this is precomputed per loaded program: every `global`/`native`
  `Instance` object is mapped to the scheme fingerprint of the definition it names. That map
  belongs to the program generation, so old frames keep resolving old fingerprints and new code
  resolves new ones, with no mutation of frozen IR.
- Registering a new program adds or replaces entries for its fingerprints. Entries with older
  fingerprints are **retained for the life of the session**: a suspended frame or an old closure
  may still need them. There is no collection in this landing (a session's table grows by at most
  one entry per changed definition per edit); the plan records ref-counted collection as future
  work.

### 2. What is live, and when a swap is refused

The runtime tracks live roots while a program runs:

- **Active frames.** Entering a definition adds it to a live set; leaving removes it. A definition
  suspended in `getInput`/`waitKey` stays live. Every top-level definition directly named by a live
  frame's IR is also live, because the next iteration of that frame will resolve it.
- **Closures.** Every closure value created during the session names its defining unit; those
  definitions stay live for the session (conservative, but a closure may outlive its creator).
- **Live types.** While a live frame executes, the fingerprint of every produced value type is
  recorded against the frame's defining unit. This catches the type of a stack local changing
  even when the function's own signature does not.
- **Host boundary.** Every hosted operation's scheme is part of the contract; a program value the
  host may retain is typed by such a scheme. Changing any hosted signature is therefore a
  disagreement (and a platform-code change is always a full reload anyway).
- **REPL definitions.** They may reference program definitions; on a program swap they are
  re-checked. Survivors keep their source and types; a fragment that no longer checks is reported
  and dropped only after confirmation.

**Agreement predicate.** A swap is allowed iff:

1. every live definition present in the new program has the same scheme fingerprint, and
2. every live type fingerprint recorded for a live definition still occurs in that definition's
   IR type universe, and
3. every hosted operation scheme is unchanged.

Removing a live definition is allowed (old code and old table entries keep working). A refusal
names each disagreeing definition (or hosted operation) and both fingerprints, rendered as types
for the message; the client offers a full reload, which discards state and restarts. Cancel keeps
the running system and the old definitions. Anything that is not checkable (a backend with no hot
support) is also a full-reload prompt, never a silent divergence.

Note that a call whose callee's signature changed resolves the old entry automatically. The
agreement check exists to avoid _silently running old behavior_ in that case, and to name the
state whose type disagrees.

### 3. Poll hook

The running program is a generator. The host drives it and therefore owns every safe point:

- each host request (input, key, platform operation) is a safe point;
- in hot mode the evaluator also yields `{ op: 'poll' }` every N instructions (option
  `pollEvery`), so a busy platform loop still has safe points.

The control layer applies a pending swap and drains queued REPL cells at a safe point, before
resuming the program. Definition evaluation is pure and closed, so this is synchronous and does
not re-enter the running scheduler. A queued **swap** that is not picked up within ~500 ms is
reported to the user as "the program is not pausing"; a queued **cell** is not forced (cancel it),
because restarting to run a cell is destructive. A cell fault is reported and leaves the program
running. A cell that would suspend for input/key is refused with a diagnostic (the program owns
input); platform operations that complete synchronously are allowed.

The concrete hook for each adapter is one function, `poll(): void`, called at those points:

- **browser reference worker**: in the run loop when a `poll` or host request arrives;
- **CLI reference**: in the stdin-driven run loop;
- **TS**: a wrapping `enter/leave` plus the same `poll` yields once the TS engine lands (phase 6);
- **Wasm**: no hot support in this landing; explicit diagnostic (phase 7);
- **native**: out of scope, documented (a compiled process has no in-process evaluator or table;
  it would need a separate control channel and dlopen-style patching).

### 4. REPL tables and cells

REPL definitions go in a separate table layered above the program table:

- program code resolves only the program table (a REPL definition is never visible to it);
- a cell's expression resolves the REPL table first, then the program table;
- a cell's declared definitions are evaluated into the REPL table; program definitions are not
  re-registered by a cell;
- REPL definitions are kept as source fragments (as today) so they can be re-checked after a
  program swap. A fragment that fails re-checking is reported as a drop. This is today's reload
  popover, generalised.

Decisions on the open questions:

- **No shadowing across tables.** A REPL definition with the same name as a program definition is
  a duplicate-name error, as it is today. The checker is the authority; no precedence tricks.
- **No redefinition across cells.** Two accepted cells may not declare the same name; reset to
  start over. This keeps the checker join simple and preserves today's v1 contract. A program
  swap may still replace program definitions.
- A cell is checked against the **current document source plus the current REPL ledger**, exactly
  as today, then its expression is run against the live tables.

### 5. One protocol

`src/hot/protocol.ts` defines messages independent of transport. The browser worker uses
`postMessage`, the CLI uses its run loop directly (and a socket/stdio channel if a detached
attach mode is added later). Kinds:

- requests: `load` (initial document or explicitly requested full reload), `swap-check` (check a
  candidate source and report agreement + REPL drops, no mutation), `swap-apply` (commit the last
  checked candidate), `eval` (a cell), `reply` (answer a suspension), `stop-cell`, `status`,
  `stop`, `reset`;
- events: `ready`, `output`, `platform-selected`, `platform`, `suspended`, `swap-applied`,
  `swap-refused`, `swap-rejected`, `cell-complete`, `document-complete`, `exit`, `failed`.

Every operation carries a request ID. The web `ReplDriver`/`ReplSession` keep their public shape
but become clients of this protocol for the reference engine; TS/Wasm continue on the existing
worker until their phases land, and report the unsupported-hot diagnostic when asked to hot-swap.

### 6. CLI

New flags on `run`:

- `--hot-reload`: run in-process and watch the source file; re-check on change and swap, printing
  what changed. No prompt.
- `--repl`: hot reload plus a CLI REPL attached to the same running program.

Both select `--target reference` implicitly when no target is given and reject an explicit target
that has no hot support (`native`, `go`, `wasm`, `wasm32`, `js`, `linear`, `ts` until phase 6),
with a message naming the supported target and the reason. Programs that need an explicit platform
host must have one available to the reference host; in this landing that is `laminar:default` and
`demo-io` (the latter reusing the browser host's foreign operations on Node), plus standalone
programs. `demo-net` and other compiled-only platforms are refused with the explicit reason.

REPL input: reuse `parseSource(text).complete` for multiline input (blank line submits an
incomplete multi-line cell, single-line Enter submits a complete one), echo `› `, print cell output
inline, and print program stdout to the terminal as it happens. While the program is suspended for
input/key, the CLI says so and keeps reading the terminal for the program (a REPL cell is refused
while the program owns input). A `:reload` command re-reads the file immediately; editing the file
also triggers a debounced check. A full reload prints the disagreeing types and asks
`Type "yes" to restart and discard state:`; anything else cancels and keeps the old definitions.
The REPL is local-only, explicitly enabled at run time, and reads/writes only the process's own
terminal; there is no network listener.

### 7. Web

- The reference engine gets a persistent worker per running document. A document run keeps its
  worker and runtime after the entry starts; cells are `eval` requests to the same worker.
  Console output **appends** across cells (only Run/full reload/Reset clear it), platform host
  state (files, console, exit status) survives swaps, and submitting a cell never stops the
  program.
- An editor change no longer prepares in a separate worker and restarts. It sends `swap-check`.
    - compatible and no REPL drops: `swap-apply`, then update the session's active source/scope
      without clearing the console or the platform pane;
    - compatible but some REPL cells would drop: the existing reload popover lists those cells;
      Continue applies the hot swap with the survivors;
    - type disagreement: the popover names the state/types that disagree, states that a full reload
      discards state, and Continue performs a **full reload** (fresh runtime, ledger survivors
      replayed) while Cancel keeps the running system and the old definitions.
- `Stop` stops the program (a full stop), not just a cell. Reset clears tables and platform state.
- TS cells still work as today until phase 6; requesting a hot swap on TS/Wasm shows the explicit
  unsupported-hot message and offers a full reload.

## Design decisions recorded

1. Fingerprints include argument/result/`needs`/`throws`, exclude effects, and alpha-normalise
   quantified variables. Nominal names are part of the structural type (a `con` carries its name).
2. The table is keyed by definition + scheme fingerprint; old entries are retained for the
   session, with no collection in this landing.
3. The evaluator gains a `RuntimeLink` option and `pollEvery`; a program built without a link or
   polling is unchanged (zero cost when hot reload is off).
4. Agreement is conservative: live definitions, live frame types, hosted operation schemes, and
   REPL definitions. Removing a live definition is permitted; changing its type is a refusal.
5. REPL definitions do not shadow program definitions and cannot be redefined across cells;
   program definitions are hot-swapped, REPL definitions are re-checked and dropped with consent.
6. A cell may not suspend for input/key while a program is running; it may call hosted operations
   that complete synchronously.
7. TS hot reload uses a per-program definition object passed into compiled modules, with the
   running runtime shared for swaps and a fresh scheduler per cell; Wasm is explicitly
   unsupported in this landing; native is out of scope with the reason above.
8. CLI and browser share the protocol and the `src/hot` core; neither owns REPL semantics of its
   own.
9. Everything is opt-in: the CLI flag or the web engine selection. No ambient listener or binding.
10. A closure resolved from the table carries the unit it was compiled in, which may belong to an
    earlier program. The evaluator therefore indexes a unit's call-site value types lazily (and
    caches them) instead of relying only on the units of the program being run, so old code runs
    unchanged in a later run without mutating the frozen IR.

## Phases

Per the repository's development cycle, each phase is implemented in order, committed on its own,
and marked done here. Run targeted tests only (`bun test ./test/<file>.test.ts -t '…'`), plus
`bun run typecheck` and `bun run format:check` at the end of each phase.

### 1. Fingerprints, definition table, evaluator link and poll yields — **complex** — **done**

- `src/hot/fingerprint.ts`: `schemeFingerprint(unit | scheme)`, alpha-normalised structural type
  fingerprints, helpers for IR type universes and readable type text.
- `src/hot/table.ts`: `DefinitionTable` keyed by definition + fingerprint, with register/resolve/
  snapshot.
- `src/eval-typed.ts`: add `RuntimeLink` and `pollEvery` to `ReferenceOptions`; resolve `global`
  definitions through the link when present; register definition units through the link; track
  live definitions/frame type fingerprints through an optional `LiveTracker`; emit `poll` host
  requests every N steps in hot mode. Add `{ op: 'poll' }` to `HostRequest`/scheduler.
- Tests: `test/hot-runtime.test.ts` — unchanged definitions keep their entries; changed signatures
  add a new entry while old code resolves the old one; live agreement accepts a body edit, refuses
  a signature edit, refuses a changed hosted scheme; poll requests appear and can be answered.

### 2. Hot session core and protocol — **complex** — **done**

- `src/hot/protocol.ts`: transport-neutral request/event types from section 5.
- `src/hot/session.ts`: `createHotSession({ load, runtime options, stdout, platform, host })` with
  `load`, `run`, `poll`, `checkSwap`, `applySwap`, `eval`, `reply`, `status`, `stop`, `reset`.
  It owns the program table, REPL table, live tracker, current program/source, queued cells and
  the pending swap. `checkSwap` performs the agreement predicate and REPL replay without mutating;
  `applySwap` commits and registers.
- Refactor `src/repl.ts` only as needed so a checked cell can expose its prompt-declared
  definition IDs (for the REPL table) without changing existing behaviour.
- Tests: `test/hot-session.test.ts` — running program state survives a body swap; a cell mutates
  state a later cell observes; type disagreement names the definition; REPL fragment drops are
  reported; cell fault leaves the program running; poll-safe-point draining.

Implementation notes (deviations from the sketch above):

- The adapter owns the run loop and its queues, so `advance` returns `{ kind: 'poll' }` and the
  host calls it again; `poll()` is a no-op placeholder until an adapter queues work.
- A declaration-only cell has no program of its own, so `evalCell` registers every definition in
  the checked program that is not a current document definition — the accepted ledger plus the
  cell's own declarations — instead of only the new cell's names. Otherwise a later expression
  cell could not resolve a function declared by an earlier declaration-only cell.
- Live-type agreement compares only definition scopes. Expression-unit scopes have no counterpart
  in a candidate document, and a cell's REPL scopes are not part of the program contract.
- The standalone default cell checker is a `ReplChecker` adapter over `checkReplCell`, because the
  host-checker interface returns a checked result rather than a REPL outcome.
- Cells that call a hosted operation must catch its checked error themselves, as in today's REPL;
  a cell that would suspend for `input`/`key` is refused with `hot-cell-suspends`.

### 3a. Testable CLI run loop — **simple** — **done**

- `src/hot/cli.ts`: `runHotCli` drives a hot session synchronously over `HotStep` with injected
  document loader, watched source/version, line/key input and output. It owns the REPL ledger,
  the reload throttle, the full-reload/REPL-drop confirmations, `:help`/`:reload`/`:status`/`:quit`,
  the key-wait hint and the prompt loop. Pure helpers render outcomes, disagreements and drops.
- Tests: `test/hot-cli.test.ts` — scripted input over the test platform: a body edit is applied
  without restarting the suspended frame; a cell declared and called at a key safe point; a type
  edit asks and Cancel keeps the old definitions; Confirm restarts; a cell fault keeps the
  session; a definitions-only document enters the prompt loop; a plain run returns its status.

Deviations from the sketch above:

- The loop checks the watched file only at `poll` safe points, as specified. A safe point between
  reading a key and resuming does not exist, so the body-swap test passes `pollEvery: 1` and its
  scripted mutation runs on the first key read (not the second): the swap is then applied before
  the suspended `tick` frame recurses, which is what proves the local `count` survived.
- A reload declines with `kept the running program and its prompt cells` when only REPL drops
  were at stake.
- `:status` renders one line (`status: <kind> on <platform> (no entry)`), and `renderOutcome`
  omits a type for a declaration the host checker reports without one.
- A `:reload` during a suspension may full-reload; the loop drops the stale suspension and
  advances the new program instead of resuming the old request.
- An unsupported platform suspension is answered with a checked `host-error`, not a hang.

### 3b. CLI flag wiring and terminal host — **complex** — **done**

- `cli/laminar.ts`: flags, target selection/refusal, file watching (`fs.watch` with debounce, or
  mtime polling), terminal prompt and full-reload confirmation, output routing, and passing the
  `runHotCli` options through.
- `src/hot/cli-host.ts`: terminal input (line and key), default-platform and demo-io host wiring.
- Tests: extend `test/hot-cli.test.ts` (or a CLI test) with a temp source file and real input
  routing: a cell sees live state; a body edit is applied without restart; a type edit asks and
  Cancel keeps old definitions; Confirm restarts; a cell fault keeps the program; poll keeps a
  busy loop interruptible.

Implementation notes (deviations from the sketch above):

- `cli/laminar.ts` gains `--hot-reload`/`--repl` (repl implies hot reload). They are valid only
  with `run`, imply `--target reference`, and reject explicit other targets plus the flags that
  need a compiled target or a project root (`--optimize`, `--sanitize`, `--time`, `--adapter`,
  `-o`, `-- <args>`, `--source-root`, `--published`, `--dependencies`, `--filter`, `--export`,
  `--runtime`, `--ints`, `--concrete`). `--mode` and `--type-errors` are accepted; the hot checker
  defers type errors, as the run commands do, and `--mode` is forwarded where the playground
  checker reads it (standalone and `laminar:default`; bundled platforms follow their own policy).
- `src/hot/cli-runner.ts` (Node-only) replaces the sketched `cli-host.ts`. It mounts the
  document's directory (or the repository `examples` root, when the file lives there) into the
  playground virtual filesystem on every load, so edits to imported modules are re-read. It
  checks through `checkPlaygroundSource` and the prompt checker, and supplies `--no-default-platform`
  as the standalone fallback. `src/hot/node-terminal.ts` holds the blocking line/key reads; the
  CLI and `node-host.ts` now share them instead of each keeping a copy.
- Only `laminar:default` (runtime natives) and `local:demo-io` (the browser foreign hooks with a
  persistent in-memory file store and `LAMINAR_SEED`) have a CLI host; any other explicit
  platform is refused with a named-platform message.
- `--source-root` is rejected for now: the mount root is the document's directory or `examples/`.
- File watching is mtime polling through the phase 3a loop's `sourceVersion`, checked at `poll`
  safe points with its 250 ms throttle; there is no `fs.watch`.
- Tests: `test/hot-cli-runner.test.ts` spawns the real CLI for flag refusal, a definitions-only
  `--repl` session (`f(41)` → `42 : Int`), and an end-to-end `local:demo-io` hot run (disk mount,
  bundled platform check, foreign host). Swap, confirmation, and cell-fault semantics remain
  covered by `test/hot-cli.test.ts`; no asynchronous swap test was added to the spawned-CLI file
  because a blocking terminal and a debounced mtime poll make it timing-dependent.

### 4a. Persistent browser hot worker and driver — **complex** — **done**

- `src/hot/protocol.ts`: `load` carries platform snapshots and an engine; replies carry the
  operation's `request`; document completion reports a `HotProgramOutcome`, whether the document
  is a platform application and its deferred type errors; `reloaded` reports a full reload's
  survivors and drops.
- `web/hot.worker.ts`: one persistent reference session per worker. `load` checks the document
  through the playground checker (cached by source and path, so the first load checks once),
  mounts the browser platform host with its operations and snapshots, and drives the session with
  `advance` at poll safe points. Output is chunked, and a platform event flushes it first.
  `eval`, `swap-check`, `swap-apply`, `reply`, `stop` and `reset` operate on the live session. A
  load replaces the session and bumps a generation so a stale pump timer stops; the worker never
  terminates itself.
- `web/hot-driver.ts`: the React-free client. `start`, `evalCell`, `checkSwap`, `applySwap` and
  `reload`; output appends across cells and is cleared only by start/reload (or Reset); platform
  state and terminal suspensions share the REPL driver's reducers; Stop releases the worker while
  still applying durable platform events.
- Tests: `test/web-hot-worker.test.ts` with the fake-worker pattern. A demo-io tick program keeps
  running while a cell declares and calls a function; output appends; a body swap keeps the
  suspended frame and prints the new body at `n + 1`; a Float parameter is refused with a
  disagreement naming `tick`; a cell fault leaves the program usable; a completing document
  settles with its output; the raw protocol's load/suspension/reply/eval shapes are asserted, and
  a non-reference load fails with the explicit diagnostic.

Implementation notes (deviations from the sketch above):

- Phase 4b below owns the session and UI integration; it replaces the former phase 5. Later
  phases keep their numbers.
- The hot messages live in the transport-neutral `src/hot/protocol.ts` and travel directly over
  `postMessage`; `web/repl-protocol.ts` is unchanged and still serves TS/Wasm. The worker reuses
  `web/browser-platforms.ts` for hosts rather than adding `src/hot/browser-host.ts`.
- The driver's `cell-complete` restores the status it had before the cell (the last `ready` or
  suspension status), so a cell run against a program suspended at a key leaves it suspended.
- A full reload is a fresh worker plus a `load` with `full: true`, as the plan requires. Within a
  worker the platform host is reused when its ID is unchanged, so files survive a raw full load.
- `document-complete` reports `platform` from the checker's own platform flag (the boolean the REPL
  worker passes to `finishDocument`), not from `entry`. The worker posts `exit` after it for a
  finite numeric value; the driver uses `exit` only when no document result has settled.
- The worker test uses `fn twice(n) { n * 2 }` (Laminar values are linear, so `n + n` is a
  use-after-move) and a 60-second `waitKey` so the tick program stays suspended while cells and
  swaps run; the swapped body then prints `step 1` deterministically after one key.

### 4b. Browser session and UI — **complex** — **done**

- `web/repl-session.ts`: hot-aware reload flow: auto swap without restart, proposal kinds
  (`hot` with REPL drops vs `full` with type disagreements), confirmation, active source/scope
  updates without clearing output.
- `web/ReplPanel.tsx` / `ReplPane.tsx`: the popover names disagreeing types/state and says when
  Continue discards state; transcript shows cells as before; status messages for swap applied /
  refused.
- Tests: extend `test/web-repl-session.test.ts` (or the worker test) for the three reload paths;
  browser check for snake (move the game, edit a body, keep score/board) and demo-io files.

Implementation notes (deviations from the sketch above):

- A checked document's scope is carried through the hot protocol as an opaque summary. `src/hot`
  only stores and returns `unknown`; `web/platform.ts` builds `PlaygroundDocumentSummary` with
  `playgroundDocumentSummary`, and `ready`, `swap-checked`, `swapped` and `reloaded` carry it as
  `HotDocumentSummary`. The same helper now supplies `checkPlaygroundDocument`, so `runnable`
  (does `browserPlatform` know the platform?) is reported consistently.
- Explicit Run while a live program exists is a restart: the prepare worker still performs the
  strict check and ledger replay, then `HotDriver.reload` starts a fresh worker. An automatic
  editor edit bypasses the prepare worker and calls `swap-check`/`swap-apply` on the live session.
- `#busy` for a live session is `cell || preparing || hotBusy`. `hotBusy` guards the async
  apply/reload that Continue or an explicit Run starts; the UI blocks the prompt only on
  `cellBusy`, so a cell can be submitted while the program is suspended at input or a key.
- Stop keeps the last hot screen and scope for display: the driver is stopped, unsubscribed and
  disposed but retained as a view, and `state.hot` is false. The next non-hot operation releases
  it. A later Run reuses the same driver with a fresh worker.
- `HotDriverOptions` has no compute timeout (phase 4a), so the session forwards only
  `platformReducer` and `maxOutputChars`; live programs have no wall-clock watchdog.
- The popover keeps the “Continue” label for a `hot-full` restart, and lists the disagreements
  (name, old → new type) plus any dropped prompt cells. A plain proposal (for example an
  explicit Run that drops cells) renders the old text and, when confirmed on a live program,
  restarts it.
- Tests: `test/web-hot-session.test.ts` builds the one-shot and hot worker bundles and drives
  them in-process. It covers the initial live run (status `key`, `hot` true), live declaration
  and expression cells, an automatic body swap (`tick 0` survives, new body prints on the next
  key), a Float parameter disagreement (Cancel keeps the program, Continue restarts with a fresh
  console), a dropped prompt cell (program keeps running), an explicit Run restart (console
  cleared, ledger survivors replayed), and Stop (console/scope retained, later Run resumes a
  live session). Existing `test/web-repl-worker.test.ts` cases still take the one-worker path
  because they pass no `createHotWorker`.
- `bun run format:check` reports a pre-existing, unrelated issue in
  `examples/platforms/stepper/platform/host/wasm/index.html`; every touched file was formatted.

### 6. Compiled TypeScript hot reload — **complex** — **done**

- `src/backends/ts/lower.ts`: optional hot mode emits a definition object keyed by
  definition + scheme fingerprint, resolves `global` call sites through it, accepts an external
  runtime and definition object, and emits a `register` entry that installs the module's
  definitions without running expressions.
- `src/hot/ts.ts`: compile/load/swap for TS; program runtime shared across swaps; a fresh
  scheduler per cell; the same agreement predicate against the current program contract (program
  definitions reachable from live code plus hosted schemes).
- `web/repl.worker.ts`: TS documents and cells run on the live TS runtime in hot mode.
- Tests: `test/hot-ts.test.ts` and the web worker test — body swap keeps a counter; a signature
  change refuses; a cell sees and updates state.

Implementation notes (deviations from the sketch above):

- The helpers live in `src/hot/ts-runtime.ts` (compilation against a caller runtime/table, document
  start, definition registration, cell evaluation) and `src/hot/ts-session.ts` (`TsHotSession`,
  which implements the reference `HotSession` control surface). `web/hot.worker.ts` chooses it for
  `engine: 'ts'`; the protocol, driver and UI are unchanged. The driver still requests
  `reference`; selecting TS hot in the UI is the backend-policy phase.
- Hot emission is strictly gated by `TsOptions.hot`/`registerOnly`; the non-hot path is unchanged.
  A hot module takes `rt` and `__lm_defs` as factory parameters, resolves every program definition
  as `__lm_defs[definitionTableKey(...)]`, and emits `__lm_register(only)`. Hot lowering keeps every
  definition (no entry-reachability pruning) so a REPL cell can call any document definition.
- Self tail calls keep their loop. Each iteration first checks whether the table entry still names
  the running function; after a body swap it delegates the current parameters to the new body, so a
  suspended frame's next iteration runs the swapped code. Live frames still finish the body they
  are already executing.
- Agreement is conservative, not live-tracked: every definition in the current program must still
  exist in the candidate with the same scheme fingerprint. A body edit agrees; a signature change
  or a removal is a `definition` disagreement. Hosted schemes and the platform are compared as in
  the reference session.
- A cell's declarations are compiled against a long-lived REPL runtime and installed in
  `replDefs = Object.create(programDefs)`; its expression then runs on a fresh scheduler runtime
  over that table. Document functions called from a cell keep the live document runtime. A swap
  rebuilds both the REPL table and its runtime and replays the survivors' definitions in order;
  declaration-only survivors are registered lazily by the next expression cell, as in the
  reference session.
- A definitions-only document is hot-compiled without an entry and stays idle; `start` never runs
  expressions, so the worker pumps the entry at the first safe point.
- Tests: `test/hot-ts.test.ts` covers registration/table lookup, register-only filtering, an old
  call site resolving a swapped body, a changed signature creating a second key, and a suspended
  self-tail loop delegating to the new body. `test/web-hot-worker.test.ts` drives the real worker
  bundle with `engine: 'ts'`: a demo-io tick program suspends for a key, declaration and expression
  cells work, a body swap prints the new body after a key while output is retained, a Float
  parameter is refused with a disagreement naming `tick`, and a cell fault keeps the program
  suspended and usable.

### 7. Backend policy, docs and acceptance — **simple** — **done**

- Wasm: `--hot-reload`/`--repl` refused with "not hot-reloadable on this backend"; the web
  reference/hot path falls back to a full reload prompt with the same explicit message. Native
  documented as out of scope with the reason.
- Docs: update the language/playground help, `docs/architecture.md` if it indexes runtimes, and
  the task/plan status. Record the CLI and web verification steps and any scenario that is
  exercised only in the browser.
- Run the acceptance scenarios that have automated coverage; script the rest.

Implementation notes (deviations from the sketch above):

- The web session now treats TypeScript as a live engine: `#hotEligible`, `#hotSwapEligible` and
  the prompt's hot branch accept `reference` or `ts`, and the driver carries an engine through
  `start`/`reload` (default `reference`). The original phase 6 note that the driver still requests
  `reference` is superseded.
- Direct Wasm (and any other non-hot engine) is **never** a silent restart. With a persistent hot
  worker configured, an editor edit on such an engine sets `ReplState.hotUnsupported` and posts
  nothing; Run is the explicit restart and clears it, as does switching back to reference/TS. The
  message is rendered as a `.repl-note`. Sessions without a hot worker keep the old automatic
  reload behavior, so the existing Wasm tests still exercise that path.
- CLI help text names the backend matrix; CLI behavior is unchanged.
- User documentation is `docs/hot-reload.md`; the task's browser-only scenarios are scripted
  below rather than automated.

## Acceptance

The task's six scenarios, mapped to the nearest automated coverage or check:

1. **Web, game.** `test/web-hot-session.test.ts` (reference and TypeScript) runs a demo-io tick
   program, evaluates declaration and expression cells against it while it is suspended at a key,
   then hot-swaps a body edit: the same frame and its local survive and the new body prints on the
   next key while output is retained. `test/web-hot-worker.test.ts` covers the same swap at the raw
   protocol level. The real `snake.lm` has been driven through the same driver: it renders, waits on
   `waitKey`, accepts a cell, and advances on a key. The task's stronger wording — a cell that
   **moves/changes the game state** — is not demonstrable with the current examples: snake keeps
   its board and score in the running loop's locals, which a cell cannot reach, and neither browser
   host holds a program-typed value by reference. A minimal retained-values host (or a file-backed
   demo game) is the follow-up that would demonstrate it.
2. **Web, files.** The demo-io host is asserted in the worker/session tests through console and key
   suspensions, but the Files pane rendering is a manual browser check: a program writes
   `out.txt`, a cell writes another file, and the Files list updates while the console is retained.
3. **Type change.** Automated in both front ends: `test/web-hot-session.test.ts` (a Float parameter
   is a `hot-full` proposal naming `tick`; Cancel keeps the program, Continue restarts with a fresh
   console) and `test/hot-cli.test.ts` (Cancel keeps the old definitions, Confirm restarts).
4. **Cell fault.** Automated: `test/web-hot-worker.test.ts` and `test/hot-session.test.ts` show a
   faulting cell reports an error and the program remains suspended and usable.
5. **CLI server.** Not runnable in-process in this landing: `server.lm` uses `demo-net`, whose only
   host is Go, so the CLI has no Node host for it. CLI hot reload is instead demonstrated with
   `laminar:default` and `local:demo-io` programs on the reference engine
   (`test/hot-cli.test.ts`, `test/hot-cli-runner.test.ts`, and the smoke runs in the phase 7
   verification). Compiled and native backends are out of scope as documented.
6. **Backends.** Automated: reference in the web and CLI suites above; TypeScript in the web
   (`test/web-hot-session.test.ts` and `test/web-hot-worker.test.ts`); Direct Wasm reports the
   explicit unsupported-hot message (raw load refusal in `test/web-hot-worker.test.ts`, and the
   edit note/no-restart policy in `test/web-hot-session.test.ts`). Native C/Go are documented as
   out of scope with the compiled-process reason in `docs/hot-reload.md`.

Final verification (targeted only): the hot runtime/session/CLI/TS/worker suites,
`bun run typecheck`, `bun run web:build`, and `bun run format:check`.

## Risks

- **Evaluator refactor:** the definition-table and poll changes touch the reference hot path.
  Guard with the existing evaluator test files and `LAMINAR_VERIFY_IR=1`; keep the no-link path
  byte-for-byte equivalent.
- **Session/worker state machine:** the persistent worker must not let a cell outlive a swap or a
  stop. Every request is ID-tagged and a swap is only committed at a poll point.
- **TS emitter:** emitting a table for hot mode can perturb generated-code tests; gate it strictly
  behind the option, and run the TS backend tests (`test/ts-*.test.ts`) plus a generated-code
  snapshot check.
- **Over-conservative agreement:** a changed signature of any live definition refuses the swap.
  That is the safe default; refine with reachability only if it proves annoying in practice.
