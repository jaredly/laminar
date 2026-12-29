# Hot reload: natural next steps

Follow-up to [hot-reload-live-repl](../done/tasks/hot-reload-live-repl.md), which landed reference hot reload in
the browser and CLI, and compiled TypeScript hot reload in the browser. The user-facing description
is [docs/hot-reload.md](../hot-reload.md); the implemented design and acceptance mapping are in
[docs/done/hot-reload.md](../done/hot-reload.md).

This brief covers the next three steps, in recommended order:

1. **Compiled TypeScript in the CLI** — the existing TS engine, wired into `--hot-reload`/`--repl`.
2. **A compiled-backend control channel** — the shared machinery any out-of-process target needs.
   Done for C and Go (see below).
3. **C native, then Go (or Wasm instead of Go)** — the emitter/runtime work for each, with an
   honest recommendation about which is worth doing. C and Go are done; Wasm remains.

**Status.** C and Go hot reload from the CLI is done: `laminar run app.lm --hot-reload --target
native` and `--target go`. See [docs/hot-reload.md](../hot-reload.md#compiled-programs) for what it
does and its limits. That includes platforms of ABI 3 (item 4). TypeScript in the CLI (item 1) is done:
`--hot-reload` and `--repl` take `--target ts`. Still open: `--repl` attached to a compiled program
(`laminar repl --target native` and `go` run cells without one), and Wasm (item 3).

The first is a small, self-contained landing. The others are runtime projects; the ordering below
is a recommendation, not a settled decision.

## 1. TypeScript hot reload in the CLI — small

**Done.** The text below is the original brief.

### Current state

- The browser already has a full compiled-TS hot engine:
  [`src/hot/ts-session.ts`](../../src/hot/ts-session.ts) implements the same `HotSession` surface as
  the reference session, and [`src/hot/ts-runtime.ts`](../../src/hot/ts-runtime.ts) compiles hot
  modules against a shared runtime/definition table, runs cells on a fresh scheduler, and decodes
  results.
- The CLI loop (`src/hot/cli.ts`) is engine-agnostic: it drives `HotStep`s and an injected
  `HotCliHost`. But `src/hot/cli-runner.ts` always constructs the reference session, and
  `parseArgs` refuses any `--target` other than `reference` when `--hot-reload`/`--repl` is set.
- The CLI already has a Node body for `local:demo-io`
  (`demoIoForeign` for the reference evaluator; `demoIoHostOperations` is the compiled-TS host
  record) and needs no browser.

### Work

- Accept `--target ts` with `--hot-reload`/`--repl` (and keep `reference` as the default when no
  target is given). Update the usage text and the target-refusal message. `--target native`, `go`,
  `wasm`, `js`, `linear` stay explicitly unsupported until their own task.
- Let `runHotCli` take a session factory (or an engine) instead of constructing the reference
  session directly. `cli-runner` selects `createTsHotSession` for `ts` and supplies:
  - `hostOperations`: `demoIoHostOperations(stdout, files, { suspend })` for `local:demo-io`; an
    empty record for `laminar:default`, whose console operations compile to TS runtime natives (the
    browser path already demonstrates this);
  - `hostOperationsMap`: `checked.hosted?.hostOperations` from the loader;
  - the same stdout and terminal loop as now.
- The loader already returns `hosted.operations`; add the `hostOperations` map to the TS path. The
  document summary and cell checker are engine-independent.
- Keep the existing agreement behavior: TS agreement is conservative whole-program (any changed or
  removed definition asks for a full restart), unlike the reference engine's liveness proof. State
  that in the CLI messages/help, or leave the popover wording engine-neutral (it already says the
  types disagree).
- Platform scope for this task: `laminar:default` and `local:demo-io`, matching the reference CLI.
  Other `ts-node` platforms (`async-cli`, `portable-cli`) have no in-process Node host record yet;
  they stay refused with the platform message. `demo-net` still has no Node host.
- Tests:
  - a CLI TS tick program on `local:demo-io`: initial run, live declaration/expression cells, a
    body swap that keeps the suspended frame, and a parameter-type change that asks to restart;
  - `--target ts --repl` on a definitions-only program;
  - `--target native --repl` still refuses, now naming the targets that work;
  - `bun test ./test/hot-cli.test.ts ./test/hot-cli-runner.test.ts` plus the TS hot suites.
- Rough size: one phase, mostly wiring and tests. No emitter or runtime changes expected.

### Acceptance

The CLI scenarios already used for the reference engine work identically with `--target ts`:
a running demo-io program takes a live cell, a body edit hot-swaps without losing its locals, and a
type change offers a full restart.

## 2. The compiled-backend control channel — medium, design first

**Done for C and Go.** The channel that was built is smaller than the protocol sketched below: one
inherited descriptor (`LAMINAR_HOT_FD`), a line `load <version> <path>`, and the replies `loaded` and
`failed`. There is no `eval`, `status` or socket, and no REPL over it yet. Remaining work: a REPL
client for compiled programs, which needs the protocol above.

All remaining targets are **out-of-process**: a compiled program owns its own memory and has no
in-process evaluator or definition table. Sharing the CLI loop with them requires a channel, not
just a new session:

- The program is built with hot support and opens a **local** control endpoint (a Unix socket, a
  pair of inherited pipes, or a framed stdin/stdout protocol). It must be explicitly enabled at
  build/run time; there is no ambient listener.
- The program polls the endpoint at safe points (the same poll hook the reference/TS engines use),
  applies a pending definition swap, and drains queued cells. A platform blocked in
  `getInput`/`waitKey`/`accept` must poll while it waits, which is a change to the platform hosts,
  not just the generated code.
- The protocol should reuse [`src/hot/protocol.ts`](../../src/hot/protocol.ts): `load`, `swap-check`,
  `swap-apply`, `eval`, `reply`, `status`, `stop`, plus output/platform events. The CLI side is a
  remote `HotDriver` over the socket; the existing REPL loop and proposal flow stay.
- **Definition table in generated code.** Direct calls must indirect through a table keyed by
  definition identity and signature fingerprint, exactly as the TS hot emitter does. Old table
  entries stay alive for suspended frames; a changed signature gets a new key and a full-reload
  prompt. This is the same model, implemented per backend.
- **New code delivery.** A compiled backend needs new machine code, not just new function values.
  The realistic options are:
  - build each edit into a shared object and `dlopen`/`LoadLibrary` it, resolving versioned
    symbols and patching table entries (C);
  - build a Go plugin and `plugin.Open` it (Go — see the caveats below);
  - compile a new Wasm module and share the instance's linear memory (Direct Wasm).
- **State and agreement.** Program state lives in the process and survives a swap. A type change
  that a live value depends on is a disagreement: name it and require a full restart, as today.
  Platform host state is untouched by a program swap; a platform-code change is always a full
  reload.
- **Safety.** A REPL attached to a running server is remote code execution for anyone with the
  socket/terminal. Keep it local-only and opt-in; restrict socket permissions; document it.
- **Failure modes.** A build failure applies nothing; a symbol/ABI mismatch refuses with the
  diagnostic; a target without hot support fails explicitly, never silently diverges.

Deliver this as a design plan before implementation, with the per-target matrix and the exact
socket/handshake shape. The reference/TS sessions already model the protocol; the new part is the
transport and the dynamic-code story.

## 3. C native, then Go — or Wasm instead of Go

**Done: C native and Go.** Both are in [docs/hot-reload.md](../hot-reload.md#compiled-programs). The
text below is the original brief, kept for the reasoning. Wasm is still open.

### C native — recommended first compiled target

C is the most tractable compiled target:

- The C emitter already emits direct calls; add a hot mode that indirects through a table of
  function pointers (the TS emitter's `hot` option is the model). A separate “registration”
  compilation installs a version's definitions under its fingerprints.
- Build each edit into a position-independent shared object (`-shared -fPIC`; `.so`/`.dylib`),
  `dlopen` it, resolve the generated registration entry, and patch the live table. Old frames keep
  old pointers; later calls take the new entry when the fingerprint matches.
- Reuse the boundary/host layer for `laminar:default` and `demo-io`; the host must own the control
  socket and poll while it blocks.
- ABI: function pointer signatures and representations must be identical across edits. That is
  exactly what the agreement predicate checks. Everything is process-local, so there is no wire
  serialization for live values.
- Toolchain/platform: macOS and Linux differ in `dlopen` details and library suffixes; Windows
  needs `LoadLibrary`/`GetProcAddress`. Start with one platform (Linux or macOS) and document the
  others.
- Rough size: large. Emitter hot mode, generated runtime/table, dynamic loader, control socket,
  host polling, CLI remote driver, tests. Worth a design plan and staged phases.

### Go — later, and only with an explicit plugin decision

Go is *harder* than C, not easier:

- `plugin.Open` is supported only on Linux, macOS and FreeBSD; it is not on Windows.
- A plugin must be built with the same Go version and (broadly) the same build flags as the host;
  a mismatch fails to load. That is a real deployment constraint for an editor-driven workflow.
- Types and symbols across plugins are fragile; a plugin cannot be inspected or versioned the way
  a C symbol can. cgo makes the story worse.
- Alternatives are not hot reload: re-exec with state transfer (state must be serialized and
  restored; platform host state survives only if the host owns it) or embedding an interpreter
  (different semantics).

If Go is required, scope it to Linux/macOS with a pinned toolchain, document the constraints, and
gate it on the C control-channel design. Otherwise, declare Go out of scope again with this reason.

### Wasm instead of Go — a reasonable second target

Direct Wasm is in-process and has a natural version story: compile a new module, share the live
linear memory and imported host, and install the new module's function table. That avoids
`dlopen`/plugin portability problems and covers both the Node CLI and the browser. If the goal is a
second compiled target rather than native binaries specifically, Wasm is likely a better next step
than Go. The current browser Direct Wasm runner is the starting point; the CLI has a direct-Wasm
runner too.

## 4. C and Go platforms of ABI 3

**Done.** A platform of [ABI 3](../host-invariants.md) hot-reloads, `game-2d` included. An edit that changes what the
running host was compiled against asks for a restart. See
[hosts that hold the program's values](../hot-reload.md#hosts-that-hold-the-programs-values).

What it took, beyond comparing `LM_ABI_FINGERPRINT` and `LmAbiFingerprint` of both versions:

- **The fingerprint says how functions are called** (`src/concrete-ir/callable-structure.ts`). The C header has only
  `lm_code` pointers, so the way that an entry of a function's record takes its arguments could change with the same
  header.
- **Slots say it too**, on every ABI. The id of a nominal type does not change when the record of a function in it
  does, so a new version could have read such a value of an old one wrongly.
- **Bodies no longer decide how a lens on a tuple is passed** in a build for hot reload (`replaceable`). Before, an
  edit of one body could change the record of every function of the type.
- **No call assumes that it knows all functions of a type.** If the only function of a type was a native one, calls went
  straight to it, also for a function that an older version had made.
- **On Go** a module declares the published types itself, because the fields of a function are not exported.
- **On C** `hot.c` calls `read`, `write` and others, which an application could define. Their names are reserved now.

Tested by `test/boundary/hot-reference.test.ts`, on C under AddressSanitizer and UBSan. `game-2d` was run without a
window and with a stand-in for SDL2, not with SDL2 itself.

## A convincing browser demonstration — small, worth doing early

The playground has only two browser hosts: `laminar:default` (console output) and `local:demo-io`
(console, files, random, input/keys). Their capabilities for showing hot reload are uneven:

- **`demo-io` is the demonstration host.** The real `snake.lm` runs through the hot driver: it
  renders its board, waits on `waitKey`, accepts a cell, and advances on a key; editing a helper
  body keeps the running loop's locals. Demo-io files let a cell read and write host state while
  the program runs.
- **`laminar:default` is only a minimal demo.** It has no input, so ordinary programs finish
  immediately. A deliberately busy loop stays live and can take a cell or a body swap at a poll
  yield, but there is no interactive or host-held state to show.
- **The gap.** Neither host holds a *program-typed value by reference*, and snake/guess keep their
  state in loop locals. So a cell cannot "move the game" or change a score; the task's strongest
  acceptance wording is not demonstrable yet.

Two small options, in increasing effort:

1. **A file-backed demo game on `demo-io`.** A game whose board/score lives in a demo-io file: the
   loop reads it each tick, a cell writes it, and the next frame shows the change. This needs no new
   host and demonstrates a cell changing live-visible state. The type-disagreement case can change
   the file's record type.
2. **A minimal retained-values browser host.** Register a host for the existing
   `examples/platforms/retained-values` package (or a smaller fixture): it retains a `Model` by
   reference, exposes hosted operations to read/update it, and a cell calls one. This is the honest
   demonstration of "host-held typed state" and of a type change forcing a full reload. It is a
   small version of the tea-ui/image-draw work, and it validates the boundary story the main task
   assumed.

Do 1 if the goal is a quick acceptance demo; do 2 if the goal is to exercise the typed
host-held-state contract.

## Suggested order

1. **TypeScript in the CLI** (small): finish the engine matrix that already exists.
2. **A convincing browser demo** (small): a file-backed game on demo-io, or a minimal
   retained-values host. This closes the gap between the automated tick program and the task's
   "a cell changes the game" wording.
3. **Compiled control channel design** (design only; done for C and Go, see above): protocol over a local socket/stdio, poll
   hook in platform hosts, definition table in generated code, dynamic-code loading per target.
4. **C native** on one OS (large): done. It is tested on Linux only; macOS is not tested.
5. **Wasm** (medium/large) or **Go** (large, constrained): Go is done; Wasm remains open.

## Open questions

- Is `--target ts` the right selector for the CLI, or a separate `--engine ts` flag? (`--target`
  already means the execution backend, so it seems natural.)
- For TS in the CLI, is `local:demo-io` + `laminar:default` enough for this step, or should
  `async-cli`/`portable-cli` get in-process Node host records too?
- For compiled targets, is a Unix-socket control channel acceptable, or should the REPL attach only
  over the process's stdin/stdout? (Stdio is simpler and works with pipes; a socket is easier to
  attach to an already-running process.)
- C first on which OS, and is Windows support required?
- Is Go actually required by a user-facing workflow? If not, Wasm is the better second compiled
  target.
- Should a compiled hot build refuse `--optimize`/`--sanitize` (their output is not stable across
  edits), or can a swap carry over the same flags? (Likely refuse changes mid-session.)

## Acceptance for the whole follow-up

- `laminar run <file> --repl --target ts` behaves like the reference CLI: live cells, body swaps,
  and a type-change restart prompt.
- A compiled target that is not implemented fails with an explicit “not hot-reloadable on this
  backend” diagnostic and never silently restarts.
- A compiled target that is implemented passes the same scenarios as the reference engine on its
  supported platforms: a game receives a cell, a body edit keeps state, and a type change asks for
  a restart.
- The CLI and browser remain thin clients of one protocol; no third semantics.
- `docs/hot-reload.md` gets the expanded backend matrix and the local-only/security note for the
  compiled control channel.

## Plan

The C and Go parts are planned in [hot reload for C and Go](../done/hot-reload-compiled.md).
