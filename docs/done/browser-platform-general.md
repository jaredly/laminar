# Plan: browser platforms live with their platform packages

Source task: [`docs/tasks/browser-platform-general.md`](../tasks/browser-platform-general.md).

Status: implemented (2026-12-16).

## As shipped

The plan text below is kept as written; two places differ from what shipped:

- The runnable image-draw application is `examples/platforms/image-draw-panel/` (`panel.lm`,
  `Settings.lm`, `Mode.lm`), a sibling directory of the platform package, not
  `image-draw/apps/`: an application needs a package root of its own.
- `portable-cli`'s runnable playground application is `examples/platforms/portable-cli/apps/hello.lm`
  (an `app { pf: platform "../" }` header); the package root's `main.lm` is the contract's
  application module and cannot itself be an app.

## What this changes

A **browser platform** is the glue that lets one platform package run inside the web playground:

- a worker-side **host** — foreign hooks for the reference evaluator and host operations for the
  compiled TypeScript backend — that turns hosted operations into structured-cloneable events and
  suspensions;
- a React-free **reducer** that folds those events into pane state on the main thread; and
- a main-thread **panel view** (the platform pane) with its own controls.

All three are ad hoc in `web/` today. This plan moves them into each package as
`examples/platforms/<name>/host/browser/`, makes the playground's registries **generated** from the
packages (so `platform.json` remains the only source of a platform id), adds a small
platform-declared way for a view to supply the input a run starts with, and uses it to add browser
support to `image-draw` and `portable-cli`.

Nothing about the compiler manifest or the boundary changes: a package's browser glue is
playground code, not an adapter.

## Where we are

| File | Lines | What it is |
| --- | --- | --- |
| `web/browser-platform-state.ts` | 141 | platform ids, the reducer interface, console/demo-io/text-game state, events and reducers, `noBrowserHostMessage`, terminal-suspension decoding |
| `web/browser-platforms.ts` | 98 | worker-safe host registry (`createHost` → foreign hooks + host operations) |
| `web/browser-platform-views.tsx` | 76 | main-thread view registry and the React view contract |
| `web/demo-io-host.ts` | 228 | the demo-io in-process host (reference + compiled TS) |
| `web/text-game-host.ts` | 153 | the text-game in-process host |
| `web/PlatformConsole.tsx` | 230 | shared console UI **and** `DemoIoConsoleView`, `consoleKey` |
| `web/TextGame.tsx` | 135 | the text-game frame pane |

Consumers: `web/repl.worker.ts`, `web/hot.worker.ts`, `web/repl-driver.ts`, `web/hot-driver.ts`,
`web/repl-session.ts`, `web/ReplPane.tsx`, `web/platform.ts` (the `runnable` flag),
`src/hot/cli-runner.ts` (the CLI's `--hot-reload` reference host), and seven test files. The ids
are also duplicated from each `platform.json` in `web/browser-platform-state.ts`.

The dependency direction is wrong in two ways: `src/hot/cli-runner.ts` imports `web/`, and adding a
browser platform means editing two registry files in `web/` and repeating its id by hand.

## Target layout

```
src/browser-platform.ts                     host/reducer/suspension contract (worker-safe)
web/console-view.tsx                        shared ConsoleStatus / ConsoleOutput / consoleKey /
                                            DefaultConsoleView (used by every console platform)
web/browser-platforms.generated.ts          generated: hosts + reducers, by manifest id
web/browser-platforms.ts                    host accessors (default platform, generated entries,
                                            registerBrowserPlatform for tests)
web/browser-platform-views.generated.tsx    generated: views, by manifest id
web/browser-platform-views.tsx              React view contract + view accessor

examples/platforms/<name>/host/browser/
    host.ts     worker-safe: { engines?, createHost, entryCall? }
    state.ts    React-free reducer, state and event types (omit when the console reducer fits)
    view.tsx    { label, ...reducer, View }; may import shared UI from web/
    form.ts     (image-draw only) descriptor → form model + value building
```

`laminar:default` has no package directory, so its console host, reducer and view stay in `web/`.

The existing `host/ts-browser` directory is a different thing and stays as it is: that is an
**assembly product** built by the toolchain from a generated program (`import '../../laminar_generated/...'`).
`host/browser` is imported directly by the playground's in-process runners and has no generated
imports. The author guide will say this in one sentence.

## Acceptance

1. `demo-io` and `text-game` behave exactly as today, from their new homes: their browser conformance
   tests pass, the pane works, and the CLI hot session still runs the snake game.
2. `portable-cli` is runnable in the playground on **Reference** and **TypeScript**: its
   `examples/platforms/portable-cli/main.lm` prints `hello from Laminar — C and Go`, and the pane
   shows the exit status.
3. `image-draw` is runnable in the playground on **Reference** and **TypeScript**: a panel renders a
   form from the application's `Config` descriptor, **Run** draws the platform's fixed 32×24 canvas
   from the canonical byte encoding, invalid values show the schema's `code:path` errors without
   running, and both engines produce the same 32×24 RGBA pixels as the native/browser corpus.
4. `bun run web:platforms` is idempotent, and a test pins the generated registries to the packages on
   disk. No platform id is written by hand in the playground registries (`web/`). The one exception
   is the CLI hot runner's explicit `local:demo-io` / `local:text-game` terminal check (design
   decision 11), which is deliberately out of scope.
5. `bun run typecheck`, `bun run format:check`, `bun run web:build` pass; the worker entry points stay
   free of React and of the DOM.

## Verified while planning

Probes against the real packages (scratch entry files in a temporary copy of `image-draw`, not
committed):

- **Both in-process engines can run `image-draw`.** With a zero-argument entry that calls
  `platformRunInput([:…:])` on the canonical bytes of a 4×3 configuration, the reference engine and
  `lowerTs(..., {javascript: true})` both produced `Canvas.create(32, 24)`, 12 `putPixel` calls,
  one `present`, one `release`, and status `0`.
- **The canonical bytes need no toolchain.** `prepareBundledPlatform(...).resolvedSchemas[0].artifact`
  already carries `descriptor` (nominal references inlined, doc comments preserved) and `runtime`;
  evaluating `runtime` and calling its `encodeInput(pojo)` returned `{ok: true, bytes: Uint8Array(252)}`
  for the corpus configuration. This is the same codec the built `ts-browser` product uses.
- **One real bug blocks the compiled engine.** In `javascript` mode, `lowerTs` emits
  `items: [expr] as const` at `src/backends/ts/lower.ts:647` for a hosted operation that returns a
  resource, and `new Function` rejects it (`Unexpected identifier 'as'`). Removing `as const` from
  the lowered text made the run above succeed; phase 1 is that fix.
- **The two engines pass different host argument shapes**, which the host must normalize:
  reference `Canvas.create(32n, 24n)` with the host's own `Data` as a resource handle (a returned
  `WordValue` comes back unchanged), compiled TS `create(32, 24)` with a `bigint` handle. Both pass
  `Rgb` as the nominal wrapper (`{tag|kind, items: [record]}`), which is what
  `host/ts-browser/host.ts` already reads.

## Design decisions

1. **The glue lives with the package, split by thread.**
   - `host.ts` and `state.ts` are worker-safe and import only `src/` (they may import
     `src/browser-platform.ts`, `src/eval-typed.ts`, `src/runtime-values.ts`, the TypeScript
     runtime). Nothing in that closure may import React or touch the DOM.
   - `view.tsx` is main-thread and may import shared playground UI from `web/` (console status,
     console output, the view contract). `import type` keeps the registry cycle harmless.
   - `host/browser/host.ts` exports `browserHost = { engines?, createHost, entryCall? }`; `view.tsx`
     exports `browserView = { label, ...reducer, View }`; `state.ts` exports the reducer and its
     event/state types. A platform that only needs the console reducer omits `state.ts`.
2. **The registries are generated from the packages.** A new
   `scripts/bundle-browser-platforms.ts` (run by `bun run web:platforms`, which already regenerates
   the bundled files) scans `examples/platforms/**/host/browser/host.ts`, reads the package's
   `platform.json` **id**, and writes two modules:
   - `web/browser-platforms.generated.ts` — `{ id, package, engines?, createHost, entryCall?, reducer? }`
     for every host, imports of `host.ts` and `state.ts` only;
   - `web/browser-platform-views.generated.tsx` — `{ id, label, View, reducer }` for every
     `view.tsx`.

   The platform id is therefore written once, in the manifest. A test regenerates into memory and
   compares (the pattern `test/web-platforms.test.ts` already uses for `bundledPlatformFiles`). The
   generated modules import from `examples/platforms/`, outside the web root, so phase 3 checks that
   the Vite dev server can serve them (`server.fs.allow`).
   `registerBrowserPlatform` remains for the test fixture in `test/web-repl-worker.test.ts`; the
   generated entries register through the same function, and duplicate ids throw as today.
3. **The contract is split from the React view contract.** `src/browser-platform.ts` holds the
   worker-safe shapes (`BrowserPlatformSuspension`, `TerminalSuspension`, `BrowserPlatformReducer`,
   `BrowserPlatformContext`, `BrowserPlatformRun`, `BrowserPlatformHost`, `PlatformSchema`, the
   console reducer and its base state/event types, and `hostedDefinitions` moved out of
   `web/bundled-platforms.ts`). `web/browser-platform-views.tsx` keeps `BrowserPlatformViewProps`,
   `BrowserPlatformView` and the accessor over the generated view map. Platform host modules thus
   depend on `src/`, never on `web/`.
4. **A view can supply the input a run starts with (`entryCall`).** The linked entry call is
   currently always `${entries[0]}()` (`web/bundled-platforms.ts`, `prepareBundledPlatform`). Add an
   optional `BrowserPlatformHost.entryCall(args: unknown): string | undefined` returning a
   **Laminar call expression**; when present it replaces the default call. `checkPlaygroundSource` resolves the
   bundle's manifest id and passes `entryCall(options.args)` through, so:
   - editor checks and proposals (no args) get `entryCall(undefined)`, which a platform must make a
     valid, harmless call (an empty configuration, for image-draw);
   - explicit runs get `entryCall(request.args)`.

   The default profile for a bundled platform becomes `ts-node`, then `ts-browser`, then the first
   adapter, so a browser-only platform like `image-draw` gets its `ts-browser` operation symbols
   (`create`, `putPixel`, …). The entry call is appended when the profile is `ts-node` or when the
   package's browser host supplies an `entryCall`; a `ts-browser` adapter without a browser host
   stays entry-free exactly as today, so its `entries[0]` need not be zero-argument. The lowering
   `target` is unchanged: `tsTarget` for `ts-node`, `contractCheckTarget(profile)` otherwise.
5. **`image-draw` takes canonical bytes, not CLI tokens.** Its `Config` form is encoded on the main
   thread with the compiler's generated codec, and the entry call hands the bytes to the existing
   `platformRunInput(Vector(U8))` wrapper. Rejected alternatives: a new hosted operation (every
   adapter must bind every hosted operation, so C, Go and Wasm would grow a dead operation); NUL-
   separated tokens in generated source (the lexer has no `\0` escape, and adding one is a language
   change for no gain); a second check per run to obtain the encoder in the worker (two lowerings for
   every Run). Cost: one check and one encode per Run; `present` posts one 32×24 RGBA event (3 KiB),
   never a per-pixel event.
6. **The schema descriptor crosses to the main thread in the document summary.**
   `checkPlaygroundSource` adds `schemas: {name, descriptor, runtime}[]` from
   `project.resolvedSchemas`; `PlaygroundDocumentSummary` carries it; `ReplState` gains
   `platformSchemas`, set wherever the active summary is adopted; `ReplPane` passes it to the view as
   a `schemas` prop. The view evaluates `runtime` once per descriptor to get
   `encodeInput(pojo) → {ok, bytes} | {ok: false, errors}`. The `runtime` string is a few KB and only
   exists for platforms with `derives schema` requirements. It is evaluated with `new Function`, as
   the built `ts-browser` product's codec is; phase 4 confirms the playground ships no CSP that
   forbids this. The descriptor and runtime are compiler output, never user input.
7. **Automatic reloads keep the last explicit run's arguments.** `ReplSession` remembers the args of
   the last explicit `runDocument` and uses them when an editor-triggered reload supplies none (and
   in the proposals it builds, which already carry an `args` field). Editing an `image-draw`
   application therefore redraws with the same configuration instead of an empty one. `reset`,
   `setDocumentPath` and a platform change clear it.

   The remembered bytes only mean something for the schema they were encoded against. When a
   reload's `platformSchemas` differ (by descriptor) from the ones the last explicit run was
   encoded for, the session **drops** the remembered args instead of replaying them. The reload
   then runs with `entryCall(undefined)` (an empty, rejected configuration, exit 2); the view, seeing
   the new `schemas`, rebuilds its form, keeping values for fields that still exist, and the user
   presses **Run** again. A visible "configuration changed" state beats a confusing decode error
   from stale bytes.
8. **`portable-cli` is console-shaped.** Its host maps `Console.line` to `stdout` and publishes the
   exit status the same way the default console host does; its view is the shared
   `DefaultConsoleView` with the label `Portable CLI`. No new reducer.
9. **Both new platforms use `engines: ['reference', 'ts']`.** Neither has a
   `wasm-direct-browser` adapter (image-draw's `wasm-browser` is an Emscripten assembly product), so
   Direct Wasm keeps saying the platform cannot run on it. `portable-cli` does have a
   `wasm-direct-node` adapter, but that is a Node-hosted product, not a playground engine; wiring
   Direct Wasm into the playground for it is separate work.
10. **The image-draw form builder is a copy of the standalone product's, pinned by a test.** Assembly
    compiles only `host/ts-browser`, so the playground's `host/browser/form.ts` cannot be shared with
    the built product. Rather than pin the files textually (the text-game duplication rule), a test
    runs both form builders over the corpus descriptor and compares their control trees. The descriptor format is owned by the compiler's schema artifact; a
    change to it must keep both builders in step, and the test is what makes drift loud.
11. **The CLI hot runner keeps its own terminal support list.** It imports demo-io's and text-game's
    foreign factories from their new directories and keeps its explicit `local:demo-io` /
    `local:text-game` check; unifying the playground host and the terminal host into one factory is a
    follow-up, not part of this change. Its imports no longer reach into `web/` for host code. This
    trades one dependency inversion for another (`src/` imports `examples/platforms/*/host/browser`
    instead of `web/`); the follow-up removes it.
12. **Clean design over compatibility.** `web/browser-platform-state.ts`, `web/demo-io-host.ts`,
    `web/text-game-host.ts` and `web/TextGame.tsx` are deleted, not re-exported. Imports are updated
    in place.

## Phases

Each phase is a separate commit. `bun run web:platforms` is run whenever a platform file under
`examples/platforms` changes, and `bun run typecheck` and `bun run format:check` finish every phase.

### 1. Compiled TypeScript in JavaScript mode: no `as const` — **simple**

Status: complete.

`src/backends/ts/lower.ts:647` (`hostResult`) emits a TypeScript assertion into the JS output. Use
the file's existing `js` flag (`js ? '' : ' as const'`, or the in-scope `asConst`).

Test: a new `test/ts/js-mode.test.ts` lowers an ABI-2 resource program (a hosted operation returning
a resource, like `Canvas.create`) with `{javascript: true}`, evaluates it with `new Function` the
way `compileTsJavaScript` does, and asserts the call succeeds and the host sees the handle. Run
`bun test ./test/ts/js-mode.test.ts` and `bun test ./test/ts` to confirm no typed-output change.

### 2a. Extract the contract and shared console view — **simple**

Status: complete.

- Add `src/browser-platform.ts` with the shapes from design decision 3, plus the console reducer and
  `consolePlatformState`/`consolePlatformEvent`; move `hostedDefinitions` there from
  `web/bundled-platforms.ts` and update its callers. `noBrowserHostMessage` moves to
  `web/browser-platforms.ts`.
- Add `web/console-view.tsx` (`ConsoleStatus`, `ConsoleOutput`, `DefaultConsoleView`, `consoleKey`,
  keeping the CSS class names); keep `web/browser-platform-views.tsx` as the view contract and
  accessor. `web/PlatformConsole.tsx` re-points at it. No platform moves yet; `web/repl-protocol.ts`
  takes the suspension type from `src/browser-platform.ts`.

Targeted tests: `bun test ./test/web-repl-worker.test.ts`, `bun test ./test/web-platforms.test.ts`.

### 2b. Move demo-io — **simple**

Status: complete.

- Create `examples/platforms/demo-io/host/browser/{host,state,view}.ts[x]` from `web/demo-io-host.ts`,
  the demo-io half of `web/browser-platform-state.ts`, and `DemoIoConsoleView`/`ConsoleLine` from
  `web/PlatformConsole.tsx`. Keep `MemoryFiles` exported; the CLI needs it.
- `web/browser-platforms.ts` and `web/browser-platform-views.tsx` import it by hand with the
  manifest id as a literal (generation is phase 3). Delete `web/demo-io-host.ts`.
- Update consumers and `test/web-demo-io.test.ts`, `test/web-repl-worker.test.ts`,
  `test/web-platforms.test.ts` and `test/web-examples.test.ts` to the new paths. `src/hot/cli-runner.ts`
  imports `demoIoForeign`/`MemoryFiles` from the new directory.

Targeted tests: `bun test ./test/web-demo-io.test.ts`, `bun test ./test/web-platforms.test.ts`,
`bun test ./test/web-repl-worker.test.ts`, `bun test ./test/hot-cli.test.ts`.

### 2c. Move text-game — **simple**

Status: complete.

- Create `examples/platforms/text-game/host/browser/{host,state,view}.ts[x]` from
  `web/text-game-host.ts`, the text-game half of `web/browser-platform-state.ts`, and
  `web/TextGame.tsx`; delete those files and `web/browser-platform-state.ts` (nothing should remain
  in it).
- Update every remaining consumer listed in "Where we are", including `src/hot/cli-runner.ts`
  (`textGameForeign`) and `web/repl.worker.ts`/`web/hot.worker.ts`.
- Update `test/platforms/text-game-browser.test.ts`, `test/web-hot-worker.test.ts` and any remaining
  test imports.

Targeted tests: `bun test ./test/platforms/text-game-browser.test.ts`,
`bun test ./test/web-hot-worker.test.ts`, `bun test ./test/web-repl-worker.test.ts`,
`bun test ./test/hot-cli.test.ts`.

### 3. Generate the registries — **simple**

Status: complete.

- `scripts/bundle-browser-platforms.ts`: glob `examples/platforms/**/host/browser/host.ts`, read the
  adjacent `platform.json` id, detect `view.tsx`/`state.ts`, and emit the two generated modules.
  Export a `generate()` and an output-path constant like the existing bundle script.
- Wire it into `bun run web:platforms`; delete the hand-written imports from phases 2b/2c and the
  literal ids. Verify the Vite dev server serves the generated imports (`server.fs.allow`).
- `web/bundled-platforms.ts` gains `bundledPlatformId(name)` (cached, reads the package manifest) for
  `checkPlaygroundSource`.
- Test: extend `test/web-platforms.test.ts` to regenerate in memory and compare both generated
  modules, and to assert every package with a `host/browser/host.ts` appears exactly once. Also
  assert the hosts closure has no non-type `react` import (a small source walk of `host.ts`,
  `state.ts` and `src/browser-platform.ts`).

### 4. View-supplied run input and schema descriptors — **complex**

Status: complete.

- `src/browser-platform.ts`: add `entryCall?(args: unknown): string | undefined` to
  `BrowserPlatformHost`; add `PlatformSchema = {name: string; descriptor: unknown; runtime: string}`
  and `encodeInput` name.
- Confirm no CSP in the playground's HTML or hosting config forbids `new Function` on the main
  thread (design decision 6).
- `web/bundled-platforms.ts` `prepareBundledPlatform`: accept `entryCall?: string`; choose the
  default profile `ts-node → ts-browser → first adapter`; append the entry call for `ts-node`, or
  for `ts-browser` when an `entryCall` was supplied (else `${entries[0]}()`); leave `target` as it is.
  Keep `entry: true` meaning "a linked entry call is part of the prepared root".
- `web/platform.ts` `checkPlaygroundSource`: accept `args?: unknown`; resolve the bundle id; pass
  `entryCall: browserPlatform(id)?.entryCall?.(args)`; return `schemas` from `resolvedSchemas`
  (`written`, `artifact.descriptor`, `artifact.runtime`). `playgroundDocumentSummary` copies
  `schemas` into `PlaygroundDocumentSummary`.
- `web/repl.worker.ts` `startDocument`: pass `request.args` into `checkPlaygroundSource` (the host
  already receives them).
- `web/repl-session.ts`: add `#lastArgs` (design decision 7); `ReplState.platformSchemas`, updated
  where `#documentItems` is set; clear the args on reset, document-path change and platform change.
- `web/ReplPane.tsx`: pass `schemas={state.platformSchemas}` to the platform view;
  `BrowserPlatformViewProps` gains `schemas?: readonly PlatformSchema[]`.

Tests: extend `test/web-platforms.test.ts` for the profile/entry selection (a fake package with
only a `ts-browser` adapter and an `entryCall`), and `test/web-repl-worker.test.ts` for
`args` reaching the entry and for `platformSchemas` in the session state, and for decision 7's
schema-change rule: an automatic reload after the descriptor changes must drop the remembered args.
The explicit-run entry text carries the argument bytes, so also assert that diagnostics and
`linkStart` offsets for the authored document are unchanged by the appended call.

### 5. `portable-cli` browser support — **simple**

Status: complete.

- `examples/platforms/portable-cli/host/browser/host.ts`: `{ engines: ['reference', 'ts'], createHost }`
  mapping `Console.line` to `stdout` and publishing the exit status like the console host.
- `.../view.tsx`: `{ label: 'Portable CLI', ...consolePlatformReducer, View: DefaultConsoleView }`.
- Run `bun run web:platforms`.

Test: a new `test/platforms/portable-cli-browser.test.ts` (a separate file keeps targeted runs
fast) that checks `main.lm`, runs it through both engines with a fake host context, and asserts
`hello from Laminar — C and Go\n` and exit 0.

### 6a. `image-draw` host and reducer — **complex**

Status: complete.

- `examples/platforms/image-draw/host/browser/host.ts`: reference hooks and TS host operations for
  `Canvas.create` (a handle table), `putPixel` (bounds → `OutOfBounds` checked error, read the
  nominal `Rgb` wrapper's `.items[0]`), `present` (emit `{kind: 'pixels', width, height, rgba}`),
  `release` (drop and count), `Driver.report` (emit `{kind: 'report', text}`). Normalize both engines'
  argument shapes (decision in "Verified while planning"); publish the exit status through the
  console event. `entryCall(args)`: `platformRunInput([:b0, b1, …:])` when `args` is a `Uint8Array`
  (the view's canonical bytes), and `platformRunInput([::])` otherwise (`[::]` parses and type-checks as an empty byte vector in the
  repo; phase 4's test pins it for this entry), so an editor check or an
  automatic reload without arguments still produces a valid call that the decoder rejects at run
  time.
- `.../state.ts`: `{pixels, width, height, reports, exitStatus}`; `begin` keeps the form values and
  clears pixels/reports; no worker snapshot.
- Run `bun run web:platforms`.

Tests: `test/platforms/image-draw-browser.test.ts` runs the playground host on both engines for one
corpus configuration and compares the emitted RGBA against the corpus's expected surface, plus a
reducer test for a rejected configuration (`report` + exit 2). No view exists yet, so the test
builds the canonical bytes itself.

### 6b. `image-draw` form, view and example — **complex**

Status: complete.

- `.../form.ts`: descriptor → `FormControl` tree (record, option, enum, scalars; the shipped
  descriptor inlines nominal references and carries field doc comments) and `configValue(controls,
  values)` producing the POJO.
- `.../view.tsx`: the descriptor-driven form with per-field errors from `encodeInput`, a **Run**
  button calling `start(bytes)`, the canvas (`image-rendering: pixelated`, 32×24 scaled), report
  lines and the exit status.
- Add `examples/platforms/image-draw-panel/panel.lm` (+ `Settings.lm`, `Mode.lm` beside it),
  starting with `// laminar: dual`, so the playground's picker lists a runnable example. The
  application lives beside the platform package, not inside it: application modules and a package
  need separate roots (`applicationImports` and `platform/package-path`).
- Run `bun run web:platforms`.

Tests: unit-test `form.ts` against the corpus descriptor and pin it to the standalone
`host/ts-browser` form model (design decision 10); a view-level check that a rejected value shows its
`code:path` error and does not call `start`.

### 7. Documentation and cleanup — **simple**

- `docs/platform-author-guide.md`: a "Browser playground support" section — `host/browser` vs
  `host/ts-browser`, the host/reducer/view split, events and suspensions, `entryCall` and when a
  `ts-browser`-only platform needs one, the schema descriptor bridge, and the generated-registry
  workflow (`bun run web:platforms`).
- Update `examples/platforms/{demo-io,text-game,portable-cli,image-draw}/Readme.md` with their
  browser host's shape; update the stale example in `web/browser-platform-views.tsx`'s doc comment.
- Delete any remaining exports that only existed for the old layout; run
  `bun run web:build`, `bun run typecheck` and `bun run format:check`.

## Out of scope

- A browser host for `tea-ui` or the other request platforms. The interface supports them
  (`start`, arbitrary events, replies), but no code is added here.
- Running C, Go or Emscripten products in the playground.
- Direct Wasm for the hosted platforms (only platforms with a direct Wasm adapter can use it).
- Unifying the CLI terminal host and the playground host into one factory (design decision 11).
