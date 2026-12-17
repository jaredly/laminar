# Share plain-JS host operations with the standalone `ts-browser` adapter

## Problem

A browser platform's hosted operations exist twice. `host/browser/host.ts` is written once in plain
JS values and bound to both engines by `src/browser-host-adapter.ts`; the playground uses only this.
`host/ts-browser/host.ts` is a hand-copied, generated-runtime-flavoured duplicate (image-draw: 123
lines each) used only by the standalone `ts-browser` product and its tests. `ts-browser/form.ts` is
likewise a copy of `browser/form.ts`. The two drift (e.g. a `boudnds` export typo in the copy).

## Design decisions

- One source of truth for operations: the `host/browser/` ops module. `ts-browser` wraps it with
  `createBrowserHostAdapter` instead of carrying its own copy.
- Clean design over compatibility: `assembly.operations` for `ts-browser` may point at a module that
  is bundled with the shared ops; no dual-format support is kept.
- The operations module must be importable from both places, so it is split from `host.ts`
  (`createHost`, state, DOM-adjacent bits) into a pure `operations.ts` with no `@/src` value imports
  except `LaminarThrow`, which is re-exported by the adapter for both contexts.
- Scope: image-draw first (the only platform with a full duplicate); demo-io, portable-cli and
  text-game have no `ts-browser` adapter and are untouched. retained-values and tea-ui have
  `ts-browser` hosts with no `browser/` twin, so they are out of scope.

## Phases

1. Investigate assembly (complex) - COMPLETE (see Phase 1 findings). Determine how `ts-browser` assembly resolves `module`/`entry`/
   `operations`, whether it can bundle files outside the package (`src/browser-host-adapter.ts`,
   `src/runtime-values.ts`), and what the cache key must include. Write the answer into this plan;
   pick between bundling `src/` into the product or emitting a small adapter-runtime file.
2. Make the adapter bundleable (complex) - COMPLETE (see Phase 2 findings; as adjusted by Phase 1 findings). Remove or isolate any dependency of
   `browser-host-adapter.ts` that a standalone product cannot carry (`./repl.ts`, `./eval-typed.ts`
   types are type-only; verify). Expose a build-time entry that returns `hostOperations` only.
3. Split image-draw ops (simple) - COMPLETE (as adjusted by Phase 1 findings). Move the canvas store and
   operations from `examples/platforms/image-draw/host/browser/host.ts` into
   `examples/platforms/image-draw/host/ts-browser/operations.ts` (pure, no imports; a local `DeclaredThrow`
   carries the `LaminarThrow` name and `value` the adapter checks structurally); `host.ts` imports it.
   Pure refactor; playground behaviour unchanged.
4. Point `ts-browser` at shared ops (complex) - COMPLETE (see Phase 4 findings). Replace `ts-browser/host.ts` with a thin module that
   wraps `operations.ts` via the adapter; keep `index.ts`'s `draw`, `setTarget`, `takeBalance`,
   `reclaim` surface. Fix `Canvas.bounds` symbol naming in the process.
5. Share the form builder (simple) - COMPLETE (see Phase 5 findings). Delete `ts-browser/form.ts`; `ts-browser/index.ts` imports
   `host/browser/form.ts` (it must stay free of `laminar_generated` imports, which it already is
   apart from the descriptor argument). Reconcile the 253 vs 100 line difference first.
6. Tests and docs (simple) - COMPLETE (see Phase 6 findings). Update `test/platforms/image-draw-form.test.ts`, `phase5-*` tests and
   `docs/platform-author-guide.md` (the `ts-browser` host section) to describe the single ops file.

## Verification

Run targeted tests only: `bun test ./test/platforms/image-draw-form.test.ts`,
`./test/platforms/phase5-conformance.test.ts`, `./test/platforms/phase5-browser.test.ts`, then
`bun run typecheck` and `bun run web:build`. Confirm the playground draw still works on both the
reference and TypeScript engines.

## Risks

- Bundling `src/` into a user-facing product enlarges it and couples it to compiler internals; if
  phase 1 shows that is unacceptable, fall back to emitting a tiny adapter-runtime file in the
  product and keep `src/browser-host-adapter.ts` as its single source.
- Handles are `bigint` in the product but may differ in wasm-browser; that profile is unaffected.

## Phase 1 findings

### How assembly resolves `module` / `entry` / `operations`

- `tsSection` (`src/boundary/assemble/manifest.ts`) validates `module` (a directory, `.` allowed), `entry`
  and `operations` (files). All are platform-root-relative normalized paths: no `..`, no absolute paths,
  no backslashes. `entry` and `operations` are relative to `module`.
- `diskInputMaterializer` (`inputs.ts`) is rooted at the platform root. It walks `module` recursively,
  rejects symlinks, and stages every file at its declared layout (`<module>/<path>`) beside the generated
  `laminar_generated/` directory. Only `bindings` may come from outside the module tree.
- There is no bundler. `invokeTs` (`assemble.ts`) runs the pinned `tsc` with
  `include: [module, 'laminar_generated']`, `rootDir: '.'`, `outDir: 'dist'`, ES2022 modules, bundler
  resolution, `lib: [ES2022, DOM]` and `types: []`. The whole compiled `dist/` tree is the product (an ES
  module tree; the entry is `dist/<module>/<entry>.js`). For ABI 1/2, `program.ts` imports the operations
  module by relative path (`../<module>/<operations>.js`, `emitTsBoundarySource`); for ABI 3 it imports
  nothing and the host entry calls `createProgram(hostOperations)`.
- Consequence: anything outside the platform root is unreachable. `src/` is not staged, `tsc` has no
  `@/` alias, and `include: [module]` compiles every `.ts`/`.tsx` under the module. Making `host/` the
  module would pull `browser/host.ts` (`@/src/...` imports) and `browser/view.tsx` (no JSX option, no React)
  into the build and fail it.

### Can the product bundle `src/browser-host-adapter.ts` / `src/runtime-values.ts`?

Not as written, for four independent reasons:

1. Reach: the files are outside the platform root, and `tsc` cannot resolve `@/`. Bundling `src/` would
   mean a new assembler feature plus a bundler.
2. Weight: the adapter imports `typed-ir` (value import `wrapperStep`), `browser-platform`
   (`hostedDefinitions` -> `frontend/identity`), and `runtime-values` (-> `reporting`, `backend/target`,
   `frontend/display`, `scalars`). The reference-engine half of the adapter is dead weight in a product.
3. Missing inputs: `createBrowserHostAdapter` needs the checked `ReplHosted` (operation signatures,
   resources, `hostOperations` symbols) and `program.ints`/`program.imports`. A standalone product has none
   of them at run time; they exist only at emit time (`boundary.operations[].signature`, `boundary.program`).
4. Class identity: `program.ts` inlines its own copy of the runtime (`runtimeSource()`), so `LaminarThrow`,
   `LaminarTrap`, `Char` and `Vector` in a product are different classes from those in
   `src/backends/ts/runtime.ts`. The adapter's `instanceof LaminarThrow` and `new Vector(...)` would silently
   fail against the program's classes.

Also, the adapter's `ts` engine codecs target the program's internal runtime values (`{tag, items}`
boxes, cons-cell lists, `Vector`), which is exactly ABI 3. image-draw's `ts-browser` adapter is ABI 2
(wire-shaped public values, operations imported as a module namespace by symbol), so the two protocols
do not match for anything beyond scalars, records and resource handles.

### Chosen approach: emit a small adapter-runtime file; do not bundle `src/`

- Move image-draw's `ts-browser` adapter to `abiVersion: 3`. The host entry builds the operations with the
  adapter and calls `createProgram(operations)`; `assembly.operations` is no longer needed (a named file is
  still staged and typechecked, never imported). To verify in phase 2/4: ABI 3 must support the
  `derive schema` encoders and `platformRunInput(new Vector(...))` that `ts-browser/index.ts` uses (tea-ui
  and retained-values already use ABI 3 on `ts-browser`).
- Split `src/browser-host-adapter.ts` into (a) a compile-time plan builder: from each operation's checked
  signature, `ints` mode, resources and `wrapperStep`, produce a JSON-serializable codec plan per operation;
  (b) a small dependency-free `ts`-engine interpreter that executes a plan and takes the runtime classes
  (`LaminarThrow`, `LaminarTrap`, `Char`, `Vector`) as parameters; (c) the reference-engine interpreter,
  which stays in `src/`. The playground passes `src/backends/ts/runtime.ts`'s classes.
- At emit time (`emitBoundary`, TS profiles, ABI 3, when the platform declares hosted operations) write
  `laminar_generated/host-adapter.ts`: the plan as data, plus the verbatim interpreter source (read from one
  file in `src/`, the same way `runtimeSource()` is inlined), importing the classes from `./program.js`. It
  exports `createHostOperations(operations)`, which returns the `LmHostOperations` object.
- The shared plain-JS operations module must live inside the `ts-browser` module directory to be
  compiled with the product (host files cannot come from outside the module). Put it at
  `host/ts-browser/operations.ts` (or move `module` to a dedicated directory such as `host/ops/` that holds
  only pure files) and have the playground's `host/browser/host.ts` import it by relative path. It must be
  free of `@/src` imports. Instead of importing `LaminarThrow` from `src/`, it throws a platform-local
  error class; the adapter (both the `src` and the emitted copy) recognizes a thrown declared case
  structurally (`name === 'LaminarThrow'` with `{tag, items}`, or the injected class) and re-wraps it in the
  engine's own class. This replaces the earlier "re-export `LaminarThrow` from the adapter" decision.

### What the cache key must include

- The assembly fingerprint (`fingerprint.ts`) already covers: every emitted file hash (including any
  generated `laminar_generated/host-adapter.ts`), every host file in the declared `module` tree, assets,
  toolchain/SDK identity, options and environment. Emitting the adapter runtime as a generated file
  therefore needs no new key input: its interpreter source and plan are in the emitted inventory, so a
  change to either invalidates the cache, and the plan changes whenever a hosted signature changes.
- Bundling `src/` would not be covered: `src/` files are not host inputs, and `compilerFingerprint`
  defaults to the constant `'laminar-boundary-compiler-v1'`. That would need a new key input (a hash of
  the bundled `src/` files). A further reason to prefer emitting.
- Reaching files outside the module tree would also need new `hostInputs` entries; the chosen approach
  keeps everything inside the module tree plus generated files.

### Adjustments to later phases

- Phase 2 becomes: split the adapter into plan builder / `ts` interpreter / reference interpreter,
  with the interpreter free of `src/` imports and class-injected; emit `host-adapter.ts` for ABI 3
  TS-profile boundaries with hosted operations. Add tests that the emitted file typechecks and that
  `ts`-engine results match the in-process adapter.
- Phase 3 puts the pure operations in the `ts-browser` module directory (not `host/browser/operations.ts`),
  with the playground importing them from there.
- Phase 4 switches image-draw `ts-browser` to `abiVersion: 3`, drops the `operations` assembly field and
  the symbol list drift (`Canvas.bounds` -> `bounds` mapping stays authoritative in `platform.json`), and
  makes `index.ts` call `createProgram(createHostOperations(operations))`.

## Phase 2 findings

Implemented as the Phase 1 adjustment describes. The adapter is now three pieces:

- `src/browser-host-plan.ts` (compile time): `planOperation(name, signature, program, resources)` turns a
  checked hosted signature into a JSON-serializable `OperationPlan` (`CodecPlan` tree per parameter,
  result and declared error payload). `HostAdapterError` lives here and is re-exported by
  `browser-host-adapter.ts`.
- `src/browser-host-interpreter.ts` (run time): imports nothing. It executes a plan for one engine and
  takes every runtime class through `HostRuntime` (`LaminarThrow`, `LaminarTrap`, and `Char`/`Vector` for
  `ts`, `named`/`construct`/`list` for `reference`). A thrown declared case is recognized as the injected
  class or structurally (`name === 'LaminarThrow'` with a `value`), then re-wrapped in the engine's class,
  so a platform-local error class works. One interpreter serves both engines (the engine switch is a
  `reference` flag inside each codec), so the reference and `ts` mappings cannot drift.
- `src/browser-host-adapter.ts` keeps `createBrowserHostAdapter` unchanged in behavior: it plans each
  supplied operation once and binds it with the compiler's runtime classes.

`emitBoundary` writes `laminar_generated/host-adapter.ts` for ABI 3 TS-profile boundaries that declare
hosted operations (`src/boundary/emit/host-adapter.ts`; the interpreter source is read from disk like
`runtimeSource()`). It imports `Char`, `LaminarThrow`, `LaminarTrap`, `Vector` from `./program.js` (the
inlined runtime exports them) and `LmHostOperations` from `./bindings.js`, embeds the interpreter verbatim
and the plans as data, and exports `createHostOperations(operations)`, keyed by Laminar qualified name. An
operation whose signature has no plain form (e.g. `Option`) is recorded with its error message instead of
failing the emit, and throws from `createHostOperations` only if the host implements it; such an operation
can be hand-written beside the adapted ones (`{...createHostOperations({...}), hostMaybe}`). Tests:
`test/ts/host-adapter-emit.test.ts` (emission, execution through `createProgram`, `tsc` under the
production options for `ts-node` and `ts-browser`) and a structural-throw case in
`test/browser-host-adapter.test.ts`.

Notes for later phases:

- `createProgram` requires every declared hosted operation to be a function, so the host must supply (or
  hand-write) all of them; omitting one fails at `createProgram`, naming the symbol.
- The cache needs no new key input: `host-adapter.ts` is in the emitted inventory.

### Answer to the ABI 3 question

Verified end to end by building a throwaway copy of image-draw with the `ts-browser` adapter at
`abiVersion: 3` (no `assembly.operations`), a host that calls `createProgram(createHostOperations({...}))`,
and running the built product:

- Schema encoders: supported. Schema artifacts are staged by profile, not ABI (`schemaArtifactFiles`), so
  `laminar_generated/schema/config.js` (`encodeInput`, `decodeConfigInput`, `descriptor`) exists at ABI 3
  (tea-ui already uses it).
- `platformRunInput`: a method of the `createProgram(...)` result, not a module export. The `Vector(U8)`
  argument is the program's own vector, built with `program.values.copyFromUint8Array(bytes)` (`new Vector`
  from `program.js` also works but `values` is the supported path). It returns a plain `number` status
  (`0`), and a second call on the same instance works, so repeated draws are fine.
- Resources (`Canvas` handles, `~Canvas` borrows), nominal `Rgb`, the tuple result of `Canvas.bounds` and
  the declared `BoundsError` all go through the adapter. ABI 3 also accepts tuples at the boundary, which
  ABI 2 rejects (`boundary/unsupported-tuple`).
- Phase 4 must therefore: build one program instance per `draw` (or per module, with `setTarget` state in
  the ops closure), use `program.values.copyFromUint8Array`, and check whether the adapter needs
  `"entryPolicy": "repeatable"` (not needed for the experiment, which ran two entries on one instance).

Pre-existing breakage found (not caused by this phase): commit `46566ec` added `hosted bounds ::
(~Canvas) => (Int, Int)`, which ABI 2 refuses, so `test/platforms/phase5-browser.test.ts` (19 tests) and
the other ABI 2 image-draw product builds fail at HEAD with `boundary/unsupported-tuple: result`. Phase 4's
move to ABI 3 fixes `ts-browser`; the `c-native`, `go-native` and `wasm-browser` adapters still declare
`Canvas.bounds` at ABI 2 and need a separate fix.

## Phase 4 findings

- image-draw's `ts-browser` adapter is `abiVersion: 3` with no `assembly.operations`. `host/ts-browser/host.ts`
  is now a thin module: it builds `hostOperations = createHostOperations(imageDrawOperations(store, emit))`
  from the generated `laminar_generated/host-adapter.ts` and the shared `operations.ts`, and keeps the
  `setTarget` / `takeDiagnostics` / `takeBalance` / `reclaim` helpers. `present`'s event is copied into
  the ambient target (with the old too-small-target check); `report` events become diagnostics.
- `index.ts` builds one program per `draw`: `createProgram(hostOperations)`, then
  `program.platformRunInput(program.values.copyFromUint8Array(bytes))`.
- Every declared operation is supplied (`imageDrawOperations` covers all six, including
  `Canvas.bounds`). The `boudnds` typo is gone with the old copy; `platform.json` keeps
  `"Canvas.bounds": "bounds"`.
- `entryPolicy: "repeatable"` is not needed: browser profiles default to `repeatable`
  (`conventionsFor`), and a fresh program per draw does not depend on it anyway.
- `phase5-browser` and `phase5-conformance` ts-browser tests pass (10 pass). Remaining failures in
  those files (30) are all other adapters: `c-native`, `go-native` and `wasm-browser` still declare
  ABI 2 without `Canvas.bounds` (`platform/operation-bindings`), so any test that prepares them
  fails, including the native-vs-ts-browser pixel comparison. Needs a separate fix.

## Phase 5 findings

- The 253 vs 100 line gap is not a behaviour difference. `host/browser/form.ts` is the whole form
  module: the `formModel` control builder plus the value half the playground view needs
  (`initialValues`, `rebaseValues`, `configValue`, `encodeForm`, the `SOME` key). The 100-line copy
  held only the control builder, which `ts-browser/index.ts` is the sole consumer of (`formModel`).
  A token-level diff of the two `control` builders shows only formatting and the copy's extra
  `Shape` type, so the shared file keeps the logic the product already ran.
- The import cannot stay outside the module: the Phase 1 findings say `tsc` compiles and staging
  reaches only the declared `module` tree. So the fallback applied. `browser/form.ts` moved (git
  rename) to `host/ts-browser/form.ts`, the old 100-line copy was deleted, and
  `host/browser/view.tsx` now imports `../ts-browser/form.ts`, the same pattern as `operations.ts`.
  The file has no imports, so it is free of `laminar_generated`.
- `test/platforms/image-draw-form.test.ts`: the "pinned to the standalone copy" case compared the
  one builder with itself, so it was removed; the other 10 cases keep their coverage.
- Verification: `image-draw-form` and `image-draw-browser` pass (20 tests). `phase5-browser -t ts-browser`
  passes 7 of 8; the one failure is "agrees with the native executable pixel for pixel", failing in
  the native adapter with `platform/operation-bindings` (`c-native` still lacks `Canvas.bounds`), the
  pre-existing issue from Phase 4. `typecheck`, `format:check` and `web:build` pass.
- Not changed here (Phase 6): `examples/platforms/image-draw/Readme.md` still describes the form as
  `view.tsx` + `form.ts`, and `host/wasm-browser/js/form.js` is an independent copy.

## Phase 6 findings

- `docs/platform-author-guide.md` (Browser playground support) describes the single ops file:
  `host/ts-browser/operations.ts` is imported by `host/browser/host.ts`, bound through the generated
  `createHostOperations`, ABI 3, no `assembly.operations`; `form.ts` is shared the same way.
- `examples/platforms/image-draw/Readme.md`: the adapter table lists `ts-browser` at ABI 3, the playground
  section no longer names a `form.ts` copy in `host/browser`, and the form-builder note now says
  `form.js` is the only independent copy.
- `web/bundled-platform-files.ts` regenerated with `bun scripts/bundle-playground-platforms.ts` and
  formatted. The `ts-browser` entry is now ABI 3 with no `operations` field.
- No test in `test/platforms/` referenced the removed layout (the `pf/host/ts-browser/host.ts` path in
  `phase5-cache.test.ts` still exists), so no test edits were needed.
- Verification: `image-draw-form`, `image-draw-browser` and `host-adapter-emit` pass (31). `phase5-browser
  -t ts-browser` passes 7 of 8; the failing case is the pre-existing native comparison
  (`platform/operation-bindings`, `c-native` lacks `Canvas.bounds`), out of scope for this phase.
  `typecheck`, `format:check` and `web:build` pass.
