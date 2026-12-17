# Aggressive caching: precompiled examples and per-item incremental checks

Goal: the first compile of any bundled example in the playground is near-instant, and an edit to
one top-level item re-does only the work that item (and its dependents) needs. The CLI gets the
same incremental engine through an on-disk store.

## Starting point

- `CheckedDependencyCache` (`src/checked-dependencies.ts`) keeps whole dependency *units*, keyed by
  source id + exact text + options fingerprint, in memory per checker worker. The root unit is
  never cached, so editing a large file re-checks the whole file.
- Lowering (`lowerCheckedProgram`), `optimizeTypedProgram` (a `structuredClone` of the program) and
  every backend run from scratch on each Run. `build-cache.ts` caches only external C/Go builds.
- The playground cold-starts every example, since nothing is precomputed by `web:build`.
- Checking already orders items by `stronglyConnected` (`src/frontend/dependencies.ts`), and each
  checked definition becomes one `AnalysisDefinition` / `IRUnit`. That is the natural cache grain.

## Design decisions

- **Grain is the strongly connected component (SCC) of top-level items.** A mutually recursive
  group must be inferred together, so it is one cache entry. A single non-recursive item is its
  own SCC.
- **Key = hash of the item's own text + the keys of what it uses.** Item key is
  `H(normalized item text, sorted [name, interface-hash] of each referenced definition, options
  fingerprint, compiler version)`. Depending on the *interface hash* (scheme, effects, `needs`,
  `throws`; reuse `src/hot/fingerprint.ts`) rather than the dependency's full key gives early
  cutoff: a body-only edit does not invalidate callers.
- **Normalize before hashing.** Hash the item's tokens/AST span, not raw bytes, so whitespace and
  comment edits between items do not invalidate. Spans and diagnostics are re-attached from the
  current file (see risks).
- **One content-addressed store with two backends.** Entries are `key -> bytes`. The browser backend
  is a prebuilt read-only bundle plus IndexedDB for user edits; the CLI backend is a directory
  (`node_modules/.cache/laminar` or `$LAMINAR_CACHE`). The in-memory worker cache becomes the
  first tier in front of both.
- **A real serialization format is required.** Phase 3 of the old perf plan found elaborations are
  about 18 MB for `laminar:schema` alone and `analyses` hold non-clonable members
  (`effectSightings`). So we cache at the item level, share the heavy dependency units through the
  prebuilt bundle, and add an explicit codec rather than relying on structured clone.
- **Clean design over compatibility** (per CLAUDE.md): `CheckedDependencyCache` is replaced by the
  new item cache, not kept alongside it.
- **Cache is an optimization only.** A hit must equal an uncached run; a test compares them
  (`Bun.deepEquals`, as the old Phase 3 did) over every example.

## Phase 0: measure where time goes (simple) — COMPLETE

- Extend `scripts/bench-playground-check.ts` to report per-stage ms: parse, graph load, check,
  lower, optimize, backend emit, for the reference, ts and wasm backends, over all examples.
- Record cold vs warm and the biggest example (`examples/flow.lm`, 567 lines) as the baseline.
- Output decides how much of Phases 5 and 6 is worth doing.

### Results

Run with `bun run bench:playground`. Each (example, backend) runs in a fresh process: cold is the
first iteration there, warm is the median of three later iterations in the same process. Stage
definitions: graph excludes parse and check excludes graph load, so both are approximate and clamp
at zero. Emit is backend lowering plus code or Wasm binary emission; for the
reference backend it is evaluating the typed program.

| Example (backend)     | parse | graph | check   | lower | optimize | emit   | total   |
| --------------------- | ----: | ----: | ------: | ----: | -------: | -----: | ------: |
| flow.lm (ts)          | 5 / 3 | 7 / 6 | 188 / 176 | 4 / 4 | 58 / 53 | 5 / 1  | 267 / 242 |
| flow.lm (wasm)        | 5 / 3 | 7 / 5 | 186 / 175 | 4 / 3 | 58 / 51 | 89 / 83 | 349 / 321 |

Cells are ms, cold / warm. Other results:

- Standalone examples (9, no platform header): warm totals 8 to 25 ms on ts and 14 to 56 ms on wasm.
  The reference backend runs only these (warm 7 to 20 ms, almost all check).
- Other platform apps (7, excluding flow.lm and the 4 server apps): warm totals 48 to 117 ms on ts,
  64 to 169 ms on wasm.
- Not measurable: reference cannot run explicit-platform apps (the CLI rejects it), so those rows
  are n/a. `method-calls.lm` needs `Console` and fails under reference with no platform. The 4
  `server*.lm` apps use `demo-net`, which has no ts or wasm adapter.
- Platform apps are measured on their linked root with the platform's module options. Their
  assembly runs once before iteration 1, so their cold numbers are already warm and understate the
  true cold cost.

What it implies for Phases 5 and 6:

- Check is the cost: about 73% of flow.lm's warm ts total and 55% of its wasm total. Item-level
  check caching (Phase 3) is the lever. Optimize is the next largest on ts (about 22%), so Phase 4
  matters more than Phase 5 for ts.
- TS emit is 1 to 5 ms, so per-unit TS emit caching (Phase 5) saves almost nothing. Wasm emit is
  about 83 ms (26% of flow.lm), which justifies the whole-program Wasm artifact cache, not
  per-function emission yet.
- Cold and warm differ by only about 25 ms (10%) on flow.lm, so the CLI disk store (Phase 6) pays
  off only once check is cached per item. Do Phase 3 before Phase 6.

## Phase 1: item graph and stable keys (complex) — COMPLETE

- Expose from the frontend a per-file item graph: items, SCCs, and the names each SCC references
  (reuse `dependencies.ts`; it already reads names without checking).
- Define the interface hash for a definition (generalize `schemeFingerprint`) and the item key
  above. Include type declarations, impls, derives and constants, which feed other items.
- Property tests: whitespace/comment edits keep every key; a body edit changes only that item's
  key; a signature edit changes keys of direct users; adding an unrelated item changes nothing.

### Implementation notes

Code: `src/frontend/item-graph.ts` (graph and keys), `src/hot/fingerprint.ts` (interface hash),
`src/item-interfaces.ts` (checked definitions to published interfaces), `prepareFile` in
`src/frontend/dependencies.ts` (now records each node's `external` names). Tests:
`test/item-graph.test.ts`.

- **Graph reuses `checkingOrder`.** `buildItemGraph(prepared)` turns each check unit into an
  `ItemGroup` (types, functions or one expression/test) with its members, the local definitions
  it uses outside the group, and the names it uses that the file does not define (`values`,
  `types`, `methods`). Hashing is over the tree after `prepareFile`, so impl members, constants
  and derives key like hand-written items.
- **Normalization is the AST minus `loc`/`end`, with sorted keys.** Each member's `digest` is the
  hash of that plus its pending signature, computed once at graph build time (Phase 8 can reuse
  it). Moving an item or editing whitespace/comments leaves keys alone. A `///` doc comment
  changes only a derived `schema` item, through its description, as it should.
- **Keys are computed in dependency order from callbacks.** `itemKey(group, salt, published,
  external)`; `keyItemGraph` drives it, calling `publish(group, key, lookup)` after each group,
  which in Phase 3 is "check or restore this group and say what its definitions publish". The
  caller's `salt` carries the options fingerprint and compiler version; `ITEM_KEY_VERSION` is
  mixed in as well. Without `publish`, every definition publishes its group's key (no cutoff).
- **Interface hash** (`interfaceFingerprint`): alpha-renamed scheme (`typeKey`, which already
  covers `needs` and `throws`), effect sets renamed by order met (`typeKey` drops them),
  quantified count, bounds, rows, `callsOnce`, and the current interface of every type name the
  scheme mentions. The last is required: a caller that never names a type is still checked against
  its fields, so a type edit must reach it through its callees' interfaces.
- **Deviations and decisions.** A type publishes its group key (no cutoff; it has no scheme).
  A constant publishes its group key too, as its value may be read by users at their check.
  Recovered and trapped definitions have no interface hash (never cached). `rejects` blocks are
  not groups: they are not checked as part of the file's graph. Imports arrive as rewritten
  identities, so `external` names are identities and the caller's lookup maps them to hashes.
  A `receiver.member(args)` candidate is an external `method` as well as an edge to every local
  member of that name; the caller hashes all members of that name together.
- **For Phase 3.** Expression and test items are keyed, but their elaboration ids are positional
  (`unit/expression/N`), so the codec or restore must rebase them. Interface hashes are computed
  from `Elaboration.signature`; the checker's `Scheme` is not needed.

## Phase 2: serialization codec for checked items (complex) — COMPLETE

- Codec for `AnalysisDefinition`, interface entries and the nominal/hosted metadata they need.
  Handle Maps/Sets and drop or recompute `effectSightings`. Version it with a schema number mixed
  into every key.
- Round trip test: encode then decode then deep-equal, over every example's elaborations.
- Measure size and decode time. If decode of `laminar:schema` is slow, split it per item so only
  referenced items are decoded (lazy decode by key).

### Implementation notes

Code: `src/item-codec.ts`. Tests: `test/item-codec.test.ts`. Measurements: `bun run bench:codec`
(`scripts/bench-item-codec.ts`); `scripts/checked-examples.ts` checks every picker example (58 of
92 check standalone; the rest are sqlite and a few restricted/portable apps that need a host
entry the harness cannot name) and is shared by the test and the benchmark.

- **Structural codec, JSON text.** `encodeValue`/`decodeValue` know plain objects, arrays,
  `Map`, `Set`, primitives, `undefined`, `-0`/`NaN`/infinities and bigints, and throw
  `ItemCodecError` on functions, symbols, class instances and cycles, so a new non-plain field in
  the checker's output fails loudly instead of corrupting a cache. Objects are written by shape
  (one key-sequence table per entry, `[1, shape, ...values]`); a key whose value is `undefined`
  is marked in the shape. That keeps `{end: undefined}` distinct from `{}`: the round-trip test
  uses strict `Bun.deepEquals`, as the old dependency-cache test did. Shared subtrees are
  expanded, not referenced: a duplicate-subtree count over `laminar:schema` found little to gain
  and gzip already takes the output to about 5% of its size.
- **Typed layer.** `encodeDefinition`/`decodeDefinition` handle one `AnalysisDefinition` (recovered
  and trapped ones too); decoding freezes it, as `ElaborationBuilder.finish` does. `CheckedItem`
  is the per-group record Phase 3 stores: definitions, the published `CheckedInterface` (values,
  types, constructors, implementation types), and the `imports`, `hosted` and `nominalTypes`
  lowering reads, plus `throwSightings`. `encodeItem` writes the definitions as separate texts and
  `decodeItem` returns a `RestoredItem` that decodes each on first use.
- **`effectSightings` is dropped.** It is a map of thunks over unification state, so
  `encodeValue` of a whole analysis throws. Only the editor's effect provenance reads it, for
  authored items of the file being edited; Phase 3 must recompute it for root items that need
  provenance (re-check that item) rather than store it.
- **Versioning.** `ITEM_CODEC_VERSION` is written into every entry (a mismatch decodes to
  `undefined`, a miss, as does another `kind`; unparsable text throws) and mixed into every item
  key in `itemKey`, beside `ITEM_KEY_VERSION`. Bump it when the encoding, `CheckedItem` or the
  shape of any checked definition changes.
- **Round trip covers** every definition of every checkable example, and, once per distinct
  dependency unit, the full item (`executable` definitions including recovered ones, interface,
  imports, hosted, nominal types, throw sightings) and the unit's `ModuleInterface`.

### Results

`bun run bench:codec`, one process, 58 examples. Decode is the median of three runs after the
first; the first decode in a fresh process was within about 10 ms of it everywhere.

| Subject                                        | Defs | Encoded MB | gzip MB | Encode ms | Decode ms |
| ---------------------------------------------- | ---: | ---------: | ------: | --------: | --------: |
| `laminar:schema` (largest unit)                |  107 |      11.12 |    0.65 |        38 |        42 |
| tea-ui `Snapshot.lm`                           |   31 |       6.61 |    0.29 |        18 |        20 |
| `flow.lm` root                                 |   40 |       3.08 |    0.18 |        12 |        10 |
| tea-ui form app, all elaborations              |  169 |      32.17 |    1.42 |        90 |        96 |
| `hello-cli/draw.lm`, all elaborations          |  144 |      19.40 |    1.01 |        65 |        67 |

- `laminar:schema` decodes whole in about 42 ms and a single definition in 0.4 ms (median; max
  1.9 ms). That is small next to checking it, and next to Phase 0's `flow.lm` check (176 ms for 40
  definitions against 10 ms to decode them), so no further splitting was needed: the per-item
  texts of `encodeItem` already give lazy decode by definition. Phase 3 should use `definition(i)`
  where lowering can skip definitions (it cannot yet: `lowerCheckedProgram` takes every
  elaboration, so Phase 4's reachability decides how much laziness is worth).
- Size is dominated by `bindings` (about 60% of an elaboration, from per-binding flow types),
  then `nodes` and `instantiations`. Gzip is 17x to 20x. A prebuilt bundle of the examples will
  be dominated by the schema and platform units, which are shared by content address (Phase 7),
  so about 0.65 MB gzip for `laminar:schema` is paid once.

## Phase 3: item-level incremental checking (complex) — COMPLETE

- Change `analyzeProgram` so the root is also checked per SCC: look up each SCC's key, restore its
  interface and elaborations on a hit, infer only misses, in dependency order.
- Dependency units use the same path, which subsumes `CheckedDependencyCache`; delete it.
- Diagnostics: only clean items are stored (as today). Spans are item-relative in the store and
  rebased to the current text on restore; confirm `locate`/`spanAt` accept that.
- Risk carried over from the old plan: trap text in an elaboration renders display names using
  graph order. Either make rendering order-independent or include the relevant names in the key.
- Tests: the equivalence suite above, plus a counter test that editing one function in a large file
  elaborates exactly that function and its changed-interface dependents.

### Implementation notes

Code: `src/item-cache.ts` (`ItemCache`, `UnitItems`, `optionsFingerprint`, `unitSalt`),
`src/item-layout.ts` (position rebasing), `src/frontend/canonical-elaboration.ts`, the group loop
in `analyze` (`src/frontend.ts`), `Checker.restore`/`GroupDelta` (`src/frontend/check.ts`) and the
program-wide key bookkeeping in `analyzeProgram` (`src/module-check.ts`). `src/checked-dependencies.ts`
and its test are gone; `ModuleGraphOptions.checkedDependencies` is now `itemCache`, and the
playground's `clearPlaygroundDependencyCache` is `clearPlaygroundItemCache`. Tests:
`test/item-cache.test.ts`, `test/item-layout.test.ts`, `test/canonical-elaboration.test.ts`;
`test/item-codec.test.ts` now round-trips every item the cache keeps. Benchmark: `bun run
bench:item-cache`, and `bun run bench:playground -- --cached` for the Phase 0 tables.

- **Every unit goes through one path.** `analyzeProgram` makes one `ItemCache` option into an
  `ItemChecking` per unit: a salt (cache version, options fingerprint, unit id, and what the unit's
  scope maps each name to) and an `external` lookup of what the units checked before it publish
  (interface hashes of definitions, group keys of types, and for `x.m()` candidates the hash of
  every imported member called `m`). `analyze` builds the Phase 1 item graph, keys each group in
  order, and for each type or function group (and each test and top-level expression) either
  restores it (`UnitItems.restore`) or checks it and stores it if it checked without a diagnostic
  (`UnitItems.store`). A unit supplied through `moduleInterfaces` publishes a hash of its
  interface instead. The whole-unit hit of the old cache is gone: a dependency's groups are each
  restored, and the unit-level work after them (exports, leak checks, the checker's final
  interface snapshot) is redone every time. That is where the warm 17 ms of `flow.lm` goes; a
  unit-level shortcut on top of the item keys is possible later but is not needed to meet the goal.
- **What restoring does.** A restored group leaves the checker exactly as checking it would:
  `GroupDelta` records, per group, the types, constructors and `type X` declaration spots it added
  (`addTypes`), or the published schemes, definition ids, positions and sightings of its functions
  (`functionsDelta`), and `Checker.restore` replays it (refusing, so that the group is checked
  after all, if the checker already has one of its names or a case and nested type would now
  clash, so a duplicate definition still errors as without the cache). Everything a unit
  reports (`interface`, `imports`, `nominalTypes`, hosted imports) is then read from the checker
  as before, not stored per item, so `CheckedItem` (codec version 2) is now `definitions`,
  `delta`, `published` hashes and `layout`.
- **Positions.** A key ignores layout, so a hit can be for a file laid out differently, inside an
  item as well as around it. Instead of item-relative spans, the entry keeps `layout`, the offsets
  (`loc`/`end`) of the written item in a fixed order; a restore pairs it with the current item's
  list and moves every `loc`/`end` in the stored elaborations and delta by what its token moved
  (`layoutRebase`, `rebaseValue`; a stored and a current layout that do not pair up are a miss).
  `locate`/`spanAt` need nothing: they read the rebased offsets as ordinary ones.
  Tests and top-level expressions are elaborated under identities made from their position or
  number (`.../test/<loc>/expression/0`, `.../expression/<n>`): a restore renames those ids
  (`Checker.useId`) in the stored value, and `Checker.restore` advances the expression counter.
- **Elaborations are made canonical when a cache is in use** (deviation, and the one real
  surprise). The checker puts every name of the environment in scope as a global binding before
  it reads a body, then numbers bindings, places and type variables after them, so an
  elaboration depended on every definition checked before it: add an unrelated function above it
  and its `bindings` gain a record and every id after it shifts. No item key can say that. For a
  unit checked against a cache every elaboration therefore goes through `canonicalElaboration`:
  it drops the global bindings nothing refers to, orders the rest by name and numbers the ids
  (`b`, `p`, `t`, `r`) in the order they are met. It is idempotent, leaves the syntax alone,
  passes `verifyElaboration` on the first 400 elaborations of the examples, and lowers to the same program apart from the dead
  bindings. **A hit is therefore equal to `canonicalElaboration` of what an uncached check makes,
  not byte-equal to it**; the equivalence test compares that way (and also canonicalizes the
  scheme variable and effect numbers, which come from process-global counters even without a
  cache, and which are self-contained per scheme). Uncached checking is untouched, so no existing
  output or snapshot changed. Phase 4's cached `IRUnit`s need the same property, and making
  canonical the checker's own output (in `ElaborationBuilder.finish`, with the two snapshot files
  that print `p46`) is the follow-up that would restore byte equality.
- **Never cached, and why that is enough.** An item is stored only when its check threw nothing
  and was not salvaged or recovered, so no stored elaboration has a trap or recovery, and the
  trap-text display-name ordering risk of the old plan does not arise: the only text that
  depends on graph order is in diagnostics and trap diagnostics, which are never stored and are
  rebuilt by `report` on every check. A group that uses a name that failed to define is not
  looked up. Hosted declarations are always run (they have no body to save). Files with a mistake
  in an `impl` (`prepared.errors`), units with import conflicts or poisoned names, and units
  that import one of those are not checked item by item at all.
- **Effect provenance.** The editor's effect provenance reads `effectSightings`, thunks over the
  unification state that no codec can keep. Rather than re-checking root items that need
  provenance, `functionsDelta` runs each thunk when the group is stored and the delta keeps the
  resulting plain data; a restore installs `() => data`. Provenance of restored items equals
  that of checked ones (the example test compares the resolved sightings, and the throw ones).
- **Option fingerprint** is the old `dependencyFingerprint` unchanged in content
  (`typeErrors`, `platformSelected`, `published`, policy, `ints`, service bindings, platform
  selection, effect aliases), moved to `optionsFingerprint` with the same unit test, plus the
  unit id, its scope's name-to-identity maps, imported constants and schema imports in the unit
  salt. Interface hashes also include the parts of a published scheme that its elaboration's
  signature leaves out (`loopedErrors`, `silenced`, `heldAcrossThrow`).
- **Impl and derive edges** are as modelled in Phase 1 (an `impl` member is a function, a derive
  is its generated items, a method call has an edge to every member of its name); the cache adds
  conservatism where names cannot say enough: a unit's scope and its imported schema members are
  in every key, and a restore is refused if the group would clash with what the checker has.
- **The cache** is an LRU of groups bounded by definitions (`maxDefinitions`, default 4000), with
  an `ItemBacking` interface for a second tier of codec-encoded entries (sync; Phases 6 to 8 fill
  it from a directory, a prebuilt bundle or IndexedDB, with async fetches done before checking).
  An entry that does not decode is a miss. `ItemCache.entries()` lists the held items for
  Phase 7's bundle writer. `ItemCache.stats` counts hits, misses, stores, rebases and evictions.

### Results

Phase 0's baseline is an uncached check every time. `bun run bench:playground -- --cached`
repeats it with one cache per process: cold is the first check (empty cache, so it also stores),
warm is the median of the three later ones, with nothing edited. Cells are ms, cold / warm; Phase
0's check cell is in brackets.

| Example (backend) | check | total |
| ----------------- | ----: | ----: |
| flow.lm (ts)      | 191 / 17 (188 / 176) | 279 / 86 (267 / 242) |
| flow.lm (wasm)    | 212 / 16 (186 / 175) | 393 / 166 (349 / 321) |

- Warm check is about a tenth of what it was on `flow.lm`, and the warm total falls by 64% on ts
  and 48% on wasm (check was the cost; optimize is now the largest ts stage, so Phase 4 is next).
- Other platform apps (ts): warm check 12 to 14 ms, warm totals 31 to 65 ms (were 48 to 117).
  Standalone examples: warm check 3 to 5 ms, warm totals 5 to 15 ms on ts (were 8 to 25).
- A cold check costs a little more than an uncached one (the keys, the canonical form and the
  stores): 191 against 188 ms for `flow.lm` on ts, 212 against 186 on wasm. Run to run noise is
  of that size, and a profile of the cached path puts the canonical form at about 8 ms of it.

`bun run bench:item-cache` (`flow.lm`, ts platform, median of 8 checks in one process):

| check of flow.lm                 |  ms | elaborated | restored | checked |
| -------------------------------- | --: | ---------: | -------: | ------: |
| no cache                         | 182 |         69 |        0 |       0 |
| cold cache                       | 188 |         69 |        0 |      81 |
| warm, unchanged                  |  21 |          0 |       81 |       0 |
| warm, one body edited            |  23 |          1 |       80 |       1 |
| warm, a comment on top           |  27 |          0 |       81 |       0 |
| warm, whitespace in one function |  24 |          0 |       81 |       0 |
| warm, one test added             |  24 |          1 |       81 |       1 |

(`checked` counts groups, among them each platform and library unit's, that were looked up and
missed; `elaborated` counts `ElaborationBuilder.finish` calls, including the platform probe.)

### Deferred

- Byte equality with uncached output (see canonical elaborations above); the unit-level shortcut
  for unchanged dependency units; caching `rejects` blocks (they are checked on forks of the
  restored checker, every time); hosted-declaration groups.
- The cache holds live objects; encoding happens only through a backing store. Whether the
  encode cost on store (about the cost of a decode, per Phase 2) is paid eagerly or lazily is
  Phase 6's decision.
- `analysis.effectSightings`/`throwSightings` of a unit are the sightings of its definitions as
  restored or checked; nothing but the single-file editor path reads them, and that path takes
  no cache.

## Phase 4: incremental lowering and optimization (complex) — COMPLETE

- `lowerTypedUnit` is already per definition. Cache `IRUnit` by item key, so `lowerTypedProgram`
  only lowers misses and installs runtime wrappers once.
- `optimizeTypedProgram` clones and simplifies the whole program. Make `simplifyProgram` and the
  canonicalizers per unit and cache optimized units by (unit key, optimizer version). Keep
  whole-program facts (`indexProgram`) as a cheap rebuild.
- Per-unit results must not depend on other units' bodies. Anything that does (inlining, native
  call recognition) either depends on the callee's interface hash only, or its key includes the
  callee's body key. Decide per pass and document it.
- Verification (`LAMINAR_VERIFY_IR`) still runs on the assembled program in tests.

### Implementation notes

Code: `src/unit-cache.ts` (`UnitIRCache`, `ImportIndex`, `optimizedUnit`), per-unit passes in
`src/optimized-ir/` (`simplifyUnit`, `canonicalizeUnitCopyReads`, `canonicalizeUnitNativeCalls`,
`optimizeTypedProgram` in `optimize.ts`, `freezeFresh` in `walk.ts`), `SchemeSource` and
`findScheme` in `src/typed-ir/typed-ir.ts`, `lowerTypedProgram`'s `cache` argument and `unitOrigins`
in `src/typed-ir/lower-typed.ts`. Tests: `test/unit-cache.test.ts` (shares `settled`, `canonical`
and `difference` with `test/item-cache.test.ts` through `test/cache-equivalence.ts`). Benchmark:
`bun run bench:playground -- --cached` now lowers through the cache and assembles a platform
application's program from that, so its optimize and emit stages see cached units.

- **One object, owned by the item cache.** `ItemCache.units` is a `UnitIRCache`; the host still
  passes one `itemCache` and `analyzeProgram` returns it, so `lowerCheckedProgram(checked)` lowers
  through it with no new option. The cache is told what each definition is (`identify`, by
  `UnitItems.restore`/`store`: `H(group item key, index in group, elaboration id)`), and the key is
  carried through the two places that copy an elaboration (`qualify` in `frontend.ts`, `named` in
  `module-check.ts`; `derive`). An elaboration with no key (recovered, trapped, the test lowering
  of `checkProgramTests`, the single-file paths) is lowered as before.
- **Lowering dependence: recorded reads, not a hash of callee interfaces.** `lowerTypedUnit` reads
  its elaboration (which the item key stands for) and, through `findScheme`, `constructorsOfType`,
  `nominalCase` and `semanticDomain`, the program's imports. Those helpers now take `Schemes`
  (an array, or a `SchemeSource`); the cache lowers against an indexed, recording source, and an
  entry keeps what was asked and what it was told (`[kind, name, digest]`). It is used only if
  the imports now answer the same. This is exact whatever lowering comes to read (a hand-argued
  "interface hash of the callees" would have missed a type's constructor list read for a `...rest`
  arm), and unrelated imports do not matter: adding a function re-lowers only that function. As a
  side effect an indexed lookup replaces the array scan of every `constructorsOfType` call.
- **Layout is not in the key.** A lowered unit says where its definition is only in `origins`
  (the one `loc` in a unit; recovered and trapped units are never cached), so a unit held for
  another layout of the file is returned with `origins` of the current elaboration
  (`placed`: a shallow frozen copy, which the cache then holds). A comment on top of a file moves
  every item and re-lowers and re-optimizes none of them. The optimized cache does the same
  (the passes do not touch `origins`; a hit copies the input's origins, so nothing is shared
  between a program and the optimized form of it).
- **Optimizer: per unit, keyed by unit content.** `optimizeTypedProgram` validates and clones
  everything but the units (`{...input, units: []}`), runs each unit through `optimizedUnit`, and
  builds the facts over the assembled body. A unit is cached only if the unit cache lowered it:
  that set a tag (cache plus content key `H(lowering key, recorded reads)`) on the frozen unit,
  found in a `WeakMap`, so `prepareProgram` keeps its signature and any program built from cached
  units (platform assembly, wrappers installed on a copy) benefits. The optimized key is
  `(OPTIMIZER_VERSION, passes enabled, content key)`. Every other unit (wrappers, hand-built test
  programs) is cloned, optimized and frozen every time.
- **Per-pass decision (documented in `src/unit-cache.ts`).** Alias/branch/dead-constant
  simplification, copy-read canonicalization (including `retireReadLoans`) and native-call
  canonicalization each read the one unit. What they know of a callee is its definition name,
  which the unit's own `Instance` carries (`native/dup`, `directCall` natives), plus the table in
  `native-semantics.ts`, which is the compiler's own (bump `OPTIMIZER_VERSION` with it). There is
  no inlining pass in this stage (specialization, which does look across units, is Phase 5's
  whole-program territory). So no key includes a callee's interface hash or body key; the
  optimized unit is a function of its own content. The test applies the three per-unit passes
  alone to a copy of each unit and requires the cached optimized unit.
- **Whole-program facts are rebuilt.** `indexProgram` (use counts, checked-error and storage
  permissions, completion summaries, instruction facts, `nodes`) is made for every program from
  the assembled body: about 3 ms on `flow.lm`, of which the node walk is about 1.4 ms. Making its
  per-unit parts cacheable is possible (use counts, `provenance`) but the cross-unit ones are not,
  and 3 ms did not justify splitting the contract of `ProgramIndex`. The freeze of the result no
  longer walks the whole program: `freezeFresh` stops at frozen objects, and cached units arrive
  frozen.
- **Verification.** `verifyTypedProgram(input)`, `verifyOptimizedProgram(result)` (which recomputes
  `indexProgram` and compares) and the lowering-time `verifyElaboration` and `verifyTypedProgram`
  run as before, on the whole assembled program, under `LAMINAR_VERIFY_IR` (set by Bun tests); only
  `verifyElaboration` is skipped for a unit that is not lowered again, as it ran when it was.
- **Runtime wrappers.** `installRuntimeWrappers` scanned every unit's whole object graph for each
  `task.spawn` binding on every program; it now scans a frozen unit once (`referencedDefinitions`,
  a `WeakMap` over the shared units). The wrapper unit itself is a function of the binding alone,
  is one instruction long, and is still built per program (untagged, so also optimized per
  program).
- **Equivalence property.** As Phase 3's: a cached lowering equals lowering `canonicalElaboration`
  of an uncached check, and an optimized program from cached units equals the optimized program of
  those. The test (`over every example`) runs every picker example cold and warm through one cache
  and compares both programs (canonical form, as in Phase 3) with the uncached, settled pipeline,
  and the reference evaluator's outcome of each (bounded by `maxSteps`, since a few examples run
  until stopped). Other cases: the unit read-set, the optimizer alone-per-unit property, sharing
  and freezing, the `maxUnits` bound, and the counter tests below.

Counter test (`editing one item of a large file`, 126 units; each row checked against an uncached
lower and optimize of the same text):

| edit                                          | lowered | optimized | reused |
| --------------------------------------------- | ------: | --------: | -----: |
| first compile                                 |     126 |       126 |      0 |
| nothing                                       |       0 |         0 |    126 |
| body of `base`, interface unchanged           |       1 |         1 |    125 |
| `base` returns another type (3 users follow)  |       6 |         6 |    120 |
| `user1` body, interface unchanged             |       1 |         1 |    125 |
| an unrelated function added                   |       1 |         1 |    126 |
| comments and blank lines everywhere           |       0 |         0 |    126 |

### Results

`bun run bench:playground -- --cached`, `flow.lm` (ts and wasm), one process, ms cold / warm. Phase 3
cells are from its table, the rest from this run (uncached rows are Phase 0's method on the new
code: `prepared.program` lowered once by the platform pipeline).

| Stage    | uncached (ts)  | Phase 3 (ts) | Phase 4 (ts)    | Phase 4 (wasm)  |
| -------- | -------------: | -----------: | --------------: | --------------: |
| check    |      196 / 176 |     191 / 17 |       209 / 19  |       197 / 17  |
| lower    |          4 / 3 |            - |         3 / 1   |         3 / 1   |
| optimize |        66 / 60 |            - |        27 / 10  |        22 / 9   |
| emit     |          5 / 1 |            - |         5 / 1   |        30 / 20  |
| total    |      283 / 253 |    279 / 86  |       257 / 38  |       265 / 55  |

- Optimize falls from about 60 ms to about 10 ms warm (Phase 0's 53 ms). A cold run is also
  faster (27 against 66 ms), as the per-unit path does no whole-program graph walks. Warm `flow.lm`
  on ts is 38 ms in total (Phase 3: 86, Phase 0: 242); on wasm 55 ms (Phase 3: 166, Phase 0: 321).
- Most of what is left of optimize is the facts and the freeze of them. The wasm emit cell is not
  comparable with the uncached row: the units that come out of a cached check are canonical, with
  the dead global bindings of Phase 3 removed, and concrete lowering walks bindings (uncached
  elaborations of the same program take 124 ms against 29 ms there; the optimized programs are
  not equal until the uncached one is `settled`). Phase 5 will want to report it separately.

### Deferred

- Per-unit caching of `indexProgram`'s facts and `nodes` (see above), and of the whole-program
  verification, which is a test-time cost.
- A persistent form of `UnitIRCache`: entries are live frozen objects in memory (as the item cache
  holds them), with `LOWERING_VERSION`, `OPTIMIZER_VERSION` and the item cache's compiler version
  in their keys so that a store can use them, but there is no codec for an `IRUnit` yet. Phase 6
  and 7 decide whether they are stored or recomputed from the cached items (lowering is 1 to 4 ms
  for `flow.lm`, so recomputing is probably right; the optimized form is the one worth storing).
- Byte equality with uncached output (Phase 3's follow-up of making the checker's own output
  canonical) would let the equivalence tests drop `settled`.
- The wrapper unit of `installRuntimeWrappers`, and the lowering of `checkProgramTests` (a test's
  program is lowered for each test from `checked.elaborations`, without the cache), are not
  cached.

## Phase 5: backend emission caching (complex) — COMPLETE

- TS and the hot-reload path are the playground default (`defaultBackend: 'ts'`), so start there:
  emit per unit and cache the text by optimized-unit key; concatenate on assemble.
- Direct Wasm and C/Go need specialization and representation inference, which are whole-program.
  Only cache final artifacts keyed by the whole optimized-program hash for now, and note
  per-function Wasm emission as a possible follow-up if Phase 0 shows it matters.
- Extend `build-cache.ts` keys to include the compiler version so a compiler change never serves
  stale native builds. Add a CLI `laminar cache {stats,clear}`.

### Implementation notes

Code: `src/emit-cache.ts` (`EmitCache`, `optimizedProgramKey`, `EMIT_VERSION`), `optimizedKey` in
`src/unit-cache.ts`, `ItemCache.emitted`, `TsOptions.emitCache` (`lowerOptimizedTs` in
`src/backends/ts/lower.ts`), `CompileOptions.emitCache` and `emitOptimizedWasm` in
`src/compiler-core.ts`, `src/compiler-version.ts`, `src/build-cache.ts`, `src/cache-command.ts` and
`cli/laminar.ts`. Tests: `test/emit-cache.test.ts`, `test/cache-command.test.ts`,
`test/build-cache.test.ts`. Benchmark: `bun run bench:playground -- --cached` (now emits through
the cache; `--no-emit-cache` shows Phase 4's emit stage).

- **Deviation: the grain is the whole program, for TS too.** Per-unit TS text caching was
  designed and rejected, not hacked. The text of one definition is not a function of that
  definition: `moduleNames` allocates spellings across the module in order (a new function can
  rename an unrelated one, and local names are chosen against the module-wide `taken` set);
  `tsTypes` collects declarations, structural error-row aliases (`ErrorRow<n>`, numbered by first
  use) and used variables as side effects of rendering types, which a hit would have to replay;
  the dictionary parameters a function takes come from a fixpoint over every unit's calls;
  `suspending` and the vector-access analysis are whole-program decisions; and the instruction
  facts the emitter reads (completion summaries, checked-error edges) look across units. A sound
  per-unit key would need every one of those reads recorded and every skipped allocation
  replayed, in a 2.6k-line emitter, for a stage that Phase 0 measured at 1 to 5 ms (1 ms warm on
  `flow.lm`). A conservative key that avoids recording (unit key + digest of the rest) is the
  whole-program key again. So the counter test asks the question at the grain that exists: a body
  edit lowers and optimizes one unit and emits one program; unchanged and comment-only edits
  emit nothing.
- **Program key** (`optimizedProgramKey`): hash of the program minus its units (imports, nominal
  types, aliases, flags; about 40 KB of JSON for `flow.lm`, 0.3 ms) and, per unit, the optimized
  unit key that Phase 4's cache now sets (`optimizedKey`: version, passes, lowered content). Unit
  `origins` are left out: no backend reads them (trap spans live in diagnostics of units that
  are never cached), so a comment that moves every definition still hits. A unit no cache keyed
  (platform wrappers, hand-built programs) is hashed by content, once. A program with more than
  16 such units, as one that crossed a worker boundary, has no cheap key: TS does not cache it
  (hashing about 6 ms for `flow.lm` against a 1 ms emission); Wasm, C and Go (`contentKeys`) hash
  it whole. Options are keyed through `canonicalText` (JSON that tells `undefined`, `-0`,
  non-finite numbers, `Map` and `Set` apart; a function or bigint means no key, so no caching).
- **What is cached**: TS `{code, castCount}` (plain, hot/JS and library options all key
  separately), the direct Wasm binary (held, and handed out as a copy), C and Go source. A hit
  skips specialization, representation inference and emission. `Compiled.concrete` is then a
  getter that lowers on first read (the playground inspector, `emit --concrete`), and a caller
  that passes `onConcrete`/`onLowered` is never served from the cache. Failures hold nothing.
  The cache is an LRU bounded by entries (64) and bytes (64 MB), one per `ItemCache`
  (`itemCache.emitted`, cleared by `clear()`).
- **Hot reload**: `TsHotSessionOptions.emitCache` is threaded to `compileHotTs`, and
  `hot.worker.ts` passes the playground item cache's, so reloading or swapping to a program the
  worker has emitted before skips emission. A changed program is emitted whole (per-definition
  swap already happens at the definition table, not in the emitter). `repl.worker.ts` keeps its
  own `EmitCache` for Wasm documents, keyed by content since the program arrives as a clone;
  `web/inspect.ts` uses the item cache's for TS.
- **Not done**: platform products (`src/boundary/emit`, the C/Go/Wasm/TS assembled artifacts) are
  not cached; their emitters take boundary plans and their final native builds are already
  cached by `build-cache`. Wasm in the playground run worker for cells (each differs) is not.
- **Build cache**: keys and manifests include `COMPILER_VERSION` (`src/compiler-version.ts`:
  `r<revision>.lower<n>.opt<n>.emit<n>`, from the stage version constants; bump the stage's own
  constant when its output changes), the schema is 3, and `restore` checks the manifest's version
  too. `BuildCacheInput.compilerVersion` overrides it (tests). The emitted source is already in
  the key, so this guards what source does not say (runtime linked, flags chosen).
- **CLI**: `laminar cache stats [--json]` and `laminar cache clear [<store>...]`
  (`src/cache-command.ts`). A `CacheStore` has `name`, `summary`, `stats()` and `clear()`;
  `cacheStores()` lists them, currently `build` (`LAMINAR_BUILD_CACHE_DIR`). **Phase 6 plugs in
  by adding the item store to `cacheStores()`**; nothing else in the command changes. Clear
  leaves builds whose lock is held.

### Results

`bun run bench:playground -- --cached`, `flow.lm`, one process, emit stage in ms, cold / warm
(median of three), same machine run (a noisy one: check cold was about 295 ms).

| Emit stage    | Phase 4 (no emit cache) | Phase 5      |
| ------------- | ----------------------: | -----------: |
| flow.lm (ts)  |                 7 / 1-2 |      9 / 1-2 |
| flow.lm (wasm)|                 41 / 28 |      41 / 1-2|

- Wasm warm emit falls from about 28 ms to 1 to 2 ms (a key and a copy of the binary). TS is
  unchanged within noise, as predicted: a hit saves about 0.6 ms of a 1 ms stage, which is why
  per-unit TS was not worth its risk. Cold is a miss and costs the key (under 1 ms).
- `test/emit-cache.test.ts`: over every picker example, TS (plain and hot options), Wasm bytes
  and the concrete program are equal with the cache (cold and hit) and without it; C and Go
  source; one-edit counters (unchanged: 0 emitted, comment move: 0, body edit: 1 program and 1
  unit optimized); keys; bounds; no key for an uncached large program.

### Deferred

- Per-unit TS text (see above) and per-function Wasm emission: both need the emitters'
  module-wide state made content-addressed first.
- Caching platform-product emission and wasm cells.
- A persistent form of the emitted artifacts (only the build cache is on disk today).

## Phase 6: on-disk store for the CLI (simple) — COMPLETE

- Implement the directory backend: `key -> file` with atomic write-then-rename, size cap with LRU
  eviction by mtime, tolerant of concurrent processes (parallel tests).
- Wire `check`, `run`, `build`, `emit`, `test` through it. Add `--no-cache` and `LAMINAR_CACHE`.
- Corrupt or version-mismatched entries are treated as a miss, never an error.

### Implementation notes

Code: `src/item-store.ts` (`DirectoryItemBacking`, `itemStoreRoot`, `itemStoreStats`,
`clearItemStore`), `itemCacheForCommand` in `cli/laminar.ts`, `PlatformProjectRequest.itemCache`
in `src/platform-project.ts`, and the `items` store in `cacheStores()` (`src/cache-command.ts`).
Tests: `test/item-store.test.ts` (with `test/item-store-writer.ts`, the child process for the
concurrent-writer case), and `test/cache-command.test.ts` (the store list, and an isolated
`LAMINAR_CACHE`).

- **Layout.** `$LAMINAR_CACHE/items/<sha256 of key>.item`, or `node_modules/.cache/laminar/items`
  under the working directory when `LAMINAR_CACHE` is unset or empty (decision: the convention of
  other tools' caches, not the tmp dir the build cache uses). Each file is a SHA-256 line of the
  body, then the body (`EncodedItem` as JSON).
- **Writes** go to a private temporary file and are renamed into place, so concurrent processes
  never see a partial entry. A write that fails (read-only disk, a file in the way) is dropped; a
  check never fails because its store did.
- **Reads.** A file whose digest does not match, that is not JSON or not an `EncodedItem`, or that
  cannot be read, is a miss. A different codec version is a miss through `ItemCache.get` (the
  codec returns `undefined`), and so is an entry that does not decode. None of these is an error.
- **Versions.** The item cache's `version` is `COMPILER_VERSION` in the CLI, so a compiler change
  that bumps it finds no old entry. See the risk below.
- **Size.** A soft bound of 512 MiB. Once over it, the least recently used entries go (mtime,
  which a read refreshes) down to 90% of the bound. The first write of a process scans the store
  to know its size, then the size is kept as an estimate.
- **Eager encoding.** Each stored group is encoded and written during the check, as Phase 3
  anticipated. `ItemCache.set` keeps an item that cannot be encoded in memory only (it used to
  throw), so a check never fails on its store.
- **Only the item (check) tier is persisted.** The unit IR and emit caches have no codec, so they
  stay in memory. Lowering is 1 to 4 ms on `flow.lm` (Phase 4), so recomputing it is cheap.
- **Wiring.** `check`, `run`, `build`, `emit` and `test` share one `ItemCache` per process, passed
  through `programOptions` (standalone) and `PlatformProjectRequest.itemCache` (platform
  applications). `--no-cache` passes none. `run --hot-reload` and `--repl` are not wired.
- **Diagnostics.** `LAMINAR_CACHE_STATS=1` prints `item cache: H hits, M misses, S stores, ...` to
  stderr at exit. The tests count hits with it, not timing.
- **Measured** (`laminar check examples/flow.lm`, wall time including process start): about 0.88 s
  with `--no-cache`, 0.72 s cold with the store (it writes 87 groups), 0.33 s warm, 151 hits and
  no misses.

Tests: `test/item-store.test.ts` covers round trips, a truncated, altered, non-item or unreadable
file as a miss, a codec-version and a decode miss, a compiler-version miss, a failed write,
eviction with a read that keeps an entry, four concurrent writer processes, `cache` stats and
clear, `LAMINAR_CACHE`, a second in-process check hitting the store and equal to an uncached
check, and the CLI: a second `check` (standalone and `flow.lm`) with zero misses, `--no-cache`
leaving no store, and `cache clear items`.

### Risks and deferred

- **Stale items after a front-end change (fixed after the phase).** `COMPILER_VERSION` used to
  be a manual revision, so a checker change that forgot to bump it was served from the disk store.
  It is now `src<digest>.lower<N>.opt<N>.emit<N>` (`src/compiler-version.ts`), where the digest
  covers every compiler source: `src/` and `parser-generator/` (`.ts`, `.tsx`, `.cst`, `.json`,
  no tests; the generated parsers live in `src/`), by `src/compiler-sources.ts`. The CLI running
  from source uses `statDigest` (paths, sizes and mtimes: about 3 ms for 300 files, so it is
  computed at startup); a build that must be reproducible, the playground bundle in Phase 7, uses
  `contentDigest` (paths and bytes: about 12 ms, the same on every checkout). A touched but
  unchanged file only costs a miss. The stage constants stay: they name what changed and key the
  in-memory caches, but nothing has to be remembered for the disk store or `build-cache.ts` to
  stay correct. `COMPILER_REVISION` is gone. Test: `test/compiler-version.test.ts`.
- Hot reload and the REPL do not use the store.
- No persistent form of `IRUnit` or emitted text (see Phase 4 and 5 deferrals).

## Phase 7: precompile the examples in `web:build` (complex) — COMPLETE

- New script `scripts/precompile-examples.ts` (run before `vite build`, wired into `web:build`):
  for every picker example in `example-catalog.ts`, for each platform it selects, run the Phase 3-5
  pipeline against the real store and emit the entries as content-addressed chunks under
  `dist/web/cache/` plus an index of `example path -> root key list`.
- The checker worker loads the index at startup and fetches chunks lazily (HTTP cache friendly,
  immutable names). Selecting an example then hits for every item, including `laminar:schema` and
  platform modules, which is where most of today's cold cost is.
- Also precompile the shared dependency units once, not per example, by content addressing.
- Build-size budget: check total chunk size and gzip it; fail the build over a set limit.
- The build must be deterministic (same inputs, same bytes) so deploys diff cleanly.

### Implementation notes

Code: `scripts/precompile-examples.ts` (`precompileExamples`, `budgetViolations`, `writeCache`;
`bun run web:precompile` runs it alone, `bun run web:build` runs it first), `src/prebuilt-items.ts`
(the format and `PrebuiltItemBacking`, browser-safe), `web/prebuilt-cache.ts` and
`web/checker.worker.ts` (the worker side), `web/build-version.ts` and `web/vite.config.ts` (the
version), `pickerCatalog()` in `scripts/checked-examples.ts` (all three picker groups from the
file system, as `web/examples.ts` builds them). Tests: `test/prebuilt-items.test.ts` and the
worker case in `test/web-worker.test.ts`.

- **Same version in the bundle and the cache.** `vite.config.ts` defines
  `__LAMINAR_COMPILER_VERSION__` from `compilerVersionOf(contentDigest())` (Step 0 of this phase,
  see Phase 6), and the script makes the cache under the same string; the playground's item cache
  is made with it (`web/build-version.ts`; empty outside a vite build). The index carries the
  version, and `PrebuiltItemBacking.open` returns nothing for an index of another compiler.
  The constants moved to `src/stage-versions.ts` so that `compiler-version.ts` loads in the vite
  config without the compiler.
- **What is checked.** Each example, by picker id (so the three starters, which share
  `/playground/main.lm`, stay apart), goes through `checkPlaygroundSource(source, {typeErrors:
  'defer', path})`, the call the worker makes when it is selected (inspection), against a fresh
  `ItemCache` for that example whose backing is one store shared by all examples. A key found in
  the store is a hit (checked once, stored once), and the backing records every key the example
  read or wrote. An example whose check throws still keeps what was stored (42 of 109 do not
  check cleanly, as in the playground; the clean items they hold are cached, the rest cannot be).
  `PlaygroundCheckOptions.itemCache` (new) lets the caller supply the cache; `ItemCache.setBacking`
  (new) lets the worker install its second tier once the index has loaded.
- **Chunk granularity (measured, decided).** Items are grouped by the exact set of examples that
  read them; one chunk per set. The alternatives measured: one chunk per example would repeat the
  shared platform and schema units in every chunk (0.7 MB of gzip is read by more than one
  example and 4.3 MB by exactly one, on the earlier measurement); one chunk for everything is
  4.6 MiB for a picker click. Exact sets give 100 chunks, at most 6 per example (median 2), with
  no byte stored twice. No merging of small groups: 9 chunks are under 2 KiB gzipped, but a
  request costs less than the bytes it would waste on the examples that do not read them.
  Chunk text is `{"items": [[key, EncodedItem], ...]}` with keys sorted, named by the first 24 hex
  digits of its SHA-256 (`<name>.json`), so it is immutable. The index is `cache/index.json`.
- **Index shape (deviation).** The plan said `example -> root key list`. The worker cannot use
  keys (it does not know them before checking), only the chunks to fetch, and a key list is about
  40 KiB for the 109 examples, so the index holds `chunks` (name to bytes and item count) and per
  example `{chunks, items}` instead. It is 20 KB, 4 KB gzipped.
- **Worker side.** `checker.worker.ts` opens the index at startup (it is found beside `assets/`;
  without a location or an index there is no second tier, which is the dev server and the tests).
  An inspect request carries `example` (the picker id, a hint: `App` passes the selected base),
  and the worker fetches the chunks of that example before it checks, then answers. Any other
  request is answered at once. A chunk that is missing, fails its name check (it is a hash of the
  text), is not JSON or has the wrong shape is a miss for all of its keys, never an error, and is
  not asked for again. `PrebuiltItemBacking` is read-only and synchronous (`get` reads what has
  arrived, `prepare(example)` and `load(names)` fetch); Phase 8 puts a writable tier (IndexedDB)
  in front of it with a layering backing that asks its tiers in order.
- **A real bug found and fixed on the way: the options fingerprint was not stable.** It rendered
  the platform's service bindings and selection with their schemes' effect-set and type-variable
  numbers, which come from process-global counters, so the same check made after other work had
  different keys. A second check of `hello` in one process missed half its items; every check in
  the browser would have missed the cache made at build time. `withoutCounters` (in
  `src/item-cache.ts`) renames those numbers in the order they are met, keeping which are the
  same, before the fingerprint is rendered (test in `test/item-cache.test.ts`).
- **Determinism.** The same inputs in a fresh process give the same bytes (`test/prebuilt-items`
  runs the script twice and compares every file; `bun run web:precompile` twice gives identical
  directories). One caveat, not fixed: the item text embeds the same global counters (the effect
  set numbers of a scheme), so the bytes of a chunk depend on the work done before it in the
  process, and adding or removing an example renames the chunks after it. A change of compiler
  source renames every chunk anyway (the version is in every key), so this only costs diffs for
  example-only edits. Renumbering at encode time (in the codec) would remove it; it needs the
  checker to accept ids that collide with live ones, which was not worth the risk here (Phase 6's
  disk store already restores items across processes with the same property). Two examples that
  store one key with different bytes (20, from the counters) keep the first's, which is
  equivalent.
- **Budget.** `web:build` fails when the gzipped chunks total over 6 MiB, one chunk is over 1 MiB
  gzipped, or an example reads over 10 chunks (`DEFAULT_BUDGET`; the build is at 4.6 MiB, 0.30
  MiB and 6, so there is room for the examples to grow, not for the cache to bloat). Tests check
  the numbers and that each limit can fail.

### Results

`bun run web:build` (109 picker examples): precompiling takes about 16 s, then vite.

| | |
| --- | --- |
| Chunks | 100, plus a 20 KB index (4 KB gzipped) |
| Items | 1,923 distinct (checked groups) |
| Raw, all chunks | 109.9 MiB |
| Gzipped, all chunks (level 9) | 4.59 MiB |
| Largest chunk, gzipped | 0.30 MiB |
| Chunks read by one example | 1 to 6, median 2 |
| Gzipped fetch for one example | median 13 KiB, 90th percentile 163 KiB, largest 742 KiB (tea-ui form) |

Check time of the selected example with every item in the cache, memory empty (chunks already
fetched and parsed; decoding is what remains), against a cold check of the same cache version, ms:

| Example | cold | prebuilt | chunk parse | gzip fetch |
| --- | ---: | ---: | ---: | ---: |
| hello | 132 | 36 | 3 | 13 KiB |
| snake.lm | 166 | 66 | 10 | 73 KiB |
| flow.lm | 506 | 107 | 15 | 122 KiB |
| benchmarks/avl-tree.lm | 344 | 110 | 50 | 232 KiB |
| tea-ui form | 1902 | 619 | 131 | 742 KiB |

Every one has zero misses. The remaining time is decoding items and the work after the groups
(unit exports, lowering and the views), which Phase 8's lazy decode and unit tier can reduce
further; decode of the large `bindings` is the cost for the tea-ui apps.

Tests (`test/prebuilt-items.test.ts`): the index has an entry for every picker example and names
chunks that exist and are the chunks their names say; the budget passes and each limit can fail;
for every example, a cache with the prebuilt backing checks with exactly the misses a cold check
cannot avoid (groups with a diagnostic: none for the 50+ examples that check clean) and gives the
same diagnostics, items and printed typed program as the cold check; the browser backing against
a mock fetch (hit, miss, chunk not yet fetched, chunk shared by two examples fetched once, a
missing, altered, non-JSON or wrong-shape chunk, an absent, damaged or other-compiler index, a
non-200 or throwing fetch); two runs of the script in separate processes write identical files and
clear the old directory; and the worker, built as a bundle, fetches the index and the example's
chunks before answering an inspect that names it and answers one that does not at once.

### Deferred

- **Strict-mode items.** Selecting an example inspects it (`typeErrors: 'defer'`), which is what
  is precompiled. Run then prepares the document strictly (`typeErrors: 'strict'`), which is in
  every key (the options fingerprint), so none of the precompiled items serve it: only 226 of the
  roughly 2,000 items are byte-equal across the two modes, so merging them is not a key tweak.
  Precompiling both modes doubles the cache (about 9.9 MiB gzipped). The first Run of an
  example is therefore still a cold strict check (the worker's result cache makes later ones
  free). `precompileExamples` takes the mode in one place if Phase 8 decides that is worth the
  bytes, or if strict and deferred checking come to share items.
- **Run arguments.** A check with a view's `args` has a different entry call, so its root item
  and the linked entry are not in the cache; the platform and library items are.
- **Documents that do not use the default platform** (`// laminar: ...` standalone with the
  default platform off) take `checkSourceWithItems`, which takes no cache (Phase 3).
- **Lowered, optimized and emitted units** have no codec (Phases 4 and 5), so only the check tier
  is precompiled.
- **Counter-independent bytes** (see Determinism) and a headless-browser test of the real page
  (Phase 9).

## Phase 8: playground runtime tiers and edit path (complex) — COMPLETE

- Checker worker lookup order: in-memory, then IndexedDB, then prebuilt chunks, then compute and
  write back to the first two. Key IndexedDB by compiler build id and drop old generations.
- The edit path uses Phase 3 to re-check only changed SCCs. Debounced typing should reuse the
  previous check's item keys without re-hashing unchanged items (hash from the parse tree spans).
- Run workers (`hot.worker.ts`, repl, wasm) receive pre-lowered/optimized units for unchanged items
  instead of the whole program; hot reload already swaps per definition, so feed it the changed
  units directly.
- Replace `cachedChecker`'s whole-document LRU with the item cache; keep it only as a short-circuit
  for identical re-requests.

### Implementation notes

Code: `src/persistent-items.ts` (`TieredItemBacking`, `PersistentItemBacking`, the `ItemDatabase`
interface and the IndexedDB adapter `openIndexedItemDatabase`; browser-safe, no DOM types),
`web/item-tiers.ts` (`openItemTiers`, `prepareTiers`, `createTieredServer`, `scopeOf`,
`pageItemDatabase`), `ItemCache.recordKeys` (`src/item-cache.ts`), the worker entries
`web/checker.worker.ts` and `web/hot.worker.ts`, and `web/checker-core.ts`/`web/checker-cache.ts`
(the short-circuit). Tests: `test/item-tiers.test.ts`, with `test/fake-indexeddb.ts`, a small
in-memory IndexedDB (stores, transactions that commit or abort whole, asynchronous requests, and
switchable failures: denied or blocked open, quota error, clone error, failing reads; there is no
`fake-indexeddb` in the repo's dependencies and Bun has no IndexedDB, so the real adapter is
tested against this shim, not against a browser). `countElaborationsAsync` was added to
`scripts/count-elaborations.ts`.

- **Lookup order, and why it is a synchronous layering.** Checking is synchronous and IndexedDB is
  not, so the tiers are the `ItemBacking` of Phase 3 filled ahead of time, as `PrebuiltItemBacking`
  is. `openItemTiers` makes `TieredItemBacking([persistent, prebuilt])` and installs it with
  `ItemCache.setBacking`: a check asks memory (`ItemCache`), then the persistent tier's fetched
  items, then the prebuilt chunks, then computes. A store goes to memory and is offered to every
  tier: `PersistentItemBacking.set` queues it, `PrebuiltItemBacking.set` ignores it. So only what
  was computed (and a hit that was found at another position of the file, which `UnitItems.restore`
  stores again as it is now) is written to IndexedDB, never what the chunks already hold. A tier
  that throws is skipped.
- **What is fetched before a check: per-document manifests.** Which keys a check will ask for are
  not known before it, and holding all of IndexedDB in memory is out. So after each request the
  worker records the keys that request looked up or stored (`ItemCache.recordKeys`), and writes
  them as the manifest of its scope, `<request kind>|<document path>`; the next request of that
  scope (in this page load or a later one) first `prepare`s: it reads the manifest, then the items
  it lists, into the tier's bounded read map (3000 items, earliest fetched first), once per scope.
  The scope has the request kind because the type-error mode is in every key and an inspection
  (deferred) and a Run's check (strict) read different keys. The prebuilt tier keeps its own
  `example` hint (Phase 7), fetched in the same wait.
- **IndexedDB layout, versions, bounds.** One database, `laminar-items`, with two object stores,
  `items` and `manifests`, with out-of-line string keys `<compiler version>|<key>` and values that
  are the codec's `EncodedItem` (two strings' worth of JSON) and the key list. Opening drops every
  entry whose key does not start with this build's version prefix, in the background (it is
  `tidied`, and the first check does not wait for it), so the database holds one generation (two
  tabs of different builds make each other's entries churn, which only happens around a deploy). A
  generation over 20,000 items is cleared at open: there is no per-entry recency to evict by, and
  a bound that is simple and cannot grow without limit is worth more than keeping the oldest items.
  No version (the tests, any build outside vite, where `compilerBuildVersion` is empty) or no
  `indexedDB` means no persistent tier, not an unversioned one.
- **Writes never block and never fail a check.** `set`/`commit` queue; a 100 ms timer (or `flush`)
  writes items and manifests in one transaction, off the answer's path (the checker replies first,
  then `commit`s). A fetched or written key is known and not written again. Any failure (open
  denied or blocked, a read that errors, a quota or clone error on write, a rejecting database) is
  swallowed; a failed write turns writing off for the rest of the page (reads continue), a failed
  read lets that scope be fetched again. The test compares the replies of checks against
  databases failing each way with the reply of a check with none.
- **Request loop.** `createTieredServer` replaces the worker's inline loop: with no tiers, or tiers
  open with nothing to fetch (no example hint, scope already prepared), the request is answered
  before `serve` returns, as before (`test/web-worker.test.ts` relies on it); otherwise after the
  fetch, and a fetch that fails still checks.
- **Edit path: measured, nothing added.** Debounced typing (300 ms in `useInspection`, the REPL
  session's own debounce for `check`) already re-checks through the Phase 3 item cache in the one
  long-lived checker, so an edit elaborates only the changed groups. The remaining question was
  reusing the previous check's keys instead of hashing again. Measured on `flow.lm` (ts platform,
  warm, instrumenting `buildItemGraph` and `itemKey`, which cover every unit): building the item
  graph (the normalized-tree hashes of every item) is about 2.0 ms and keying about 0.4 ms of a
  warm check of 33 ms, so hashing is about 7% of a warm check. Splicing keys from the parse tree
  spans would need a position-stable item identity across edits and an invalidation story for
  everything an edit to the text between items moves, to save under 2 ms, so it was not done. The
  rest of a warm check (restores, the unit work after the groups) is what Phase 3 listed as
  deferred. Counter tests (`editing a document`, through the real checker and request loop; a
  default-platform check reads each group in two passes, the platform's requirement probe and the
  document, so an item that is checked counts twice):

| edit of a six-item document                    | elaborated | missed | where it came from  |
| ---------------------------------------------- | ---------: | -----: | ------------------- |
| identical, or comments changed                 |          0 |      0 | memory              |
| body of `base`, interface unchanged            |          2 |      2 | memory              |
| `base` returns a String (`user1`, `user2` too) |          6 |      6 | memory              |
| back to the first text                         |          0 |      0 | memory              |
| `unrelated` edited, first check of a new page  |          2 |      2 | IndexedDB           |
| a new page, same text as the last check        |          0 |      0 | IndexedDB           |

- **`cachedChecker` is a short-circuit now.** `checkerCacheEntries` goes from 8 to 2 (what a
  document needs in both modes), and the file says what it is for. It cannot be dropped: the item
  cache is keyed by the type-error mode, so the strict check Run makes of a document the
  inspection just checked (a clean result answers either mode) would otherwise be a cold check.
  Everything else it used to cover (an edit, a return to an earlier document, several examples
  in a row) is answered by the item cache; the test checks that a document pushed out of the two
  entries is re-requested with no elaboration and no miss, and that an identical request in a
  row does not look up an item.
- **Run workers: what was done.** The checker's checked program reaches `hot.worker.ts` and
  `repl.worker.ts` through `postMessage` (`CheckedRun`), which clones it: the units arrive unfrozen
  and untagged (Phase 4's content tag is a `WeakMap` entry, and a clone loses it), and there is no
  codec for an `IRUnit`. So the units themselves cannot be handed over keyed, and an optimizer
  or emit hit for them would need a hash of each. What the hot worker did lack was a warm item
  cache: it adopts the checker's program without checking, so its own cache was empty and the first
  `swap-check` (which checks the edited document in the worker; a swap already installs per
  definition, and lowering, the optimizer and TS emission of that check already hit the worker's own
  unit and emit caches, Phases 4 and 5) was a cold whole-document check. The worker now opens the
  same persistent tier (`openItemTiers` with the database only) and, at load, `prepare`s the
  `inspect|<path>` scope in the background, which is what the checker worker's inspection of the
  document wrote, so the first swap restores the unchanged items and checks the edited one. Its
  new items are written back too. The test drives the real worker bundle against the fake
  database: the manifest and the items are read at load, and a swap's item is in the database
  afterwards.
- **Run workers: deferred, precisely.** (a) Feeding lowered or optimized units for unchanged items
  across the worker boundary: needs an `IRUnit` codec (Phase 4's deferral), after which the
  checker could send keys plus only the units the run worker lacks. Not done, since it is the
  largest piece and lowering is 1 to 4 ms on `flow.lm`. (b) `repl.worker.ts` makes a fresh worker
  per run and receives the checked program, so its item cache has nothing to warm; it only checks
  itself when the page sends no `checked`, which the page always does, so it was left alone, and
  its `EmitCache` for Wasm (content-keyed, per worker) never survives a run. (c) The hot worker
  does not use the prebuilt chunks: a `load` has no example id, and a path does not name one
  (three starters share `/playground/main.lm`); only the persistent tier is wired there. (d) The
  persistent tier holds only checked items, as the disk store does; there is no persisted emitted
  or optimized form.

### Deferred

- Measuring the real IndexedDB tier in a browser (the repo has no browser test lane yet; Phase 9's
  headless test is the place). The shim only shows the protocol is right, not latency: a manifest
  of a large example is a few hundred keys, so one `get` of that many values per scope is the
  expected cost.
- Eviction by recency in IndexedDB (a full generation is cleared) and cross-tab coordination of two
  builds.
- Keying the persisted strict-mode items (the first Run of an example is cold on the first visit;
  the persistent tier makes later visits warm once Run has been used, since Run's check writes
  its own `check|<path>` scope).
- Everything listed above under Run workers.

## Phase 9: verification and rollout (simple) — COMPLETE

Achieved: the edit-path benchmark runs over every picker example, the headless browser test
selects every example in Chromium, and CI builds the playground twice and compares the bytes.
Deferred: the browser test does not count misses (the page cannot read the worker's cache stats),
so misses are asserted in Bun instead. Details under the implementation notes.

- Benchmarks: cold first compile of each example, warm re-check after a one-line body edit, after a
  signature edit, and after a comment edit. Recorded in the results table below. Built as a sibling
  of `bench:playground` (`bun run bench:edits`, `scripts/bench-edit-checks.ts`), not inside it,
  because it runs one child process per example for the cold check and takes about 2 minutes.
- Headless-browser test that selecting every example touches no miss with the prebuilt cache:
  achieved as a fetch-level test (see below). The repo does have a browser lane; the Phase 8 note
  that it had none was wrong. `playwright-core` is a dev dependency, CI installs Chromium for the
  `wasm-direct-browser` gate, and `test/browser/chromium.ts` finds it. The new test reuses that
  helper and adds no dependency.
- CI check that `web:build` output is deterministic and within the size budget: achieved
  (`bun run web:check`, a new `playground-build` job in `.github/workflows/backend.yml`, required by
  the `backend` gate).
- Move this plan to `docs/done/` when complete. Left to the caller, as asked.

### Implementation notes

Code: `scripts/bench-edit-checks.ts` (`bench:edits`), `scripts/check-web-build.ts` (`web:check`),
`test/prebuilt-examples.test.ts` (Bun), `test/web-prebuilt-browser.test.ts` (Chromium). CI:
`playground-build` in `.github/workflows/backend.yml`.

- **Edit benchmark.** One child process per example, as `bench:playground` does, so the cold check
  is a true first compile. In that process the text is edited in sequence, and each step is checked
  against the `ItemCache` the previous step left (what a user typing sees). The edits: body, one
  number in a statement gets one more digit (else a string literal gets a character; `-` if neither
  exists); signature, the first top-level `fn` other than `main` is renamed everywhere by whole
  word, so its signature and its callers change (a rename, not a type change); comment, a line
  comment at the end. Each row is one run, so the numbers carry noise of roughly 20%; medians are
  over the rows whose check did not throw.
- **What the table shows.** A comment edit elaborates nothing, and a body edit elaborates about two
  definitions, yet a comment re-check still costs about 58 ms: after a cache hit the cost is a
  per-check floor (parsing, the module graph and key derivation, not elaboration). A signature
  rename elaborates four to seven definitions (its callers) and costs about 80 ms. Cold medians are
  about 200 ms. The Phase 3 figure for flow.lm (17 ms warm) was a check of the unedited file; this
  table is the editing case, so its numbers are higher.
- **Throwing examples.** 42 examples throw from the check itself (their platform needs a `main`, or
  the file is a platform fragment), as they do in the playground and as precompile counts them.
  Their rows are marked `(throws)` and left out of the medians. Some edits make an example that
  checks cleanly throw (renaming a function a platform calls breaks its requirement); those cells
  are marked too, so the signature column is only meaningful on the rows that do not throw.
- **Offline cache check (Bun).** `test/prebuilt-examples.test.ts` reads `dist/web/cache` from disk,
  checks every picker example as the playground does (`typeErrors: 'defer'`, its path) against an
  `ItemCache` whose only tier is the prebuilt chunks, and reads its `stats`. Result: 60 examples
  check with no diagnostic, and every one hits with zero misses. The other 49 (42 throw, 7 have
  diagnostics) may miss; their 82 misses are items they never store, as designed. The test fails if
  the index was built from other sources (`bundleVersion()` differs), so it cannot pass on a stale
  build.
- **Browser test (Chromium).** Serves `dist/web` from Bun, opens the page, waits for its network to
  settle, and starts the page's own checker worker (`checker.worker-*.js`, found from the page's
  script). Then it selects each of the 109 examples in turn (an inspection request carrying the
  example's id). Asserted per selection: every chunk fetched is one the example's index entry lists,
  and every fetch succeeds. Asserted for the run: the chunks fetched are exactly the chunks the index
  lists (100 of 100). Result: 109 of 109 answered, median 44 ms per selection, max 875 ms; 49 replies
  carry an inspection error (the same examples that do not check cleanly).
- **What the browser test does not show.** The worker's miss count is `ItemCache.stats`, which the
  page cannot read. Exposing it would add a field to the inspection reply for a test, so it was not
  done; the misses are asserted in Bun instead, against the same chunks and the same version. The
  browser test shows that the worker in Chromium reads the chunks the index names and no others.
- **Size and determinism (CI).** `bun run web:check` clears `dist/web`, builds it, clears it again,
  builds again, and compares the SHA-256 of every file. Result: 107 files, identical. The size budget
  is enforced by the precompile step, which exits non-zero over budget (4.59 MiB gzipped against a
  6 MiB limit; largest chunk 0.31 MiB against 1.5 MiB; at most 6 chunks per example against 12). It
  takes about 34 s. Vite does not empty an out directory outside its root, so the check clears
  `dist/web` first; without that, stale worker files from earlier builds stay in it.
- **Open finding, not changed here.** The precompile reports 20 conflicting items: keys that two
  examples store with different bytes, where the first writer is kept. A key that does not determine
  its item would be a correctness risk for the later example that reads it. None of the 60 clean
  examples showed a miss, so the zero-miss result does not show this is harmless; it is worth a look
  before a deploy relies on the cache.

### Results (`bun run bench:edits`, ms)

Median over the examples whose cold check did not throw (67 examples): cold 199, body 67,
signature 79, comment 58. Cells marked `(diag)` have a different diagnostics count from cold's.

| example | cold | body | signature | comment | elaborations cold / body / sig / comment | diagnostics |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| benchmarks/adler32-packed.lm | 193 | 57 | 53 | 37 | 18 / 2 / 4 / 0 | 0 |
| benchmarks/adler32-view.lm | 199 | 55 | 48 | 33 | 18 / 2 / 4 / 0 | 0 |
| benchmarks/adler32.lm | 166 | 51 | 46 | 32 | 14 / 2 / 4 / 0 | 0 |
| benchmarks/avl-tree.lm | 475 | 115 | 110 | 79 | 48 / 2 / 4 / 0 | 0 |
| benchmarks/crc32.lm | 187 | 59 | 49 | 31 | 18 / 2 / 4 / 0 | 0 |
| benchmarks/fnv1a32.lm | 174 | 55 | 46 | 29 | 16 / 2 / 4 / 0 | 0 |
| benchmarks/hash-map.lm | 320 | 79 | 73 | 50 | 32 / 2 / 4 / 0 | 0 |
| benchmarks/heap-indexed.lm | 258 | 70 | 61 | 46 | 24 / 2 / 4 / 0 | 0 |
| benchmarks/heap-swap.lm | 251 | 67 | 64 | 50 | 22 / 2 / 4 / 0 | 0 |
| benchmarks/heap.lm | 258 | 66 | 61 | 47 | 24 / 2 / 4 / 0 | 0 |
| benchmarks/mergesort.lm | 309 | 73 | 69 | 50 | 30 / 2 / 4 / 0 | 0 |
| benchmarks/ring-queue.lm | 257 | 64 | 58 | 44 | 26 / 2 / 4 / 0 | 0 |
| benchmarks/zlib-stored-packed.lm | 304 | 80 | 71 | 61 | 26 / 2 / 4 / 0 | 0 |
| benchmarks/zlib-stored.lm | 298 | 72 | 72 | 51 | 24 / 2 / 4 / 0 | 0 |
| examples/1-plain-fns.lm | 92 (throws) | 35 (throws) | 37 (throws) | 29 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/2-little-lens.lm | 94 (throws) | 36 (throws) | 39 (throws) | 30 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/bump.lm | 86 (throws) | 38 (throws) | 39 (throws) | 30 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/deep-update.lm | 101 (throws) | 41 (throws) | 43 (throws) | 33 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/dual-share.lm | 102 (throws) | 41 (throws) | 38 (throws) | 32 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/errors.lm | 221 | 5 (throws) | 4 (throws) | 6 (throws) | 21 / 0 / 0 / 0 | 0 |
| **examples/flow.lm** | 541 | 120 | 136 | 112 | 76 / 1 / 5 / 0 | 0 |
| examples/generic.lm | 109 (throws) | 37 (throws) | 34 (throws) | 28 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/guess-my-number.lm | 181 | 60 | 66 | 59 | 15 / 1 / 3 / 0 | 0 |
| examples/mandelbrot-pure.lm | 240 | 74 | 91 | 59 | 24 / 1 / 7 / 0 | 0 |
| examples/mandelbrot.lm | 247 | 76 | 97 | 60 | 24 / 1 / 7 / 0 | 0 |
| examples/method-calls.lm | 179 | 62 | - | 51 | 24 / 2 / - / 0 | 0 |
| examples/platforms/async-demo/deadlock.lm | 180 | - | 38 (throws) | 33 (throws) | 16 / - / 0 / 0 | 0 |
| examples/platforms/async-demo/main.lm | 193 | 101 | 39 (throws) | 25 (throws) | 18 / 4 / 0 / 0 | 0 |
| examples/platforms/async-demo/outstanding.lm | 190 | 96 | 42 (throws) | 29 (throws) | 18 / 4 / 0 / 0 | 0 |
| examples/platforms/author-walkthrough/apps/draws.lm | 100 | 37 | 26 (throws) | 19 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/author-walkthrough/apps/env-escape.lm | 110 | 39 | 30 (throws) | 25 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/author-walkthrough/apps/env-invalid.lm | 109 | 43 | 32 (throws) | 23 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/author-walkthrough/apps/env.lm | 120 | 53 | 36 (throws) | 26 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/author-walkthrough/apps/hello.lm | 90 | 30 | 21 (throws) | 14 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/author-walkthrough/apps/lookup.lm | 118 | 49 | 35 (throws) | 24 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/author-walkthrough/apps/union-attempt.lm | 110 | 39 | 31 (throws) | 24 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/demo-io/apps/bad-bound.lm | 116 | 46 | 31 (throws) | 28 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/demo-io/apps/bad-byte.lm | 123 | 56 | 43 (throws) | 28 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/demo-io/apps/conformance.lm | 163 | 79 | 46 (throws) | 31 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/demo-io/apps/missing-file.lm | 127 | 46 | 36 (throws) | 28 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/demo-io/apps/probe.lm | 132 | 51 | - | 40 | 9 / 2 / - / 0 | 0 |
| examples/platforms/demo-net/apps/conformance.lm | 340 | 110 | 130 | 97 | 30 / 2 / 6 / 0 | 0 |
| examples/platforms/go-http/apps/server.lm | 359 | 86 | 85 | 86 | 37 / 1 / 3 / 0 | 0 |
| examples/platforms/go-http/apps/trap.lm | 272 | 89 | 42 (throws) | 41 (throws) | 24 / 5 / 0 / 0 | 1 |
| examples/platforms/hello-cli/draw.lm | 1282 | 253 | 252 | 226 | 152 / 2 / 4 / 0 | 0 |
| examples/platforms/hello-cli/main.lm | 84 | 29 | - | 21 | 9 / 2 / - / 0 | 0 |
| examples/platforms/image-draw-panel/panel.lm | 1492 | 294 | 318 | 273 | 165 / 2 / 4 / 0 | 0 |
| examples/platforms/portable-cli/apps/hello.lm | 90 | 28 | 22 (throws) | 15 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/portable-cli/main.lm | 74 (throws) | 21 (throws) | 2 (throws) | 2 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/restricted/apps/read.lm | 118 | 49 | 35 (throws) | 25 (throws) | 9 / 2 / 0 / 0 | 0 |
| examples/platforms/restricted/cross/fs-portable.lm | 10 (throws) | 4 (throws) | 5 (throws) | 4 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/restricted/cross/fs-restricted.lm | 114 | 45 | 34 (throws) | 26 (throws) | 10 / 2 / 0 / 0 | 0 |
| examples/platforms/restricted/cross/fs-walkthrough.lm | 13 (throws) | 9 (throws) | 7 (throws) | 11 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/restricted/cross/portable.lm | 103 | 38 | 28 (throws) | 23 (throws) | 10 / 3 / 0 / 0 | 1 |
| examples/platforms/restricted/cross/restricted.lm | 114 | 50 | 39 (throws) | 30 (throws) | 10 / 3 / 0 / 0 | 1 |
| examples/platforms/restricted/cross/walkthrough.lm | 113 | 49 | 41 (throws) | 32 (throws) | 10 / 3 / 0 / 0 | 1 |
| examples/platforms/retained-values/apps/ledger/main.lm | 165 | 61 | 29 (throws) | 22 (throws) | 21 / 2 / 0 / 0 | 0 |
| examples/platforms/sqlite-repl/apps/repl.lm | 105 (throws) | 63 (throws) | 61 (throws) | 65 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite-repl/apps/trap.lm | 136 (throws) | 57 (throws) | 55 (throws) | 55 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/bank-abort.lm | 105 (throws) | 52 (throws) | 53 (throws) | 52 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/bank-verify.lm | 125 (throws) | 61 (throws) | 56 (throws) | 58 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/bank.lm | 143 (throws) | 81 (throws) | 95 (throws) | 97 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/busy.lm | 123 (throws) | 70 (throws) | 64 (throws) | 65 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/errors.lm | 126 (throws) | 72 (throws) | 73 (throws) | 61 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/escape.lm | 113 (throws) | 49 (throws) | 50 (throws) | 48 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/hello.lm | 100 (throws) | 53 (throws) | 50 (throws) | 48 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/int-range.lm | 102 (throws) | 60 (throws) | 54 (throws) | 55 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/notes.lm | 135 (throws) | 66 (throws) | 63 (throws) | 79 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/params.lm | 109 (throws) | 64 (throws) | 61 (throws) | 97 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/query.lm | 129 (throws) | 78 (throws) | 77 (throws) | 71 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/report.lm | 145 (throws) | 73 (throws) | 87 (throws) | 96 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/statements.lm | 174 (throws) | 82 (throws) | 91 (throws) | 72 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/apps/types.lm | 129 (throws) | 75 (throws) | 76 (throws) | 69 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/capture-db.lm | 100 (throws) | - | 54 (throws) | 50 (throws) | 0 / - / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/capture-statement.lm | 103 (throws) | 60 (throws) | 59 (throws) | 59 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/close-borrowed-db.lm | 114 (throws) | - | 60 (throws) | 56 (throws) | 0 / - / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/control-manual-statement.lm | 106 (throws) | 58 (throws) | 57 (throws) | 55 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/control-scoped.lm | 105 (throws) | 52 (throws) | 52 (throws) | 56 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/double-finalize.lm | 122 (throws) | 51 (throws) | 49 (throws) | 46 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/dup-db.lm | 96 (throws) | - | 51 (throws) | 50 (throws) | 0 / - / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/finalize-borrowed-statement.lm | 106 (throws) | 48 (throws) | 52 (throws) | 48 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/leaked-connection.lm | 95 (throws) | 52 (throws) | 49 (throws) | 50 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/leaked-statement.lm | 102 (throws) | 52 (throws) | 50 (throws) | 49 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/owned-db-across-throw.lm | 102 (throws) | 49 (throws) | 49 (throws) | 46 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/return-borrowed-db.lm | 108 (throws) | - | 49 (throws) | 47 (throws) | 0 / - / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/return-statement.lm | 103 (throws) | 55 (throws) | 53 (throws) | 52 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/statement-across-throw.lm | 111 (throws) | 50 (throws) | 48 (throws) | 49 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/sqlite/leaky/statement-in-record.lm | 99 (throws) | 53 (throws) | 50 (throws) | 49 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/platforms/stepper/apps/counter/main.lm | 110 | 35 | 17 (throws) | 12 (throws) | 15 / 1 / 0 / 0 | 0 |
| examples/platforms/tea-ui/apps/counter/main.lm | 1490 | 338 | 146 (throws) | 119 (throws) | 170 / 2 / 0 / 0 | 0 |
| examples/platforms/tea-ui/apps/fatal/main.lm | 1485 | 361 | 138 (throws) | 131 (throws) | 169 / 6 / 0 / 0 | 1 |
| examples/platforms/tea-ui/apps/form/main.lm | 2031 | 475 | 164 (throws) | 153 (throws) | 195 / 2 / 0 / 0 | 0 |
| examples/platforms/tea-ui/apps/todo/main.lm | 1855 | 442 | 191 (throws) | 130 (throws) | 188 / 2 / 0 / 0 | 0 |
| examples/platforms/text-game/apps/smoke.lm | 202 | 92 | 27 (throws) | 21 (throws) | 27 / 6 / 0 / 0 | 0 |
| examples/platforms/text-game/apps/snake-game.lm | 381 | 155 | 156 | 126 | 40 / 6 / 4 / 0 | 0 |
| examples/platforms/worker-queue/apps/jobs.lm | 312 | 115 | 124 | 97 | 26 / 2 / 4 / 0 | 1 |
| examples/platforms/worker-queue/apps/trap.lm | 318 | 169 | 56 (throws) | 49 (throws) | 29 / 15 / 0 / 0 | 4 |
| examples/records.lm | 11 (throws) | 4 (throws) | 97 (throws) | 32 (throws) | 0 / 0 / 0 / 0 | 0 |
| examples/server-bounded.lm | 555 | 156 | 156 | 165 | 68 / 2 / 4 / 0 | 0 |
| examples/server-pool.lm | 543 | 153 | 154 | 132 | 68 / 2 / 4 / 0 | 0 |
| examples/server-workers.lm | 589 | 158 | 160 | 150 | 72 / 2 / 4 / 0 | 0 |
| examples/server.lm | 509 | 157 | 159 | 172 | 64 / 2 / 4 / 0 | 0 |
| examples/snake.lm | 331 | 84 | 92 | 58 | 27 / 1 / 5 / 0 | 0 |
| examples/tic-tac-toe-pure.lm | 300 | 84 | 110 | 69 | 25 / 1 / 6 / 0 | 0 |
| examples/tic-tac-toe.lm | 332 | 98 | 135 | 79 | 25 / 1 / 6 / 0 | 0 |
| examples/unions.lm | 121 (throws) | 49 (throws) | 54 (throws) | 40 (throws) | 0 / 0 / 0 / 0 | 0 |
| generic | 149 | 52 | 51 | 36 | 18 / 4 / 6 / 0 | 0 |
| hello | 130 | 46 | 50 | 35 | 18 / 2 / 6 / 0 | 0 |
| repl | 142 | 56 | 56 | 36 | 20 / 6 / 6 / 0 | 0 |

- Deferred: the browser test does not count misses (see above); a real IndexedDB measurement in a
  browser (Phase 8 noted it); the 20 conflicting items; a signature edit that changes a type, which
  would need a type-aware edit.

## Risks and open questions

- **Cache poisoning of diagnostics.** Never store an item that produced any diagnostic or deferred
  error; recompute those every time.
- **Impl and derive items** can affect other items without being named by them (method resolution,
  schema derives). The item graph must model those edges or invalidate conservatively.
- **Option fingerprint** must cover everything the old `dependencyFingerprint` did (service
  bindings, platform selection, effect aliases, ints, linear types), since `demo-net` showed a
  wrong hit without it.
- **Cache size in the browser.** IndexedDB quotas and chunk fetch latency need measuring in Phase 0
  and Phase 7 before committing to the chunk granularity.
- **Whole-program passes** (specialization, representation inference) cap how incremental the
  native/Wasm backends can get; this plan only promises it for check, lower, optimize and TS emit.
