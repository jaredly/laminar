## A text-game platform: frames, keys and a host clock

[`examples/platforms/text-game`](../examples/platforms/text-game/Readme.md) (`local:text-game`) runs a
state machine on a host-owned clock. It is the counterpoint to `demo-io`: instead of blocking
operations the application calls in sequence, the platform owns a loop and the host owns the timer.
The application supplies the contract and nothing else:

```lm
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

`Screen.show` and `Input.wait` are private hosted modules (the manifest's `link.imports` supplies
them to the linked entry; the application never imports them). `Random.lm` is public: an
application writes `import pf.Random` and calls `Random.below(n)`, the same hosted operation as in
`demo-io`, with its own xorshift32 stream seeded from `LAMINAR_SEED` or the clock. The contract
allows every application function to draw from it (`!Random.Draw`) and carry its checked
`InvalidRandomBound` error; an app whose function uses fewer effects or throws fewer errors than
`requires` lists (including one that never draws) stays compatible. `entry.lm` catches the
remaining error with a wildcard arm — not every app imports `Random` — and returns exit status
`64`, so an out-of-range bound ends the run instead of escaping the entry. Two design points are
worth stealing:

- **`done` exists because every contract function returns `State`.** Without it a game has no way to
  end: the loop checks `done` after each rendered frame, so the final frame is the done state, then
  the entry returns `0`. A platform whose application functions do not all return the state may not
  need it.
- **`fps` is a value requirement, re-read every frame.** The loop reads the application's `fps` on
  every iteration, which is what makes a same-type hot edit take effect on the next frame. The
  application must annotate it (`fps :: U32` above `const fps = 8`): unannotated, the literal
  infers `Int`; the contract probe still accepts it (literal polymorphism) but `entry.lm` then fails
  with a confusing `must be U32` error. The host takes the frame *rate*, not a duration, and
  computes the period itself (`fps == 0` means "until a key"; otherwise
  `max(1, round(1000 / fps))` ms), because integer division is a checked failure in Laminar and
  keeping the formula in host code keeps the driver pure.

### Native backends

Starting with phases 2-3, the `local:text-game` platform supports three compiled backends:

- **`ts-node`** (CLI `--target ts` / `build`, playground TypeScript backend): JavaScript runtime
  with the timing reader running in Node's event loop (`Atomics.wait` pacing); hot reload via
  `--hot-reload` works in both Node and Bun, but the CLI's reference services a `frame` suspension,
  so `fps > 0` runs animated under `--hot-reload` even in Pipe stdin.
- **Go** (`go-native`): compiled via `go build`, executing a Go binary in a background process;
  the Go runtime spawns its own child for signals and terminal restores (mirroring the reader's
  Ctrl-C `0x03` byte exit 130 behavior).
- **C** (`c-native`): compiled via `clang`, executing a C binary directly; the C host uses
  alarm/SIGALRM-like patterns via signals and additional `fork`/`exec` based on POSIX libraries.

All native backends share the same ratified contract and seeded `Random.below` implementation
(`Random.lm`), but each carries its own timed reader implementation against the behavioral spec
(`src/hot/timed-input.ts`). Because assembly compiles only the adapter directory, the Go and C
hosts cannot import from the TS codebase; they maintain parity by pinning their implementations
to the shared decode vectors (the existing `host/ts/timed-input.ts` byte-identical copy rule
remains for the TS adapter only).

Host operations for native backends are generated from `platform.json`:

```json
{
  "local:text-game/c-native": {
    "profile": "c-native",
    "abiVersion": 1,
    "operations": {
      "Screen.show": "host_show",
      "Input.wait": "host_wait",
      "Random.below": "host_below"
    },
    "entry": "app_run",
    "product": "executable",
    "sources": ["host/c/main.c"]
  },
  "local:text-game/go-native": {
    "profile": "go-native",
    "abiVersion": 1,
    "operations": {
      "Screen.show": "Show",
      "Input.wait": "Wait",
      "Random.below": "Below"
    },
    "entry": "Run",
    "product": "executable",
    "module": "host/go"
  }
}
```

`host/c/main.c` and `host/go/*.go` implement these symbols directly, matching their
`type` signatures against the generated bindings. Fatal host errors (stdout write/flush failure or
non-EOF read error) exit with status 70 on every native backend, just as with `ts-node` after
phase 1. Valid output is `List(String)` for wait results, meaning Go's slice and C's generated
array are comparable; cross-adapter conformance tests verify byte-identical determinism
for exported outputs.

### The `frame` suspension

The application never sees the clock. `Input.wait(fps)` becomes a platform suspension
`{op: 'platform', kind: 'frame', payload: {milliseconds}}`; whoever owns the timer answers with a
`List(String)` — the key names received in that window, in arrival order. The CLI hot host answers
from the timed reader (`src/hot/cli.ts`); the playground view answers from its deadline timer and
key buffer (`examples/platforms/text-game/host/browser/view.tsx`). The reference engine's reply is
the runtime's tagged list (`list([...])` from `src/runtime-values.ts`); a compiled ts-node host returns an ordinary
`string[]`.

### The loop lives in the linked entry

`entry.lm` is appended to the application root by the manifest's `link`, and the loop is its body:
`waitForKeys` catches `Closed` (keeping the recursive `play` call in tail position), `press`
delivers each key through `onKey`, then `step` runs unless `fps == 0`, `display` is shown, and
`done` decides whether to continue. Because the loop is part of the application's own scope, every
iteration resolves `fps`, `step`, `onKey`, `display` and `done` **by name** through the live
definition table, so a same-type edit reaches a running game on its next frame while the suspended
frame keeps its locals. Passing those values as arguments to a separate `Driver.run` module would
capture them once: a resumed frame kept reading the old `display`/`fps`, and the hot edit never
reached the game (verified with the in-process hot session). That is why the package has no
`Driver.lm` and `exposes []`.

### The timed reader

On the CLI, `Input.wait` is served by a synchronous reader (`src/hot/timed-input.ts`): a
non-blocking fd (`/dev/tty` when stdin is a TTY, `/dev/stdin` for a pipe), polled and paced with
`Atomics.wait` in short slices until the deadline — or until the first key when `fps == 0`. Bytes
are decoded into the same browser key names the playground delivers (`KeyboardEvent.key` for named
keys, the character otherwise; an incomplete escape sequence is held across reads). For a TTY the
reader saves `stty -g` and sets `-icanon -echo -isig`, restoring the saved state on normal exit and
idempotently thereafter. `isig` cannot stay on: Node runs JavaScript signal handlers only when the
stack yields, and this loop never does, so Ctrl-C would be swallowed. The read loop therefore
handles the `0x03` byte synchronously (restore, then exit 130), and a small restorer child applies
the saved `stty` state after an external SIGTERM or `kill -INT`. End of input (a zero-byte read on
a pipe) raises the contract's `Closed`; the driver catches it and returns `0`. The reader is
POSIX-only; Windows is out of scope. All native backends replicate the same contract and behavior.

One runtime nuance: Node, which runs the compiled `ts-node` artifact, honours `O_NONBLOCK` on a
reopened pipe, so a piped `--target ts` run still advances frames on the clock. Bun's in-process
hot CLI does not always, so a piped `--hot-reload` run is event-driven, one frame per key. The
interactive game uses `/dev/tty`, where the flag applies in both runtimes, so this only affects
scripted pipes.

### The duplication rule

Assembly compiles only the adapter directory, so the reader cannot be imported from `src/`: the
canonical module lives at `src/hot/timed-input.ts` and the adapter carries a byte-identical copy at
`examples/platforms/text-game/host/ts/timed-input.ts`. A test pins the two files identical, the way
the tea-ui hosts already do for shared host code — change one, change both, or the test fails.

Tests: `test/platforms/text-game.test.ts` is the conformance test (the contract checks the smoke and
snake apps, the three contract-error reports, the decoding table, piped runs that end through
`Closed`, a frame-pacing bound, and the two reader copies); `test/platforms/text-game-browser.test.ts`
covers the browser host factories and scripted play; `test/hot-cli.test.ts` covers the CLI hot
session, including that a `display` or `fps` edit keeps the game's `State`.
