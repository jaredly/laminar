# Touch controls for game-2d in the web playground

Status: complete (2026-12-30). Written against main `4fa6e6b2`.

## Outcome

`examples/platforms/game-2d/apps/asteroids.lm` can be played on a touchscreen in the web
playground, including steering with one finger while thrusting and firing with two others. No
keyboard is needed to start, play, lose, and restart a classic game.

The plan supports both proposed approaches, because they solve different problems:

1. **Platform-drawn virtual keys.** An app declares the keys its touch UI should offer. The
   playground renders an accessible button for each one, and those buttons feed the existing
   `keysDown`/`keysPressed`/`keysReleased` input. The app's `step` does not change. This makes
   key-driven games playable without per-game touch code. `pong.lm` is the example.
2. **App-handled multitouch.** The game-2d `Input` gains a list of active touch points and their
   press/release events. The app reads them and defines its own zones and gestures. Asteroids uses
   this for a vertical steering drag on the left and **THRUST** / **FIRE** regions on the right.
   `asteroids.lm` uses this in its final state.

Changing the Asteroids touch setting to `Input.Keys(["ArrowUp", "ArrowLeft", "ArrowRight", " "])`
switches it back to the button layout without touching its game logic. There is no runtime switch
between the two layouts in this plan.

## What is missing today

- `game-2d` input is keyboard and mouse only. The browser view listens for `keydown`/`keyup` and
  mouse events on the canvas; there is no touch or pointer handling.
- `Input` has no way to represent two fingers at once. Mouse coordinates are one position, and
  browser touch events normally turn into an emulated mouse event as well.
- The contract has no way for an app to tell a host that it wants virtual keys or that it handles
  touches itself.
- The canvas has no `touch-action` rule, so a drag on it scrolls the page or triggers browser
  gestures. The fixed 3:2 canvas can also exceed the viewport in landscape on a phone.

The C host has no touch input either. It is not a target of this work, but it must continue to
build and run when `Input` and the platform config gain fields.

## Design decisions

1. **Virtual keys are presentation over keyboard input; native touch is real input.** A virtual
   button is another source of the same key, so existing apps need no input changes and physical
   and virtual keys can be held together. A touch-native game needs pointer identity, positions
   and simultaneous contacts, so those belong in `Input`, not in synthetic key presses.
2. **The app chooses one touch mode explicitly.** The contract gains a required `touch ::
   Input.TouchMode` value: `Off`, `Keys(List(String))`, or `Native`. The two active modes are
   mutually exclusive, so platform buttons and app hit regions never fight over the same touch.
   `Keys` lists the keys the *touch UI* should show, not every key the game understands: Asteroids
   also recognises `Escape`, `Enter`, `1`, `2`, `=` and `-`, but those do not all belong in a button
   bar.
3. **Touch mode travels with the existing window config.** `Driver.Config` and the browser's
   `GameConfig` gain the field, so the Reference, TypeScript and Direct Wasm paths all publish it
   before the first frame. Native C receives it in the generated config struct and ignores it for
   now. This adds a required contract value to all game-2d apps; the repository's three apps are
   updated rather than making the value optional.
4. **Browser code owns pointer lifetime; the app owns touch semantics.** The browser host captures
   and releases pointers, reports stable ids and logical-pixel positions, and guarantees that
   cancellation or focus loss produces releases. It does not guess zones or gestures. Only the
   game knows where its ship, HUD and controls are, and keeping the mapping in Laminar makes it
   portable and testable on every engine.
5. **Touch lists mirror the keyboard lists.** `Input` gains `touchesDown` (current positions),
   `touchesPressed` and `touchesReleased` (events since the last frame), each a `List(Touch)` where
   `Touch = {id: Int, x: Float, y: Float}`. There is no separate move-event list: held positions
   are enough to compute drag. Pressed and released lists preserve a tap that starts and ends
   between two frames.
6. **Asteroids has one control model for keyboard and touch.** `step` computes the same analog
   turn rate and held actions from whichever source is active. Keyboard left/right become turn
   `-1`/`+1`; the steering drag produces a clamped rate between them. Touch does not bypass
   `flyShip` or add a second movement path.
7. **Keyboard and mouse remain first-class.** Virtual buttons appear only on touch-capable devices
   or after the first touch/pen contact. Native touch zones are drawn only after the first touch,
   so the desktop view stays as it is. DOM buttons have accessible names, focus styles and at
   least 44 CSS-pixel targets; native zones are larger than that and scale with the canvas.

## Contract and input sketch

```lm
// Input.lm
type TouchMode = [Off, Keys(List(String)), Native]

type Touch = {id: Int, x: Float, y: Float}

type Input = {
    // ... existing fields ...
    touchesDown: List(Touch),
    touchesPressed: List(Touch),
    touchesReleased: List(Touch),
}
```

```lm
// In an app root
touch :: Input.TouchMode
const touch = Input.Native
```

`Touch.id` is the host's pointer id and stays the same for one contact. Coordinates are logical
canvas pixels, like mouse coordinates, and may be outside `0..width` while a captured drag
continues past the canvas edge. A released touch carries its last position. Hosts without touch
supply empty lists. The order of `touchesDown` is unspecified; apps find contacts by id.

`Driver.Config` becomes `{width, height, title, fps, touch}`. `platformConfig()` fills it from the
app's required `touch` value.

## Phases

### 1. App-declared touch mode (simple)

Status: complete.

- Add `TouchMode` to `Input.lm`, document its constructors, and add `touch :: Input.TouchMode` to
  `platform.lm`'s requirements.
- Add `touch` to `Driver.Config`, fill it in `entry.lm`'s `platformConfig()`, and add it to
  `GameConfig` in the browser host's `state.ts`.
- Give the existing apps explicit modes: `empty.lm` → `Input.Off`, `pong.lm` →
  `Input.Keys(["ArrowUp", "ArrowDown"])`, `asteroids.lm` → `Input.Keys(["ArrowUp", "ArrowLeft",
  "ArrowRight", " "])` for now. Phase 5 changes Asteroids to `Input.Native`.
- The C host needs no behaviour change; regenerate its checked-in generated bindings and check
  that reading and dropping the larger config still works.
- Update every test `GameInput`/configure object for the new fields, and add contract cases for a
  missing `touch` and a wrongly typed one. Update the contract snippets in `Readme.md` and
  `docs/platform-author-guide.md`, then run `bun run web:platforms`.

### 2. Platform-drawn virtual keys (complex)

Status: complete.

- Move the browser host's key/mouse buffering out of `view.tsx` into a pure module that can be
  tested without React. Keep physical and virtual sources separate and compute
  `keysDown`/`keysPressed`/`keysReleased` from their union, so releasing a virtual key cannot
  release the same key still held on the keyboard, and vice versa. A tap within one frame keeps
  both its press and release edge.
- In `view.tsx`, when `config.touch` is `Input.Keys`, render a control bar directly below the
  canvas with one real `<button>` per listed key, in order, wrapping on narrow screens. Pointer
  down holds the key; pointer up, cancel, lost capture, blur, a new operation and unmount release
  it. Track each pointer by id, including two fingers on the same button. A button uses pointer
  capture so sliding off it does not lose the key or the release. Prevent default on the button
  so it does not also click, select text or focus away from the game.
- Present key names compactly (`ArrowUp` as `▲`, space as `Space`, otherwise the key name) and
  give each button an accessible name that is not a glyph alone. Show the bar when the primary
  or any pointer is coarse, or after the first touch/pen event in the view; do not rely only on a
  hover media query, which misses hybrid laptops.
- In this mode the canvas does not take raw touches. The buttons are outside the canvas, so their
  pointer events never reach the game's mouse or touch handlers.
- Tests: pure tests for union/release behaviour, two pointers on one key, same-frame taps, cancel
  and clear; a view-level check in a touch-emulated browser that Pong responds to the buttons and
  that no mouse fire is produced. Existing worker tests already prove that `keysDown` drives the
  apps.

### 3. Touch records in `Input` and non-browser hosts (simple)

Status: complete.

- Add `Touch` and the three list fields to `Input.lm`, with the semantics above. Keep the existing
  predicates and add small list helpers only where Asteroids would otherwise duplicate a search.
- Update the C host's `make_input` in `main.c` to supply empty touch lists, and regenerate the
  generated bindings. Add scripted-mode tokens such as `touchdown:<id>,<x>,<y>`,
  `touchmove:<id>,<x>,<y>`, `touchup:<id>` and `touchcancel:<id>` so app mapping can be tested
  deterministically without a browser. SDL finger events remain a later native feature.
- Update the shared test `gameFrame()` helper. Reference and TypeScript pass the new fields in
  the frame input, and Direct Wasm now carries them through `platformPlayFrame` as well.
- Tests: a worker case on Reference, TypeScript and Direct Wasm whose app draws from
  `Input.touchesDown`/`touchesPressed`/`touchesReleased`, including two contacts and a same-frame
  tap; headless script cases in `test/platforms/game-2d.test.ts` for all four tokens.

### 4. Browser multitouch capture in `Native` mode (complex)

Status: complete.

- Add a pure pointer tracker beside the browser host. It accepts pointer down/move/up/cancel and
  clear, keeps only touch and pen pointers (mouse stays on the existing mouse path), assigns
  stable ids, stores the latest logical position, and buffers presses and releases until the
  frame reply consumes them. Reuse one coordinate conversion for mouse and touch so the CSS
  scaling of the canvas cannot make the two disagree.
- In `view.tsx`, enable this path only when `config.touch` is `Input.Native`. Put
  `touch-action: none` and user-selection suppression on the canvas, capture each pointer on
  down, call `preventDefault` on the handled pointer events, and do not populate mouse fields from
  them. Handle pointer cancel, lost capture, window blur, visibility loss and operation reset by
  releasing every active contact, so the next frame tells the app even when the browser does not
  deliver pointer up.
- Add the three touch arrays to `GameInput` and to the buffer flushed on each frame reply. With no
  active touches they stay empty and add no per-contact work to the keyboard or mouse paths.
- Tests: pure tracker cases for two or more pointers, movement, leaving the canvas while captured,
  press and release between frames, cancel, blur, reset, mouse exclusion and a scaled canvas.
  Check in a touch-emulated browser that a canvas touch produces touches but no mouse button and
  does not scroll the page.

### 5. Asteroids touch-native controls (complex)

Status: complete.

- Add a small `Controls = {turn: Float, thrust: Bool, trigger: Bool}` layer in `asteroids.lm`.
  Read keyboard and mouse into it as today, and change `flyShip` from separate left/right booleans
  to one turn value in `-1..1`. Apply the same values in `turnShip(4.2 * turn * dt)`, so keyboard
  play is unchanged and touch can produce partial turn rates.
- Add only plain data to `State` for direct Wasm compatibility: one pointer id per action, the
  steering touch's starting Y, and a `touchUI` flag. On `Input.Native`:
  - The left region, about the left 56% above the 60-pixel status strip, is the steering pad. The
    first touch starting there acquires it. Compute `dy = currentY - startY`, ignore a small dead
    zone, and map upward drag to left/counter-clockwise and downward drag to right/clockwise,
    reaching full turn at roughly 12% of the screen height. Continue tracking that id outside the
    region until release or cancel, which sets turn back to zero.
  - The right side is split into an upper **THRUST** region and a lower **FIRE** region, leaving a
    gap and avoiding the status strip. A touch starting in either acquires that action if it is
    free; a second finger for the same action is ignored. Actions stay held while the owning id
    is down, even if it slides out, and are cleared by release or cancel. Separate ids therefore
    allow steering, thrust and fire at once. A press and release between frames still fires once.
  - While `over` is true, a new touch restarts a classic game and does not also steer or fire.
    Existing keyboard restart and mode shortcuts stay as they are; mode switching from touch is
    not added here.
- Draw the regions in `draw` with the existing translucent `Draw.rect`/`Draw.text` primitives,
  including a steering thumb and pressed states, after the first touch sets `touchUI`. These are
  game pixels, so hit testing and visuals share the same constants and scale together. Use the
  touch wording for the game-over prompt when `touchUI` is set, and do not show keyboard-only mode
  hints in that state.
- Tests: script touch drags up and down and assert the ship heading changes in opposite
  directions and stops on release; hold steering, thrust and fire together across frames and
  assert all three effects; slide an owned touch out of its zone and assert the action persists;
  cancel every action and assert nothing sticks; tap to restart after game over. Run the same
  scenarios through the headless script and the worker on Reference, TypeScript and Direct Wasm.
  Keep `pong.lm` on `Input.Keys` as the virtual-key example, and switch `asteroids.lm` to
  `Input.Native`.

### 6. Presentation, docs and final checks (simple)

Status: complete.

- Fit the game canvas and the virtual button bar inside the platform pane on narrow and short
  screens: the canvas should shrink to the available width *and* height while keeping 3:2, so
  landscape phones do not hide the bottom HUD or button bar behind a scroll. Leave normal desktop
  sizing alone. Add the control-bar styles to `platform-pane.css`; keep touch rules scoped to the
  game view.
- Document the `touch` requirement, the three modes, the pointer lifecycle and the new `Input`
  fields in the game-2d `Readme.md` and the platform author guide. Regenerate the bundled
  playground files after every bundled source edit.
- Final checks:
  - `bun test ./test/platforms/game-2d.test.ts`
  - the game-2d, Pong and Asteroids cases in `test/web-repl-worker.test.ts` on all three engines
  - the new pure input/touch tests, `test/web-platforms.test.ts`, `bun run typecheck`, and targeted
    formatting
  - a real touch-emulated browser pass: hold steering, thrust and fire with three fingers, release
    outside the canvas, background/resume, change orientation, and confirm a desktop keyboard and
    mouse still work and Pong's arrow buttons work.

## Out of scope

- SDL finger events and on-screen controls in the native C window; C only keeps the new fields and
  supplies empty touch lists.
- Platform-level gesture recognition, analog sticks, haptics or a user preference to switch touch
  layouts at runtime.
- Touch controls for Asteroids stress mode; classic play and restart are the target.
