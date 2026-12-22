# Plan: a 2D game platform (C first)

Status: complete.

## What this changes

A new platform package, `examples/platforms/game-2d/` (id `local:game-2d`), gives applications a
single window, basic shape drawing through hosted draw calls, and per-frame mouse and keyboard
input. State update goes through a lens: the application's `step` mutates the host-held state in
place, while `draw` reads it as an ordinary value. The first adapter is `c-native` backed by
SDL2. The platform contract is library-neutral, so Go and browser adapters can follow without
changing application code.

The C assembler also gains declared native libraries: today it accepts host C sources and includes
but links only `-lm`, so nothing can use a system graphics library by declaration.

## Acceptance

1. `bun run laminar build examples/platforms/game-2d/apps/pong.lm --target c -o /tmp/pong`
   produces an executable (an `embedded` product is built, not `run`); running it opens one window,
   arrow or `a`/`d` keys move one paddle, the mouse moves the other, shapes render every frame, and
   closing the window exits 0.
2. `bun test ./test/platforms/game-2d.test.ts` runs the host in headless scripted mode (no display
   needed) and checks input delivery, held-key state, state mutation through the `step` lens, the
   draw-call log and its order, the skip rule, `done`/`quit` exit, exit codes, and contract-error
   diagnostics. It skips with `UNAVAILABLE` when clang, pkg-config or SDL2 is missing.
3. `bun test ./test/boundary/native-libraries.test.ts` proves `pkgConfig` linking hermetically with
   a temporary pkg-config module (no system dependency).
4. In an app with a missing `done`, a wrongly typed `draw` or `step`, or unannotated `width`, the
   platform reports a contract diagnostic at the app's own source.

## Design decisions

1. **Host-owned frame loop over repeatable entries, not an app-owned loop.** The application
   supplies `type State`, `width`, `height`, `title`, `fps`, `init`, `step`, `draw` and `done`.
   The platform exports three entries: `platformConfig()`, `platformStart(Input)` and
   `platformStep(State, Input)`, each of the last two returning `Frame(State) = {state, done}`. The
   host owns the window, event queue and clock, calls `platformStep` once per frame, and holds the
   `State` value between frames. A blocking app-driven loop (the `image-draw` / `demo-io` shape)
   would work on C and Go only: browsers cannot block their main thread, and
   `wasm-direct-browser` has no suspending ops. This shape matches `tea-ui` (host-held value,
   repeatable entry) and keeps `text-game`'s `done`, `fps` and key-name conventions. Accepted
   cost: ABI 2 copies `State` at each crossing; fine for simple games and removed for TS by ABI 3
   later. Extending retained values to C and Go is already a roadmap item.
2. **`step` mutates state through a lens; `draw` and `done` read it as a value.** The contract's
   `step :: (~State, Input) ={![]}> ()` takes a borrowed lens over the state and returns unit:
   the application updates the fields that changed in place (`state.ballX := ...`, borrowed
   record destructuring, `match ~state`) instead of rebuilding the whole record each frame. The
   driver keeps the state in an owned mutable local, lends `~state` to `step`, and after that
   borrow ends hands the same value to `draw` and `done`. The lens is confined to the call — the
   checker rejects escaping or overlapping borrows — and it lives entirely inside the program:
   the exported wrappers still take and return `State` by value, so nothing about the boundary
   changes. `draw :: (State) ={!Draw}> ()` and `done :: (State) ={![]}> Bool` take a normal value
   because drawing must not mutate state, and Laminar has no read-only lens yet (deferred; see
   Follow-ups). This is the platform's main language showcase: safe in-place mutation with no
   copying or rebuilding at the application level.
3. **Drawing is hosted draw calls, not a returned scene value.** A `Draw` module declares the
   platform effect `Draw`, the `Color` type and five hosted operations: `clear(Color)`,
   `rect(x, y, width, height, filled, color)`, `circle(x, y, radius, filled, color)`,
   `line(x1, y1, x2, y2, thickness, color)` and
   `triangle(x1, y1, x2, y2, x3, y3, filled, color)`. The application's `draw` calls them
   directly; each call invokes the host immediately and draws into the current frame's render
   target, so call order is draw order. The host clears the target to opaque black before
   invoking the entry and presents it after the entry returns, so there is no `present` op and no
   scene value allocated, built or copied per frame. There is no canvas or window handle: the
   platform has one window, and the host has exactly one active target for the duration of an
   entry. The `Draw` effect confines draw calls to `draw`; `step` and `done` stay pure
   (`={![]}>`). Hosted calls resolve trivially on later adapters too (SDL render calls, Ebiten
   calls, Canvas 2D calls).
4. **Semantic drawing rules live in the contract, not the backing library.** Coordinates are
   logical pixels with the origin at the top-left, +x right, +y down; `width` × `height` defines
   the logical size. Each hosted draw operation applies the same rule: a call with a non-finite
   coordinate or a non-positive width, height, radius or thickness draws nothing; alpha blends
   over what is already on the target. Every adapter implements the same rule, so headless logs
   and later cross-adapter transcripts can compare draw calls, not pixels. Fixed window, no resize
   in the first cut; HiDPI scaling deferred.
5. **Input is one nominal record per frame.** Fields: `dt`, `time`, `width`, `height`, `mouseX`,
   `mouseY`, `mouseDown`, `mousePressed`, `mouseReleased`, `keysDown`, `keysPressed`,
   `keysReleased`, `wheel`, `quit`. `keysDown`/`mouseDown` are held state; `*Pressed`/`*Released`
   are the events received since the previous frame, in arrival order (auto-repeat is a separate
   press, as in `text-game`). Key names follow browser `KeyboardEvent.key` spellings — named keys
   (`ArrowUp`, `Escape`, `Enter`, `Tab`, ...) and the typed character otherwise, including `" "` —
   because keyboard characters are open-ended and browser hosts produce them directly. Mouse
   buttons are `"left"`, `"right"`, `"middle"`. No `Option`: C and Go reject it.
6. **Window config is value requirements, read once.** `width :: U32`, `height :: U32`,
   `title :: String`, `fps :: U32` are annotated consts (`width :: U32` / `const width = 800`),
   exactly the `text-game` `fps` pattern; `platformConfig` packages them. `fps` is the host's
   target rate (frames drift when a frame overruns; no catch-up); `dt` is measured, 0 on frame 0.
7. **Ending and exit codes.** The host renders and presents the frame in which `done(state)` is
   true or `Input.quit` is set, then exits 0. A fatal program status (trap, undeclared failure)
   prints to stderr and exits 70; a host init failure (SDL unavailable, window creation) prints to
   stderr and exits 1.
8. **SDL2 backs the C adapter, not raylib.** SDL2 is a shared library with a simple pkg-config
   link (`-lSDL2` plus its own framework flags), is packaged on macOS and Linux, and is already
   installed here (`sdl2-compat` 2.32). `SDL_Renderer` plus `SDL_RenderGeometry` covers rects,
   lines, triangles and a triangle-fan circle; raylib has nicer shape/text calls but is normally
   linked statically with several system frameworks and needs its own install. Text needs a font
   either way (SDL_ttf), so it is deferred along with polygons beyond triangles, audio, images and
   sprites.
9. **Native libraries are declared as pkg-config modules, never raw flags.** A `c-native` adapter
   adds `"pkgConfig": ["sdl2"]` to its `assembly` table. The assembler keeps its no-raw-flags rule
   and lets pkg-config resolve paths for the host platform; module names and resolved versions join
   the build fingerprint.
10. **Headless scripted mode is a host flag, not a second adapter.** `--headless --script <file>`
    skips SDL entirely; the hosted draw operations append normalized entries to a per-frame draw
    log instead of rendering, and the host prints one line per presented frame. That exercises the
    same hosted operation path as the windowed host and makes the platform testable in CI without
    a display.

## Contract sketch

```lm
platform "local:game-2d"
requires {
    type State
    width :: U32
    height :: U32
    title :: String
    fps :: U32
    init :: () ={![]}> State
    step :: (~State, Input) ={![]}> ()
    draw :: (State) ={!Draw}> ()
    done :: (State) ={![]}> Bool
}
exposes [Draw, Input, Driver]
```

- `Draw` declares `Color := {r: U8, g: U8, b: U8, a: U8}`, `effect Draw`, the hosted operations
  `clear`, `rect`, `circle`, `line`, `triangle`, and pure helpers (`rgb`, `rgba`, named colors).
- `Input` declares the `Input` record and list predicates (`held`, `pressed`, `mouseHeld`, ...).
- `Driver` declares `Config := {width, height, title, fps}`, `Frame(s) := {state, done}`,
  `start(init, draw, done, input)` and `step(step, draw, done, state, input)`, where `step` has
  the contract's `(~model, Input) ={![]}> ()` row and `draw` its `={!Draw}> ()` row.

```lm
// entry.lm (appended to the app root)
fn platformConfig(): Driver.Config { Driver.Config.{width: width, height: height, title: title, fps: fps} }
fn platformStart(input: Input): Driver.Frame(State) { Driver.start(init, draw, done, input) }
fn platformStep(state: State, input: Input): Driver.Frame(State) { Driver.step(step, draw, done, state, input) }
()
```

The driver body for one frame (dual mode, as in the other platform apps): take the state as an
owned mutable local, `step(~state, input)`, then `draw(state)`, `done(state)` and return
`Frame.{state: state, done: finished}`. The lens borrow ends before `draw` reads the value.

## Phases

### Phase 1 — pkg-config libraries in the `c-native` assembler (complex)

Status: complete.

- `src/boundary/assemble/manifest.ts`: accept optional `pkgConfig` (non-empty list of unique
  module names matching `[A-Za-z0-9._+-]+`) on a `c-native` assembly table; reject it on other
  profiles like `sources`; update the unknown-field diagnostic.
- `src/boundary/emit/types.ts`: carry the declared modules in the C recipe (emitting needs no
  pkg-config).
- `src/backends/c/assembly.ts`: at build, when modules are declared, require `pkg-config` on
  `PATH` (`assembly/tool-missing` naming it), run `pkg-config --modversion`, `--cflags` and
  `--libs` for each module (missing module is `assembly/library-missing` naming the module). Add
  cflags before sources, converting `-I`/`-I ` include entries to `-isystem` so third-party headers
  cannot trip our `-Werror -pedantic`; append libs after the sources. Keep our own warning flags
  unchanged. Build fingerprints for the assembler include module names and resolved versions so
  an upgraded library rebuilds; probe the toolchain in `src/boundary/assemble/toolchain.ts` or
  beside the existing C probe, whichever keeps the driver's probe/build split intact.
- `docs/platform-author-guide.md`: short "Native libraries on C" note under adapter conventions.
- Tests: `test/boundary/native-libraries.test.ts` compiles a tiny static archive and writes
  throwaway `.pc` files into a temp dir (passed via `PKG_CONFIG_PATH`), so it needs only clang and
  pkg-config. Cases: manifest validation; missing module and missing pkg-config diagnostics;
  header with a warning compiles through `-isystem`; link and run succeed; a changed module
  version changes the build fingerprint; `pkgConfig` rejected on Go/TS.

### Phase 2 — `local:game-2d` contract, modules and manifest (simple)

Status: complete.

- Add `examples/platforms/game-2d/`: `platform.lm` (contract above), `Draw.lm` (Color, effect,
  hosted operations, helpers), `Input.lm`, `Driver.lm` (lens-based `start`/`step`), `entry.lm`,
  `platform.json` (`modules`, `entries`, `link.imports` for `Driver`, `Draw`, `Input`; one
  `c-native` adapter, `abiVersion: 2`, `operations` mapping
  `Draw.clear`/`Draw.rect`/`Draw.circle`/`Draw.line`/`Draw.triangle` to `host_draw_*` symbols,
  exports `platformConfig`/`platformStart`/`platformStep` to
  `app_config`/`app_start`/`app_step`, `product: "embedded"`, `entryPolicy: "repeatable"`,
  `assembly: {sources: ["host/c/main.c"], pkgConfig: ["sdl2"]}`), and `apps/empty.lm` (dual-mode
  minimal app whose `step` mutates a field through `~state` and whose `draw` calls `Draw.clear`).
- Add a stub `host/c/main.c` with the five hosted operations (no-op `LM_STATUS_OK`) and a call to
  each of the three entries, proving the generated C compiles for repeatable entries with an
  application-defined nominal `State`, a generic `Frame(State)`, and hosted operations taking
  nominal records, floats and bools. The lens is internal to the program (wrappers stay
  value-to-value), so no boundary change is expected; if codegen rejects this shape, treat it as
  compiler work and escalate the phase to complex.
- Checkpoint: `bun run laminar build examples/platforms/game-2d/apps/empty.lm --target c` builds
  and the stub runs.
- Note: `link.imports` and the entry wrapper name platform modules, so `Driver` is exposed for the
  wrapper; keep privileged helpers off it.

### Phase 3 — SDL2 C host (complex)

Status: complete.

- Implement `host/c/main.c` against `generated/bindings.h`: define `SDL_MAIN_HANDLED` so our own
  `main` is used; `SDL_Init(SDL_INIT_VIDEO)`, non-resizable centered window from `platformConfig`,
  a blend-enabled accelerated renderer, vsync or `SDL_Delay` pacing to `fps` with dt/time from
  `SDL_GetPerformanceCounter` (no catch-up).
- Host state holds the renderer and whether a frame target is active. The five hosted operations
  draw immediately: `clear` sets the draw color and clears (alpha ignored), `rect` draws a filled
  or outlined rect, `circle` a triangle fan (filled or outline, segment count from radius), `line`
  a geometry quad for thickness, `triangle` a geometry triangle or three outline lines; each
  applies the skip rule and returns a unit `LM_STATUS_OK` outcome. A draw op outside an active
  frame is a fatal host invariant (unreachable through the `Draw` effect).
- Event pump → `Input`: map keycodes to the browser key-name table (named keys, printable ASCII
  including `" "`, shifted characters as typed); mouse position via `SDL_RenderWindowToLogical`,
  buttons to `"left"`/`"right"`/`"middle"`, wheel delta; `SDL_QUIT` and window close set `quit`;
  on focus loss clear held keys and buttons so nothing sticks.
- Frame loop: clear the target to opaque black, call `platformStart` with a zero `Input` (or
  `platformStep` with the previous frame's `state` borrowed), let the `draw` calls render during
  the entry, present after the entry returns, stop if `done` or `quit`; release the previous
  outcome owner only after the next call returns, release the last owner at exit; `lm_destroy`;
  `SDL_Quit`. Fatal status prints the generated failure code and message and exits 70; init errors
  exit 1.
- Manual checkpoint: `apps/empty.lm` opens a window and closes cleanly on window close.

### Phase 4 — example game (simple)

Status: complete.
- `apps/pong.lm`: two paddles, a ball scoring points, keyboard control for one paddle and mouse
  control for the other, `done` when someone reaches the target score. Its `step(~state, input)`
  mutates paddle, ball and score fields in place through the lens (no record rebuilds); `draw`
  reads state and issues `Draw.*` calls. Documents the annotation template for `init`, `step`
  (with `~State`), `draw` (with `={!Draw}> ()`) and `done`, and the value requirements.
- Manual acceptance: build and play per Acceptance item 1; closing the window mid-game exits 0.

### Phase 5 — headless scripted mode and tests (simple)

Status: complete.

- Extend `host/c/main.c`: `--headless --script <file>` skips SDL init; the hosted draw operations
  append normalized lines to the frame's draw log (`clear #rrggbb`, `rect x y w h filled #rrggbb`,
  ..., with fixed-precision numbers; a call caught by the skip rule logs `skip <op> ...`) instead
  of rendering. The script has one line per frame after frame 0 (empty line = no input events):
  whitespace-separated tokens `keydown:<name>`, `keyup:<name>`, `mousedown:<button>`,
  `mouseup:<button>`, `mouse:<x>,<y>`, `wheel:<delta>`, `quit`. Headless pins `dt = 1/fps` and
  `time = frame/fps` for determinism and prints one line per presented frame:
  `frame <n> done=<0|1> | <draw log entries>`.
- `test/platforms/game-2d.test.ts`: build with `prepareProject`/`buildArtifact` (the
  `sqlite-repl` pattern), skip with `UNAVAILABLE` when clang, pkg-config or SDL2 is missing. Cover
  pong driven by keys and mouse (proving state mutations persist across frames), held versus
  pressed/released state, draw-call order and skip rule, `done` ending on the rendered frame with
  exit 0, scripted `quit`, window-mode smoke only when a display exists (otherwise skipped), fatal
  trap app exiting 70, and contract diagnostics for a missing `done`, wrongly typed `draw` or
  `step`, and unannotated `width`/missing `title`.

### Phase 6 — documentation and closeout (simple)

Status: complete.

- Platform `Readme.md` (contract template, run/build commands, controls, limits and deferrals),
  a "A 2D game platform" section in `docs/platform-author-guide.md` covering lens-based `step`,
  hosted draw calls, repeatable entries and the `pkgConfig` field, roadmap status update, and
  move the plan to `docs/done/` when every phase is complete.

## Follow-ups (not part of this plan)

- **Read-only lenses for `draw` and `done`:** once the language has a read-only borrow mode,
  `draw :: (~State)` (read-only) can replace the value parameter, saving the copy into the call on
  backends where values copy; until then `draw` takes an ordinary value.
- **Go adapter:** needs `go-native` support for `entryPolicy: "repeatable"` (today rejected with
  `platform/entry-policy`), then a host loop using Ebiten or raylib-go implementing the same
  `Draw.*` operations; the contract and entries do not change.
- **`ts-browser` adapter:** ABI 3 embedded repeatable product; the page owns one canvas and a
  `requestAnimationFrame` loop, maps DOM events to `Input`, calls `step` (state crosses by
  reference), and implements `Draw.*` as Canvas 2D calls; add a playground canvas pane and
  scripted play like `text-game`.
- **`wasm-direct-browser` adapter:** the same contract as an embedded repeatable Wasm product;
  `Draw.*` become synchronous host operations on a Canvas 2D context and `State` crosses through
  the arena each frame, so raise `maxMemoryPages` if needed and reuse the shared scripted corpus
  for conformance.
- **Later features:** text (font), polygons, images/sprites, audio, resizable windows and HiDPI;
  a retained-value ABI for C and Go to remove per-frame state copies; conformance transcripts
  pinning the draw-call semantics across adapters.
