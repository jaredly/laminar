# local:game-2d

`local:game-2d` gives one window, shape drawing via hosted Draw calls, per-frame mouse/keyboard Input, and a host-owned frame loop where state is updated through a lens.

## Contract template

```lm
platform "local:game-2d"
requires {
    type State
    width :: U32
    height :: U32
    title :: String
    fps :: U32
    init :: () -> State
    step :: (~State, Input) -> ()
    draw :: (State) -> {}
    done :: (State) -> Bool
}
exposes [Draw, Input, Driver]
```

```lm
// An app on local:game-2d

app { pf: platform "../platform" }

type State := { leftY: Float, paddleW: Float, ... }

width :: U32
const width = 800
height :: U32
const height = 600
title :: String
const title = "Pong"
fps :: U32
const fps = 60

fn init(): State { State.{ leftY: ..., ... } }

fn step(~state: ~State, input: Input) {
    state.leftY := ...
    ()
}

fn draw(state: State) {
    Draw.clear(Draw.rgb(12, 12, 24))
    Draw.rect(...)
}

fn done(state: State): Bool { ... }

// Draw effect is named Draw.Draw, and step uses a lens borrows the host-held state:
fn step(~state: ~State, input: Input) { ... }
```

Annotate value requirements (`width :: U32`, `const width = 800`) — an unannotated integer literal infers `Int`. Value arguments must be `~State` for the lens or a normal value for `draw`/`done`.

## Build and run

This is an `embedded` product, so use `build` not `run`:

```bash
# Build the artifact (SDL2 requires pkg-config + SDL2 at build time)
bun run laminar build examples/platforms/game-2d/apps/pong.lm --target c -o /tmp/pong
/tmp/pong/bin/program

# Type-check the platform and apps (skips with UNAVAILABLE when clang/pkg-config/SDL2 missing)
bun run laminar check examples/platforms/game-2d/platform/platform.lm
bun run laminar check examples/platforms/game-2d/apps/pong.lm
```

App must not import `Draw`/`Input`/`Driver` themselves; `link.imports` brings them via the manifest. Linking via `pkgConfig: ["sdl2"]` is an adapter RMS: SDL2 must be installed with pkg-config for builds to succeed.

## Controls for apps

**apps/pong.lm:**
- Left paddle: Arrow Up/Down, A/D, or W/S
- Right paddle: Mouse Y movement
- Win condition: First to 5 scores

**apps/empty.lm:**
- Simple smoke/test: ticks until `done` is true after three steps (physically verifies `step` lens mutation and step count)

Closing the window or quitting exits 0.

## Headless scripted mode

Use `--headless --script <file>` to skip SDL display. One script line per frame (after frame 0 — empty line = no input; EOF = blank). The script drive Input tokens:

```
keydown:<name>
keyup:<name>
mousedown:<button>
mouseup:<button>
mouse:<x>,<y>
wheel:<delta>
quit
```

Frontend pins `dt=1/fps` and `time=frame/fps` for determinism.

Output format (one line per presented frame):

```
frame <n> done=<0|1> | <entries>
```

Draw log entries are normalized (hosted Draw calls are converted to columnar form; alpha values omitted, filled f=value):

```
clear #rrggbb            -- Draw.clear(c)
rect x y w h filled f #rrggbb       -- Draw.rect(x, y, w, h, filled, c)
circle x y r filled f #rrggbb       -- Draw.circle(x, y, r, filled, c)
line x1 y1 x2 y2 t #rrggbb         -- Draw.line(x1, y1, x2, y2, t, c)
triangle x1 y1 x2 y2 x3 y3 filled f #rrggbb -- Draw.triangle(x1, y1, x2, y2, x3, y3, filled, c)
```

Numbers are fixed to 3 decimal places; filled f is 1 or 0. Skipped calls (non-finite coordinates or non-positive dimensions/radius/thickness) are marked:

```
skip rect ...
skip circle ...
skip line ...
skip triangle ...
```

**Exit codes:**
- 0: drawn and rendered with `done` true or script `quit`
- 1: host initialization failure (SDL unavailable, window creation)
- 70: fatal program status (trap or unhandled failure)

See `test/platforms/game-2d.test.ts` for expectations and examples.

## Semantics and limits

- **Coordinate system:** logical pixels, top-left origin, +x right, +y down.
- **Window:** fixed size per `width`/`height` with no resize, no HiDPI in this first cut.
- **Skip rule:** a call with a non-finite coordinate or a non-positive width/height/radius/thickness draws nothing.
- **Alpha:** draws are blended over existing content (alpha not logged when 255).
- **Host:** host clears target to opaque black before each frame, presents after `draw` returns.
- **Text, polygons beyond triangles, images/sprites, audio:** deferred to follow-ups.
- **Adapters:** Go, `ts-browser`, and `wasm-direct-browser` adapters are follow-ups.
- **ABI 2:** frames copy `State` at each crossing (host holds a value, application borrows it through `~State`).
- **pkgConfig:** `pkg-config` provides SDL2; SDL2 must be installed, otherwise builds skip.
- **Typed-IR caveat:** destructure `Input` (`let {dt, mouseY} = input`) rather than projecting `input.field` directly — the IR verifier rejects direct nominal-record field projections.

## Layout

| File | Role |
| --- | --- |
| `platform/platform.lm` | Platform contract (see contract template) |
| `platform/Draw.lm` | `Draw` module with hosted ops (`!Draw.Draw`), `Color`, pure helpers (`rgb`, `rgba`, named colors) |
| `platform/Input.lm` | Input record and list predicates (`held`, `pressed`, `released`, `buttonPressed`, `buttonReleased`, `mouseHeld`) |
| `platform/Driver.lm` | `Driver` with `Frame(s)` and `start(init, draw, done, input)` / `step(step, draw, done, model, input)` |
| `platform/entry.lm` | Entry wrappers: `platformConfig()`, `platformStart()`, `platformStep()` |
| `platform/platform.json` | Manifest: three adapters (C), `pkgConfig: ["sdl2"]`, `product: "embedded"`, `entryPolicy: "repeatable"` |
| `host/c/main.c` | SDL2 host: window init, event pump, five host draw ops, frame loop, scripted mode support |
| `apps/pong.lm` | Example game: double paddles, ball, scoring, mouse-controlled right paddle |
| `apps/empty.lm` | Smoke app: ticks until done (3 steps) |
| `test/platforms/game-2d.test.ts` | Conformance: contract diagnostics, headless execution (runs or skips on UNAVAILABLE toolchain) |

**Tests run command:**

```bash
bun test ./test/platforms/game-2d.test.ts
```

Skips the entire suite when clang or pkg-config/SDL2 are missing.

**Plan:** [2D game platform (C first)](../../../docs/done/2d-game-platform.md)

**Platform author guide:** [A 2D game platform (C first)](../../../docs/platform-author-guide.md#a-2d-game-platform-c-first)
