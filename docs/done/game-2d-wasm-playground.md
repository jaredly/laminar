# Plan: game-2d on direct Wasm in the web editor

Status: done, all five phases, 2026-12-30.

## Goal

In the playground, `platforms/game-2d/apps/asteroids.lm` runs with the **Direct Wasm** backend,
as it does with TypeScript and Reference. `pong.lm` and `empty.lm` run too.

## Why it does not work today

- `web/wasm-program.ts` refuses any program with hosted operations.
- `local:game-2d` has no `wasm-direct-browser` adapter, and `host.ts` lists only `reference` and
  `ts`.
- The platform's native entries cannot cross the direct Wasm boundary: `platformStart` returns a
  tuple and `platformStep` takes a lens.
- The playground's entry, `platformPlayBrowser`, compiles for direct Wasm but cannot run. Its
  whole game is one call, and the arena is only rewound between calls. Classic asteroids
  allocates about 570 KB per frame when optimized.

## Design decisions

1. **The worker drives the frame loop and holds `State` as data.** Each frame is one Wasm call,
   so the loader rewinds the arena each time. `State` is decoded to JavaScript after a call and
   encoded again for the next, under boundary ABI 1. This needs no change to the Wasm backend,
   the runtime or the boundary.
2. **`State` must be transferable data on this backend.** An app whose `State` holds a function
   value gets a boundary diagnostic on direct Wasm and still runs on the other engines.
3. **An adapter may name its own `entries`.** The manifest's `entries` are shared by every
   adapter today. C keeps `platformStart`/`platformStep`, which update `State` in place; only
   the Wasm adapter uses the by-value wrappers.
4. **The platform's browser host drives the Wasm program.** The host already owns input, timing
   and drawing. `repl.worker.ts` stays generic and runs the generator the host gives it.
5. **The playground always optimizes, with a larger arena.** Unoptimized classic mode allocates
   about 3.6 MB per frame. The adapter sets `maxMemoryPages` to 8192 (512 MiB, grown on demand),
   which covers the 32000-asteroid stress mode.

Rejected:

- **One long-running loop.** It needs the guest to suspend (JavaScript Promise Integration or
  `SharedArrayBuffer`) and a collector for the direct Wasm runtime.
- **An opaque `State` handle kept inside Wasm.** It needs a new boundary form and a per-frame
  copy between arenas. Reconsider it if the data round trip below becomes the bottleneck.

Not in scope: making stress mode faster, and a standalone page host for
`laminar build --target wasm-direct-browser`. With the new adapter, that CLI build reports
`assembly/missing-default` until such a host exists.

## Measurements

Taken from a scratch prototype of decisions 1 and 5, run in Bun with stub drawing operations.
No browser and no canvas painting are included.

| Mode | Frame, median | Of which `State` round trip | Arena peak |
| --- | --- | --- | --- |
| Classic (3600 frames) | 3–4 ms | about 3 ms | 4 MiB |
| Stress, 2000 asteroids | 69–82 ms | about 12 ms | 89 MiB |
| Stress, 32000 asteroids | about 700 ms | about 170 ms | 437 MiB |

The round trip was timed with an entry that only takes and returns `State`. `pong.lm` and
`empty.lm` also build with the same wrappers.

### Browser playground timings

Measured in the built/dev playground served by Vite, in headless system Chrome through
`playwright-core`, on 2026-12-30. Each sample is the wall-clock time in the page from posting a
frame reply to receiving the next `frame` suspension, while playing `asteroids.lm`: classic over
120 frames after warmup; stress over 80 frames after toggling mode `2` (2000 asteroids).

| Backend | Mode | Median | p90 | Mean |
| --- | --- | --- | --- | --- |
| TypeScript | Classic | 8.5 ms | 15.4 ms | 9.6 ms |
| TypeScript | Stress | 839 ms | 1078 ms | 848 ms |
| Direct Wasm | Classic | 12.4 ms | 20.4 ms | 13.5 ms |
| Direct Wasm | Stress | 280.5 ms | 305.8 ms | 281.1 ms |

These browser-playground wall-clock times include the worker messaging round trip and differ in
method from the scratch-prototype Bun table above, which times calls with stub drawing operations
and no browser or canvas painting.

## Phases

### 1. Per-adapter entries (simple) — complete

- `src/platform/manifest.ts`: an adapter may declare `entries`, which replaces the platform's
  for that profile. Validate it as the top-level list is validated.
- `src/platform-project.ts` and `src/project-files.ts`: take the entries of the selected
  adapter.
- Document the field in `docs/platform-author-guide.md`.
- Tests: an override changes the exported entries of its profile and no other; a name that is
  not declared is a diagnostic.

### 2. game-2d Wasm contract (simple) — complete

- `platform/entry.lm`: add the by-value wrappers.

  ```lm
  type PlatformPlayed = {state: State, done: Bool}

  fn platformPlayStart(): PlatformPlayed {
      let mut (state, finished) = platformStart()
      PlatformPlayed.{state: state, done: finished}
  }

  fn platformPlayFrame(mut state: State, input: Input): PlatformPlayed {
      let finished = platformStep(~state, input)
      PlatformPlayed.{state: state, done: finished}
  }
  ```

- `platform/platform.json`: add a `wasm-direct-browser` adapter with
  `entries: ["platformConfig", "platformPlayStart", "platformPlayFrame"]`, `entryPolicy:
  "repeatable"` and `maxMemoryPages: 8192`. Keep `c-native` first, since the playground checks
  with the first adapter.
- Run `bun run web:platforms`.
- Check that `bun test ./test/platforms/game-2d.test.ts` still passes.

### 3. Run it in the playground (complex) — complete

- New worker-safe module `web/platform-wasm.ts`: prepare the bundled platform with the
  `wasm-direct-browser` profile, validate the boundary, and emit the binary and loader with
  `wasmBoundaryTarget`, optimized. It follows `web/platform-emit.ts`.
- Load the generated loader (module text) in the worker, for example through a Blob URL. Confirm
  that the same code path runs under `bun test`.
- Bind the host's `operations`, keyed by qualified name (`Draw.circle`), to the loader's symbols
  (`drawCircle`) using the boundary plan's `hosts`, and wrap results as `{status: 'ok', value}`.
- `src/browser-platform.ts`: a host that supports `wasm` supplies a generator that drives the
  exported entries.
- `platform/host/browser/host.ts`: implement it (configure, start, then await input and call
  `platformPlayFrame` until `done` or `quit`), reusing `Driver.nextBrowserFrame`. Add `wasm` to
  `engines`.
- `web/repl.worker.ts`: for a hosted Wasm document whose host has that generator, run it through
  the existing suspension loop. Other hosted platforms keep `hostedWasmMessage`.
- Tests, in `test/web-repl-worker.test.ts`: the three apps run on `wasm`; scripted input changes
  what is drawn; `quit` exits 0; several hundred asteroids frames do not exhaust the arena.
- Play asteroids in Chromium, classic and stress, and record frame times in Measurements next to
  TypeScript's.

### 4. Inspection tabs (simple) — complete

- `web/inspect.ts`: for a platform with this adapter, show the WAT, optimized IR and concrete IR
  of the boundary program in place of the "cannot be shown" message.
- Test in `test/web-inspect.test.ts`.

### 5. Documentation (simple) — complete

- `examples/platforms/game-2d/Readme.md`: the web editor runs Direct Wasm; state the
  transferable-`State` requirement.
- Update `docs/backend-feature-matrix.md`, then move this plan to `docs/done/`.
