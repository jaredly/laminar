# game-2d

The `local:game-2d` platform gives an application one fixed-size screen, shape and text drawing
through hosted `Draw` calls, and per-frame mouse and keyboard `Input`. Each frame, `step` updates
state in place through a lens, while `draw` and `done` read it through a read-only lens. The native
C adapters keep state in their SDL2 host (boundary ABI 3): a desktop executable through `c-native`
and an Android package through `c-android`, sharing the same host core. The web editor runs the
same applications in a canvas preview on the Reference interpreter, TypeScript, and Direct Wasm
backends.

- Plan: [A 2D game platform (C first)](../../../docs/done/2d-game-platform.md)
- Plan: [game-2d on direct Wasm in the web editor](../../../docs/done/game-2d-wasm-playground.md)
- Plan: [Touch controls for game-2d in the web playground](../../../docs/done/game-2d-touch-controls.md)
- Plan: [Android shell for game-2d on the C backend](../../../docs/plans/game-2d-android-c.md)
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

`check` is source-only and does not require the adapter host files, SDL2 or the other build
toolchains. The same applies to checking a package file directly, for example
`bun run laminar check examples/platforms/game-2d/platform/Draw.lm`.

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

### Android

`--target android` selects the `c-android` adapter. It uses the same C emitter and boundary ABI 3
as the desktop host, with the shared host core, an SDL2 Android shell and a generated Gradle
project. A default build produces an installable debug APK:

```sh
# Build pong's debug APK at /tmp/pong-android/pong.apk.
bun run laminar build examples/platforms/game-2d/apps/pong.lm --target android -o /tmp/pong-android

# Build, install with adb, and launch MainActivity on the attached device or emulator.
bun run laminar run examples/platforms/game-2d/apps/pong.lm --target android

# Choose one device when several are attached.
bun run laminar run examples/platforms/game-2d/apps/asteroids.lm --target android --serial emulator-5554
```

`build` copies the package to `<app>.apk` (kind `android-apk`) or `<app>.aab` (kind `android-aab`)
at the artifact root. The staged Gradle project is under `android/`, with generated libraries in
`android/app/src/main/jniLibs/<abi>/`, generated C under `host/laminar_generated/` (or
`host/laminar_generated/<abi>/` per ABI for multi-ABI packages), and the build recipe and inventory
alongside them. `run` supports
installable debug APKs only: it builds into a temporary artifact directory, runs `adb install -r`,
starts `<applicationId>/dev.laminar.android.MainActivity`, then removes the temporary directory
(the activity stays running on the device). It fails clearly when no device or more than one is
attached, and rejects a project whose Android metadata requests an AAB.

#### Toolchain and SDL2 preparation

Android builds need JDK 17, an Android SDK (`ANDROID_SDK_ROOT` or `ANDROID_HOME`) with
`platforms;android-35`, `build-tools;35.0.0` (any installed build-tools version is probed and
fingerprinted) and `platform-tools` (`adb`), an NDK r27c (`27.2.12479018`) or newer
(`ANDROID_NDK_HOME` or `ANDROID_NDK_ROOT`, or `ANDROID_NDK_CLANG`), Gradle 8.11.1
(`ANDROID_GRADLE`/`GRADLE`, or `gradle` on `PATH`; the generated template also pins the Gradle
wrapper) and Java (`ANDROID_JAVA_HOME`/`JAVA_HOME`, or `java` on `PATH`). The template pins Android
Gradle Plugin 8.7.3. Missing tools are `assembly/tool-missing` diagnostics naming the tool or
environment variable.

Prepare the pinned SDL2 2.30.10 Android dependency once per machine; ordinary builds never access
the network:

```sh
bun run android:prepare-sdl2
# Options: --root <dir> --abi arm64-v8a,x86_64 --archive <SDL2-2.30.10.tar.gz> --force
# Optional override of the prepared root:
export ANDROID_SDL2_ROOT=<dir>
```

The default prepared root is `$LAMINAR_CACHE/android-sdl2` (or `~/.cache/laminar/android-sdl2`).
The command requires the NDK, `cmake`, `ninja` and `tar`, cross-compiles `libSDL2.so` for the
requested ABIs, copies the SDL2 headers and `SDLActivity` Java sources, and records `version.txt`.
A missing or incomplete root is `assembly/library-missing` naming the preparation command. See the
[Android template README](../../../src/backends/c/android-template/README.md) for the baseline table,
environment variables, staging shape and package checks.

#### `android.json`

An application may place an optional Android metadata file beside its `.lm` file: `android.json`,
or `<app-name>.android.json` when several applications share one directory. The game-2d examples
share `apps/`, so `apps/pong.android.json` and `apps/asteroids.android.json` give them distinct
package ids and labels; `apps/empty.lm` uses the defaults. Their metadata leaves the default
single ABI (`arm64-v8a`); add `"abis": ["x86_64"]` or `"abis": ["arm64-v8a", "x86_64"]` to test an
`x86_64` emulator or produce a universal package. The format is:

```json
{
    "applicationId": "dev.laminar.pong",
    "label": "Pong",
    "versionName": "1.0",
    "versionCode": 1,
    "minSdk": 24,
    "compileSdk": 35,
    "targetSdk": 35,
    "abis": ["arm64-v8a", "x86_64"],
    "orientation": "sensorLandscape",
    "icon": "icon.png",
    "artifact": "apk"
}
```

Defaults are `label` = app filename stem, `applicationId` = `dev.laminar.<app>`, `versionName` =
`1.0`, `versionCode` = 1, `minSdk` = 24, `compileSdk`/`targetSdk` = 35, `abis` = `["arm64-v8a"]`,
`orientation` = `sensorLandscape` and `artifact` = `apk`. An `applicationId` is required explicitly
for `artifact: "aab"`; unknown fields are rejected. `abis` accepts one or more of `arm64-v8a` and
`x86_64` (the first is the check/preview target, and each ABI gets its own emitted target key and
fingerprint); unsupported ABIs such as `armeabi-v7a` are rejected. `icon` is a relative `.png` or
`.xml` path inside the application directory, validated at build time and staged as the launcher
icon. `minSdk` must be at least 21 and no greater than `compileSdk`, and `targetSdk` must lie
between `minSdk` and `compileSdk`. Changing only the metadata repackages without recompiling C;
unchanged inputs reuse the artifact cache.

#### Debug APK, release AAB and signing

`artifact: "apk"` (the default) runs Gradle's `assembleDebug` with Gradle's generated debug
keystore, so the APK installs directly with `adb install -r`. `artifact: "aab"` runs
`bundleRelease` and copies the release Android App Bundle to `<app>.aab`; it requires an explicit
`applicationId` and release signing keys. Release signing comes from environment variables or
Gradle properties, never from a committed keystore:

| Field          | Environment                                              | Gradle property                    |
| -------------- | -------------------------------------------------------- | ---------------------------------- |
| Keystore path  | `ANDROID_KEYSTORE` (or `ANDROID_KEYSTORE_PATH`)          | `laminar.android.keystore`         |
| Store password | `ANDROID_KEYSTORE_PASSWORD` (or `ANDROID_KEYSTORE_PASS`) | `laminar.android.keystorePassword` |
| Key alias      | `ANDROID_KEY_ALIAS`                                      | `laminar.android.keyAlias`         |
| Key password   | `ANDROID_KEY_PASSWORD` (or `ANDROID_KEY_PASS`)           | `laminar.android.keyPassword`      |

Gradle properties are read from `$GRADLE_USER_HOME/gradle.properties` (or
`~/.gradle/gradle.properties`), `ORG_GRADLE_PROJECT_*` environment variables, or the standard
`android.injected.signing.*` properties. Missing or incomplete signing fails with
`assembly/release-signing`; the keystore is never staged into the artifact or repository. A
multi-ABI project compiles each ABI separately and packages all of its `.so` files into one
universal APK or AAB.

#### Touch, input and virtual keys on Android

Android finger events feed the same `Input.Touch` fields and `TouchMode` contract as the browser
and desktop hosts; SDL's touch-to-mouse emulation is suppressed in every touch mode so one finger
is never both a touch and a mouse click. Physical keyboards and mice map to the same key and
button names as desktop. In detail:

- `Input.TouchMode.Off` ignores touches (`apps/empty.lm`).
- `Input.TouchMode.Keys(keys)` draws a host-side virtual key bar with at least 44 dp targets,
  scaled with the letterboxed viewport so visuals and hit areas match. It appears on touch-capable
  devices or after the first touch, not on a keyboard-only session. Each pointer is captured and
  tracked by pointer id, two fingers on one button keep the key held until both release, and the
  bar's keys are unioned with physical keys so releasing one source does not release the other.
  `apps/pong.lm` shows `Up`/`Down` for `ArrowUp`/`ArrowDown`.
- `Input.TouchMode.Native` sends raw contacts to the application with stable pointer ids and
  buffered press/release edges (`apps/asteroids.lm` uses one finger to steer and thrust and
  another to fire).
- Android Back maps to the game's quit path (the same path as `Escape`): held input is cleared,
  the application's quit frame is presented, and the activity finishes.

#### Lifecycle, rotation and process death

The application's logical `width x height` never changes: Android creates a fullscreen surface,
sets SDL's logical size to the app size with nearest scaling, and letterboxes it with black bars.
Rotation and resize update only the viewport and the logical transform, never `Input.width` or
`Input.height`. The manifest declares `configChanges` so the activity is not recreated on
rotation/size changes and the native `State` survives. Pausing or backgrounding the app stops
stepping and clears held keys, buttons and touches, and input is ignored while paused; resuming
resets the frame clock so `dt` does not include the pause and preserves `State`. Surface loss,
recreation and resize redraw the frame. If Android kills the process, the next launch is a cold
start from `init`: `State` is arbitrary Laminar data and is not serialized or restored. There is
no desktop FPS overlay on Android; `logcat` tag `LaminarGame` logs surface/presentation details,
`finished after <n> frame(s)` on a clean finish, and `fatal: <code>: <message>` before finishing
on a program or host failure.

#### Emulator, device and tests

For an emulator use an `x86_64` image; for a physical device use `arm64-v8a`. The example Android
metadata files use the default `arm64-v8a` ABI, so add `"abis": ["x86_64"]` (or both ABIs) beside
the app before running on an `x86_64` emulator. Once a device is visible in `adb devices`, run
with `--target android`. When several are attached, pass `--serial`. Inspect
logs with `adb logcat -s LaminarGame`. Manual checks: play Pong with the virtual arrow buttons and
two fingers on one button; play Asteroids with three simultaneous fingers and slide outside a
region; use a physical keyboard/mouse if available; press Back; rotate; background and resume;
force-stop and cold-start; and confirm logcat has no fatal errors. A release AAB can be validated
with `bundletool validate --bundle=...` when `bundletool` is installed.

The automated Android tests are `test/platforms/c-android-profile.test.ts`,
`test/platforms/c-android-slice.test.ts` and `test/platforms/c-android-package.test.ts`.
Toolchain-free profile/config/recipe validation and fake-tool staging always run; real APK/AAB,
`aapt2`, `apkanalyzer`, `bundletool`, emulator/device and release-signing cases skip visibly with
`UNAVAILABLE` naming the missing SDK, NDK, Gradle, Java, adb or SDL2 pieces. CI does not provision
Android emulator images, so a real device/emulator pass is a manual check with the pinned toolchain
above.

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
  `apps/asteroids.lm` uses it for invisible controls: a vertical steering drag on the left half
  and firing on the right half.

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
run it. The adapter sets `maxMemoryPages` to 1024 (64 MiB, grown on demand), which covers classic
and the maximum stress mode.

## FPS debug overlay

Set `LAMINAR_GAME2D_DEBUG=1` (any non-empty value except `0`) to draw a small host-side overlay in
the top-left corner of the desktop window. It is off by default and only applies to desktop window
mode (the Android host does not draw it). The overlay reports:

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
- `apps/asteroids.lm`, with its modules in `apps/asteroids/`: asteroids with flocking space-boids, and a stress test. On touch devices it
  uses `Input.TouchMode.Native` and draws no controls: drag vertically on the left half to steer,
  with the finger in the second quarter of the width to thrust as well (the first quarter only
  turns); hold the right half to fire; and tap to restart after game over. With a keyboard or mouse, **ArrowLeft/ArrowRight**
  (or **a/d**) turn, **ArrowUp** (or **w**) thrusts, **space** or the left mouse button fires,
  **Enter** restarts after the game ends and **Escape** quits. Shooting asteroids scores; each one
  destroyed gives birth to a clump of boids, which flock and steer around the asteroids, and
  shooting (-50) or ramming (-25) a boid costs points, bursts it into outward streaks, and shows the
  lost points in red. **2** starts stress mode (2000 asteroids,
  invulnerable ship, rapid fire), **=** and **-** double and halve the asteroids (250 to 16000), and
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

| File                                                                  | Role                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/platform.lm`                                                | The contract: `State`, value requirements, `init`, `step`, `draw`, `done`.                                                                                                                                                                                                            |
| `platform/Draw.lm`                                                    | `Draw` effect, `Color`, six hosted operations, `textWidth` and pure color helpers.                                                                                                                                                                                                    |
| `platform/Input.lm`                                                   | The `Input` record, `TouchMode`, `Touch`, list predicates and touch lookups.                                                                                                                                                                                                          |
| `platform/Driver.lm`                                                  | `Config`, and `start` and `step`, which draw a frame and say whether it is the last.                                                                                                                                                                                                  |
| `platform/entry.lm`                                                   | `platformConfig`, `platformStart`, `platformStep`, the by-value `platformPlayStart`/`platformPlayFrame` wrappers, and `platformPlayBrowser`.                                                                                                                                          |
| `platform/platform.json`                                              | Inventory, entries, `linkImports`, and three adapters: `c-native` (ABI 3, executable, repeatable, `pkgConfig: ["sdl2"]`), `c-android` (ABI 3, executable, repeatable, `androidLibraries: ["sdl2"]`) and `wasm-direct-browser` (repeatable, by-value entries, `maxMemoryPages: 1024`). |
| `platform/host/browser/`                                              | Web editor host, canvas rendering, keyboard/mouse/virtual-key input, touch pointer tracking, and the Direct Wasm frame driver.                                                                                                                                                        |
| `platform/host/common/`                                               | Shared C host core: draw operations and skip rules, input state, touch modes, virtual keys, headless draw logging and formatting.                                                                                                                                                     |
| `platform/host/c/main.c`                                              | Desktop SDL2 shell (window, events, desktop frame loop, FPS overlay) and headless scripted mode.                                                                                                                                                                                      |
| `platform/host/android/main.c`                                        | Android SDL2 shell (`SDL_main`/`libmain.so`, fullscreen letterboxed presentation, SDL lifecycle/input events, virtual key bar).                                                                                                                                                       |
| `apps/pong.lm`, `apps/pong.android.json`                              | The example game and its Android package metadata.                                                                                                                                                                                                                                    |
| `apps/asteroids.lm`, `apps/asteroids/`, `apps/asteroids.android.json` | The touch-native example game and its Android package metadata.                                                                                                                                                                                                                       |
| `apps/empty.lm`                                                       | Minimal smoke app (uses the Android development defaults).                                                                                                                                                                                                                            |
| `test/platforms/game-2d.test.ts`                                      | Contract diagnostics and headless execution corpus (plus shared-core touch/virtual-key cases).                                                                                                                                                                                        |
| `test/platforms/c-android-*.test.ts`                                  | Android profile/recipe/assembly/package tests; real-toolchain cases skip visibly when Android tools are absent.                                                                                                                                                                       |

```sh
bun test ./test/platforms/game-2d.test.ts
```

Contract diagnostics always run (they need no toolchain). The build/run cases—input delivery,
held/pressed/released state, pong mutations through the `step` lens, draw-log order, the skip rule,
`done`/`quit`, exit codes, a fatal trap app, and a window-mode smoke when a display exists—skip
with a visible `UNAVAILABLE` report when clang, pkg-config or SDL2 is missing. Android profile,
config and fake-tool staging cases also run without an Android toolchain; the real APK/AAB cases
skip visibly with `UNAVAILABLE` when the SDK, NDK, Gradle, Java, adb or prepared SDL2 is missing.
