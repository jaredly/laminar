# Plan: Web REPL and playground improvements

Source briefs: `docs/tasks/repl-improvements.md` and `docs/tasks/repl-platforms.md` (platform panes;
merged here because it reshapes the same panes, terminal and input handling). Builds on [web-repl](web-repl.md) and the finished
[web-direct-wasm](../done/web-direct-wasm.md).

## Where we are

The playground (`web/App.tsx`) is three panels: **Source**, **Session** (`ReplPanel.tsx`: tabs
Terminal / Transcript / Scope / Files, plus its own "Document run" selector), and **Inspect** (a
"Backend" selector and tabs Inferred types / Generated source / Concrete / Linear / Optimized /
Typed IR, plus a Copy button). Two unrelated selectors choose an "engine":

- **Document run** (`RunMode`: `reference | compiled | wasm`) picks how documents, automatic
  reloads and prompt cells *execute*.
- **Backend** (`Backend`: `c | ts | go | wasm | c-wasm32`) picks what Inspect *shows*.

`compiled` (compiled TypeScript) is a special third path: `useProgram(files, 'compiled')` owns a
separate `ReplDriver`, so `App.tsx` carries `execution`, `compiledBusy`, `externalBusy`,
`notifyExternalIdle`, and `onPromptRun` glue. Prompt cells and automatic reloads can only run on
`reference` or `wasm` (`ReplCellEngine`), which is why cells are labelled with their engine.

Why the current limits exist, from reading the code:

- **TS prompt cells do not exist.** `repl.worker.ts` `startCell` runs a prompt via
  `startReplCell` (reference) or `prepareReplCell` + `compileWebWasm` (Wasm). There is no
  `compileTsJavaScript` path for a prepared prompt expression, so `compiled` cannot serve cells.
  The worker's `startDocument` *does* run `compileTsJavaScript(...).startProgram({stdout})`
  through the same `advance` suspension loop, so the machinery to pause for input/keys is reusable.
- **Value display is evaluator-shaped.** `ReplPreparedExpression.finish` calls `formatReplValue`,
  which reads reference-evaluator values. Wasm works because `runWasmValue` decodes to a
  compatible `WasmValue`. TS values (`Vector`, `Char`, `{tag, items}` variants, positional record
  arrays; see `resultProtocol` in `src/backends/ts/runtime.ts`) need an equivalent decoder.
- **Only `demo-io` is bundled.** `scripts/bundle-playground-platforms.ts` hardcodes
  `hostedPlatforms = ['demo-io']`, and `bundledPlatformName` only accepts the literal path
  `./platforms/<name>`. Every other `app {…}` example therefore throws
  `import-loader-required`, which `platformOnlyMessage` rewrites to "needs a platform". Node has no
  such limit: `prepareProject` reads the platform directory from disk and `emitProject` emits C/Go
  with the adapter's hosted-operation symbols. `inspect.ts` additionally returns a stub comment for
  C/Go whenever `checked.hosted` is set. So the answer to "why do we refuse to compile these?" is
  that nobody wired it up, not that it is impossible. Only *running* needs a browser host.
- **The example list is a raw glob.** `web/examples.ts` globs `../examples/**/*.lm`, so
  `examples/platforms/**/platform.lm`, `Console.lm`, `Driver.lm`, hostile fixtures etc. all appear
  as picker entries.

## Decisions

1. **One backend selector, owned by the combined pane.** `Backend` gains `reference` (the
   evaluator) and drops nothing else. The default becomes `ts` (it is `c` today). Document run mode
   disappears as a concept: the backend that is selected is the engine for Run, automatic reloads
   and prompt cells.
2. **REPL-capable backends: `reference`, `ts`, `wasm`.** `c`, `go`, `c-wasm32` have no in-browser
   runner, so their REPL tab is disabled with a one-line reason. The default tab is REPL when
   supported, else Generated source. Switching to an unsupported backend moves off the REPL tab
   without discarding session state; switching back restores it.
3. **`ReplDocumentEngine` collapses into `ReplCellEngine`** (`'reference' | 'ts' | 'wasm'`). The
   separate compiled adapter (`useProgram`, `compiled*`, `execution`, `externalBusy`,
   `notifyExternalIdle`, `onPromptRun`) is deleted, not kept as a fallback. Clean design over
   compatibility. Per-engine timeouts stay (compiled keeps the 120 s budget for large renders).
4. **Per-cell engine labels are removed**, since every cell now runs on the one selected engine.
   If the engine is switched mid-session the session keeps its ledger (declarations are source
   text, engine-independent) and subsequent cells use the new engine.
5. **Declaration-only cells print nothing** beyond the echoed input. The Types tab shows what was
   added. (Cheap to revisit: one line in the renderer, if you would rather see `name : type`.)
6. **A real REPL transcript.** One scrolling log: each prompt cell as echoed input, then
   `value : type` or the error. Program stdout does *not* appear here: it goes to the platform
   pane's console (decision 10), so it is never duplicated. The log opens with the current
   document's non-stdout status (type errors, runtime error), replaced on every run or reload.
   No "document run"/"document load" entries, no "No output value", no "Recall" button, no "Added
   to the session" labels, no `cell N · Engine` headers. The *document block* at the top is
   replaced on every run or reload, so stale errors never accumulate. History recall stays as the
   Alt+↑/↓ keyboard shortcut, which is not a button.
7. **Input.** Enter submits when the draft parses as complete; Shift+Enter always inserts a
   newline; Enter inside an incomplete parse (`parseSource(...).complete === false`) inserts a
   newline. Ctrl/Cmd+Enter keeps working. While a program is suspended on `getInput`/`waitKey` the
   REPL prompt is disabled with a note pointing at the platform pane, which owns that input
   (decision 10; `snake.lm` is the acceptance case).
8. **Examples become a virtual project tree**, not a flat glob plus one bundled platform. See
   phase 10. Platform *building blocks* are hidden from the picker; platform *applications* are
   shown, compile everywhere the Node compiler can emit, and say precisely why they cannot run
   when no browser host exists.
9. **Merged Types tab** reuses the existing `InferredTypes` row rendering. Document items keep
   jump-to-source and throw/effect provenance; REPL-declared and prelude items use the same row
   without the click handler.

10. **Platforms own a pane.** A document that links a platform gets a *platform pane* beside the
    REPL, stacked top/bottom inside the combined pane (REPL on top; the column is narrow and a
    terminal wants width; collapsible, with a drag handle). The pane exists only when the
    document's platform registers a view. A "browser platform" is one module pair
    registered by platform id: a worker-side **host** (the foreign operations; no React) and a
    main-thread **view** (a React component plus a reducer). The host emits opaque, structured-clone
    events; the view's reducer folds them into pane state and the view calls `send` to answer
    suspended requests or start work. `laminar:default` has no pane at all (decision 12): its
    document's value is shown in the REPL log. `demo-io` is the first full platform: a small terminal emulator (output of `print`/`write`,
    inline `getInput` line, `waitKey` capture), the exit status, and the file list (today's Files
    tab, which is removed). Files outlive runs, as today.
11. **`image-draw` and `tea-ui` must fit the interface, not ship.** `image-draw` needs a form for its
    `Config`, a Run button that starts a run with those arguments, and canvas output (host state
    holding pixel buffers; view renders `<canvas>`). `tea-ui` needs a view fed model/view updates
    and sending messages back. So the interface includes: `start(args)` from the view, arbitrary
    host events to the view, replies to any pending request, and a view that may render when idle.
    No code for those two platforms in this plan; the design is validated by writing their view
    signatures in a doc comment and checking nothing in the worker protocol is demo-io-specific.

12. **`laminar:default` has no `Console`; `main` may return any value, and that value is
    displayed.** The default platform stops exposing `Console` (so no `print`/`write`) and no longer
    needs an `IoError` exit-code driver: a successful run exits 0 and reports `main`'s value, the way
    the no-platform `--target reference` path and Direct Wasm's single-value entry already do. The
    REPL log shows the value as `value : type` (nothing for `()`), so default-platform documents
    need no pane and stdout exists only for platforms that provide it (`demo-io`). This is a
    compiler and CLI change, not a playground one; see Prerequisite phases A1–A4. Anything that
    wants console I/O selects `demo-io`. (If the blast radius found by A1 is unacceptable, the
    fallback is a playground-only variant: keep `Console` in the CLI but have the playground link
    the no-platform value mode. I recommend against it because it makes the playground diverge
    from `check`/`run`.)

Out of scope: browser hosts for platforms other than `demo-io`; running C/Go in the browser;
Direct Wasm input/key waits (still the follow-up recorded in `web-direct-wasm.md`).

## Phases

Prerequisite phases A1–A4 change the default platform in the compiler and must land first, so
the web work is written once against its final shape. Phases 1–2 are independent of the UI work
and unblock it. Phases 3–8 are UI and protocol changes
that touch `App.tsx`/`ReplPanel.tsx` and should be done in order (9 only needs 4). Phase 10 is
independent except for step 4, which uses phase 5's registry. Each phase lands as its own commit. Run only targeted tests, e.g.
`bun test ./test/web-repl-worker.test.ts -t '<name>'`; finish each phase with `bun run typecheck`
and `bun run format:check`.

### A1. Spike: what the default platform's value mode needs — **complex** (read-only)

Answer these, with file/line evidence, in a short `## Findings` section appended to this phase:

1. **Contract.** Can `platform.lm` express `requires { main :: () ={}> a }` with any return type
   (an unconstrained type variable, or a special case in `preparePlatformProject`)? What does the
   boundary validator (`src/boundary/`) do with an unconstrained `main` return? Which effects may
   `main` still have once `Console.Stdout` is gone (none, presumably)?
2. **Value reporting per target.** Reference, compiled TS (`resultProtocol`) and Direct Wasm
   (`singleValue`, `formatWasmDocumentValue`) already report a final value in-process. What do C,
   Go and Wasm32 native programs do with `main`'s value today under `--no-default-platform`? If
   they discard it, decide between (a) discarding it on native targets and documenting that, or (b)
   generating a display routine. Recommend (a) unless (b) is small; the playground and `run
   --target reference|ts|wasm` are the display surfaces.
3. **Blast radius.** Enumerate every consumer of default-platform `Console.print`/`write`: the 16
   test files that mention them, ~24 example/doc/bench files, `starter-examples.ts`, the host
   sources the default platform ships (`host/c/main.c`, Go, wasm, TS adapters), `runtimeServices`
   (`runtime.print`/`runtime.write`) and the schema/fingerprint fixtures that include them. Sort
   each into "headerless program that prints" (migrate), "already uses `demo-io`" (no change) or
   "tests the default platform itself" (rewrite).
4. **CLI/exit semantics.** A pure value is not an exit code. Settle: exit 0 and print the value
   (format: the existing reference JSON display) on `run`; no output on `build`/`emit`.

Output: findings plus a go/no-go on decision 12. Nothing is edited.

### A2. Default platform without `Console` — **complex**

In `src/default-platform.ts`: replace the contract with the A1 form, delete `consoleModule`,
`driverModule`'s `IoError` mapping and the `Console.*` entries in `runtimeServices`, the adapter
operation tables and `modules: ['Console','Driver']`, and drop the shipped host print/write
sources. The link becomes `fn <entry>() { main() }` (or whatever A1 settled on) with `main`'s value
returned to the host. `usesDefaultPlatform`, headerless selection and the implicit-`main` folding
(`linkStart`, prompt layout) stay as they are, and the prompt/REPL assembly keeps working because
it only inserts text before the link. Update the targeted tests that describe the platform itself
(`test/platforms/default-platform.test.ts`, `implicit-main-characterization.test.ts`). The CLI
`run` path displays the value for `reference`, `js`/`ts` and `wasm`; native targets follow A1's
decision. `docs/language-guide.md` (~l.891), `docs/language-cheatsheet.md` (~l.188) and
`docs/wasm-backend.md` (~l.17) are rewritten: "A headerless application's `main` may return any
value, which `run` displays; use `demo-io` for console I/O."

### A3. Migrate tests that print through the default platform — **simple**

For each file A1 marked "migrate" under `test/`, replace `Console.print(x)` programs with a final
expression `x` (or a `demo-io` app where the test is genuinely about stdout) and assert the
reported value instead of captured stdout. Do it in batches of ≤4 files per commit, running only
those files' tests (`bun test ./test/<file>.test.ts`). No behaviour changes in `src/`.

### A4. Migrate examples, docs and starters — **simple**

Same rewrite for the A1 list under `examples/`, `docs/`, `bench/` and `web/starter-examples.ts`
(Hello returns `greet("world")`; Generic returns `"${identity(42)}, ${identity(true)}"`; the REPL
starter is already value-shaped). Programs that need to print move to the `demo-io` header. Keep
`examples/*.lm.{c,go,ts}` golden outputs in step by regenerating them with the repo's existing
script (name it in the commit); run `test/web-examples.test.ts` and the example corpus tests that
name those files.

### 1. TS values display like reference values — **complex**

Add a decoder from compiled-TS runtime values to the shape `formatReplValue` already reads, driven
by the cell's type (`root.signature.type`), because TS records are positional and sorted by field
name and `Int` may be `number | bigint`. Likely home: `src/backends/ts/repl-value.ts`, exporting
`tsValueToReplValue(value, type)`; keep it free of Node imports so the worker can use it.

Cover `Int`/`Float`/`U8..U64` (including NaN, ±Infinity, −0, bigints), `Char`, `String`, `Bool`,
unit, tuples, lists (`cons`/`nil` chains), `Vector`, records, variants with and without payload,
closures (`<function>`), and nested combinations. Differential test: run a corpus of ~40
expressions through `evaluateReplCell` and through `compileTsJavaScript` + the decoder +
`formatReplValue`, and assert identical `value` text. Put it in `test/repl-ts-value.test.ts`.
Anything that cannot be decoded must fail with an explicit `unsupported` outcome, not `<object>`.

### 2. Prompt cells and reloads on the TS engine — **complex**

In `repl-protocol.ts` replace `ReplDocumentEngine` with `ReplCellEngine = 'reference' | 'ts' | 'wasm'`
(delete `'compiled'` and the `useProgram` hook). In `repl.worker.ts`:

- `startCell` with `engine === 'ts'`: `prepareReplCell(...)`, then
  `compileTsJavaScript(prepared.program, { suspending: true, hostOperations }, demoIoHostOperations(stdout, files))`
  and drive `startProgram({ stdout })` through the existing `advance` loop so `getInput`/`waitKey`
  work. Complete with `prepared.finish(tsValueToReplValue(...))`; a thrown `LaminarTrap`,
  `LaminarUncaught`, `RangeError` goes through `prepared.fault`. Compile refusals use the existing
  `compileRefusal` style. `hostOperations` comes from `prepared.hosted` exactly as `startDocument`
  derives it from `checked.hosted`.
- `startDocument` drops its `compiled` special case in favour of the same engine switch.
- `completeValue` stops using `resultProtocol` JSON for documents; a document's final value is
  displayed through the same decoder, with its type (needed for phase 7's document `value : type`,
  which is how default-platform output now reaches the user, since there is no `Console`).

`ReplSession`: `setEditorSource` and `runDocument` already take an engine; widen the type, make the
engine part of the revision (as `wasm` is today), and delete `execute: false` and the `loaded`
result kind, which exist only for the compiled adapter. Tests: extend `web-repl-worker.test.ts`
(cell on `ts`; Stop; `getInput` suspension; output streaming before a trap; hot reload on `ts`
runs on `ts`), and `repl.test.ts` for any `src/repl.ts` change.

### 3. One backend selector; delete the compiled adapter UI — **simple**

In `web/backends.ts` add `reference: { label: 'Reference interpreter', extension: undefined }` and
a `replCapable` flag (`reference`, `ts`, `wasm` true). Default backend `ts`. In `App.tsx` remove
`runMode`, `RunMode`, `compiled`, `compiledBusy`, `execution`, `continueReload`'s compiled branch,
`onPromptRun`, and the "Document run" `<select>` + `run-mode-note` in `ReplPanel`. Run/Stop use the
session only. Delete the per-cell `engineLabel`, `runnerKind`, and "Terminal · …" tab labels.
`useInspection`/`inspectSource` treat `reference` like `ts` minus generated code (typed IR only).
Mechanical, but wide; do it right after phase 2 so nothing references `'compiled'`.

### 4. Combine Inspect and REPL into one pane — **complex**

Replace the middle and right panels with one `section` (grid becomes Source | Workspace). Header:
the single Backend dropdown, status dot, Stop, Run. Tabs, in order: **REPL**, **Generated source**,
**Types**, **IR**, **Files** (the Files tab stays until phase 6 moves it into the platform pane).

- REPL tab is `disabled` (still rendered, `aria-disabled`, tooltip and panel text "The C backend
  has no in-browser runner. Choose Reference, TypeScript or Direct Wasm to use the REPL") when
  `!backends[backend].replCapable`.
- Initial/auto tab: REPL if capable else Generated source; changing backend to an incapable one
  while on REPL selects Generated source, changing to a capable one does *not* steal the tab.
- Generated source has the Direct Wasm "WAT (diagnostic)" label logic and the existing
  `diagnostic` rendering; for `reference` it shows an explanatory empty state.
- Remove the Copy button, `copied` state and `.copy-button` CSS.
- Extract components into `web/` files as part of this phase so `App.tsx` stops being 630 lines:
  `InferredTypes.tsx` (move as-is), `CompilerPane.tsx`, `ReplPane.tsx`. The inspection worker
  stays separate from the run worker; a Wasm/TS run never blocks Inspect.

Verify keyboard behaviour in a real browser (see Verification): Ctrl/Cmd+Enter in the source runs
the document, in the REPL submits the cell, never both.

### 5. Browser platform interface; port `demo-io` and the default platform — **complex**

Introduce the registry from decision 10 without changing what the user sees yet.

- `web/browser-platforms.ts` (no React): `interface BrowserPlatformHost { id; createHost(ctx):
  { foreign, hostOperations, emit }; }` and a registry `browserPlatform(id)`. `ctx` carries
  `stdout`, the file snapshot, `emit(event)` and the suspension mechanism. `web/browser-platform-views.tsx`
  (main thread only): `interface BrowserPlatformView<State, Event> { initial(): State;
  reduce(State, Event): State; View: Component<{state; status; send; start}> }`.
- Protocol (`repl-protocol.ts`): replace the demo-io-specific `output`/`file` worker messages with
  `{kind:'platform', operation, event}` (opaque, cloneable) plus the existing `suspended`. Keep
  `output` as the console event so stdout streaming and chunking are unchanged. Replies stay
  `{kind:'reply', request, value}` but `value` becomes `unknown` per platform (string for
  `demo-io`). `ReplDriver` gains a per-platform state it feeds through `reduce`; `MemoryFiles`
  becomes part of the `demo-io` platform state instead of a global in `App.tsx`.
- Port `demoIoForeign`/`demoIoHostOperations` into the `demo-io` host (file moves; behaviour
  identical). Platform choice comes from `checked.hosted?.platform` (`'demo-io'`, bundled);
  a document with no hosted platform (the default platform after A2, or none) has no host and no
  pane. `playgroundResult`'s status-vs-value split shrinks: only a hosted platform reports an exit
  status; everything else reports the value.
- Tests: `web-demo-io.test.ts` and `web-repl-worker.test.ts` keep passing unchanged except for
  message names; add a unit test that a fake platform registered in the test harness receives
  events and replies, proving the worker protocol has no demo-io assumptions.

### 6. Platform pane and the `demo-io` view — **complex**

Add the stacked layout inside the REPL tab: REPL on top, platform pane below when the active
document's platform has a registered view (a default-platform document has none), collapsible and
resizable, remembered in `localStorage` (guarded). Write the `demo-io` view:

- **Console** (for `demo-io`): a scrolling `<pre>` fed by `output` events, a status line (Running / Waiting for
  input / Waiting for keys / Exited with status N). `getInput` shows an inline input with the
  program's prompt text; submit calls `send`. `waitKey`: the console takes focus and forwards
  printable ASCII and Enter; focus is not taken from the source editor when the run was automatic
  (a "Focus console" button appears instead), carried over from today's `ReplPanel` logic.
- **Files**: today's `FilesPanel` content (list, previews, images) rendered under the console, with
  the count in its header; delete the Files tab and `FilesPanel`'s tab wiring.
- Exit status renders here: `Exited with status N`, and "Exited" for 0.
- A reload or Run clears the console and resets the status; files persist; Reset session also
  clears files, as the old Files tab's behaviour (preserve whatever `reset()` does today).

Acceptance: `snake.lm` playable with the pane focused and the REPL prompt disabled; `guess-my-number.lm`
answers inline; a program that writes `out.txt` lists it live.

### 7. Make the REPL a REPL — **complex**

Rewrite the REPL tab of `ReplPanel.tsx` (the file shrinks substantially) and the matching part of
`ReplSession` state:

- Replace `entries: (cell | document)[]` with `document: { result, typeErrors, status }` (reset at
  the start of every document run/reload; stdout is the platform pane's, not stored here) plus
  `cells: ReplCellEntry[]`. Each cell holds its echoed text and a `result`
  (`outcome | stopped | failed`). Remove
  `ReplDocumentEntry`, `ReplDocumentResult` kinds `scope`/`loaded`/`done`/`rejected` as transcript
  entries, `removed`, and the transcript size accounting for document entries.
- Render a single log: for each cell `› input` (preformatted), then either `value : type`, a
  diagnostic block (existing `Diagnostic` component, cell-relative positions kept), or "Stopped".
  Document block at the top: deferred type errors and runtime errors, then the document's `main`
  value as `value : type` (default-platform documents; nothing when it is `()`). A hosted
  platform's exit status belongs to its pane. The type comes from the checked `main` signature. Never show "No output
  value" or "Finished". A rejected/failed reload shows one
  replaceable error banner at the top of the log, not a log entry, and clears on the next reload.
- Input line per decision 7. While the program is suspended the prompt is disabled with a "waiting
  for input in the <platform> pane" note and a button that focuses that pane. The focus rule from
  today's `ReplPanel` (a background run never steals focus from the source editor) moves to the
  platform pane, phase 6.
- Keep: the reload `ReloadPopover` (alertdialog; Continue/Cancel/Escape), Stop, Reset, history
  recall by Alt+↑/↓, session character budget in the hint.
- Delete the Terminal/Transcript distinction, the `Recall` button, "Added to the session" labels,
  and the `repl-scope-*`/`repl-prelude` CSS once phase 8 has landed.

The reload popover's semantics (drop whole cells whose declarations no longer check) do not
change. Update the empty state text: "Run the document to load its definitions, then use them
here." plus the one-line submit hint.

### 8. Merge Scope into Types — **simple**

The Types tab renders, top to bottom: **Document** (`inspection.result.items` through
`InferredTypes`, unchanged: jump-to-source, throw/effect provenance), **Imports** (from
`state.scope.imports`), **REPL** (`state.scope.prompt`, same row component, no click handler),
**Prelude** (`state.scope.prelude.types` then `.terms`, same row, no click handler, **not** in a
`<details>`; use section headings). `InferredTypes` gains an optional `onJump`; rows without it
render as plain `div`s rather than `role="button"`. The stale-document banner moves to the REPL tab
header ("The editor differs from the active document…"). Delete `ScopeView`, `ScopeList`, and
their CSS. If the prelude is long, give the section a bounded scroll region rather than collapsing
it. Do this after phase 7 so the scope state shape is already settled.

### 9. IR dropdown — **simple**

Collapse the Concrete/Linear/Optimized/Typed tabs into one **IR** tab. Its toolbar has a
`<select>` labelled "IR": Typed, Optimized, Linear, Concrete (default Typed, remembered per
session). Each option keeps its current footer description and its empty-state message (Linear
only in `pure` mode; Concrete not produced by the `ts`/`reference` backends — show "This backend
does not lower to concrete IR" instead of a blank). Reuses `inspection.result[view]` unchanged.
Can land any time after phase 4 and is independent of 5–8.

### 10. Virtual project tree and platform example handling — **complex**

Goal: *anything the Node compiler can check and emit, the browser compiler can too*; only running
is restricted to platforms with a browser host. Split into steps that can be separate commits.

1. **Spike (read-only, half a day).** Confirm `src/platform-project.ts`/`src/boundary/` emission
   (`preparePlatformProject`, `emitBoundary`) is browser-safe: no `node:fs`, `child_process`,
   `realpathSync`. `prepareProject` is not (it touches the disk), but `preparePlatformProject`
   already takes a `MemoryModuleHost` and `bundled-platforms.ts` uses it. Record the result at the
   top of this phase; if something is not browser-safe, move the offending call behind a host
   interface in `src/` (never inside `web/`).
2. **Bundle every platform package, and resolve paths properly.** `scripts/bundle-playground-platforms.ts`
   emits every directory under `examples/platforms/**` that has a `platform.json` (all `.lm` and
   `platform.json`, no adapter host sources; `du` says the tree is 21 MB, mostly host code and
   assets, so measure the generated `.lm`+JSON before committing and lazy-load the bundle in the
   inspect worker if it is large). Replace `bundledPlatformName`'s `./platforms/<name>` regex with
   resolution against a virtual filesystem mounted at `/playground`: the document's path comes from
   the example (`examples/platforms/restricted/cross/x.lm` ⇒ `/playground/platforms/restricted/cross/x.lm`,
   `examples/snake.lm` ⇒ `/playground/snake.lm`), custom source keeps `/playground/main.lm`. A
   relative `platform "../platform"` then resolves exactly as on disk. The generated file stays
   guarded by the stale check in `test/web-platforms.test.ts`.
3. **Emit C/Go/Wasm32 for platform apps.** In `inspect.ts` replace the "playground assembles none"
   stub with the boundary emitter's output for the chosen backend's profile (`c-native`,
   `go-native`, via `contractCheckTarget`), selecting the adapter with `selectPlatformAdapter` the
   way `prepareProject` does. Direct Wasm keeps its explicit refusal (`hostedWasmMessage`) because
   Node's wasm target has the same limit; verify parity in the spike and say so in the message.
   Never invoke a toolchain; this is text emission, same as the playground's other C output.
4. **Run capability is explicit.** The browser-platform registry from phase 5 is the source of
   truth: a platform id with a registered host is runnable; everything else is compile-only. Run/Stop and the REPL
   input are disabled with "`<platform>` has no browser host; Generated source and the IR tabs still
   work" instead of throwing `import-loader-required`. `platformOnlyMessage` shrinks to the
   plain-import case or goes away.
5. **Hide platform building blocks from the picker.** In `createExampleCatalog`, classify each
   source with the parser: `platform-header`/`requires-header`/`exposes-header` ⇒ platform
   definition, and any file with `import` but no `app-header` and no top-level expression/`main`
   ⇒ module. Both are excluded from `catalog` (still read by the virtual tree). Also exclude
   `**/hostile/**` fixtures, which are negative tests rather than samples (flag in review if you
   would rather keep them, with their expected error shown). Update
   `test/web-examples.test.ts`: it currently asserts every repository `.lm` appears verbatim, which
   becomes "every *application* appears, every *platform part* does not". Benchmarks keep their
   current treatment but go through the same virtual platform path; their "needs a platform"
   assertions turn into "compiles, not runnable" assertions.

## Verification

Per phase: the targeted Bun tests named above, `bun run typecheck`, `bun run format:check`.
Before declaring the whole plan done:

```sh
bun run web:build
bun test ./test/web-examples.test.ts ./test/web-inspect.test.ts ./test/web-platforms.test.ts
bun test ./test/repl.test.ts ./test/web-repl-worker.test.ts ./test/web-worker.test.ts ./test/web-demo-io.test.ts
bun test ./test/repl-ts-value.test.ts
```

Then serve the production build and drive it with `test/browser/chromium.ts`: (a) Hello on TS: the log
shows `"Hello, world!" : String` from the document, then submit `greet("REPL")`; no engine label anywhere; (b) edit the document and watch the auto-reload
run on TS (add a `print` and check it appears once in the log); (c) `snake.lm`: the REPL
prompt is disabled, the platform pane takes focus and arrow/WASD keys reach the game; `guess-my-number.lm`
answers inline; files written by a program appear in the pane; (d) the hot-reload scenario from
`docs/plans/web-repl.md` (changing `bigger`'s return type drops `veryBig` and `june` but keeps
`bigtwo` and `mouseName`) shows the popover and Cancel keeps everything; (e) switch to C: REPL tab
disabled, Generated source selected; switch back: REPL restored with its history; (f) open
`server.lm` (demo-net): compiles to TS/C/Go, Run is disabled with the host message; (g) the picker
lists no `platform.lm` or module-only files; (h) no Copy button, one IR tab with a dropdown.

Update `docs/plans/web-repl.md` status (it still says compiled TS is Run-only) and move this plan to
`docs/done/` when every phase has landed, per the repo's development cycle.

## Risks

- **TS value decoding** (phase 1) is the likeliest source of subtle display bugs; the differential
  test against the reference evaluator is the mitigation and is deliberately its own phase.
- **Bundle size** (phase 10): bundling every platform could inflate the inspect worker. Measure
  before and after, and lazy-load by platform if it matters.
- **Boundary emission in the browser** may drag in Node-only code; the spike exists to find that
  before any UI depends on it. If it is deeper than expected, ship phase 10 steps 4–5 (hide parts,
  explicit run capability) first, since they do not need step 3.
- **Enter-to-submit** changes muscle memory; Ctrl/Cmd+Enter keeps working, and the hint line says
  both.
- **Default platform change** (A1–A4) reaches the CLI, native targets, tests and goldens, not just
  the playground. A1 is a read-only spike so the cost is known before anything is edited; A3/A4 are
  mechanical and batched so a failure is easy to bisect. If native targets cannot display a value,
  they simply discard it, which A2 must document rather than leave surprising.
