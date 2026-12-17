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

## Phase 3: item-level incremental checking (complex)

- Change `analyzeProgram` so the root is also checked per SCC: look up each SCC's key, restore its
  interface and elaborations on a hit, infer only misses, in dependency order.
- Dependency units use the same path, which subsumes `CheckedDependencyCache`; delete it.
- Diagnostics: only clean items are stored (as today). Spans are item-relative in the store and
  rebased to the current text on restore; confirm `locate`/`spanAt` accept that.
- Risk carried over from the old plan: trap text in an elaboration renders display names using
  graph order. Either make rendering order-independent or include the relevant names in the key.
- Tests: the equivalence suite above, plus a counter test that editing one function in a large file
  elaborates exactly that function and its changed-interface dependents.

## Phase 4: incremental lowering and optimization (complex)

- `lowerTypedUnit` is already per definition. Cache `IRUnit` by item key, so `lowerTypedProgram`
  only lowers misses and installs runtime wrappers once.
- `optimizeTypedProgram` clones and simplifies the whole program. Make `simplifyProgram` and the
  canonicalizers per unit and cache optimized units by (unit key, optimizer version). Keep
  whole-program facts (`indexProgram`) as a cheap rebuild.
- Per-unit results must not depend on other units' bodies. Anything that does (inlining, native
  call recognition) either depends on the callee's interface hash only, or its key includes the
  callee's body key. Decide per pass and document it.
- Verification (`LAMINAR_VERIFY_IR`) still runs on the assembled program in tests.

## Phase 5: backend emission caching (complex)

- TS and the hot-reload path are the playground default (`defaultBackend: 'ts'`), so start there:
  emit per unit and cache the text by optimized-unit key; concatenate on assemble.
- Direct Wasm and C/Go need specialization and representation inference, which are whole-program.
  Only cache final artifacts keyed by the whole optimized-program hash for now, and note
  per-function Wasm emission as a possible follow-up if Phase 0 shows it matters.
- Extend `build-cache.ts` keys to include the compiler version so a compiler change never serves
  stale native builds. Add a CLI `laminar cache {stats,clear}`.

## Phase 6: on-disk store for the CLI (simple)

- Implement the directory backend: `key -> file` with atomic write-then-rename, size cap with LRU
  eviction by mtime, tolerant of concurrent processes (parallel tests).
- Wire `check`, `run`, `build`, `emit`, `test` through it. Add `--no-cache` and `LAMINAR_CACHE`.
- Corrupt or version-mismatched entries are treated as a miss, never an error.

## Phase 7: precompile the examples in `web:build` (complex)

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

## Phase 8: playground runtime tiers and edit path (complex)

- Checker worker lookup order: in-memory, then IndexedDB, then prebuilt chunks, then compute and
  write back to the first two. Key IndexedDB by compiler build id and drop old generations.
- The edit path uses Phase 3 to re-check only changed SCCs. Debounced typing should reuse the
  previous check's item keys without re-hashing unchanged items (hash from the parse tree spans).
- Run workers (`hot.worker.ts`, repl, wasm) receive pre-lowered/optimized units for unchanged items
  instead of the whole program; hot reload already swaps per definition, so feed it the changed
  units directly.
- Replace `cachedChecker`'s whole-document LRU with the item cache; keep it only as a short-circuit
  for identical re-requests.

## Phase 9: verification and rollout (simple)

- Benchmarks in `bench:playground`: cold first compile of each example, warm re-check after a
  one-line body edit, after a signature edit, and after a comment edit. Record a results table here.
- Headless-browser test that selecting every example touches no miss with the prebuilt cache.
- Add a CI check that `web:build` output is deterministic and within the size budget.
- Move this plan to `docs/done/` when complete.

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
