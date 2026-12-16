# Plan: a text-game platform, and a hot-reload demonstration

Source task: `docs/tasks/text-game-platform.md` (in the working tree). Its answers are inputs;
this plan settles the remaining design and breaks the work into phases.

Status: implemented (2026-12-15).

## What this changes

A new executable platform, `local:text-game`, runs a state machine on a host-owned clock:

- the application supplies `State`, `fps`, `init`, `step`, `onKey`, `display` and `done`;
- the platform calls `step` once per frame, delivers key events, and shows one complete text frame
  per repaint;
- the same package runs on the in-process **reference** engine (browser playground and CLI
  `--hot-reload`) and on **compiled TypeScript** (CLI `--target ts`, playground TypeScript
  backend).

The acceptance is `examples/platforms/text-game/apps/snake-game.lm`, ported from
`examples/snake.lm`, whose rendering visibly changes while it runs when `display`, `step` or
`fps` is edited.

## Acceptance

1. `bun run laminar run examples/platforms/text-game/apps/snake-game.lm --target ts
   --type-errors strict` plays snake: arrow keys and `wasd` steer, frames advance at `fps`,
   `q` ends it, the final frame shows the score.
2. `bun run laminar run examples/platforms/text-game/apps/snake-game.lm --hot-reload` animates;
   editing `display` (a glyph) or `fps` (`const fps = 8` → `const fps = 4`) changes the next
   frame without a restart, and the snake keeps its body, direction and score.
3. In the playground, with the snake app open, **Reference interpreter** and **Typescript** both
   run the game in a dedicated text pane; editing the document hot-swaps and the pane repaints
   with the new frame; a `State` type change asks for a full restart (existing behaviour).
4. The same platform reports contract errors in the app: a missing `done`, a wrongly typed
   `step`, or an unannotated `fps` that infers `Int`.

Verified while planning (both engines, scratch package):

- the exact contract below checks against an app that supplies `type State` and
  `const fps = 8`, and the driver loop below checks unchanged;
- a same-type edit of a `const` hot-swaps live: the reference loop saw the new value while
  keeping its locals (`n=1 count=0` → `n=2 count=1`), and the compiled TS definition table
  resolved the new value;
- `fps` must be annotated in the app (`fps :: U32` on the line above `const fps = 8`).
  Unannotated, the literal infers `Int`; the contract probe still accepts it (literal
  polymorphism) but `entry.lm` then fails with a confusing `must be U32` error;
- an end-to-end ts-node build/run of the scratch package exits through `done`, and the
  reference hot session delivers a `List(String)` reply built with `list([...])` and ends the
  run cleanly.

## Design decisions

1. **The platform owns a Laminar loop; the host does not drive entries.** The package is an
   `executable` product with one entry, `platformRun`, and ABI 1. `State` is a loop local, so no
   `derives schema` and no retained values are needed, and the same code runs on the reference
   engine, which cannot host an entry loop. Consequence, accepted: a REPL cell cannot read or
   change the live `State`; hot reload still keeps it (a suspended frame keeps its locals).
   The tea-ui-style host-held model is rejected because it is TypeScript-only.
2. **The contract gains `done`.** Every application function returns `State`, so without it a
   game has no way to end. `done` is checked after each rendered frame; the final frame is
   shown, then the entry returns `0`.
3. **`fps` is a value requirement, re-read every frame.** The loop reads the application's
   `fps` on every iteration, which is what makes a same-type edit take effect. Applications
   write `fps :: U32` above `const fps = 8` (see Acceptance).
4. **The host takes the frame rate, not a duration.** `Input.wait :: (U32)` receives `fps` and
   computes the period itself (`fps == 0` means "until a key", otherwise
   `max(1, round(1000 / fps))` ms). Integer division is a checked failure in Laminar, so keeping
   the formula in host code keeps the driver pure and unannotated; the one-line formula is
   documented in both host families.
5. **Frame semantics.**
   - `fps > 0`: each iteration waits one frame, delivers every key event received in that window
     in arrival order (auto-repeat included), calls `step` once, then shows `display`.
   - `fps == 0`: no stepping; wait until at least one key arrives, deliver those keys, show
     `display`. The platform is event-driven.
   - A `step` (or `display`) that overruns the budget drifts; frames are never coalesced or
     caught up. Keys are never dropped.
6. **`display` is one complete frame and contains no terminal control.** The CLI host clears the
   screen (`ESC [ H ESC [ 2 J`) before writing the frame; the browser view replaces its pane.
   The program stays portable and testable.
7. **Keys follow browser conventions.** A key event is `KeyboardEvent.key` for a named key —
   `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Enter`, `Escape`, `Tab`, `Backspace`,
   `Delete`, `Home`, `End`, `PageUp`, `PageDown` — and the character itself otherwise (including
   `" "`). Modifier-only events and chords with Ctrl/Alt/Meta are ignored. Auto-repeat is a
   separate event every time, as the task asks. The CLI decodes escape sequences into the same
   names (table in phase 3).
8. **The playground gets a dedicated view, not the console pane.** The game pane is a focusable
   monospace frame with a status line. The view owns the frame deadline timer and the key buffer,
   keyed on the new `frame` suspension; the driver's existing `key` timer and `sendKey` single-ASCII
   restriction are untouched.
9. **One adapter, `ts-node`.** The playground checks and runs bundled platforms through
   `prepareBundledPlatform`, which selects the `ts-node` adapter when present (demo-io has no
   `ts-browser` adapter either). No `ts-browser` assembly product is planned; the browser obtains
   compiled-TS host operations from the browser host record, and the reference engine from
   foreign hooks.
10. **Timed terminal input is real, not simulated.** The CLI must animate at `fps` on both the
    reference hot run and the compiled ts-node run. The reader is synchronous: a non-blocking
    `/dev/stdin` (or `/dev/tty`) read paced by `Atomics.wait`, with a TTY placed in
    `-icanon -echo -isig` and restored on exit and Ctrl-C. ISIG cannot stay on: Node runs
    JavaScript signal handlers only when the stack yields, and this loop never does, so Ctrl-C
    would be swallowed. The read loop therefore handles the `0x03` byte synchronously (restore,
    then exit 130), and a small restorer child applies the saved `stty` state after an external
    SIGTERM or `kill -INT`. POSIX only; Windows is out of scope and documented.
11. **The key reader is copied between two host families.** Assembly compiles only the adapter
    directory, so the canonical module lives in `src/hot/timed-input.ts` and the adapter carries an
    identical copy at `host/ts/timed-input.ts`; a test pins the two files identical, as the
    tea-ui hosts already do for shared host code.
12. **The hot CLI answers a `frame` suspension.** `src/hot/cli.ts` currently refuses unknown
    platform suspensions. The frame suspension is added with a host `frame(milliseconds)` input,
    so `--hot-reload` runs the game. `--repl` still works in principle, but the game owns stdin;
    with `fps > 0` the prompt is effectively unavailable, and `fps = 0` is the documented way to
    get pauses a REPL can use.
13. **The loop lives in the linked entry, not a driver module.** (Corrected during phase 4.)
    `entry.lm` is appended to the application root, so its code resolves `fps`, `step`, `onKey`,
    `display` and `done` through the live definition table on every iteration. Passing those
    values as arguments to a separate `Driver.run` captures them once: a resumed frame kept
    reading the old `display`/`fps`, and a same-type edit never reached the game (verified with
    the in-process hot session). The package therefore has no `Driver.lm`; the contract exposes
    nothing, and `link.imports` supplies `Input` and `Screen` to the linked entry. The loop's
    recursive call is kept in tail position by catching `Closed` in a small `waitForKeys`
    helper, so an endless game does not grow the stack.

## The contract

```laminar
platform "local:text-game"
requires {
    type State
    fps :: U32
    init :: () ={![]}> State
    step :: (State) ={![]}> State
    onKey :: (State, String) ={![]}> State
    display :: (State) ={![]}> String
    done :: (State) ={![]}> Bool
}
exposes []
```

The hosted surface lives in two private modules (not exposed; the application never imports
them):

```laminar
// Screen.lm
type Screen := {}
impl Screen {
    effect Output
    // One complete frame. The host replaces the previous frame.
    hosted show :: (String) ={!Output}> ()
}

// Input.lm
type Input := {}
impl Input {
    effect Read
    type Error = [Closed]
    // One frame at `fps` frames per second; the keys received, in order.
    // `fps == 0` waits until at least one key. End of input is `Closed`.
    hosted wait :: (U32) ={Error, !Read}> List(String)
}
```

Applications are dual mode (`// laminar: dual`), as every platform application is. The contract
functions take shared parameters, so the driver may pass `state` to several of them without
`dup`; pure-mode applications would be consumed by the first call, and the acceptance snippet
shows the expected shape.

## Package layout

```text
examples/platforms/text-game/
    platform.lm            the contract above
    platform.json          inventory ["Screen", "Input"], entries ["platformRun"],
                           link imports ["Input", "Screen"] from entry.lm; one ts-node adapter,
                           ABI 1, executable, operations Screen.show/Input.wait
    Screen.lm              hosted show
    Input.lm               hosted wait and Input.Error = [Closed]
    entry.lm               the loop (below), linked into the application root
    host/ts/driver.ts      host-owned startup and exit status (as demo-io)
    host/ts/host.ts        show → stdout with the clear sequence; wait → timed key reader
    host/ts/timed-input.ts the copied key reader
    apps/snake-game.lm     the acceptance app
    Readme.md              how to run it, on each backend, and how to demo hot reload
```

## The loop

This is `entry.lm`'s body; `link.imports` supplies `Input` and `Screen` to its scope, and the
application root supplies `State` and the six contract names (decision 13). It checks and both
engines hot-swap it (validated in the in-process hot session: a `display` or `fps` edit is
visible on the next frame while the snake keeps its body, direction and score):

```laminar
// Appended to the application root by the platform's `link` declaration.
type Waited := [Keys(List(String)), Ended]

fn waitForKeys(): Waited {
    try {
        Keys(Input.wait(fps))
    } catch {
        Closed -> Ended
    }
}

fn press(state: State, keys: List(String)): State {
    match keys {
        [] -> state
        [key, ...rest] -> press(onKey(state, key), rest)
    }
}

fn play(state: State): Int {
    match waitForKeys() {
        Ended -> 0
        Keys(keys) -> {
            let state = press(state, keys)
            let state = if fps == 0 then state else step(state)
            Screen.show(display(state))
            if done(state) then 0 else play(state)
        }
    }
}

fn platformRun(): Int {
    let state = init()
    Screen.show(display(state))
    play(state)
}

()
```

The loop checks `done` after rendering, so the last frame is the done state; a `State` that is
already done still shows one frame. `fps`, `init`, `step`, `onKey`, `display` and `done` are
resolved by name on every iteration, which is what makes a same-type edit reach a running game
(decision 13).

## Wire and host facts

- `List(String)` crosses as an ordinary list: the reference host returns `list([...])` from
  `src/runtime-values.ts`; both compiled hosts return `string[]`.
- In a reference foreign hook, `U32` arrives as a `WordValue`; read `(args[0] as WordValue).value`
  (the compiled host receives a `number`). The shared browser/CLI factory takes care of this once.
- `Input.Error = [Closed]` is raised by both hosts at end of input (the browser never raises it);
  the driver catches it and returns `0`.
- Effects `Screen.Output` and `Input.Read` are platform-internal; the application's functions stay
  `={![]}>`, so no effect appears in `requires`.

## Phases

### 1. Platform package, contract, loop and a key-only ts-node host — **simple**

Status: complete.

Create the package above with a first host that shows frames and, for `Input.wait`, blocks for
one byte (returns that key, or raises `Closed` at EOF) and ignores `fps`. The game is then
playable key-by-key, exactly like `examples/snake.lm` on the reference target today.

Acceptance: `bun run laminar check examples/platforms/text-game/apps/snake-game.lm --target ts`
passes; a tiny smoke app (`apps/smoke.lm`, a counter that ends after three keys) runs under
`bun run laminar run ... --target ts`. A test asserts the contract shape, the `fps` annotation
error, and the smoke run with scripted stdin.

### 2. The snake game — **simple**

Status: complete.

Port `examples/snake.lm` to the contract. `State := {body, direction, food, score, over}`;
`step` advances one cell, respawns food, and sets `over` on a crash or a full board; `onKey`
turns, ignoring a reversal, and sets `over` on `q`; `display` renders one frame string exactly
as the current `render` does (minus the clear sequence); `done` reads `over`; `fps` is annotated
above `const fps = 8`.

Acceptance: the game is playable under phase 1's key-only host, frames render as in
`examples/snake.lm`, and `q` shows the final score. A headless test drives the reference hot
session with scripted key lists and asserts frames, score changes, reversal rejection, and the
final frame.

### 3. Timed terminal input — **complex**

Status: complete.

Implement the synchronous reader:

- open a non-blocking fd: `/dev/tty` when stdin is a TTY, `/dev/stdin` otherwise (pipes support
  `O_NONBLOCK`; use `fs.constants.O_NONBLOCK`);
- for a TTY, save `stty -g`, set `-icanon -echo` (leave `isig`), and restore on normal exit and
  on SIGINT; keep the restore idempotent (`node-terminal.ts` gains this, or a sibling module);
- `readEvents(deadlineMs)`: poll the fd, sleep with `Atomics.wait` in short slices until the
  deadline, decode bytes into browser key names, return them in order. An incomplete escape
  sequence is held across reads with a short grace window;
- decoding table: printable ASCII → itself, `\r` → `Enter`, `\t` → `Tab`, `\x7f`/`\x08` →
  `Backspace`, `\x1b` alone → `Escape`, `\x1b[A/B/C/D` → arrows, `\x1b[H/F` and
  `\x1b[1~`/`\x1b[4~` → Home/End, `\x1b[5~`/`\x1b[6~` → PageUp/PageDown, `\x1b[3~` →
  Delete; unknown sequences are dropped;
- EOF (a zero-byte read on a pipe) ends the reader.

Wire it into `host/ts/host.ts`: `wait(fps)` computes the period, blocks until the deadline
(or until a key when `fps == 0`), and returns all keys; EOF raises `Closed`. Sleep pacing uses
`Atomics.wait` so no Node typings are needed in the adapter copy.

Acceptance: `run --target ts` animates at `fps` in a real terminal, arrows steer, Ctrl-C exits
with the terminal restored, and a piped script (`fps = 0`, keys, EOF) is deterministic. Tests:
decoding table unit cases, a piped run, a loose pacing bound (two frames at 20 fps take at
least ~80 ms), and a `src/hot/timed-input.ts` ↔ `host/ts/timed-input.ts` identity check.

### 4. Browser host and dedicated view — **complex**

Status: complete.

- `web/text-game-host.ts` (browser-safe, imported by the CLI too): a `textGameForeign(operations,
  show)` and `textGameHostOperations(show, suspend)` factory. `show` emits
  `{kind: 'frame', text}` via the caller; `wait` yields the new
  `{op: 'platform', kind: 'frame', payload: {milliseconds}}` request and validates the
  `string[]`/reply. A shared `frameMilliseconds(fps)` helper documents decision 4.
- `web/browser-platforms.ts`: register `local:text-game` with `engines: ['reference', 'ts']`,
  foreign hooks for the reference engine, host operations for the compiled engine, and the
  console host's `finishDocument` for the exit status.
- `web/browser-platform-state.ts`: `textGamePlatformId`, `TextGamePlatformState` (frame text,
  exit status), a reducer for `{kind: 'frame', text}`, and `begin`/`snapshot` that keep no
  transient frame; `terminal()` stays undefined so the driver does not own the timer.
- `web/TextGame.tsx`: a focusable monospace `<pre>` with a status line. It keeps a key buffer
  and, for each `frame` suspension, sets a deadline timer from `payload.milliseconds` (0 means
  reply on the first key) and replies with the buffered names; keys pressed while the program
  runs buffer for the next frame. `KeyboardEvent.key` mapping, `preventDefault` for arrows,
  space and tab while focused, auto-repeat delivered, modifiers ignored. Clear the timer and
  buffer on suspension change, stop, or unmount.
- Register the view in `web/browser-platform-views.tsx` and run `bun run web:platforms`.

Acceptance: the playground runs the snake app on both backends; the pane animates, arrows steer,
repeats fire, `fps` edits repaint, and `display` edits show up live. Tests: key mapping, reducer,
the host factory's request/reply shape, and a `web-hot-session`-style run with a scripted
frame reply.

### 5. CLI hot reload host — **complex**

Status: complete.

- `src/hot/cli-runner.ts`: accept `local:text-game` in the host allowlist, build the foreign map
  from `web/text-game-host.ts` with a `show` that writes the clear sequence and the frame to
  stdout (no console pane involvement), keyed on the canonical operation ids.
- `src/hot/cli.ts`: extend `HotCliInput` with `frame(milliseconds): string[] | undefined`
  (`undefined` = end of input) and handle `suspension.kind === 'frame'`, including the `:`
  affordance on the first key when `--repl` is on. Update the usage text and the refusal message
  (`docs/hot-reload.md` names the CLI hosts).
- `src/hot/node-terminal.ts` (or a sibling): expose the timed reader; keep the existing
  line/key functions for other hosts.

Acceptance: `run ... --hot-reload` on the snake app animates and hot-swaps. Tests: extend
`test/hot-cli.test.ts` with a text-game document and an injected frame input; assert that editing
`display` and `fps` keeps the game's `State` (score/direction persist) and that the next frames
reflect the edit, and that `q`/`done` ends the run with status 0.

### 6. Conformance, docs and acceptance — **simple**

Status: complete.

- `test/platforms/text-game.test.ts`: the package checks; the reference hot session runs scripted
  frames and swaps; the ts-node product builds and runs with piped keys (`fps = 0`) and the EOF
  `Closed` path; the two `timed-input.ts` copies are identical; the snake fixture's frames.
- Docs: a section in `docs/platform-author-guide.md` ("A text-game platform: frames, keys and a
  host clock") covering the contract, the `frame` suspension, the timed reader and the
  duplication rule; update the CLI host list in `docs/hot-reload.md`; add the platform to the
  README inventory if one lists examples.
- Regenerate `web/bundled-platform-files.ts` (`bun run web:platforms`), run `bun run typecheck`,
  `bun run format:check`, and the targeted Bun tests above. Do not run the full suite.

## Risks and limits

- **Non-blocking stdin and `Atomics.wait` portability.** Verify on macOS (this workspace) and note
  Linux; Windows is unsupported. If `O_NONBLOCK` via `/dev/stdin` misbehaves for a TTY, fall back
  to `/dev/tty`; if pipes misbehave, fall back to `stty min 1 time N` reads for a TTY and
  immediate reads for a pipe (documented in the phase).
- **Browser focus.** The game pane must receive keydowns without stealing the REPL's input;
  focus is explicit (a focus button/status hint, as the console pane does).
- **REPL while a game runs.** The game owns stdin; `fps = 0` is the pause a REPL can use. Not a
  blocker for acceptance.
- **A swap waits for a safe point.** With `fps = 0` (or during a long `step`), the new document
  applies at the next host return. The same is already true of `snake.lm`; documented.
- **Not doing:** a `ts-browser` assembly product, schema/save or snapshot support, C/Go/Wasm
  adapters, cell access to `State`, and a frame-catching-up scheduler.
