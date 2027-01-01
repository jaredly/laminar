# text-game

The `local:text-game` platform runs a state machine on a host-owned clock: the application supplies
`State`, `fps`, `init`, `step`, `onKey`, `display` and `done`; the platform calls `step` once per
frame, delivers every key event received in that window in arrival order, and shows one complete
text frame per repaint. Applications can also import `pf.Random` and call `Random.below(n)` for a
pseudo-random integer in `[0, n)` (xorshift32, seeded from `LAMINAR_SEED` when set; the seed
accepts only decimal digits, accumulated modulo 2^32, and an invalid or zero value becomes
2463534242; when unset, the clock in milliseconds truncated to uint32, with zero also becoming
2463534242). The contract's functions may draw random numbers; an out-of-range bound ends the run
with status `64`.

Hosted `Screen.show` and `Input.wait` failures are fatal host errors (exit 70). Only declared
`Closed` (tag 1 on `wait`) and `InvalidRandomBound` (tag 1 on `below`, bound check
`1 <= n < 2^32`) are checked errors. The loop lives in `entry.lm` (appended to the application root by the linker),
so every frame re-reads `fps`, `step`, `onKey`, `display` and `done` from the live
definition table — a same-type hot edit reaches the running game on its next frame, and a `State`
type change asks for a full restart. See the
[platform author guide](../../../docs/platform-author-guide.md#a-text-game-platform-frames-keys-and-a-host-clock)
for the contract, the `frame` suspension and the timed terminal reader.

Backends: the in-process **reference** engine (browser playground and CLI `--hot-reload` / `--repl`
host), **compiled TypeScript** (CLI `--target ts` / `build`, playground TypeScript backend),
**Go** (`go-native`), and **C** (`c-native`). The timed terminal reader is POSIX-only; **Windows is
unsupported** for all native builds (Go and C require a POSIX terminal reader). Hot reload stays
reference/TS only for native executables; the loop in `entry.lm` cannot be swapped.

## Run the snake

From the repository root:

```sh
# Compiled TypeScript: plays in a real terminal at 8 fps.
bun run laminar run examples/platforms/text-game/apps/snake-game.lm --target ts

# Compiled Go and C/native builds: the same game.
bun run laminar run examples/platforms/text-game/apps/snake-game.lm --target go
bun run laminar run examples/platforms/text-game/apps/snake-game.lm --target native

# Reference engine with hot reload: the same game, swappable while it runs.
bun run laminar run examples/platforms/text-game/apps/snake-game.lm --hot-reload

# The same with a live REPL. The game uses this terminal, so this prints a command that attaches
# the REPL from another one, and the game starts once it has.
bun run laminar run examples/platforms/text-game/apps/snake-game.lm --repl
```

The Go and C adapters are POSIX-only; **Windows is unsupported** for those native builds.
Hot reload works only with the reference and compiled TypeScript engines.

`apps/smoke.lm` is the minimal counter app used by the tests (event-driven, `fps = 0`). Snake
places food on a random free cell through `Random.below`; set `LAMINAR_SEED=1` to replay the same
food sequence (for example `LAMINAR_SEED=1 bun run laminar run ...`).

## Scripted play (piped input)

`laminar run` forwards piped stdin to the application; a terminal run inherits the terminal
instead. From the repository root:

```sh
# smoke.lm counts the piped keys and exits 0: initial frame, then the done frame.
printf 'xyz' | bun run laminar run examples/platforms/text-game/apps/smoke.lm --target ts

# sobokan.lm takes the 15-move solution to the solved frame and exits 0.
printf 'aawwwwdsswwddss' | bun run laminar run examples/platforms/text-game/apps/sobokan.lm --target ts
```

Piped input is read to EOF and delivered as one key batch for event-driven (`fps = 0`) apps, so
these runs render the initial frame and the final frame once rather than one frame per move. The
same commands work with `--target go` and `--target native` (the native adapters are POSIX-only;
Windows is unsupported). Arrow keys can be piped as ANSI escapes, for example `printf '\033[A'`
sends `ArrowUp`. `apps/sobokan.lm` documents its solution in a header comment.

For programmatic scripted play, call `prepareProject` (`src/platform-project.ts`), then
`buildArtifact`, then `runArtifact` (exported from `src/boundary/index.ts`) with captured
`stdin` and optional `environment`:

```ts
const project = prepareProject({ file, text, sourceId, target: 'ts', typeErrors: 'strict' });
const artifact = buildArtifact(project, { destination, cache: { mode: 'disabled' } });
const result = runArtifact(artifact, { stdin: 'xyz', environment: { ...process.env } });
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
console.log(result.status, result.stdout);
```

The return and throw shapes are:

- `prepareProject` returns a `PreparedPlatformProject` (the checked/lowered project plus `root`,
  `linkStart`, `packageRoot`, `profile`, `product`, `files`, and cache `fingerprints`; no `.ok`
  flag). It throws `TypeError` for a missing or non-string `file`, `text`, `sourceId`, or
  `target`, `CompileError` for platform/header/manifest/contract/check/assembly-declaration
  failures (`stage: 'usage'` for platform errors, the first diagnostic's stage for check errors,
  or `stage: 'build'` with `assembly/invalid-declaration`), and `BackendDiagnostic` when a
  tool-probed target (`native`, `go`) has no toolchain and no `resolveTarget` is supplied. It
  writes nothing; when `writeGeneratedSources` is not `false`, the later build mirrors generated
  host files into `generatedSourceRoot`.
- `buildArtifact` returns the completed artifact (`root`, `description`, `files`,
  `assemblyFingerprint`, and `cacheStatus`: `'hit'`, `'miss'`, `'disabled'`, or `'bypassed'`).
  It throws `CompileError` (`stage: 'build'`) with code `boundary`, `generated-source`, or
  `assembly` when emission, generated-source mirroring, toolchain resolution, assembly, or
  publishing fails.
- `runArtifact` returns `{ ok: true, status, signal, stdout, stderr, command, args, cwd }` or
  `{ ok: false, diagnostics }`; validation and spawn failures are returned, not thrown. With
  `inheritStdio: true` the child owns the terminal and `stdout`/`stderr` are empty strings.

`runProject(project, { stdin, environment, args, destination, timeout, inheritStdio })` wraps
`buildArtifact` and `runArtifact`, returning `{ status, stdout, stderr }` and throwing
`CompileError` on failure (including `platform/embedding-host` for embedded products). The CLI's
piped run uses this path.

## Controls

Keys follow browser conventions (`KeyboardEvent.key`): steer with **w/a/s/d** or the **arrow
keys** (a turn that would reverse onto the neck is ignored), quit with **q**. Auto-repeat is a
separate event every time; modifier-only events and Ctrl/Alt/Meta chords are ignored. `q` sets
`over`, and the loop shows the final frame (with the score) before returning `0`. A turn onto the
neck is ignored; the game also ends on a crash or a full board.

## Hot-reload demo

With the game running under `--hot-reload` (above):

1. Edit `display` in `snake-game.lm` — for example change the score line to
   `"score: ${state.score}   (W/A/S/D to steer, q to quit)"`, or swap the head glyph `"O"` for
   `"@"`. Save.
2. Watch the next frame: the new glyph or text appears **without a restart**. The snake keeps its
   body, direction and score — the suspended frame keeps its locals, and the loop re-reads
   `display` by name on every iteration.
3. Edit `const fps = 8` to `const fps = 4` and save. The next frame window doubles (250 ms),
   again with no restart: `fps` is a value requirement re-read every frame.
4. Press `q`. The final frame shows the score and the run exits `0`.

The same edits hot-swap in the playground. A change to the `State` **type** (not a same-type edit)
is a restart: the existing playground behaviour asks before discarding the running game.

## Playground

Open `apps/snake-game.lm` in the playground (or the bundled copy under `platforms/text-game/apps`)
and pick either backend:

- **Reference interpreter** — runs the game in the dedicated text pane; the pane owns the frame
  deadline timer and the key buffer.
- **Typescript** — the same package through the `ts-node` adapter's host operations.

The glue is `host/browser/` (see the
[platform author guide](../../../docs/platform-author-guide.md#browser-playground-support)):
`host.ts` (`textGameOperations`, one plain-JS record of hosted operations, worker-safe, shared with
the CLI hot runner), `state.ts` (the frame text and exit status) and `view.tsx` (the frame pane, which owns the
deadline timer and the key buffer and answers each `frame` suspension). Engines are `reference`
and `ts`.

Focus the game pane and press keys; the pane repaints on every frame. Editing the document
hot-swaps like the CLI demo above; the snake keeps its body, direction and score across a
same-type edit.

## Layout

| File                 | Role                                                                                                                                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform.lm`        | The contract: `State`, `fps`, `init`, `step`, `onKey`, `display`, `done`; exposes `Random`.                                                                                                                                                                                                                         |
| `platform.json`      | `usesStdio`, inventory (`Screen`, `Input`, `Random`), entry `platformRun`, `linkImports` (`Input`, `Screen`), and the `ts-node`, `go-native` and `c-native` adapters at their defaults (ABI 1, executable product).                                                                                                 |
| `Screen.lm`          | `Screen.show :: (String)`: one complete frame; the host replaces the previous one.                                                                                                                                                                                                                                  |
| `Input.lm`           | `Input.wait :: (U32)`: one frame's keys at `fps`; `fps == 0` waits for a key; end of input is `Closed`.                                                                                                                                                                                                             |
| `Random.lm`          | `Random.below :: (Int)`: a pseudo-random integer in `[0, n)`, seeded from `LAMINAR_SEED` or the clock.                                                                                                                                                                                                              |
| `entry.lm`           | The loop, linked into the application root (no separate driver module — see decision 13 in the plan).                                                                                                                                                                                                               |
| `host/ts/`           | The `ts-node` adapter: `driver.ts` (startup and exit status), `host.ts` (`screenShow` clears the screen and writes the frame; `inputWait` is the timed key reader; `randomBelow` is xorshift32 seeded from `LAMINAR_SEED`), `timed-input.ts` (a byte-identical copy of `src/hot/timed-input.ts`, pinned by a test). |
| `host/go/`           | The `go-native` adapter: `go.mod`, `main.go` (host operations, seed/xorshift32, driver), `keys.go` (key decoder), `input.go` (timed POSIX reader), `term_linux.go`/`term_darwin.go` (termios).                                                                                                                      |
| `host/c/`            | The `c-native` adapter: `main.c` (host operations, decoder, timed POSIX reader, list owner release, seed/xorshift32, driver).                                                                                                                                                                                       |
| `host/browser/`      | The playground glue: `host.ts`, `state.ts`, `view.tsx` (see above).                                                                                                                                                                                                                                                 |
| `apps/snake-game.lm` | The acceptance app; food is placed randomly.                                                                                                                                                                                                                                                                        |

Tests: `test/platforms/text-game.test.ts` (contract checks, contract-error reports, the key
decoder, piped runs, seeded random draws and the frame copies), `test/platforms/text-game-native.test.ts`
(the Go and C/native adapters, shared decode vectors, seeded draws, pacing, cross-adapter byte
equality and the C sanitized check), `test/platforms/text-game-browser.test.ts` (the browser host,
view mapping and scripted play) and `test/hot-cli.test.ts` (the CLI hot-reload session).

## Manual terminal checklist (Go and C)

Run `bun run laminar run examples/platforms/text-game/apps/snake-game.lm --target go` and again
with `--target native` in a real terminal:

1. The snake animates at 8 fps; `w/a/s/d` and arrow keys steer; a reversal onto the neck is ignored.
2. Press `q`: the final frame (with score) remains and the process exits `0`.
3. Run again and press Ctrl-C: the process exits `130` and the shell prompt is clean.
4. Run again and send an external `SIGTERM` (or `SIGINT`/`SIGHUP`): the terminal is restored before
   the process terminates; `stty -a` shows the original modes afterwards.
