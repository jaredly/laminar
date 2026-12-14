# Plan: embedded, repeatable and browser direct Wasm platforms (stage 3)

Status: done (2026-12-14), with the results and follow-ups in the last section. Stage 3 of the
[Wasm platform integration plan](../plans/wasm-platform-integration-plan.md).
Builds on stage 1 (`wasm-direct-node`, scalars and strings) and
[stage 2](wasm-platform-compound-data-plan.md) (bridge version 2: `Vector(U8)`, closed
records, closed payload unions, non-byte vectors, checked errors with payloads, `demo-io`).

## Goal and exit gate

Run an explicit platform through the direct Wasm emitter as an **embedded, repeatable product** in a
**real browser**, and carry `List(t)`, nominal records/sums and recursive nominal types across the
bridge. Nothing runs through Emscripten, the reference evaluator or the TypeScript backend.

Gate (Bun/Node lane unless noted):

1. A small `init`/`step` fixture, built for the new `wasm-direct-browser` profile, runs in headless
   Chrome (separate browser lane): independent instances, many calls on a small arena, a checked
   error followed by success, and permanent refusal after a trap.
2. The same fixture runs under Node as a `wasm-direct-node` `embedded`/`repeatable` product with
   identical transcripts. `run` still refuses embedded products.
3. `list-conformance` and `recursive-conformance` pass on the direct Wasm profiles at the shared
   depth cap (1000 levels), and the cap is proved on every engine we advertise.
4. Every shape still unsupported (resources, `Option` if left out, ABI 2/3) is a validation
   diagnostic that names its owner, as in stage 2.

## Starting point (verified against the tree)

- **Lifecycle.** `src/backends/wasm/loader.ts` `invoke()` guards on `phase === 'ready'`, runs
  `exports.reset()` first, and ends in `finished` (declared error or success) or `failed`. Stage 3
  changes the transitions, not the frame protocol. `reset()` already rewinds the arena at the start
  of every entry, so repeated calls do not leak, but the `error`/trap globals and the host-side
  `recordedTrapCode` are cleared only per instance today.
- **Policy plumbing exists.** `EntryPolicy = 'single' | 'repeatable'` and
  `conventionsFor` (`src/boundary/types.ts`) default browser profiles to `repeatable`;
  `src/platform.ts` already validates `entryPolicy: "repeatable"` on `embedded` products and rejects
  `go-native`. `isBrowserProfile` lists only `ts-browser` / `wasm-browser`; `wasm-direct-node`
  has no `embedded` or `repeatable` path in the loader.
- **Profiles.** `BoundaryProfile`, `validate.ts` (`wasm-direct-node` target/ABI/scheduler/suspension
  checks), `manifest.ts` (`kind: 'wasm-direct-node'` assembly), `platform.ts` and
  `platform-project.ts` all special-case the one direct profile. Target runtime identities are
  `wasm-node` and `wasm-browser` in `src/backend/target.ts`, and `wasm-browser` is **already taken** by
  the Emscripten profile (`wasm32Emscripten` with runtime `emscripten-browser`; `wasmTarget()` accepts
  `wasm-browser` as a runtime only for the standalone target, `target.ts:63`).
- **Loader portability.** The generated loader has no `node:` imports and no `Buffer`/`process` use
  (grep clean); it accepts `Uint8Array | ArrayBuffer | WebAssembly.Module`. Engine plumbing
  (`read_line`, `print_*`) is host-owned via `options.stdin`. So the browser loader is nearly the Node
  loader; the work is the profile, the emitted module shape and the engine-level proof.
- **Wire graph.** `List(t)` and `Vector(t)` share one `list` wire shape; `check.containers`
  (`listContainerKey(path)`) records which container each position is. Stage 2's `validate.ts`
  rejects `List` positions (`boundary/wasm-wire-list`), recursive nominals
  (`boundary/wasm-wire-recursive`) and, in the codec planner, nominal records
  (`unsupported-wasm`, the layout is a one-case union).
- **Guest.** Stage 2's per-wire-type helper trio `bridge_size_N` / `bridge_write_N` / `bridge_read_N`
  is generated and deduplicated by structure + layout id, with cursor/end in private globals, so
  recursion is expressible. A `List` is the boxed recursive prelude union `nil | cons(a, List(a))`.
- **Depth contract.** `LM_WIRE_MAX_DEPTH = 1000` in `src/backend/boundary-wire.ts` (level counted
  per recursive nominal hop; list length is **not** depth), already enforced by the TS, C and Go
  adapters and defined in [platform-unions-04](platform-unions-04-boundary-recursive-types.md).
- **CI.** `.github/workflows/backend.yml` has a `direct-wasm` job (Bun + Node 24, `bun run test:wasm`)
  and a `browser-platforms` job that builds the browser profiles but compares pixels without a
  browser. No Playwright/Puppeteer is installed; Chrome and Firefox exist on the dev machine.

## Design decisions

1. **A new profile `wasm-direct-browser`, not a reuse of `wasm-browser`.** Same ABI-1 interface,
   same loader generator, `isBrowserProfile` true (so `product: embedded` and `repeatable` are the
   defaults, `run` refuses it). Target: `wasmTarget({ runtime: 'wasm-direct-browser' })` is a *new*
   runtime identity (browser-safe: no stdin, no host file access, no Node features), keeping
   `wasm-node` and the Emscripten `wasm-browser` untouched and keying the cache separately. The CLI
   spelling is `--target wasm-direct-browser`; `--target wasm` stays Node. Rejected alternative:
   overloading `wasm-browser` with a second backend, which is exactly the silent fallback the parent
   plan forbids.
2. **`embedded` / `repeatable` is a lifecycle policy of the loader, not a profile.** The generated
   loader gets the policy compiled in (like the entry list): `single` keeps today's states;
   `repeatable` returns to `ready` after **any successful or declared-error completion**, and
   stays `failed` forever after a trap, host fault or invalid-value. Rejected alternative:
   resetting after failures; a trap runs no Laminar cleanup, so the guest globals and handles are
   not trustworthy.
3. **Per-entry guest state is reset by the thunk, not the loader.** Each entry thunk clears the
   `error` global and trap code and re-initializes the bridge cursor/end before decoding, so a
   completed (or declared-error) entry cannot leak state into the next one. The loader's `reset()`
   remains the arena rewind. No guest references survive between calls (parent plan rule).
4. **Repeatability does not reclaim within an entry, and returns memory only logically.** The
   high-water memory size is retained between calls. The browser gate runs thousands of calls on a
   small `maxMemoryPages` to prove the arena really resets, and documents the limit as a per-entry
   (not per-session) budget.
5. **Loader modes.** `createProgram(source, operations, options)` is unchanged. The *emitted* module
   adds, for embedded products only, `instantiate(source)` helpers and a default export that takes
   bytes or a compiled module. The browser product never fetches or reads files: the page passes the
   `.wasm` bytes or a `WebAssembly.Module`, and may use `WebAssembly.compileStreaming` itself.
   `emit`/`build` stage the `.wasm`, `index.mjs` loader, `.d.ts`, binding map and recipe as an
   importable directory, with a one-line `package.json`-free layout so bundlers resolve it.
6. **`List(t)` crosses as one wire list; the guest converts iteratively.** Wire encoding is unchanged
   from `Vector(t)` (`u32` count then elements), so there is no bridge version bump for lists alone,
   and the public JS shape is an `Array` (`Uint8Array` stays for `Vector(U8)` only, `List(U8)` is a
   `number[]`). Guest decode reads `count` element references into a scratch arena block, then folds
   `cons` cells from the last element, so stack depth is O(1) in length. Guest encode counts the
   chain first (a loop, with the frame-size cap and an overflow trap), then writes. The loader uses
   loops, never recursion, along sequences. A list's *element* nesting still costs depth as above.
7. **Nominal and recursive types share one mechanism: named wire types with back-references.** The
   wire graph's `ref` plans become `WasmWireType` `ref { id }` nodes into a table of named
   definitions; the codec helpers `bridge_*_N` call each other by name, with a `depth` argument
   checked against `LM_WIRE_MAX_DEPTH` on each `ref` hop (outermost recursive value = level 1, 1000
   pass and 1001 fail, in both directions, exactly as the TS/C/Go definition). The same table is
   embedded in the loader, whose JS codec carries the same counter. A wire change of this kind
   (named definitions, depth) is **bridge version 3**, validated before entry as before.
8. **Nominal records and sums map by name, like unions.** A nominal record is a one-case layout
   (stage 2 finding) and is accepted by routing it through the union path with a single case;
   publicly it stays a plain object keyed by field name (not `{tag, items}`), because the
   declaration, not the layout, decides the shape. A nominal sum is a union (`{ tag, items }`). Their
   `nominalId` is not observable, as in stage 2.
9. **`Option(t)` is out of scope and keeps its own diagnostic.** It matches the position taken by
   [platform unions 03](platform-unions-03-boundary-lists.md): a nominal sum with a different
   public mapping; if `tea-ui` needs it, add it as a separate conformance step later.
10. **Browser gate uses a real browser through Playwright (`playwright-core` + system/`chromium`).**
    This is the only way to meet "a real browser" honestly. It is a dev dependency used by exactly one
    test file and a separate CI job, skipped as `UNAVAILABLE` locally when no Chromium is
    found (as the toolchain tests skip without `emcc`), but **never skipped in CI**. Rejected
    alternatives: `jsdom`/Node `WebAssembly` as a stand-in (proves nothing about browser engines) and
    hand-rolled CDP (more code, no benefit). Open point: confirm the team accepts the new dev
    dependency; the fallback is launching the system Chrome with `--headless --dump-dom` against a
    `file://` page, which needs no dependency but is poor at structured results.
11. **Engine depth parity is measured, not assumed.** The wire cap (1000 levels) must fit the
    guest's Wasm call stack and the loader's JS stack in V8 (Node, Chrome); SpiderMonkey and JSC
    have much smaller native stacks. The gate proves 1000 levels for each advertised engine
    (Node/V8 and Chromium). Firefox/Safari are advertised only if their run passes; otherwise the
    docs say "validated on V8".
12. **`tea-ui` stays a follow-up.** It uses retained values (ABI 3) and `Node(Msg)`, a recursive
    view plus `Option`; ABI 1 here means every step would copy `Model`. Stage 3 delivers the required
    wire shapes and a documented checklist; the adapter itself is not an exit criterion.

## Phases

Each phase is implemented and committed by a clean, no-context subagent in a new worktree off local
main (per `CLAUDE.md`). Run targeted tests only, previewing `bun run test:changed --dry-run` first.
Phase order is chosen so each lands independently and the first two need no browser.

### Phase 1: lifecycle policy in the loader and thunks — complex

- Spike first: write a failing test that calls an `embedded` `wasm-direct-node` entry twice and
  records what leaks between calls (the `error` global, trap code, `bridge_cursor`/`bridge_end`,
  in-flight host-call state). Fix the *thunk preamble* to clear all of it (design 3).
- Add an entry-policy field to the embedded `WasmBoundaryHost`/loader inputs. `loader.ts`: `single`
  unchanged; `repeatable` returns to `ready` after success and declared error, stays `failed` after
  any trap/host fault/invalid-value (`recordedTrapCode` cleared per entry). The re-entry guard still
  rejects calls made *while running* (a host that re-enters from inside an operation gets a lifecycle
  error without executing).
- `platform.ts` / `validate.ts`: allow `entryPolicy: "repeatable"` + `product: "embedded"` for
  `wasm-direct-node`; keep it rejected for `executable` products and keep `run` refusing
  `embedded`.
- Tests (`test/wasm/platform.test.ts`, new `test/wasm/platform-repeatable.test.ts`): 1000 sequential
  entries on a tiny `maxMemoryPages` succeed (arena reset); a declared error then a success; a trap
  then permanent refusal (message names the state); two instances share nothing; `single` policy
  unchanged. Optimize off and on.

### Phase 2: embedded product shape for Node (`emit`, `build`, `run`) — simple

- `wasm-direct-node` embedded: `emit` stages the importable directory (`.wasm`, loader module,
  `.d.ts`, binding map, recipe); `build` produces the artifact directory but **no launcher**; `run`
  fails with the existing `embedding-host` diagnostic. Reuse the `ts-node` embedded product
  plumbing in `platform-project.ts` (`product` resolution at ~line 530).
- Fixture `test/fixtures/` (or `examples/platforms/stepper/`): an `init`/`step` platform with a
  scalar `Int`/`String`, a checked error and a trap case, plus a Node driver test that imports the
  emitted module and passes bytes and a precompiled `WebAssembly.Module`.
- Tests: extend `test/platforms/wasm-direct.test.ts` for `emit`, `build`, `run`-refusal, cache
  identity (`product` and `entryPolicy` change the key) and byte reproducibility.

### Phase 3: `wasm-direct-browser` profile and loader module — complex

- Add `'wasm-direct-browser'` to `BoundaryProfile` (`isBrowserProfile`, not `isCProfile`, not
  `isTsProfile`), `src/backend/target.ts` (`wasmTarget` runtime `wasm-direct-browser`, features
  without `stdin`), `validate.ts` (target/ABI/scheduler/suspension checks mirrored from
  `wasm-direct-node`; browser profiles reject authored `node:` host modules by being JS-only and
  never staged with a launcher), `manifest.ts`, `platform.ts`, `platform-project.ts` and the CLI
  target switch (`cli/laminar.ts`, `--target wasm-direct-browser`). Extract a helper
  `isDirectWasmProfile(profile)` so every `=== 'wasm-direct-node'` test (about 20 across
  `validate.ts`, `platform.ts`, `manifest.ts`, `platform-project.ts`) becomes one predicate.
- The generated loader omits `options.stdin` plumbing for the browser product (`read_line` returns
  an empty line) and exports the bytes-or-module entry point from design 5.
- Adapter authors write host `.mjs` modules exactly as for Node but may not rely on `process`; the
  platform author guide gets a "browser-safe host" note. `build` emits the importable directory;
  `run` refuses.
- Tests: profile resolution and target-key separation from `wasm-node`, `wasm-browser` and the
  standalone `--target wasm`; routing pin for all four spellings; a Bun test that imports the
  emitted loader inside a restricted global (no `process`, no `require`) to catch accidental Node
  use. No browser yet.

### Phase 4: browser gate — complex

- Add `playwright-core` as a dev dependency and a helper `test/browser/chromium.ts` that finds a
  Chromium (`PLAYWRIGHT_CHROMIUM_EXECUTABLE`, then system Chrome/Chromium), returning `UNAVAILABLE`
  locally. In CI install Chromium and **fail** when it is missing.
- `test/platforms/wasm-direct-browser.test.ts`: serve the emitted directory from a tiny in-process
  HTTP server (no fetch of the `.wasm` by the loader; the page fetches bytes and passes them).
  The page calls the `init`/`step` fixture and reports JSON back. Cases: two independent instances
  interleaved, 5000 calls on a small arena, checked error followed by success, trap then permanent
  refusal on the same instance (and a fresh instance still works), and the host-exception and
  invalid-value paths surface as the shared statuses.
- CI: new job `direct-wasm-browser` in `backend.yml` (Chromium via Playwright install), added to the
  final `needs` aggregate. Bun/Node lane unchanged.

### Phase 5: `List(t)` across the bridge — complex

- `validate.ts`: stop rejecting `List` positions for the direct profiles; keep a precise diagnostic
  for any remaining shape. Keep reading `check.containers`; a position the planner cannot classify
  is a `List`, as today.
- `plan.ts` / `bridge.ts`: `WasmWireType` `vector` gains a `container: 'list' | 'vector'`. The
  wire bytes are unchanged.
- `lower.ts`: add list variants of the size/read/write helpers per design 6 (scratch refs in the
  arena, fold from the tail; counting loop for encode, trap code 8 on a frame-size overflow). Audit
  every length computation as checked `i64`.
- `loader.ts`: no codec change for the wire; the declarations map `List(t)` to `readonly T[]`
  and `List(U8)` to `readonly number[]`.
- Tests: extend `test/wasm/platform-compound.test.ts` and `test/boundary/list-conformance.test.ts`
  (add the direct profiles with the existing lists-of-records/unions/bytes corpus), a 200 000
  element `List(Int)` (no recursion, no stack growth; peak pages recorded), empty list, a list of
  lists, and corrupted frames (count > remaining) via the stage 2 differential fuzz, which must now
  generate list types.

### Phase 6: named wire types, nominal and recursive nominal — complex

- Break into a spike and two implementation steps, each its own commit:
  1. *Nominal records and non-recursive nominal sums* (design 8): plan, validation
     (`boundary/wasm-wire-nominal` retired), lowering through the union path, public shapes, d.ts.
  2. *Recursive nominals*: `WasmWireType` `ref`, definition table, `depth` argument and the
     `LM_WIRE_MAX_DEPTH` check on each `ref` hop in `bridge.ts`, the guest helpers and the loader.
     Cyclic *host* values are caught by the depth cap; the guest can never build a cycle.
     **`BRIDGE_VERSION` -> 3**, and the loader rejects a mismatched bundle before entry.
- Spike result to record in the test file: the Wasm call stack depth consumed per level for the
  codec helper (locals plus the cursor globals), the headroom under V8's default stack, and the
  loader's JS frames per level. If 1000 levels do not fit on a supported engine, lower the **wire**
  cap for the direct profiles only, with a diagnostic and a docs entry, rather than increasing the
  engine stack.
- Conformance: add the direct profiles to `test/boundary/recursive-conformance.test.ts` with deep
  and wide trees; depth exactly 1000 passes, 1001 is `invalid-value` in both directions, guest and
  loader agree byte-for-byte (differential fuzz includes recursive types), and a deep *list* of
  records is not affected by the cap.
- Engine proof: run the 1000-level fixture in Node 24 (V8) and in the Phase 4 Chromium page.

### Phase 7: docs, measurements and tea-ui checklist — simple

- Update the parent plan's stage 3 entry (status, link here) and document the new profile, embedded
  and `repeatable` semantics, the supported shapes, `LM_WIRE_MAX_DEPTH`, per-entry memory budget and
  the browser host rules in `docs/wasm-backend.md` and `docs/platform-author-guide.md` (including the
  per-profile type table).
- Record measurements as follow-up notes: peak pages per list element, per-call latency in Node and
  Chromium for `step`, and the recursion headroom per engine.
- Write the `tea-ui` checklist: needs ABI 3 or a copy-per-step Model, `Option`, the recursive `Node`
  view, and snapshot codecs; link `platform-retained-value-bindings.md`.
- Move this plan to `docs/done/` once everything lands.

## Risks and open points

- **Playwright dependency** (decision 10) needs sign-off; the headless-Chrome fallback is weaker.
- **Engine stack limits.** Wasm call depth for 1000 recursive codec frames is the risky number on
  non-V8 engines. Phase 6's spike decides whether the contract is "1000 on V8, lower elsewhere";
  adapters must not advertise parity before this is measured.
- **`wasm-direct-browser` runtime identity** touches `target.ts` feature checks (line 63/72 accept
  only `wasm-node` and `wasm-browser`); an easy place to miss a cache key. Phase 3's key-separation
  test is a gate.
- **Nominal record shape.** A one-case union layout accepted as a record must not change the public
  object shape of union types that happen to have one case; the declaration (not the layout) must
  drive it. Cover with a single-case union conformance case.
- **Bridge version bump (3)** invalidates cached stage 2 bundles by design; the cache identity
  already includes the bridge version, so no migration is needed.
- **Memory in a page.** Arena size is per instance and can grow to the engine's limit; the browser
  docs must say that `maxMemoryPages` is the host's budget and a growing arena is not shrunk.

## Not in this stage

Resources and lending (ABI 2), retained values (ABI 3), host callbacks, tasks/channels, async or
suspending host operations in the browser, a packed `Vector(U8)`, an allocator rewrite, Wasm GC,
`Option(t)` (separate step), and the `tea-ui` adapter itself.

## Results and follow-ups

Measurements. Each figure is pinned by a test or a spike comment in this tree, or is marked as not
measured.

- **Arena per list element.** A 200 000-element `List(Int)` peaks at about 520 arena bytes per element
  with the optimizer off and about 265 on (`test/wasm/platform-compound.test.ts`, asserted under 600).
  Repeated entries do not raise the peak.
- **Recursion headroom.** Node 24.13 (V8 13.6, default 984 KiB stack, optimizer on) and Chromium 158
  run the same ladder (`test/boundary/recursive-conformance.test.ts`, `test/wasm/recursion-probe.ts`).
  The last level count that completes, against the cap of 1000:

  | shape | side | Wasm/JS frames per level | holds |
  | --- | --- | --- | --- |
  | Chain (union) | guest | 1 | 3375 |
  | Chain (union) | loader (JS) | 1 | 2250 |
  | Tree (union + list) | guest | 2 | 3375 |
  | Tree (union + list) | loader (JS) | 2 | 1500 |

  The worst shape keeps 1.5x headroom on the loader. A loader with one large function per operation held
  about 1250 Tree levels (1.25x), which is why the codec is one small function per shape.
- **Engines advertised.** Node (V8) and Chromium only. SpiderMonkey (Firefox) has not been measured and
  is not advertised. JavaScriptCore runs the full contract under Bun in the Bun lane, but Safari is not
  advertised.
- **Long lists and guest recursion.** The stage brief records that a guest recursion over a long list
  overflows at about 5000 elements. No test in this tree reproduces that figure. The shipped list path
  loops instead, and a 200 000-element list round-trips with no stack growth.
- **Per-call latency.** Not measured. No test records `step` timing in Node or Chromium, and none is
  claimed.

Depth contract. `LM_WIRE_MAX_DEPTH = 1000` applies unchanged to the direct profiles. The lowered cap
(`DIRECT_WIRE_MAX_DEPTH`) was not needed, because every shape holds at least 1500 levels on the loader
and 3375 in the guest.

Browser gate. `test/platforms/wasm-direct-browser.test.ts` runs in the `direct-wasm-browser` CI job,
which sets `LAMINAR_REQUIRE_BROWSER=1`, so a missing Chromium fails rather than skips.

### tea-ui checklist (follow-up, not part of this stage)

`tea-ui` ([example](../../examples/platforms/tea-ui/Readme.md)) cannot move to a direct Wasm profile until
these are settled:

- [ ] **Model copies or retained values.** Under ABI 1 every update copies `Model` in and out. Either
      accept that cost (measure it against the per-element and depth figures above) or adopt retained
      values, which are ABI 3 and a separate calling convention. See
      [platform-retained-value-bindings.md](platform-retained-value-bindings.md).
- [ ] **`Option(t)`.** `tea-ui`'s `Model` holds options. `Option` is out of scope here (design 9), so the
      direct profiles reject it with its own diagnostic. It needs a separate conformance step.
- [ ] **Recursive `Node(Msg)` view.** Recursive nominals and generic nominal sums are supported, so the
      view itself is accepted. Its depth is bounded by the 1000-level cap, and each step copies it.
- [ ] **Snapshot codecs.** `tea-ui` saves and loads through `derives schema` and the snapshot byte
      format. Neither is wired for the direct profiles.
- [ ] **Browser host.** The DOM host (`platform/host/*/dom.ts`) is TypeScript. A direct browser adapter
      needs a browser-safe `.mjs` host with the same operations, and must not rely on `process`.
