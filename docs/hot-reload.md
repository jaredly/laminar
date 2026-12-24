# Hot reload and the live REPL

Hot reload replaces top-level definitions in a **running** Laminar program. The program keeps its
platform host state (files, a board, a score, a counter) and its retained values; only the code
that later calls or iterates through a changed definition changes. The REPL uses the same runtime:
a prompt cell is checked and run against the live program and its host, not against a fresh copy.

The design and phase history are in the [hot-reload plan](done/hot-reload.md).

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
place; editing `display` or `fps` applies on the next frame without restarting the game. A game
owns the terminal, so its REPL runs [in another one](#a-repl-in-its-own-terminal).
Hot mode always uses the platform the program's own header selects; the `--platform` compiler
parameter is refused by hot mode. The REPL accepts
multiline cells (a blank line submits an incomplete multi-line cell); `:help`, `:reload`, `:status`
and `:quit` are available, and `:reload` re-reads the entry file immediately.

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
only listener is the Unix socket of a REPL in its own terminal.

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

## Backend support

| Backend | Playground | CLI |
| --- | --- | --- |
| Reference interpreter | hot swap and live REPL | `--hot-reload` / `--repl` (in process) |
| Compiled TypeScript | hot swap and live REPL | not hot-reloadable here; the CLI flags run reference only |
| Direct Wasm | no hot reload: the edit shows the explicit note, Run restarts | not hot-reloadable |
| Native C, Go | not in-browser | not hot-reloadable |

Native and Go are **out of scope**, not merely unimplemented: a compiled process has no in-process
evaluator or definition table to indirect through. Hot reload there would need a separate control
channel plus binary patching (`dlopen`-style), which is a different project. Direct Wasm is
explicitly unsupported in this landing; asking it to swap reports that it cannot, and never
silently restarts the program.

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
- A program has no step limit in hot mode; only a prompt cell does.
- A busy loop has no host request to pause on; hot mode inserts poll yields (every 1,000 evaluator
  steps by default), so a swap applies at the next yield.
- `demo-net` and other compiled-only platforms have no Node host, so CLI hot runs and `--repl`
  refuse them. The CLI hosts are `laminar:default`, `local:demo-io` and `local:text-game`.
- Compiled C, Go and Wasm runs from the CLI are separate processes with no live evaluator; they
  cannot be hot-reloaded or attached to.

## Next steps

[Hot reload next steps](tasks/hot-reload-next-steps.md) covers TypeScript hot reload in the CLI,
the local control channel a compiled target needs, and the C/Go/Wasm options for compiled backends.
