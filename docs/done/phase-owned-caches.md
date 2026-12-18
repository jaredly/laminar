# Phase-owned caches: take the cache out of the checker and lowerer

Status: done (all seven phases). [graph-first-checking.md](graph-first-checking.md) landed first,
as this plan needed. Implements step 7 of [tech-debt spike §10.4](../spikes/tech-debt.md) (§4.2
and §4.3). The cache keys and invalidation rules come from
[aggressive-caching.md](aggressive-caching.md) and must not change.

## Problem

`ItemCache` (`src/item-cache.ts`, 545 lines) is one object that three phases reach into.

- It holds the checked-item LRU, its `ItemBacking` tiers, and `recordKeys`. It also owns
  `units: UnitIRCache` (lowered and optimized units) and `emitted: EmitCache` (backend output).
- `module-check.ts` knows how to key items. It imports `optionsFingerprint`, `unitSalt` and
  `ItemChecking`. It also keeps `publishedHashes`, `unkeyed` and `unhashable`, builds the
  `external` interface-hash lookup (~100 lines in `analyzeProgram`), and calls
  `itemCache?.units.derive` (`module-check.ts:778`).
- `unit-check.ts` constructs `UnitItems` (`:834`) and `analyzeUnit` reads
  `options.itemChecking.cache.units` (`:384`), so the checker knows about the lowering cache.
- `lowerTypedProgram` takes a `UnitIRCache` directly (`lower-typed.ts:1714`).
- `optimizedUnit` (`unit-cache.ts:170`) finds its cache through a module-level `WeakMap` tag
  set at lowering time, so the optimizer's memo is an invisible global link, not a parameter.
- `optionsFingerprint(options: GraphOptions, …)` makes the cache know every option that
  can change checking.
- `itemCache` is threaded through `GraphOptions`, `PlatformProjectInput`,
  `PlatformProjectRequest`, `default-platform.ts`, `web/bundled-platforms.ts`,
  `web/platform.ts` and `cli/laminar.ts`.

## Target

Generic storage once; each phase owns its key and codec; hosts compose.

```ts
interface CacheStore { get(key: string): Uint8Array | undefined; set(key: string, v: Uint8Array): void }
interface Memo<In, Out> { get(input: In): Out | undefined; put(input: In, out: Out): void }
```

- `CheckMemo` is owned by the check layer. It keys by normalized item group, external interface
  hashes, the serialized `CheckOptions` + `PlatformAuthority`, and the compiler version.
  It is attached at the `analyzeProgram` boundary.
- `LoweringMemo` is owned by `typed-ir`. It wraps `UnitIRCache`'s lowering side and the
  `ImportIndex` read-tracking, which keeps its logic.
- `OptimizationMemo` is owned by `optimized-ir`, passed explicitly instead of through the tag.
- `EmitMemo` is `EmitCache` as it is, passed to backends as an optional decorator. It already is.
- `ItemCache` becomes a plain composition object `{ check, lowering, optimization, emit }`
  that a host creates and hands to the pipeline in one `session` field.

## Design decisions

- **Behavior-preserving.** Hit/miss counts (`ItemCacheStats`, `UnitIRStats`) for the existing
  cache tests must not change. If a test's counts move, the refactor is wrong, not the test.
- **Keep the `ItemBacking` tiers** (directory, IndexedDB, prebuilt, tiered) as byte-store
  adapters behind `CacheStore`. The rename of "item" terminology is limited to what leaks
  into non-check phases (`BuildCache`, `BoundaryArtifactCache` stay separate and keep their
  own keys, per the spike).
- **The item codec stays check-owned.** `item-codec.ts` and `item-layout.ts` move under
  `src/frontend/` (or a `check-cache/` folder). They encode `CheckedItem`, which is a checker
  type.
- **Keying moves out of `analyzeProgram`.** The `publishedHashes` / `unkeyed` / `external`
  logic becomes a `CheckKeyer` object that `analyzeProgram` calls through three methods:
  `publishSupplied(unit, interface)`, `keyUnit(unit, scope) → ItemChecking | undefined`, and
  `publishChecked(refs)`. `analyzeProgram` no longer sees hashes.
- **No tag-based global.** `optimizedUnit`'s `WeakMap` tag is replaced by an explicit
  `OptimizationMemo` argument to `prepareProgram` / `optimizeProgram`. The `optimizedKey` that
  `EmitCache` reads is exposed by `LoweringMemo`/`OptimizationMemo`, not recovered from a global.
  This is the riskiest change in the plan and gets its own phase.
- **Clean design over compatibility.** `options.itemCache` and the `ItemCache`-typed fields in
  `PlatformProjectInput` etc. are replaced by `session?: CompileSession`. No deprecated alias.

## Risks

- **Silent staleness.** The cache is an optimization whose hits must equal a fresh check.
  `test/item-cache.test.ts` compares the two across every example and `test/cache-equivalence.ts`
  is a helper. These must pass unchanged after every phase.
- **Key drift.** A refactor that changes any key string invalidates every user's on-disk store
  (harmless) and every prebuilt bundle in `web/` (needs regenerating). Phase 1 pins key
  strings so any drift is a deliberate, visible change.
- **Browser bundle.** `web/item-tiers.ts` and the prebuilt bundle read `EncodedItem`s; the codec
  move must not change the wire format (`ITEM_CODEC_VERSION` stays).

## Phases

### 1. Pin the keys and stats — simple — ✅ complete
Add `test/cache-keys.test.ts`: for three representative programs (a module with imports, a
platform project, a test file), record `optionsFingerprint`, every `unitSalt`, every `itemKey`
and the final stats. Check them in as snapshots. These are the regression net for phases 2–5.

Run: `bun test ./test/cache-keys.test.ts ./test/item-cache.test.ts ./test/unit-cache.test.ts`.
The snapshots are in `test/__snapshots__/cache-keys.test.ts.snap`: the options fingerprint,
every unit salt and group key, every key the check looked up or stored (through a recording
`ItemBacking`), and the `ItemCacheStats` and `UnitIRStats` after checking, lowering and
optimizing. The platform project is the default-platform assembly of the repository's
`guess-my-number.lm`; the test file is the Stack module and `test`/`rejects` blocks of
`test/compiled-single-build.test.ts`.

### 2. Define `CacheStore`, `Memo` and `CompileSession` — simple — ✅ complete
Types and small adapters only: `ItemBacking` implements `CacheStore` through an adapter, and
`CompileSession` is the composition type. No call site changes yet. Document the
phase-ownership rule in `docs/architecture.md`.

Landed in `src/cache-types.ts`: `CacheStore`, `Memo<In, Out>`, the `ItemBackingStore` adapter
(JSON text of an `EncodedItem` as bytes; unparseable bytes are a miss, a bad write is dropped),
and the `CheckMemo` / `LoweringMemo` / `OptimizationMemo` / `EmitMemo` slots with
`CompileSession = { check, lowering, optimization, emit }`. The unrelated `CacheStore` type in
`cache-command.ts` (the `laminar cache` command's store list) keeps its name. The rule is
documented in `docs/architecture.md` under "Phase-owned caches".

### 3. Extract `CheckKeyer` from `analyzeProgram` — complex — ✅ complete
Move `publishedHashes`, `unkeyed`, `unhashable`, `members`/`external`, `unitSalt` and
`optionsFingerprint` calls out of `module-check.ts` into a `CheckKeyer` in the check layer
(`src/frontend/check-keyer.ts`). `analyzeProgram` calls its three methods. `optionsFingerprint`
takes `CheckOptions` + `PlatformAuthority` (these exist after the step 6 plan). Keys from phase 1
must be identical.

Run: phase 1 test, `bun test ./test/item-cache.test.ts ./test/checker-cache.test.ts
./test/module-interfaces.test.ts`.

Landed in `src/frontend/check-keyer.ts`: `CheckKeyer` owns the published hashes, the unkeyed set
and the unhashable counter, and exposes `publishSupplied(unit, interface)`,
`keyUnit(unit, scope) → ItemChecking | undefined` and `publishChecked(refs)`. Because the module
graph resolves the policy and integer mode from the root's headers, `CheckKeyer` takes those next
to `CheckOptions` and `PlatformAuthority` and supplies them to `optionsFingerprint`, whose
signature is unchanged. The phase 1 snapshots pass unchanged.

### 4. Remove `ItemCache` from the checker and lowerer — complex — ✅ complete
- `analyzeUnit` / `analyze` take `groupMemo?: GroupMemo` (a narrow interface:
  `lookup(key)`, `store(key, item)`, and `identify(definition, key)` for the lowering side)
  instead of `ItemChecking.cache: ItemCache`. `UnitItems` depends on that interface, not the class.
- `lowerTypedProgram` takes `lowering?: LoweringMemo` (an interface with `lowerer(imports)`),
  not `UnitIRCache`.
- Delete `itemCache?.units.derive` from `module-check.ts`; `CheckKeyer` handles identity
  hand-off through `GroupMemo.identify` / `derive`.

Run: phase 1 test, `bun test ./test/item-cache.test.ts ./test/unit-cache.test.ts
./test/checker-cache.test.ts`, then `bun run typecheck`.

Landed in `src/cache-types.ts` (`GroupMemo` and `GroupMemoStats`, with `ItemChecking` in
`src/frontend/item-graph.ts`). `analyzeUnit` / `analyze` take `groupMemo?: GroupMemo` and
`UnitItems` depends on that interface; `lowerTypedProgram` takes `lowering?: LoweringMemo`.
`item-cache.ts` adapts `ItemCache` through `groupMemoOf` / `cacheMemos`, which `splitOptions`
and the platform host use to fill `SplitOptions`' `groupMemo` and `lowering` views, and
`CheckedProgram` carries `lowering` rather than `itemCache`. `CheckKeyer` takes `GroupMemo` and
exposes `derive` for the display-name hand-off, so `module-check.ts` no longer names the concrete
cache. The phase 1 snapshots and cache stats pass unchanged.

### 5. Make the optimizer memo explicit — complex — ✅ complete
Replace the `tags` / `optimizedKeys` `WeakMap`s with an `OptimizationMemo` passed to the
optimizer by the caller that has the session. Units still carry their content key (as a plain
field set at lowering, or kept in the memo's own `WeakMap`, not a module global). `EmitCache`
reads keys through the memo. Check every path that previously relied on the implicit tag: CLI
`build`, hot reload (`hot/ts-session.ts`), REPL (`web/repl.worker.ts` has its own `EmitCache`),
playground.

Run: `bun test ./test/unit-cache.test.ts ./test/emit-cache.test.ts ./test/build-cache.test.ts`,
plus `bun run laminar run examples/method-calls.lm --target reference` with a warm cache twice.

Landed in `src/unit-cache.ts`: `UnitIRCache` implements both `LoweringMemo` and
`OptimizationMemo`, keeping the lowered content key and optimized-unit key in instance `WeakMap`s;
the module-level `tags` / `optimizedKeys` and `optimizedKey` / `optimizedUnit` are gone.
`optimizeTypedProgram` / `prepareProgram` take an explicit `optimization?: OptimizationMemo`, and
`EmitCache.memo` / `optimizedProgramKey` read each unit's key through `memo.keyOf`. `cacheMemos`
now supplies `SplitOptions.optimization` (and `CheckedProgram` carries it); the compile entries
(`compiler-core.ts`, `compileTs`, `lowerTs`, `compileProgram`, boundary emission, compiled tests),
hot TS runtime/session, CLI, web inspector/hot/REPL workers and bench script pass the memo from
the cache that lowered the program. The phase 1 snapshots and all cache stats pass unchanged.

### 6. Replace `itemCache` with `session` at every entry point — simple — ✅ complete
Rename the option across `GraphOptions`, `PlatformProjectInput`,
`PlatformProjectRequest`, `default-platform.ts`, `web/bundled-platforms.ts`, `web/platform.ts`,
`web/checker.worker.ts`, `cli/laminar.ts`. `playgroundItemCache.emitted` becomes
`session.emit`. Mechanical, but compile-checked with `typecheck`.

Run: `bun run typecheck`, `bun run web:build`, `bun test ./test/web-run-checked.test.ts
./test/cache-command.test.ts`.

Landed as `session?: CompileSession` on `SourceOptions`, `PlatformProjectInput`,
`PlatformProjectRequest`, `prepareDefaultPlatform`, `prepareBundledPlatform` and
`PlaygroundCheckOptions`, with no `itemCache` alias left. `CompileSession.check` is now
`GroupMemo` (the phase 2 `CheckMemo` placeholder is gone), and `sessionOf(cache)` in
`item-cache.ts` composes a session from an `ItemCache` while `sessionMemos(session)` (which
replaces `cacheMemos`) supplies `splitOptions` with the checker's and lowerer's views. A compile
entry resolves its optimizer memo as `optimizationMemo ?? session.optimization`. The playground
exports `playgroundSession` next to `playgroundItemCache`, and the inspect, hot and REPL workers
read `playgroundSession.emit` and `playgroundSession.optimization`. The phase 1 key and stats
snapshots pass unchanged.

### 7. Re-home tests and move files — simple — ✅ complete
Existing cache tests keep their assertions but go through each memo's interface rather than
`Checker` internals. Move `item-codec.ts`, `item-layout.ts`, `item-store.ts`,
`persistent-items.ts` and `prebuilt-items.ts` under a `src/cache/` folder if the earlier phases
left them where they are. Update docs and mark step 7 in the spike's §10.4.

Run: `bun run typecheck`, `bun run format:check`, each cache test file named above.

The cache tests already went through the memo interfaces in phases 2–6 (`sessionOf`, the
`session` option, `GroupMemo`/`LoweringMemo`/`OptimizationMemo`, `EmitCache`), and the plan's
"Done when" conditions hold: `Checker`, `module-check.ts`, `lowerTypedProgram` and
`src/optimized-ir/` import no `ItemCache`, the phase 1 snapshots are byte-identical to phase 1
(`git diff 2c63c6e4 -- test/__snapshots__/cache-keys.test.ts.snap` is empty), and the only
module-level `WeakMap`s left (`emit-cache.ts`'s `unkeyedTexts`, `item-cache.ts`'s fingerprint
`memo`) cache rendered text, not a unit-to-cache link; `UnitIRCache`'s key `WeakMap`s are
instance fields. The five files moved under `src/cache/` with every importer updated;
`ITEM_CODEC_VERSION` and the wire format are unchanged, and `bun run web:precompile` regenerates
the browser prebuilt bundle from the new paths.

## Done when

- `Checker`, `module-check.ts`, `lowerTypedProgram` and the optimizer import no `ItemCache`.
- Phase 1's key and stats snapshots are unchanged since phase 1.
- No module-level `WeakMap` links a unit to a cache.
- This plan is moved to `docs/done/`.
