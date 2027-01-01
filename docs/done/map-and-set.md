# Plan: builtin Map and Set

Status: complete. Written 2026-12-30, alongside the
[growable vectors plan](../plans/growable-vectors.md).

## Goal

Add `Map(k, v)` and `Set(k)` as builtin types, available without an import like `Vector`,
with predictable ownership, deterministic hashing, and one implementation on every compiled
backend.

```laminar
{
    let mut scores = Map.empty()
    let _ = Map.insert(~scores, "Ada", 7)
    let previous = Map.insert(~scores, "Ada", 9)
    let value = Map.get(~scores, "Ada")

    let mut seen = Set.empty()
    let first = Set.insert(~seen, "Ada")
    let second = Set.insert(~seen, "Ada")

    (previous, value, first, second, Set.toList(~seen), Map.entries(~scores))
}
```

`Map` and `Set` are mutable collections. Their methods take the collection first and follow the
same receiver-first, lens-first conventions as the
[growable vectors plan](../plans/growable-vectors.md): `m.insert(k, v)` is `Map.insert(~m, k, v)`, and
modifying members require a writable receiver. The method-call forms depend on phase 1 of the
growable vectors plan (dot calls borrow lens receivers); qualified calls work before it lands.

## Design decisions

1. **Map and Set are compiler builtins with dedicated storage, not Laminar records over
   `Vector`.** A hash table needs hashing, equality, growth, deletion, and ownership-aware
   moves that are not expressible through the current public vector API. The compiler owns the
   table layout and a small set of natives; ordinary helpers are bundled Laminar definitions.
   This also decouples Map and Set from the timing of growable vectors, while sharing its
   receiver-first call conventions and any vector growth/allocation helpers that are useful.

2. **Keys must be `Hashable`.** `Hashable` is a new structural capability, separate from
   `Comparable`, covering copyable, droppable data with a well-defined hash:

   - `Int`, `U8`, `U32`, `U64`, `Bool`, `Char`, `String`;
   - tuples, closed records, and closed unions whose fields are `Hashable`;
   - `List`, `Option`, and `Result` whose arguments are `Hashable`;
   - transparent nominal types whose backing is `Hashable`.

   `Float` is excluded because `NaN != NaN` and `-0.0 == 0.0` make hash-table key semantics
   surprising without changing equality. Functions, opaque types without a derived hash, `Chan`,
   `Vector`, `Map`, and `Set` are excluded initially. `Hashable(k)` implies `Comparable`,
   `Copyable`, and `Droppable`. Opaque key hashing can follow later as an explicit `derive hash`
   that also requires `derive eq`.

3. **One specified 64-bit hash across backends.** The hash is a 64-bit FNV-1a pass over a canonical
   encoding of hashable data, finished with a SplitMix64 avalanche. Strings hash their UTF-8 bytes;
   `Int` is its two's-complement 64-bit representation; words are their width's bytes; `Bool` is
   0/1; `Char` is its scalar value; aggregates combine fields in layout order; lists prefix their
   length; union cases include their tag. The exact constants and golden vectors live beside the
   reference implementation and are tested in C, Go, and Wasm. No per-process seed is used, so
   iteration order is deterministic across targets and reproducible in tests.

4. **The operations are small and ownership-aware.** There are no Map/Set literal forms, no
   indexing syntax, and no lens into an individual entry in the first version. Lookup returns
   `Option`, updates return the displaced value, and collection-wide operations that copy or drop
   elements state their `Copyable`/`Droppable` requirements. `insert` replaces the value for an
   equal key, keeps the stored key, drops the newly supplied key, and returns the old value.
   Removing a key returns the value and drops the stored key.

5. **Open addressing with linear probing.** Capacity is a power of two and never observable; an
   empty table allocates nothing, the first insert starts at capacity 8, the table doubles at a
   3/4 load factor, and deletion uses backward-shift removal without tombstones. Growth moves
   keys and values between slot arrays, never copying or dropping them. A map never shrinks.
   Capacity overflow uses the same failure path as vector growth; there is no user-controlled
   capacity argument and therefore no new checked error.

6. **Iteration is explicit for now.** `Map.keys`, `Map.values`, `Map.entries`, and `Set.toList`
   return owned lists in table-slot order (an unspecified order, though deterministic under the
   fixed hash and resizing policy). `for` loops over Map/Set, live entry lenses, and an iterator
   protocol are later work; materialized lists are enough to write tests and ordinary programs
   without committing to mutation-during-iteration rules.

7. **Map and Set support `dup` and content equality, but not interpolation.** `dup` works when
   the key and value types are `Copyable`; map and set equality (`==`, `assertEqual`) is
   order-independent content equality when their parameters are `Comparable`, implemented by
   lookup/linear matching rather than table order. They are not `Display` types. REPL and
   assertion output use the existing data-reporting conventions with a deterministic table-slot
   order.

8. **No host boundary transfer and no `derive schema` support initially.** A table has no wire
   shape yet. Passing Map/Set through a platform boundary or deriving a schema for them is
   rejected with a clear diagnostic rather than silently dropping capacity/order semantics.
   They can become boundary sequences of entries or schema objects in a later plan.

9. **Backend scope is Reference, TypeScript, C, Go, and direct Wasm.** `linear`/`js` and the
   experimental Lean backend reject Map/Set natives as unsupported initially. The
   [backend feature matrix](../backend-feature-matrix.md) records that explicitly.

## Public API

Runtime natives are internal names; public spellings come from `src/frontend/builtin-table.ts`.
All collection arguments are receiver-first; `~m` is a read-only lens and `mut ~m` is writable.

| Owner | Member | Signature summary | Requirements / errors |
| --- | --- | --- | --- |
| `Map` | `empty` | `() -> Map(k, v)` | `Hashable(k)` |
| `Map` | `size` | `(~Map(k, v)) -> Int` | `Hashable(k)` |
| `Map` | `isEmpty` | `(~Map(k, v)) -> Bool` | bundled over `size` |
| `Map` | `contains` | `(~Map(k, v), k) -> Bool` | key read, not consumed |
| `Map` | `get` | `(~Map(k, v), k) -> Option(v)` | `Copyable(v)`; copies the value |
| `Map` | `getOr` | `(~Map(k, v), k, v) -> v` | bundled over `get`; `Copyable(v)` |
| `Map` | `insert` | `(mut ~Map(k, v), k, v) -> Option(v)` | consumes key/value; returns displaced value |
| `Map` | `remove` | `(mut ~Map(k, v), k) -> Option(v)` | consumes key read; moves value out |
| `Map` | `clear` | `(mut ~Map(k, v)) -> ()` | `Droppable(v)`; drops entries |
| `Map` | `keys` / `values` / `entries` | `(~Map(k, v)) -> List(...)` | `Copyable` of copied side(s) |
| `Map` | `fromList` | `(List((k, v))) -> Map(k, v)` | bundled; later duplicate wins |
| `Set` | `empty` | `() -> Set(k)` | `Hashable(k)` |
| `Set` | `size` | `(~Set(k)) -> Int` | `Hashable(k)` |
| `Set` | `isEmpty` | `(~Set(k)) -> Bool` | bundled over `size` |
| `Set` | `contains` | `(~Set(k), k) -> Bool` | key read, not consumed |
| `Set` | `insert` | `(mut ~Set(k), k) -> Bool` | consumes key; true when newly added |
| `Set` | `remove` | `(mut ~Set(k), k) -> Bool` | key read; true when present |
| `Set` | `clear` | `(mut ~Set(k)) -> ()` | drops all keys |
| `Set` | `toList` | `(~Set(k)) -> List(k)` | copies keys |
| `Set` | `fromList` | `(List(k)) -> Set(k)` | bundled; duplicates collapse |
| `Set` | `union` / `intersection` / `difference` | bundled over `insert` / `contains` |

Native names: `mapNew`, `mapSize`, `mapContains`, `mapGet`, `mapInsert`, `mapRemove`,
`mapClear`, `mapKeys`, `mapValues`, `mapEntries`, `setNew`, `setSize`, `setContains`,
`setInsert`, `setRemove`, `setClear`, `setToList`. None has a checked error row.

## Phases

Each phase ends with `bun run typecheck`, `bun run format:check`, and the named tests. Use
targeted Bun test files or filters; do not run the full suite unless asked.

### Phase 1: `Hashable` capability and the hash specification (complex)

Status: complete.

- Add `Hashable` to the predicate vocabulary in `src/core/semantic.ts` and
  `src/frontend/constraints.ts`; implement its structural requirements, implications
  (`Comparable`, `Copyable`, `Droppable`), and the `not-hashable` diagnostic. Update predicate
  printing/parsing and `where` clause evidence wherever predicate names are carried.
- Add a canonical 64-bit structural hash specification and a TypeScript reference module (for
  example `src/structural-hash.ts`): UTF-8 string hashing, scalar encodings, aggregate/tag
  combination, and golden vectors. Keep it browser-safe and independent of the evaluator.
- Cover accepted keys (scalars except Float, tuples, records, unions, `List`, `Option`, `Result`,
  transparent nominals) and rejected keys (Float, function, opaque without derivation, Vector,
  Chan, Map, Set). Verify `Hashable` implies equality/copy/drop in inference and diagnostics.

### Phase 2: Type identities, native contracts, and the reference evaluator (complex) — complete

- Add `Map: 2` and `Set: 1` to `src/frontend/type-names.ts`; reserve them through the existing
  module/name checks; add type descriptions and arities to `src/frontend/builtin-docs.ts`.
- Extend native bound plumbing so one runtime scheme can require predicates on more than one
  type parameter (`Hashable(k)`, `Copyable(v)`, `Droppable(v)`). Add the native contracts in
  `src/runtime-imports.ts`, public members in `src/frontend/builtin-table.ts`, descriptions in
  `src/frontend/builtin-docs.ts`, and `native-semantics.ts` entries (category `collection`,
  non-direct calls, no throws, no wait). Start with `backends: ['reference']`.
- Add `MapValue` and `SetValue` data to `src/eval-typed.ts`, backed by a shared pure open-table
  helper (open addressing, backward-shift removal, the phase-1 hash and existing structural
  equality). Implement every core native with the ownership behavior above, including moves on
  growth/removal, duplicate-key handling, `Copyable` copies for get/keys/values/entries, and
  dropping values only in `clear`/drop paths.
- Teach reference `equal`, `dup`/copy, `report`, and display/repl reporting about Map/Set;
  reject them in `display` interpolation. Update `display-shape.ts` if assertion messages use it.
- Tests in a new `test/map-set.test.ts` (and/or backend runtime-spec additions): reference
  behavior for all key families, collisions, growth across several capacities, deletion churn,
  update returning the old value, absent keys, duplicate inserts, copying independence,
  order-independent equality, linear value moves (insert/remove/first-class member), and static
  rejection of non-Hashable keys and invalid copies/drops. Verify `bun run laminar check` and
  reference runs for qualified calls.

### Phase 3: Bundled collection members and method ergonomics (simple) — complete

- Add `src/frontend/map-library.ts` and `src/frontend/set-library.ts` beside
  `list-library.ts`, with stable module identities `laminar:map` and `laminar:set`. Implement
  `isEmpty`, `getOr`, `fromList`, and Set algebra as ordinary Laminar definitions over the core
  natives; register them in `src/bundled-members.ts` and export their spellings in
  `src/frontend/builtin-modules.ts`.
- Ensure inferred/printed bounds on bundled members include `Hashable`, `Copyable`, and
  `Droppable` where required, and that only reachable bundled definitions are lowered.
- Once [growable vectors](../plans/growable-vectors.md) phase 1 (dot-call borrowing) is present,
  add method-call tests (`scores.insert(...)`, `seen.contains(...)`, `scores.keys()`), including
  fields and index places as receivers. Before that phase lands, test qualified calls and keep
  the receiver-first signatures unchanged.
- Tests: bundled helpers on reference, first-class member values, tooltip/member lookup,
  unused-code elimination, and diagnostics for missing methods/arity.

### Phase 4: TypeScript backend and generic runtime (complex) — complete

- Add `HashMap` and `HashSet` runtime classes (named to avoid shadowing JavaScript's `Map` and
  `Set`) with the open-addressing table, ownership-hole/`EMPTY` accounting, copy/clone, drop
  behavior, equality, reporting/display, and the key hash/equality helpers. Export/reserve their
  names in `src/backends/ts/names.ts` and map source `Map`/`Set` types in
  `src/backends/ts/types.ts`.
- Extend the TypeScript copier/type-dictionary machinery (`copiers.ts`, `lower/plan.ts`,
  `lower/module.ts`, `scalars.ts`) so generic Map/Set operations receive hash and equality
  helpers for the instantiated key type while definitions stay generic. Implement all core
  natives, including lens writeback, first-class native values, and structured mutation through
  fields/indexes. Update `numeric.ts`, `repl-value.ts`, and `javascript.ts` data reporting.
- Add TypeScript tests running the same phase-2/3 suite through `ts` and `ts-browser` where
  applicable; include nested maps, string keys, record/list keys, growth churn, and
  `assertEqual` diagnostics.

### Phase 5: Concrete layouts and the C backend (complex) — complete

- Add `map` and `set` layout kinds to `NominalLayoutDefinition` and concrete IR
  (`src/concrete-ir/layout-definitions.ts`, `concrete-layouts.ts`, `layouts.ts`,
  `lower-concrete.ts`, `verify-concrete.ts`, and `src/representations/infer-representations.ts`).
  Define `mapLayoutDefinition` with key/value parameters and `setLayoutDefinition` with the key
  parameter, mirroring `vectorLayoutDefinition`; include them in `relevantDefinitions` and the
  layout-definition key/verifier so cache keys and layout fingerprints include key/value layout
  parameters.
- In `src/backends/c/lower/`: emit table structs in `declarations.ts`/`layouts.ts`; add
  per-layout hash helpers beside `equality.ts`; implement ownership (`ownership.ts`) for deep
  copy, retain/share, release/drop, and moving slots; add `print.ts` formatting and `render.ts`
  support; add a `maps.ts`/`vectors.ts`-style helper module for table allocation, growth,
  rehash, probe, backward-shift deletion, and lens writeback. Wire natives and first-class
  wrappers in `natives.ts`/`native-wrappers.ts`; ensure a zero capacity does not allocate and
  releases only occupied slots.
- Add C tests for all operations, nested maps/sets, field/index receivers, records/strings/linear
  values, `assertEqual`, and sanitizer/leak-counter runs that prove growth and deletion release
  exactly the right key/value/slots. Verify cache/layout fingerprints and hot-reload layout
  descriptions do not crash; add Map/Set arities to `src/dev/swap-key.ts` runtime types as needed.

### Phase 6: Go backend (simple) — complete

- Implement the same concrete layout support in `src/backends/go/lower/`: table struct/slice
  declarations, slot layouts, hash/equality helpers, ownership copies/drops (respecting Go GC
  and linear value moves), printing/display, native implementations and wrappers, and lens
  writeback. Reuse the table algorithms and golden hash vectors from phases 1/5.
- Run the phase-2/3 behavior suite through Go, including `assertEqual`, growth/deletion traces,
  first-class natives, records/strings as keys, and linear values.

### Phase 7: Direct Wasm backend (complex) — complete

- Add map/set concrete layouts to `src/backends/wasm/layout.ts`, `lower/state.ts`,
  `lower/storage.ts`, `lower/wire.ts`, `loader.ts`, and the layout/printing/equality/clone/drop
  code in `lower/values.ts` and `lower/render.ts`.
- Implement linear-memory tables: slots with occupancy/key/value, hash helpers generated per key
  layout using the golden-vector algorithm, probe/grow/rehash/backward-shift natives, arena
  allocation and slot copying with the same ownership moves as C/Go. Remember the arena does not
  individually free old tables; geometric growth bounds total allocation, and `heapsize` tests
  must account for it. Audit cached pointers across growth like the vector plan's Wasm phase.
- Add direct-Wasm tests (`test/wasm/` and shared corpus/filtered runtime cases) for keys, growth,
  deletion churn, nested collections, linear values, display/assert diagnostics, and long
  insert/remove loops with bounded arena use. Verify unsupported boundary/schema paths reject
  cleanly.

### Phase 8: Boundaries, schema, tooling, and hot reload (simple) — complete

- Add explicit rejection diagnostics for `Map`/`Set` in host-boundary validation and transfer
  planning (`src/boundary/validate.ts`, `src/boundary/transfer.ts`, backend boundary planners),
  covering all profiles and ABI levels. Add explicit schema-derivation rejection in
  `src/frontend/schema-derive.ts`/`schema-library.ts` rather than allowing an internal failure.
- Update `src/display-shape.ts`, `src/repl.ts`, `src/language-service/`, LSP completions/tooltips,
  and editor syntax metadata where builtin type names/arities are listed. Confirm `Map`/`Set`
  cannot be redeclared, imported under a colliding alias, or given user `impl` blocks.
- Add tests for clear diagnostics, boundary rejection on every profile, REPL/completion/hover
  names, and hot-reload layout keys/fingerprints (`dev/swap-key.ts`, compiled hot-reload restart
  behavior). Confirm `linear`/`js` report `unsupported-import` cleanly.

### Phase 9: Documentation, examples, and close-out (simple) — complete

- Document `Hashable`/Map/Set semantics, ownership rules, collision/deletion behavior, iteration
  order caveat, and unsupported boundary/schema status in `docs/language-guide.md`,
  `docs/language-cheatsheet.md`, `docs/builtin-modules.md`, and the backend feature matrix;
  update relevant self-hosting friction notes if desired.
- Add an example program (e.g. `examples/map-set.lm`) and documentation examples showing
  `fromList`, `getOr`, Set algebra, and linear value insertion/removal. Run
  `bun test ./test/docs-links.test.ts` and
  `bun test ./test/impl.test.ts -t 'examples in the documentation'`.
- Confirm each backend's test lane and `bun run typecheck`/`format:check` are green, then mark
  this plan complete and move it to `docs/done/`.

## Verification

The targeted reference, TypeScript, staged browser, Go and direct Wasm tests passed. The C
fixtures ran as Linux binaries compiled by Zig's Clang frontend in WSL. They passed the debug,
optimized and address/undefined-behavior sanitizer checks, including the emitted leak counter.
The checkout predates writable receiver auto-borrowing, so the examples and tests use qualified
calls. The documentation link checker reported three pre-existing links in the Android and
asteroids plans.

## Out of scope for this plan

- Map/Set literals, indexing syntax, entry lenses, live `for` walkers/iterators, and
  `Map.update`/merge APIs beyond the small bundled helpers.
- Shrinking tables, user-visible capacity/reserve, custom hash/equality implementations, opaque
  `derive hash`, and Map/Set as schema or boundary values.
- Sorted maps/sets, priority queues, deques, and sorting libraries; these belong in standard
  library work once `Ord`/comparator and growable-vector foundations exist.
- `linear`/`js` and Lean backend implementations; track them separately if needed.
