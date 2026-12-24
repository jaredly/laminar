# Hot reload and the live REPL

Hot reload replaces top-level definitions in a **running** Laminar program. The program keeps its
platform host state (files, a board, a score, a counter) and its retained values; only the code
that later calls or iterates through a changed definition changes. The REPL uses the same runtime:
a prompt cell is checked and run against the live program and its host, not against a fresh copy.

The design and phase history are in the [hot-reload plan](done/hot-reload.md). A browser page is
updated by a different mechanism, `laminar dev`, described [below](#browser-pages-laminar-dev).

## Enabling it

**Playground.** Choose **Reference interpreter** or **Typescript** in the Backend selector, then
Run a document with an entry. The program keeps one worker and one runtime: prompt cells attach to
it, and editing the source hot-swaps it. **Direct Wasm** has no hot reload; an edit shows a note
and only Run restarts the program (see the [support matrix](#backend-support) below).

**CLI.** Two `run` flags:

```sh
bun cli/laminar.ts run game.lm --hot-reload   # watch the file and swap, no prompt
bun cli/laminar.ts run server.lm --repl       # the same, plus a terminal REPL
```

`--repl` implies `--hot-reload`. Both are in-process **reference** runs and imply
`--target reference`; an explicit compiled target is refused with the reason. Headerless programs
and `app { pf: platform "laminar:default" }` use the bundled host; `local:demo-io` (the browser
platform's file and console operations on Node) and `local:text-game` (a frame loop on the timed
terminal reader) are also available. Other explicit platforms are refused because no Node host
exists for them (for example `demo-net`). When a text game asks for a frame, the CLI waits on the
terminal for that frame's window (or for a key when `fps = 0`) and repaints one complete frame in
place; editing `display` or `fps` applies on the next frame without restarting the game. A running
game owns the terminal, so with `fps > 0` the REPL prompt is effectively unavailable; `fps = 0`
is the documented pause a REPL can use, and at a frame boundary a first `:` key opens the prompt.
Hot mode always uses the platform the program's own header selects; the `--platform` compiler
parameter is refused by hot mode. The REPL accepts
multiline cells (a blank line submits an incomplete multi-line cell); `:help`, `:reload`, `:status`
and `:quit` are available, and `:reload` re-reads the entry file immediately.

Nothing runs in hot mode unless it is selected: the playground backend choice or the CLI flag. No
listener, socket or binding is created.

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
- `--adapter <id>`: build the `ts-browser` adapter with this id, from the platform's `platform.json`.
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
| Compiled TypeScript | hot swap and live REPL | `--hot-reload` runs the reference evaluator only |
| Compiled TypeScript in a browser page (`ts-browser`) | not applicable: the playground has its own worker | `laminar dev` swaps a build the page can keep, and reloads otherwise |
| Direct Wasm | no hot reload: the edit shows the explicit note, Run restarts | not hot-reloadable |
| Direct Wasm in a browser page (`wasm-direct-browser`) | not applicable | not served by `laminar dev`, which builds `ts-browser` only |
| Native C, Go | not in-browser | not hot-reloadable |

Native and Go are **out of scope**, not merely unimplemented: a compiled process has no in-process
evaluator or definition table to indirect through. Hot reload there would need a separate control
channel plus binary patching (`dlopen`-style), which is a different project. Direct Wasm is
explicitly unsupported in this landing; asking it to swap reports that it cannot, and never
silently restarts the program.

## Safety

- Hot reload and the REPL are **local and explicitly enabled**: a playground backend choice or a
  CLI flag. There is no ambient listener.
- In the browser, the program runs in a worker on the page; nothing is exposed to the network.
- In the CLI, the REPL reads and writes the process's own terminal (stdin/stdout). A program's
  output and the prompt share that terminal.
- A REPL attached to a running server is a remote-code-execution surface for anyone with access to
  that terminal. Do not expose an interactive `--repl` session to untrusted users.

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
- A busy loop has no host request to pause on; hot mode inserts poll yields (every 1,000 evaluator
  steps by default), so a swap applies at the next yield.
- `demo-net` and other compiled-only platforms have no Node host, so CLI hot runs and `--repl`
  refuse them. The CLI hosts are `laminar:default`, `local:demo-io` and `local:text-game`.
- Compiled C, Go and Wasm runs from the CLI are separate processes with no live evaluator; they
  cannot be hot-reloaded or attached to.

## Next steps

[Hot reload next steps](tasks/hot-reload-next-steps.md) covers TypeScript hot reload in the CLI,
the local control channel a compiled target needs, and the C/Go/Wasm options for compiled backends.
