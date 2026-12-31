# game-2d

The `local:game-2d` platform gives an application one fixed-size screen, shape and text drawing
through hosted `Draw` calls, and per-frame mouse and keyboard `Input`. Each frame, `step` updates
state in place through a lens, while `draw` and `done` read it through a read-only lens. The native
adapter keeps state in its SDL2 host (boundary ABI 3). The web editor runs the same applications
in a canvas preview on the Reference interpreter, TypeScript, and Direct Wasm backends.

- Plan: [A 2D game platform (C first)](../../../docs/done/2d-game-platform.md)
- Plan: [game-2d on direct Wasm in the web editor](../../../docs/done/game-2d-wasm-playground.md)
- Plan: [Touch controls for game-2d in the web playground](../../../docs/done/game-2d-touch-controls.md)
- Author guide: [A 2D game platform (C first)](../../../docs/platform-author-guide.md#a-2d-game-platform-c-first)

## Contract

```lm
platform "local:game-2d"
requires {
    type State
    width :: U32
    height :: U32
    title :: String
    fps :: U32
    touch :: Input.TouchMode
    init :: () ={![]}> State
    step :: (mut ~State, Input) ={![]}> ()
    draw :: (~State) ={!Draw.Draw}> ()
    done :: (~State) ={![]}> Bool
}
exposes [Draw, Input, Driver]
```

An application supplies `type State`, the annotated value requirements `width`, `height`, `title`,
`fps` and `touch` (for example `width :: U32` above `const width = 800`; an unannotated integer
literal infers `Int`), and `init`, `step`, `draw` and `done`. `touch` is one of `Input.TouchMode.Off`,
`Input.TouchMode.Keys(List(String))` (the keys the platform-drawn touch UI should show) or
`Input.TouchMode.Native`. The Draw effect is spelled `Draw.Draw` because
the module and its effect share a name. `linkImports` supplies `Draw`, `Input` and `Driver` to the
application root, so the app does not write `import pf.*` for them. `apps/pong.lm` is the complete
annotated example; a minimal app looks like this:

```lm
app { pf: platform "../platform" }

type State = {x: Float}

width :: U32
const width = 800
height :: U32
const height = 600
title :: String
const title = "example"
fps :: U32
const fps = 60
touch :: Input.TouchMode
const touch = Input.TouchMode.Off

init :: () ={![]}> State
fn init(): State { State.{x: 0.0} }

step :: (mut ~State, Input) ={![]}> ()
fn step(mut ~state: mut ~State, input: Input) {
    state.x = state.x + input.dt
}

draw :: (~State) ={!Draw.Draw}> ()
fn draw(~state: ~State) {
    Draw.clear(Draw.black())
    Draw.circle(state.x, 10.0, 8.0, true, Draw.white())
}

done :: (~State) ={![]}> Bool
fn done(~state: ~State): Bool { false }
```

Reading a number, a `Bool` or a `Char` copies it, through a lens too, so `state.x` and `input.dt` need
no `dup`. Copy anything else that a lens gives with `dup`, as in `dup(~state.name)` for a `String`.
Write the type of a helper's parameter, as in `fn speed(~state: ~State) { state.x }`: without it, the
checker knows neither that the record is a `State` nor that `x` is a number.

## Build and run

The SDL2 host supplies `main`, so `run` can build and launch it directly. It removes the
temporary artifact directory when the program exits.

```sh
# Run Pong without keeping the build artifact.
bun run laminar run examples/platforms/game-2d/apps/pong.lm

# To keep the artifact, build it explicitly and run the executable.
bun run laminar build examples/platforms/game-2d/apps/pong.lm --target native -o /tmp/pong
/tmp/pong/bin/program

# Type-check an application.
bun run laminar check examples/platforms/game-2d/apps/pong.lm
```

The `c-native` adapter declares `"pkgConfig": ["sdl2"]`. Building needs `clang`, `pkg-config` and
an installed SDL2; a missing tool or module is a build diagnostic (`assembly/tool-missing` or
`assembly/library-missing`). See [Native libraries on C](../../../docs/platform-author-guide.md#native-libraries-on-c).

To edit a game while it runs:

```sh
bun run laminar run examples/platforms/game-2d/apps/pong.lm --hot-reload --target native
```

The next frame uses the edit, and the state stays. The host keeps the program's own `State`, so an edit that
changes its fields asks for a restart. So does one of the platform's files. `width`, `height`, `title` and `fps` are read once,
when the game starts. See [hot reload](../../../docs/hot-reload.md#hosts-that-hold-the-programs-values).

## Web editor

Start the playground with `bun run web`, select `platforms/game-2d/apps/pong.lm` from the
example picker, and press **Run** with the TypeScript, Reference interpreter, or Direct Wasm
backend. The **2D game** pane displays the canvas. Click it or use **Focus game** to send it
keyboard input. **Close game** delivers `quit` to the application, which draws its final frame
before exiting. At `fps = 0`, the browser advances the game on each available animation frame.
On narrow or short screens the canvas fits the pane above the status strip and touch controls,
shrinking in both width and height while keeping its 3:2 aspect ratio.

### Touch controls

Every app declares its required `touch :: Input.TouchMode` value, choosing one of three modes:

- `Input.TouchMode.Off` ignores touches. `apps/empty.lm` uses it.
- `Input.TouchMode.Keys(List(String))` shows one accessible `<button>` per listed key in a bar
  directly below the canvas. The listed keys are the ones the touch UI should show, not every key
  the game understands. Pressing a button feeds the normal `keysDown`/`keysPressed`/`keysReleased`
  input, so the app's `step` is unchanged. `apps/pong.lm` uses
  `Input.TouchMode.Keys(["ArrowUp", "ArrowDown"])`. The bar appears on coarse-pointer devices or
  after the first touch/pen contact and wraps on narrow screens. Buttons are at least 44 CSS
  pixels, prevent the default pointer action, capture each pointer, and release held keys on
  pointer up, cancel, lost capture, blur, a new operation or unmount. Two fingers on one button
  are tracked by pointer id; physical and virtual keys are separate sources whose held keys are
  unioned, so releasing one does not release the other.
- `Input.TouchMode.Native` delivers raw touch contacts to the app and suppresses the browser's
  touch gestures and compatibility mouse events on the `touch-action: none` canvas.
  `apps/asteroids.lm` uses it for a left-side vertical steering drag and **THRUST** / **FIRE**
  regions on the right.

In `Native` mode only touch and pen pointers enter the touch path; the mouse stays on the mouse
fields. The browser captures each pointer on down, so a drag keeps reporting logical-pixel
coordinates even outside the canvas (values may therefore be outside `0..width` or `0..height`).
Pointer up releases that contact. Pointer cancel, lost pointer capture, window blur, visibility
loss and operation reset release every active contact, so the next frame still reports the
missing contact in `touchesReleased` even when the browser never delivers pointer up.

On Direct Wasm the application runs through the `wasm-direct-browser` adapter, which calls
`platformPlayStart` and `platformPlayFrame` once per frame and keeps `State` as data between
calls. `State` must therefore be transferable data on that backend: it can hold only boundary
data, with no functions, lenses, or other host-bound values. A function value in `State` produces a
boundary diagnostic on Direct Wasm, while the Reference interpreter and TypeScript engines still
run it. The adapter sets `maxMemoryPages` to 8192 (512 MiB, grown on demand), which covers stress
mode.

## FPS debug overlay

Set `LAMINAR_GAME2D_DEBUG=1` (any non-empty value except `0`) to draw a small host-side overlay in
the top-left corner of the window. It is off by default and only applies to window mode. The
overlay reports:

- `FPS`: presented frames per second over the last second, and the target `fps` from the app.
- `PERIOD`: the target frame period in milliseconds (`OFF` when `fps` is 0).
- `P90` and `MAX`: the 90th-percentile and worst presented frame-to-frame interval in milliseconds.
- `STEP`: the duration of the newest `platformStep` (or `platformStart` on frame 0) in milliseconds.

The overlay is drawn after `platformStep` and before present, on top of the app's own draw calls. It
uses the host glyph renderer directly, so it never appears in the `--headless` draw log, and
headless runs are unaffected by the variable.

```sh
LAMINAR_GAME2D_DEBUG=1 bun run laminar run examples/platforms/game-2d/apps/pong.lm
```

`laminar run` starts the built executable with the caller's environment, so the variable reaches
the host without extra flags.

## Apps and controls

- `apps/pong.lm`: two paddles, a ball scoring points, and `done` when a player reaches 5. The left
  paddle moves with **ArrowUp/ArrowDown**, **a/d**, or **w/s**, or the platform-drawn touch buttons
  from `Input.TouchMode.Keys(["ArrowUp", "ArrowDown"])`; the right paddle follows the mouse
  Y position. The two scores are drawn with `Draw.text` and measured with `Draw.textWidth`.
  Closing the window or setting `quit` renders that frame and exits 0.
- `apps/asteroids.lm`: asteroids with flocking space-boids, and a stress test. On touch devices it
  uses `Input.TouchMode.Native`: drag vertically on the left side to steer, hold **THRUST** on the
  upper right or **FIRE** on the lower right (three fingers can steer, thrust and fire together),
  and tap to restart after game over. With a keyboard or mouse, **ArrowLeft/ArrowRight**
  (or **a/d**) turn, **ArrowUp** (or **w**) thrusts, **space** or the left mouse button fires,
  **Enter** restarts after the game ends and **Escape** quits. Shooting asteroids scores; each one
  destroyed gives birth to a clump of boids, which flock and steer around the asteroids, and
  shooting (-50) or ramming (-25) a boid costs points, bursts it into outward streaks, and shows the
  lost points in red. **2** starts stress mode (2000 asteroids,
  invulnerable ship, rapid fire), **=** and **-** double and halve the asteroids (250 to 32000), and
  **1** returns to the classic game. Build with `--optimize` when measuring; the debug overlay
  below shows frame times:

  ```sh
  LAMINAR_GAME2D_DEBUG=1 bun run laminar run examples/platforms/game-2d/apps/asteroids.lm --optimize
  ```
- `apps/empty.lm`: minimal smoke app that ticks until `done` after three steps.

## Input

`Input` is one nominal record per frame: `dt`, `time`, `width`, `height`, `mouseX`, `mouseY`,
`mouseDown`, `mousePressed`, `mouseReleased`, `keysDown`, `keysPressed`, `keysReleased`,
`touchesDown`, `touchesPressed`, `touchesReleased`, `wheel`, `quit`. `*Down` lists are held state;
`*Pressed` and `*Released` are the events received since the previous frame in arrival order
(auto-repeat is a separate press). Key names follow browser `KeyboardEvent.key`: named keys
(`ArrowUp`, `Escape`, `Enter`, `Tab`, ...) and the typed character otherwise, including `" "`.
Mouse buttons are `"left"`, `"right"` and `"middle"`. Focus loss clears held keys and buttons so
nothing sticks. The `Input` predicates are `Input.held(input, key)`, `Input.pressed`,
`Input.released`, `Input.mouseHeld`, `Input.buttonPressed` and `Input.buttonReleased` (the mouse
event helpers are named `button*` to avoid colliding with the record's
`mousePressed`/`mouseReleased` fields). `wheel` accumulates this frame's vertical deltas.

Each touch contact is `Input.Touch = {id: Int, x: Float, y: Float}`: `id` is the host's pointer id
and stays the same for one contact, and `x`/`y` are logical canvas pixels like the mouse
coordinates, possibly outside the canvas while a captured drag continues past its edge.
`touchesDown` holds every active contact at its current position; `touchesPressed` and
`touchesReleased` are the contacts whose press or release arrived since the previous frame. A
released touch carries its last position, and a tap that starts and ends between two frames
appears in both `touchesPressed` and `touchesReleased` while absent from `touchesDown`. The order
of `touchesDown` is unspecified, so look contacts up by id with `Input.findTouch(touches, id)`,
`Input.touchDown(input, id)`, `Input.touchPressed(input, id)` or
`Input.touchReleased(input, id)` (each returns `Option(Touch)`). Hosts without touch supply empty
lists; the C host does, and its headless script accepts `touchdown:<id>,<x>,<y>`,
`touchmove:<id>,<x>,<y>`, `touchup:<id>` and `touchcancel:<id>`.

## Draw semantics

Coordinates are logical pixels with the origin at the top-left, +x right and +y down; `width` ×
`height` is the logical size. The host clears the target to opaque black before invoking the entry
and presents it after the entry returns. Hosted calls execute immediately into the current target,
so call order is draw order. Every operation applies the same skip rule: a call with a non-finite
coordinate or size, or a non-positive width, height, radius, thickness or text size, draws
nothing; `text` also draws nothing when the string is empty. Alpha blends over what is already on
the target; `clear` ignores alpha.

`Draw.text(x, y, size, text, color)` draws one line of text from the top-left of the first glyph
cell at `(x, y)`, with no wrapping or kerning. The host embeds a public-domain 8x8 bitmap font
covering printable ASCII (`U+0020`..`U+007E`) and Latin-1 (`U+00A0`..`U+00FF`); any other code
point renders as a fallback outline box, and malformed UTF-8 bytes each render as one replacement
box. Every Unicode scalar, including spaces, control characters, fallback boxes and non-ASCII
characters, advances the same fixed cell width. `size` is the requested pixel scale and the
effective integer scale is `floor(size)` for `1 <= size < 4096`, `1` for `0 < size < 1`, and
`4096` at or above `4096`; a non-finite or non-positive size draws nothing. Each glyph pixel is a
`scale` × `scale` square alpha-blended in `color`, so the glyph cell is `8 * scale` logical pixels
wide and tall. `Draw.textWidth(text, size)` is a pure helper that returns the exact rendered
advance: the number of Unicode scalars times `8 * scale`, or `0` when `text` is empty or `size`
draws nothing.

Other limits and deferrals:

- Fixed window, no resize; HiDPI scaling is deferred.
- Outline strokes are 1 logical pixel; circle segment counts derive from the radius and are clamped
  to 12..256.
- Text is a single embedded 8x8 bitmap font; polygons beyond triangles, images/sprites, audio,
  retained values for C/Go, and standalone Go and TypeScript browser adapters are follow-ups.

## Headless scripted mode

`--headless --script <file>` skips SDL entirely (no display is needed), logs hosted draw calls
instead of rendering, and prints one line per presented frame:

```sh
printf '\nmouse:300,100 keydown:d\nquit\n' > /tmp/pong-script.txt
bun run laminar run examples/platforms/game-2d/apps/pong.lm -- --headless --script /tmp/pong-script.txt
```

The script has one line per frame after frame 0 (a blank line means no events; EOF acts as a blank
line). Tokens are whitespace-separated and applied in order: `keydown:<name>`, `keyup:<name>`,
`mousedown:<button>`, `mouseup:<button>`, `mouse:<x>,<y>`, `wheel:<delta>`,
`touchdown:<id>,<x>,<y>`, `touchmove:<id>,<x>,<y>`, `touchup:<id>`, `touchcancel:<id>`, `quit`.
The touch tokens and their `pointerdown`/`pointermove`/`pointerup`/`pointercancel` aliases route
through the host's `Driver.Config.touch` mode (`Off` ignores them, `Native` supplies raw contacts,
`Keys` tests the virtual bar; `touchcapable` marks a touch device and `vkeydown:<id>,<key>`,
`vkeyup:<id>`, `vkeycancel:<id>` drive the virtual key source directly). `blur` and `pause` release
held keys, buttons and touches. Headless mode
pins `dt = 1/fps` and `time = frame/fps` for determinism; frame 0 has no `Input`, since it only draws what `init` gives.

Frame line: `frame <n> done=<0|1> | <entries>`, where entries are joined by `"; "` in call order
(an empty log leaves nothing after `|`). Normalized entries, with numbers fixed to 3 decimals,
`filled` as `1`/`0`, and color as lowercase `#rrggbb` (alpha is not logged):

```text
clear #rrggbb
rect x y w h filled #rrggbb
circle x y radius filled #rrggbb
line x1 y1 x2 y2 thickness #rrggbb
triangle x1 y1 x2 y2 x3 y3 filled #rrggbb
text x y size #rrggbb "str"
```

The `text` string is quoted and deterministic: `"` and `\` are escaped with a backslash, newline,
carriage return and tab are written `\n`, `\r` and `\t`, other C0 control bytes and DEL are written
`\xHH` (lowercase hex), and printable ASCII and UTF-8 bytes pass through unchanged. A call caught
by the skip rule is logged as `skip <op> ` followed by the same arguments, for example
`skip rect 10.000 20.000 0.000 40.000 1 #ffffff`, `skip circle 0.000 0.000 inf 1 #ffffff` or
`skip text 0.000 0.000 2.000 #ffffff ""`.

Exit codes: 0 when the `done` or `quit` frame has been printed/presented; 70 for a fatal program
status (a trap or undeclared failure, printed to stderr as `fatal: <code>: <message>`); 1 for a
host init, usage or script error.

## Layout and tests

| File | Role |
| --- | --- |
| `platform/platform.lm` | The contract: `State`, value requirements, `init`, `step`, `draw`, `done`. |
| `platform/Draw.lm` | `Draw` effect, `Color`, six hosted operations, `textWidth` and pure color helpers. |
| `platform/Input.lm` | The `Input` record, `TouchMode`, `Touch`, list predicates and touch lookups. |
| `platform/Driver.lm` | `Config`, and `start` and `step`, which draw a frame and say whether it is the last. |
| `platform/entry.lm` | `platformConfig`, `platformStart`, `platformStep`, the by-value `platformPlayStart`/`platformPlayFrame` wrappers, and `platformPlayBrowser`. |
| `platform/platform.json` | Inventory, entries, `linkImports`, and two adapters: `c-native` (ABI 3, executable, repeatable, `pkgConfig: ["sdl2"]`) and `wasm-direct-browser` (repeatable, by-value entries, `maxMemoryPages: 8192`). |
| `platform/host/browser/` | Web editor host, canvas rendering, keyboard/mouse/virtual-key input, touch pointer tracking, and the Direct Wasm frame driver. |
| `platform/host/c/main.c` | SDL2 host (window, events, frame loop, draw ops) and headless scripted mode. |
| `apps/pong.lm` | The example game. |
| `apps/empty.lm` | Minimal smoke app. |
| `test/platforms/game-2d.test.ts` | Contract diagnostics and headless execution corpus. |

```sh
bun test ./test/platforms/game-2d.test.ts
```

Contract diagnostics always run (they need no toolchain). The build/run cases—input delivery,
held/pressed/released state, pong mutations through the `step` lens, draw-log order, the skip rule,
`done`/`quit`, exit codes, a fatal trap app, and a window-mode smoke when a display exists—skip
with a visible `UNAVAILABLE` report when clang, pkg-config or SDL2 is missing.
