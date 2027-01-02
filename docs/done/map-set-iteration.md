# Plan: keyed `for` loops, and loops over Map and Set

Status: complete, 2026-12-31. Task: [Map and Set iteration](tasks/map-set-iteration.md). Builds on
the [`for` loops plan](for-loops-plan.md) and the [Map and Set plan](map-and-set.md).

## Goal

A `for` header may bind a key before the element: the index in a vector or list, the key in a map.
`Map` and `Set` become built-in sources, so their loops scan the table in place and allocate no list.
Both forms have walker members, so `where` clauses and generic functions work.

```laminar
for score in scores { total = total + score }                  // the values of a map
for name, score in scores { print("${name}: ${score}") }       // and the keys
for name, mut score in scores { keep(dup(~name), score) }      // moved out; `scores` is consumed
for name, mut ~score in ~scores { score = score + bonus(name) } // writable value, shared key
for i, mut ~rock in ~rocks { rock = rock + i }                 // a vector's index
for ~name in ~seen { visit(name) }                             // Set
```

## The forms

`for x` gives the element. `for k, x` gives the key and the element. `mut` and `~` are written on the
element and mean what they do today, as does `~` on the source. The key is always a shared value,
written as a bare pattern.

| Header | Source | Element |
| --- | --- | --- |
| `for x in s`, `for k, x in s` | passed plainly, so a `mut` one is consumed | shared |
| `for mut x in s`, `for k, mut x in s` | consumed | owned |
| `for ~x in ~s`, `for k, ~x in ~s` | borrowed for the loop | read lens |
| `for mut ~x in ~s`, `for k, mut ~x in ~s` | borrowed, needs `mut` storage | writable lens |

| Source | Element | Key | Write loop |
| --- | --- | --- | --- |
| `Range` | the number | none: `for k, x` is rejected | no |
| `Vector(a)`, slice | `a` | index, from 0 | yes |
| `List(a)` | `a` | index, from 0 | yes |
| `Map(k, v)` | `v` | `k` | yes |
| `Set(k)` | `k` | none: `for k, x` is rejected | no |

## Design decisions

1. **The key is a separate argument, not half of the element.** It can then be shared while the
   element is writable, with no lens that is part one and part the other, and no write that is dropped
   or checked at run time. A key is never written, so a table's slots stay where their hashes put them.
2. **One name gives the element everywhere.** Over a map that is the value, as over a vector it is
   what `v[i]` holds. Entries are `for k, v`. A `for (name, score) in scores` destructures each value,
   which is a type error unless the values are pairs.
3. **Keyed walkers are four more members.** `walkKeyedShared`, `walkKeyedOwned`, `walkKeyed` and
   `walkKeyedMut`, with the key ahead of the element:

   ```laminar
   c.walkKeyedMut : (mut ~c, mut ~env, ~view, (k, mut ~x, mut ~env, ~view) ={e, !f}> mut ()) ={e, !f}> mut ()
   ```

   A header names its member, so an unsigned function still has its requirement inferred. A user type
   writes the ones it supports, with whatever its key is. The plain four are unchanged, and neither
   set is derived from the other: a loop that ignores the key should not have to make one.
4. **The key is shared even in a move loop.** The loop owns a map's key that it takes, and drops it
   after the pass. A body that keeps it uses `dup`, which every `Hashable` key allows. This avoids a
   second axis of header forms and walkers for how the key is passed.
5. **A Set has one name and no write loop.** Its elements are its keys. The diagnostic for
   `for mut ~x` says that and suggests `for ~x`; the existing `storesNone` message ("stores no
   elements") is wrong here.
6. **Table-slot order, ascending, in every mode.** It is the order of `keys`, `entries` and `toList`,
   the same on every backend, and not insertion order.
7. **Extend `loop`'s `each` for tables; add no cursor type and no natives.** Today `each` moves a lens
   along a list. It gains a table form:

   ```ts
   each?:
       | { kind: 'list'; list: ValueId; element: IRValue }
       | { kind: 'table'; table: ValueId; key?: IRValue; value?: IRValue; take: boolean };
   ```

   The backend keeps the slot index. Without `take`, `key` is a read-only lens into the slot and
   `value` a lens into it, writable in a write loop. The two are disjoint, so both may be lent at
   once. With `take`, both are owned values moved out of the slot, the slot is marked empty and the
   length goes down. The source is the loop's own by then, so nothing probes a table with gaps, and
   the ordinary table drop releases what is left after a throw.

   The alternative was index natives in the manner of `v[i]`. Lens natives are recognized by name in
   representation inference, concrete lowering, both verifiers and the Wasm arena, and each new one
   would have to be added to all of them.
8. **No structural change during a loop, and no new errors.** The loop's loan on the source already
   rejects `insert`, `remove` and `clear` in the body, and there are no aliases of `mut` storage. A
   table loop throws nothing of its own. A move loop over linear values cannot throw, by the existing
   hazard in `walkBuiltIn`.

## Phases

Each phase ends with `bun run typecheck`, `bun run format:check` and its named tests. Phases 1 to 3
give keyed loops over vectors, lists and user types, and need nothing from the rest. From phase 4,
until a backend's phase lands, it rejects a table loop with a diagnostic that names the target.

### Phase 1: Keyed syntax (simple) — done

- Add `for k, x` to each header form in `frontend/laminar.cst`, with `key?: Pat` on the `for` node
  (`ast.ts`, `laminar-helpers.ts`, syntax errors, `laminar-editor.ts`, highlighting, tree-sitter
  golden trees). Run `bun run laminar-parser`. Check early that the comma parses in a spaced header.
- Update the passes that handle the scope of a loop's binding, so that the key is bound too:
  `captures.ts`, `desugar-plain.ts`, `impls.ts`, `pure.ts`, `literal-data.ts`,
  `normalize-assignments.ts`, `language-service/`.
- The checker rejects a keyed loop until phase 2.
- Tests: each header parses, with a tuple pattern as key and as element; `mut` or `~` on a key is
  rejected; formatting round-trips.

### Phase 2: Keyed walkers: checking and built-in lowering (complex) — done

- `where-clauses.ts`: the four names, chosen by mode and by whether there is a key. `walkerType`
  (`infer/walkers.ts`) takes a key. `infer/visit/for.ts` binds it as a shared value.
- `builtInSources`: a key type for `Vector` and `List` (`Int`), none for `Range`.
- `lower-typed.ts`: in `walkerLoop`, `visit` takes the key first. In `builtInLoop`, bind the key from
  the counter over a vector, and give a keyed list loop a counter. No new instruction is needed, so
  every backend that runs today's loops runs these. A list loop with a key is rejected on Lean with
  the diagnostic for `Int`.
- Tests (`test/for-loops.test.ts`, samples in `test/backend/for-loop-samples.ts`): every mode over a
  vector, slice and list; a move loop's index is the original one, though the vector is reversed; a
  user tree with its own keys; `rejects` for a keyed `Range` loop, a written key and a missing clause.

### Phase 3: Keyed walkers: library and generic functions (simple) — done

- `walker-library.ts`: the keyed members of `Vector` and `List`.
- `specialize/walkers.ts` and `method-evidence.ts` should need no change for a `visit` with one more
  parameter. Confirm it.
- Tests: an unsigned keyed function given a vector, a list and a user type; a written clause; a long
  walk on C and Go; member completion and tooltips.

### Phase 4: Map and Set: checking (complex) — done

- `builtInSources`: `Map` (key `k`, element `v`, all modes) and `Set` (element `k`, no key, no write).
  Require `Hashable(k)`. Diagnostics for decisions 2 and 5.
- Refuse the loop before typed lowering until phase 5.
- Tests (`test/map-set.test.ts`): key and element types for each header; `rejects` for a Set write
  loop or key, `insert`/`remove`/`clear` in a lens loop (direct, through a field and a vector
  element), a write through a read loop, a write loop over a shared map, use of a consumed source, and
  a throw in a move loop over linear values.

### Phase 5: Table loops in typed IR and the reference evaluator (complex) — done

- `typed-ir.ts`: the `each` union. Update every reader: `expand-arms.ts`, `read-only.ts`,
  `print-typed.ts`, `verify-ir.ts`, `cancellation.ts` if it needs it.
- `verify-ir.ts`: a lens from a table ends back into the table. `value` writes the type it reads,
  since a table has no holes while borrowed. `take` needs a table that the loop owns.
- `lower-typed.ts`: every mode, keyed or not. A loop without a key asks for none.
- `open-table.ts`: slot access by index, value replacement, and take. Copy-on-write in `eval-typed.ts`
  has to happen once, as the loop borrows, and not leave the loop writing to an old table.
- Put the shared programs in a new `test/backend/table-loop-samples.ts`. Tests: results and order
  against `entries()`/`toList()`; empty and never-allocated tables; a table after several growths;
  collision clusters, including one that wraps around the end; a throw part way in each mode; nested
  loops over two maps.

As built: a move loop (`take`) is given every part of a slot, also a key that the header does not
bind, which the IR then drops, so a backend moves out what it is given and drops nothing itself.
`refuseTableLoops` (`typed-ir/place-semantics.ts`) is what the concrete and TypeScript backends
refuse with, from `specializeOptimizedProgram` (C, Go, Wasm; phases 7, 8 and 10) and `lowerTs`
(phase 9). The concrete IR lowering, its verifiers and representation inference also fail on a table
`each` (phase 7). The linear, JavaScript and Lean rejection is in `lower-linear.ts` and is final.

### Phase 6: Map and Set walkers and generic functions (complex) — done

- `walker-library.ts`: the eight members of `Map(k, a)` and the three of `Set(a)`. They should infer
  `Hashable`; confirm that they do.
- `specialize/method-evidence.ts`: `Relower` is told only the name of the built-in type. A generic
  function may not name a map's key type at all, and the lowering needs it for the table. Pass the
  type arguments from the walker's instance with the name.
- Tests: unsigned functions given a vector and a map, keyed and not; a user type that wraps a map and
  calls `Map.walkKeyedMut`; unused walkers are not lowered. Run with `LAMINAR_VERIFY_IR=1`.

As built: `Relower` is told the walker's receiver type, arguments and all, and the loop it lowers
uses that for the table. A program now has only the walkers it refers to, and not the whole walker
library: the TypeScript and linear backends read every definition, and would have refused any program
with a walker of a vector for the table loops that came with it. The samples for generic functions
and walkers are in `tableLoopSamples`, so phases 7 to 10 run them.

### Phase 7: Concrete IR and C (complex) — done

- Carry the table form of `each` through `specialize/`, `representations/` and `concrete-ir/`, with
  both verifiers, and `backend/imperative/lowering-frame.ts` (`indexOutputs`).
- `backends/c/lower/branches.ts`: a slot walk beside `listWalk`, reusing `tableFields` from `maps.ts`.
  Read the slot array once, ahead of the loop. A take writes the length back to the table's place.
- Tests: the samples with `--sanitize` and the leak counter, including throws from a move loop and
  linear values; a long walk at `-O0`.

As built: the concrete IR's `each` is `ConcreteEach`, the typed form with a layout on each part, and
`listEach` (`backend/lowering-frame.ts`) is how a target that has refused table loops reads it. Only
the Go, Wasm and TypeScript specializations refuse now; phases 8 and 10 let Go and Wasm through by
narrowing that check in `specialize.ts`. C has no copy-on-write for a borrowed table, as it has none
for `insert` or a vector write: writable storage is the only holder of what it holds (`dup` copies in
depth, and a shared value cannot be the source of a `mut` loop). A move loop writes the shorter
length back to its source. The samples that own memory are at the end of `tableLoopSamples`, for the
targets that follow.

### Phase 8: Go (simple) — done

- The same slot walk in `backends/go/lower/branches.ts`. A take zeroes the slot.
- Tests: the samples on Go.

As built: `tableWalk` mirrors the C walk over a slice (`len(slots)`), and `specialize.ts` now
refuses only Wasm and TypeScript. A take declares each moved-out part, then `_ = part` marks it used,
since the IR may drop a part it never reads and Go rejects an unused local. Slot fields are reached
with `dot`, not by interpolating a name into `go`, which would rename them.

### Phase 9: TypeScript (simple) — done

- `backends/ts/lower/branches.ts` (`lowerLoop`): an index loop over the `OpenTable` slots, using the
  methods from phase 5, in ordinary and generator functions.
- `linear`/`js` and Lean reject `Map` and `Set` already. A table loop reports the same diagnostic and
  does not reach their lowering.
- Tests: the samples on `ts` and `ts-browser`, a loop with a wait in it, and the two rejections.

As built: `tableWalk` in `backends/ts/lower/branches.ts` is the TypeScript form of `listWalk`. A pass
skips empty slots, then binds the key and value. A lens loop gets `rt.tableSlot`, a lens that reads and
writes the slot by its number (a key's write traps). A move loop calls `OpenTable.take`, which empties
the slot and lowers the count, so a throw leaves a table that drops cleanly. `lowerTs` and `lowerLoop`
no longer refuse; `refuseTableLoops` now runs only for Wasm. The `js` target on the CLI goes through
the linear backend and is still refused (`lower-linear.ts`). `lowerTs` with `javascript` set, used by
`compileTsJavaScript`, does walk the slots.

### Phase 10: Direct Wasm (complex) — done

- The slot walk in `backends/wasm/lower/branches.ts`, using `tables.ts`. Keys and values may be inline
  or boxed, and a lens has to reach the slot itself in both cases.
- `arena.ts` (`passIsDiscarded`): a write loop's value writes keep a pass from being rewound exactly
  when they leave new storage behind.
- Tests: the samples in `test/wasm/`, in the build that overwrites what it gives back, and bounded
  arena use for a long scalar read loop.

As built: `tableWalk` in `backends/wasm/lower/branches.ts` reads the table, slot array and capacity
once. A slot holds a word for each box, so a lens loop puts a lens on that word and a move loop takes
the box, empties the slot and lowers the count. Wasm copies a table in depth, as C does, so a borrow
needs no copy. A write to a slot always stores a new box, which keeps its pass from being rewound.
`refuseTableLoops` and `listEach` are gone. One sample, the user type that wraps a map and a set, is
marked as failing on Wasm: a user walker that lends what `match ~b` focuses goes out of bounds when
the body writes it and reads it again, with or without a table.

### Phase 11: Documentation and use (simple) — done

- Language guide (`for` loops, walkers and maps, with the tables above and the order caveat),
  cheatsheet, `builtin-docs.ts`, backend feature matrix.
- Rewrite the `Set` algebra in `set-library.ts` and `examples/language/map-set.lm` to use loops where they now
  copy a list first.
- Run `test/docs-links.test.ts` and the documentation examples test, mark this plan complete, move it
  to `docs/done/`, and close the task.

As built: the guide has a `### Keys, maps and sets` section (keyed headers, the source table, the
order caveat, the braces a keyed `for` needs), a keyed-walker paragraph and a generic-clause note. The
cheatsheet's loop and map lines say the same. `builtin-docs.ts` needed no change: its walker
descriptions already come from `keyedWalkers`. The feature matrix has table-loop and keyed rows, and
footnotes 29 (where each backend stands) and 30 (the Wasm user-walker bug, marked `test.failing`).

The Set algebra now uses loops: `union` inserts both sets' keys, and `intersection` and `difference`
walk the first set. `selectAll` is gone, and `insertAll` is kept for `fromList`. The library is not
filtered per definition. Linear/JS refuses every program that uses a `Map` or `Set`, for example
`Set.isEmpty` and `Map.size`, before and after this change, so the loops add no refusal there. Lean
refuses them too. `examples/map-set.lm` builds its registered set with a loop over the map, and prints
the same result as before. The documentation examples test in `test/impl.test.ts` runs the new
`### Keys, maps and sets` section and the `for` loops section.

## Not in this plan

- A key in a `Range` loop, or a position in a `Set` loop.
- Writing keys, a lens on an entry by key (`~m[key]`), removal during a loop (`retain`), `break`,
  pausing or zipping.
- Insertion order, and any change to the hash or the table layout.
- Table loops on `linear`/`js` and Lean.
