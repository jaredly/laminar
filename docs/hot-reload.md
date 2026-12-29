# Hot reload and the live REPL

Hot reload replaces top-level definitions in a **running** Laminar program. The program keeps its
platform host state (files, a board, a score, a counter) and its retained values; only the code
that later calls or iterates through a changed definition changes. The REPL uses the same runtime:
a prompt cell is checked and run against the live program and its host, not against a fresh copy.

The design and phase history are in the [hot-reload plan](done/hot-reload.md). The C and Go design
is in [hot reload for C and Go](done/hot-reload-compiled.md). A browser page is updated by a different
mechanism, `laminar dev`, described [below](#browser-pages-laminar-dev).

## Enabling it

**Playground.** Choose **Reference interpreter** or **Typescript** in the Backend selector, then
Run a document with an entry. The program keeps one worker and one runtime: prompt cells attach to
it, and editing the source hot-swaps it. **Direct Wasm** has no hot reload; an edit shows a note
and only Run restarts the program (see the [support matrix](#backend-support) below).

**CLI.** Two `run` flags, and a `repl` command ([below](#laminar-repl)):

```sh
bun cli/laminar.ts run game.lm --hot-reload   # watch the file and swap, no prompt
bun cli/laminar.ts run server.lm --repl       # the same, plus a terminal REPL
bun cli/laminar.ts run game.lm --hot-reload --target native   # compiled C, no REPL
bun cli/laminar.ts run game.lm --hot-reload --target go       # compiled Go, no REPL
```

`--hot-reload` runs in process with the reference evaluator by default, or with compiled TypeScript
with `--target ts`. It also takes `--target native` (C) or `--target go`, which run a compiled
program; see [compiled programs](#compiled-programs). `--repl` implies `--hot-reload` and needs the
reference or TypeScript target; a compiled target is refused with the reason. Headerless programs
and `app { pf: platform "laminar:default" }` use the bundled host; `local:demo-io` (the browser
platform's file and console operations on Node) and `local:text-game` (a frame loop on the timed
terminal reader) are also available. For the in-process targets, other explicit platforms are refused
because no Node host exists for them (for example `demo-net`). Compiled runs take any platform.
When a text game asks for a frame, the CLI waits on the
terminal for that frame's window (or for a key when `fps = 0`) and repaints one complete frame in
place; editing `display` or `fps` applies on the next frame without restarting the game. A game
owns the terminal, so its REPL runs [in another one](#a-repl-in-its-own-terminal).
Hot mode always uses the platform the program's own header selects; the `--platform` compiler
parameter is refused by hot mode. A cell goes on over further lines, shown with `...>`, while a
bracket, string, comment or operator is open, or it ends in a signature; a blank line submits it as
it is. `:help`, `:reload`, `:status` and `:quit` are available, and `:reload` re-reads the entry file
immediately.

With `--target ts` the engine is the playground's TypeScript one. It asks for a restart when any
definition is changed in type or removed, live or not, and it has no poll yields: a swap or a cell
waits until the program next asks its host for something.

### `laminar repl`

```sh
bun cli/laminar.ts repl                            # a prompt with no program
bun cli/laminar.ts repl app.lm                     # run --repl, staying open after the program ends
bun cli/laminar.ts repl app.lm --target go         # cells over app.lm's declarations, in Go
```

`--target` takes `reference` (the default), `ts`, `wasm`, `native` (or `c`) and `go`. `reference`
and `ts` can attach to a running program. With `wasm`, `native` or `go`, or with no file, each cell
is compiled and run from scratch on top of the declarations accepted so far, and a file's program is
not run. With no file a cell sees the default platform, so `Console` works on every engine. C needs
`clang` on the PATH, and Go needs `go`.

| Engine | Attaches to a program | Platform hosts (`demo-io`, `text-game`) | A cell that never ends stops after |
| --- | --- | --- | --- |
| `reference` | yes | yes | 1,000,000 evaluator steps |
| `ts` | yes | yes | 1,000,000 calls and loop turns |
| `wasm` | no | no | 10 seconds (20 in the playground) |
| `native` | no | no | 10 seconds |
| `go` | no | no | 10 seconds |

The engines answer the same cells the same way (`test/repl-engines.test.ts`), except that `ts`
refuses integers past 2^53 (its default integers are doubles), and only `reference` and `ts` can
show a function value.

### A REPL in its own terminal

A platform that reads or draws on the terminal itself sets `"usesStdio": true` in its
`platform.json`, as `local:text-game` does. `--repl` then leaves that terminal to the program: it
prints a command to run in a new terminal, and the program starts when the REPL attaches.

```
$ bun run laminar run examples/platforms/text-game/apps/snake-game.lm --repl
local:text-game uses this terminal, so the REPL needs its own. In a new terminal, run:

  bun /path/to/cli/laminar.ts attach /tmp/laminar-repl-x1y2z3/repl.sock

The program starts when the REPL attaches.
```

- Prompt output, reload messages and restart questions go to the REPL. There is no `:` escape in the
  program's terminal: every key belongs to the program.
- Cells run while the program waits for a frame, at any `fps`, and at poll yields.
- Ctrl-D detaches and leaves the program running; the same command attaches again. `:quit` ends the
  program. One REPL may be attached at a time.
- `laminar attach` also takes piped lines: `echo 'fps' | laminar attach <socket>`.
- A restart question pauses the program until it is answered. With no REPL attached the answer is no.
- Only frame waits can be interrupted. While a program is blocked reading a line or a single key
  from stdin, cells wait until that read returns.

Nothing runs in hot mode unless it is selected: the playground backend choice or the CLI flag. The
only listener a reference run creates is the Unix socket of a REPL in its own terminal. A compiled
run has only the inherited channel described in [compiled programs](#compiled-programs).

## What a hot swap does

A hot program resolves every top-level definition through a **definition table** keyed by the
definition's identity and a fingerprint of its scheme type (argument and result types, `needs`,
`throws`; effects are ignored, and quantified variables are alpha-normalised).

- A body edit with the same types is applied at the next safe point (a host request, or a poll
  yield in a busy loop). The running program is not restarted.
- Platform host state and retained program values survive the swap.
- An **in-flight frame finishes the body it is already running**; later calls and later iterations
  of a self tail call resolve the new entry. A frame suspended in `getInput`/`waitKey` is live
  state and survives the swap.
- Old table entries are **retained for the session**, so a suspended frame or an old closure keeps
  resolving the code it was compiled against. There is no collection in this landing; the table
  grows by at most one entry per changed definition per edit.
- Changing platform code (its manifest or hosted operation schemes) is always a **full reload**,
  never a swap.

## The REPL as a live client

- A cell is checked against the current document plus the accepted prompt ledger, then its
  expression runs against the live tables and the live platform host. A cell that calls a
  function which mutates host state (a game board, a file map) changes what the platform pane
  shows.
- Cell output **appends**. Submitting a cell never stops the program and never clears the console;
  only Run, a full reload, or Reset clears it.
- A cell may call hosted operations that complete synchronously. It **cannot wait for input or a
  key** while the program owns input; that is refused with a diagnostic instead of hanging or
  restarting the program.
- A cell fault is reported on the cell and leaves the program running.
- A cell can call program definitions, hosted operations and files, but it **cannot reach the locals
  of a running frame**. A game that keeps its board and score in a loop (`snake.lm`) keeps them
  across a swap, but a cell cannot read or change them; that needs the state to live in host-held
  values or in host state (see the next-steps task).

## Type disagreement

A swap is refused when a live definition's scheme fingerprint changed, when a value type a live
frame depends on no longer occurs, or when a hosted operation's scheme changed. The confirmation
names each disagreement (definition, old type → new type):

- **Cancel** keeps the running program, its state and the old definitions.
- **Continue** performs a **full reload**: a fresh runtime starts the new document and discards the
  running program's state. Surviving prompt declarations are replayed; prompt cells that no longer
  check are listed and dropped with the same confirmation.

In the CLI the disagreements are printed and the prompt asks `Restart and discard state? [y/N]`;
anything other than `y`/`yes` cancels and keeps the old definitions.

## Browser pages: `laminar dev`

`laminar dev` serves a `ts-browser` application to a page on this machine. Each save is built as a
new *generation* of the program. The page then swaps to it when it can keep its values, and reloads
when it cannot. The design is in the [browser dev server plan](done/browser-dev-server.md). The host
side is in the [platform author guide](platform-author-guide.md#hot-swap-under-laminar-dev).

```sh
bun cli/laminar.ts dev examples/platforms/tea-ui/apps/counter/main.lm
```

```text
built generation 1
serving http://127.0.0.1:5180/
```

- `--port <n>`: serve on exactly this port (0 picks a free one). Without it the server uses 5180,
  or the next free port up to 5199. A port given explicitly that is in use is an error.
- `--page <file.html>`: serve this HTML in place of the platform's page, at the same URL. With neither
  this nor a page in the platform, the command stops before serving and says so.
- `--no-cache`: check without the on-disk item store, as for the other commands.

`laminar dev` builds `ts-browser` only. Other backends are listed in the table below.

**What swaps.** A build swaps when every value the page holds means the same to it. The *swap key*
(`src/dev/swap-key.ts`) covers the adapter's exports and hosted operations, the layout of every type
they reach (opaque types included), the generated declarations a host imports, and the files that are
not Laminar code. Function bodies, private helpers and `view` text can change freely.

**What reloads.** A build reloads the page when the key differs, and the terminal says why:

- the host, the page or the platform changed: a TypeScript file of the host, the page, `platform.json`,
  or another non-Laminar file of the platform;
- the types that the host sees changed: a field added to `Model`, for example, or a changed export or
  hosted operation. A doc comment on a field of such a type reaches the generated schema, so editing one
  reloads too;
- a program of this platform runs from the start: ABI 1 and 2 programs have no generations, so each
  build reloads;
- it is not known what a page may keep, with the reason after the colon.

**What keeps state.** On a swap the page keeps the values the host holds (in tea-ui, the model), and the
host repaints from them in its `onSwap` listener. On a reload the page starts again, except that a host
which saved its state with `hot.preserve` gets it back as `hot.restored`, once. A reload made by hand
starts fresh. tea-ui starts from `init` when its saved model no longer loads.

**Errors.** A change that does not build (a syntax error, a type error, or a build the server refuses)
is printed in the terminal. The page keeps running the last build that worked and shows the diagnostics
in an overlay. The overlay goes away when a build succeeds. Escape or its button hides it, and it stays
hidden until its text changes. Until the first build succeeds, the page shows only the overlay. Unlike
`run` and `build`, `laminar dev` checks types strictly, so a type error stops the build rather than
waiting to trap.

**Host type errors.** After a build whose host files or generated declarations changed, the host's
TypeScript is checked with the pinned `tsc` (`noEmit`, `isolatedModules`). Its errors go to the terminal
and to the overlay, which says the page still runs. They never reload a page, and a later clean check
removes them.

**Generated files.** Each build writes its `laminar_generated/` declarations into the platform package,
as `build` does, so that editors and `tsc` resolve a host's imports without a build. The package's
`program.ts` receives the page's facade rather than the program. If you check those files in, `laminar dev` changes them; `laminar build` writes the program back. A bundled or locked package is not written.

**Serving.** The server listens on `127.0.0.1` only. It answers a request only when the `Host` is
`127.0.0.1` or `localhost` with its port, and the page's WebSocket only when the `Origin` is the same.
It serves from memory, and only what the last build produced: the platform's TypeScript modules (types
removed), the page, the assets the assembly declares, and the generated modules. Any other file a host
imports, such as JSON or CSS, is not served unless it is declared as an asset. The last eight
generations are kept, for a page that is one build behind.

## Backend support

| Backend | Playground | CLI |
| --- | --- | --- |
| Reference interpreter | hot swap and live REPL | `--hot-reload` / `--repl` (in process) |
| Compiled TypeScript | hot swap and live REPL | `--hot-reload` / `--repl` with `--target ts` (in process) |
| Compiled TypeScript in a browser page (`ts-browser`) | not applicable: the playground has its own worker | `laminar dev` swaps a build the page can keep, and reloads otherwise |
| Direct Wasm | no hot reload: the edit shows the explicit note, Run restarts | not hot-reloadable; `laminar repl` cells |
| Direct Wasm in a browser page (`wasm-direct-browser`) | not applicable | not served by `laminar dev`, which builds `ts-browser` only |
| Native C | not in-browser | `--hot-reload --target native`; `laminar repl` cells, not attached |
| Go | not in-browser | `--hot-reload --target go`; `laminar repl` cells, not attached |

Native C and Go are supported from the CLI. Each edit is compiled as a new version and loaded into
the running program; see [compiled programs](#compiled-programs). A compiled program has no
in-process evaluator, so `--repl` needs the reference or TypeScript target. Direct Wasm is not supported in this
landing; asking it to swap reports that it cannot, and never silently restarts the program.

## Compiled programs

`run --hot-reload --target native` (C) and `--target go` run the program as a process of its own. A
harness in the CLI, in `src/hot/compiled/`, watches the sources, checks each edit as a whole
program, compiles it, and has the running process load the result. Nothing is compiled per
definition: each version is the whole program.

### How an edit is loaded

- The harness polls the modification times of every source file in the checked module graph, and
  of the platform's files, every 250 ms.
- The host, the running executable, is built first with the generated program, its bindings and
  the platform host. Each new version is built beside it: as a shared object `hot/v<n>/module.so`
  (C), or as a Go plugin from `laminar_generated/hot/v<n>/program.go` (Go).
- The binary has a control thread (C) or goroutine (Go). It reads `load <version> <path>` on an
  inherited descriptor, loads the module with `dlopen` or `plugin.Open`, and replies `loaded` or
  `failed`.
- Publication is one atomic store per table. In C, the thread publishes a complete table with one
  store. In Go, it builds a table for each live instance and stores each one atomically, after all
  the tables are ready. A new table keeps the entries that only older versions have, so code that
  is still running can call them.
- Calls go to the newest version. Every replaceable function first reads the table. If its slot holds
  another function, it returns that function's result for the same arguments. So an in-flight
  self-tail loop runs the new code from its next pass, and other calls run it from the next call.
  Function values and host entries are forwarded the same way.
- A program that blocks in `getInput` or while it waits for a frame needs no change. The control
  thread publishes the swap while the program waits, and the new code runs at its next call. Platform
  hosts need no change, and any platform works.
- State is kept: heap values, host state, the terminal, and the globals of the platform host.
  Old modules are never unloaded.
- For a small program on `demo-io`, an edit is in use about 0.55 s later with C and 0.9 s with Go.
  Both times include the poll interval.

### Rejected edits and restarts

- An edit with **type errors** is rejected. Unlike the reference engine, the compiled harness does
  not defer them: a deferred error traps, and a trap would end the process and lose its state. The
  first version defers errors as `run` does.
- A syntax error, an import error, a failed build or a failed load is rejected too. The harness
  prints `reload rejected:` with the diagnostic on stderr. The program keeps running with its
  old code.
- An edit is also refused when it disagrees with the running version. The harness names each
  disagreement. A disagreement is one of these:
  - a definition the running program has is gone, or has another type;
  - a nominal type that both versions have changed its constructors or payloads;
  - a slot of the same instance changed its ABI, or how the functions in its arguments or result are
    called;
  - the [interface that a host of ABI 3 was built with](#hosts-that-hold-the-programs-values) changed;
  - the hosted operation schemes, generated bindings or host files of the platform changed.
- With a terminal on stdin and stderr, the harness stops the program (`SIGSTOP`), prints the
  disagreements, and asks `Restart and discard state? [y/N]` on the terminal. Only `y` or `yes`
  restarts. A restart builds the new program first, then ends the old one, and the state is lost.
  Any other answer keeps the running program and its old definitions. The terminal is reset after
  the question.
- Without a terminal, the harness prints the disagreements and keeps the running program. The
  message asks you to run the command again to use the edit.

### Hosts that hold the program's values

A host of [ABI 3](platform-author-guide.md#passing-values-by-reference-on-c-and-go-abi-3), such as that of
`game-2d`, works on the program's own structs and keeps them between entries. It was compiled for their
layouts, so an edit that changes one asks for a restart. All other edits swap, and the host needs no change.

- **The check** compares the fingerprint of the published interface (`LM_ABI_FINGERPRINT`,
  `LmAbiFingerprint`) of the running version and the new one, before the C or Go compiler runs. It covers the
  signatures, the layout of every type that crosses with all that it holds, and how the program calls each
  function that the host may hold. If they differ, the message names the type, such as `State`.
- **No type has to change for that.** The record of a function has an entry for the calls of its type. If
  nothing called functions of a type that an opaque type hides, the first call adds the entry. The
  message then names the function type.
- **Bodies are free.** In a build for hot reload a lens on a tuple is always passed as one pointer.
  An ordinary build decides that from the bodies of all functions of the type, so there an edit of a body
  could change how a function is called.
- **Values of an older version stay valid**, constants too, because their code and data are never unloaded.
  The host can go on reading, sharing, copying, lending and dropping them.
- **A function that the host keeps runs the body that it was made with.** What that calls by name is
  new, as in any running frame. A host that asks for its view again after each update gets new functions
  then. One that keeps a handler goes on with the old body.
- **What the host has read stays as it was.** `game-2d` reads `width`, `height`, `title` and `fps` once, when it starts.

### Options, output and exit status

- Accepted with `--target native` or `go`: `--optimize`, `--source-root`, and program arguments
  after `--`.
- Refused with a compiled target: `--repl`, `--sanitize`, `--time`, `--platform`, `-o`,
  `--specialize-lenses`, `--ints`, `--runtime`, `--export`, `--concrete`, `--published`,
  `--dependencies` and `--filter`.
- The program's stdin, stdout and stderr are the harness's. Harness messages go to **stderr** and
  start with `[hot]`. Stdout belongs to the program.
- The harness exits with the program's exit status. A program that a signal ended exits with
  128 plus the signal number. `SIGINT`, `SIGTERM` and `SIGHUP` sent to the harness are passed to
  the program, and a signal that arrives during a restart decides the exit status.
- If the first version cannot be built, the command reports the error and does not start a program.

### Requirements

- Linux or macOS. Windows is refused with a message. macOS is not tested.
- `native`: the C toolchain that `--target native` uses.
- `go`: Go 1.24 or later, cgo and a C compiler. Plugins are loaded with the C library, so a C
  compiler is needed for both the host and the modules. The same Go toolchain must be used for the
  whole session. A Go that is too old, or a missing C compiler, is reported before the program starts.

### Limits of compiled programs

- Old modules are never unloaded. Memory grows by one module for each swap.
- C: a constant whose builder traps ends the program at load, as it does at startup. Go builds a
  constant of a new version when it is first read, so it traps then.
- C random state restarts on a swap, because it is a function-local static. Go's random state goes on.
- An edit that imports a file which does not exist yet is rejected. It is tried again when a watched
  file is saved, not when the missing file appears.
- SIGINT sent to the harness alone, while a terminal with Ctrl-C enabled runs a program that handles
  SIGINT itself, is taken for Ctrl-C and not passed on. SIGTERM always is.
- Go needs version 1.24 or later, cgo and a C compiler in hot mode, and the same Go toolchain for the
  whole session. Without a new enough Go or a C compiler the command says so and ends.
- Go: while the harness is attached, a program whose tasks all wait for each other hangs. The Go
  runtime does not report `all goroutines are asleep - deadlock!`, because the control goroutine
  waits for input.
- Go: a task that waits in `Channel.recv` when the type of the messages changes ends the program
  with a panic if it is then sent one of the new type.
- Compiled programs have no REPL.

## Safety

- Hot reload and the REPL are **local and explicitly enabled**: a playground backend choice or a
  CLI flag. There is no ambient listener.
- A REPL in its own terminal is served on a Unix socket in a new directory that only the current
  user can enter. Both are removed when the program ends, unless a signal kills it.
- In the browser, the program runs in a worker on the page; nothing is exposed to the network.
- Otherwise the CLI's REPL reads and writes the process's own terminal (stdin/stdout), which a
  program's output and the prompt share.
- A REPL attached to a running server is a remote-code-execution surface for anyone with access to
  that terminal. Do not expose an interactive `--repl` session to untrusted users.
- A compiled run has one channel: an inherited descriptor (`LAMINAR_HOT_FD`) that only the harness
  holds the other end of. There is no listener and no socket path. The program serves nothing
  unless that variable is set and names a valid descriptor, and it closes the descriptor on exec.
- Anyone who can write to that descriptor can make the program load any shared object or plugin
  that they name. Treat it like the REPL.
- A build without `--hot-reload` contains none of the control code. The C and Go runtime files are
  written only for hot builds.

## Limits and known issues

- A REPL definition may **not shadow** a program definition, and two cells may not declare the same
  name. Reset the session to start over.
- REPL definitions are stored as source fragments and **re-checked** after a program swap. A
  fragment that no longer checks is dropped only after confirmation.
- A running frame keeps its own body. A swap changes what the next call or the next iteration
  runs, not code already executing.
- Old definition-table entries are retained for the life of the session (see above).
- Full reloads discard live state, including platform-host state that lives only in the program's
  runtime; durable platform state represented by the host (for example demo-io's file map) is
  preserved by the platform snapshot.
- The CLI watches the **entry file** with mtime polling (checked at safe points, throttled to about
  250 ms). Imported modules are re-read when a load or swap happens, but editing a dependency alone
  does not trigger a reload.
- A program has no step limit, in hot mode or a plain `run`; only a prompt cell does.
- A busy loop has no host request to pause on; hot mode inserts poll yields (every 1,000 evaluator
  steps by default), so a swap applies at the next yield.
- `demo-net` and other compiled-only platforms have no Node host, so a reference CLI run and
  `--repl` refuse them. A compiled hot run takes any platform. The reference CLI hosts are
  `laminar:default`, `local:demo-io` and `local:text-game`.
- Compiled Wasm runs from the CLI are separate processes with no live evaluator, and cannot be
  hot-reloaded. Compiled C and Go runs can be hot-reloaded, but have no REPL; see
  [compiled programs](#compiled-programs).

## Next steps

[Hot reload next steps](tasks/hot-reload-next-steps.md) lists what remains: `--repl` attached to a
compiled program, and Wasm hot reload.
