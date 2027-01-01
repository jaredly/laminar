# Map and Set iteration and entry access

Status: done, 2026-12-31. Follow-up to the [Map and Set plan](../done/map-and-set.md). Loops over a `Map` and a `Set`, and keyed `for` loops, work on the reference evaluator, C, Go, TypeScript and direct Wasm; the [language guide](../language-guide.md#keys-maps-and-sets) and the [feature matrix](../backend-feature-matrix.md) say what each backend does.

## Problem

The initial Map/Set plan keeps iteration explicit: `Map.keys`, `Map.values`, `Map.entries` and
`Set.toList` materialize owned lists, and `for` loops only work over those lists. That means every
loop over a map copies keys/values, prevents in-place updates of values without a separate lookup,
and does not integrate with the language's walker/`where` clause conventions. It also leaves
mutation-during-iteration and live-lens semantics undefined.

## Goal

Let `for` loops and walkers traverse Map and Set entries directly, with clear ownership/lens modes
and without materializing a list, while preserving the collection's hash-table invariants.

## Design decisions to settle

- **Modes and yielded shapes.** Follow the existing `walkShared`, `walkOwned`, `walk`, `walkMut`
  headers used by `Range`, `Vector`, `List` and user walkers. For a Map, decide whether an entry is
  `(key, value)` and map each loop header:
  - shared/moving loops (`for x in m` / `for mut x in m`): whether the source is consumed and
    entries are moved out, and whether the map is left empty;
  - read loops (`for ~x in ~m`): whether a read-only entry lens exposes the key and value;
  - write loops (`for mut ~x in ~m`): whether only values are writable, whether key replacement is
    permitted (it could require rehash), and how a tuple/record entry lens is built without storing
    lenses in data.
  For Set, decide whether elements are read-only keys in all borrowed modes and only move in the
  consuming form.
- **Live table cursor versus snapshot.** A loop must not allocate an entries list. Decide how the
  walker traverses slots across all backends: a native/bundled slot cursor, generated helper, or
  a small iterator type if the language needs one. A cursor must hold the collection borrowed for
  the loop's duration, so inserting/removing/resizing during the body is statically rejected or
  clearly diagnosed. Decide whether the loop visits table-slot order (deterministic under the fixed
  hash) and document that this is not insertion order.
- **Entry lenses and table invariants.** Lenses are not data: an entry lens may exist only for the
  duration of the `visit` callback. If value writes are supported, updating a value must not move
  its slot; if key writes are not supported, the key is read-only. Decide whether a loop can call
  methods that structurally modify the collection through a separate alias or lens, and make the
  checker reject aliases that bypass the borrow.
- **Interaction with walkers/`where` clauses.** Map/Set walkers should satisfy the same `where`
  clause shapes as other types and work inside generic functions and `for` loops over user types.
  Decide whether the first implementation is bundled Laminar source over new slots/cursor natives,
  native callbacks, or compiler-specialized loops, and whether `for` over Map/Set should compile to
  a counted slot scan like `Vector`/`List` do.
- **Error and cleanup behavior.** Moving loops and callbacks that throw must drop remaining entries
  or leave ownership in a valid state on unwinding; linear values and checked errors must follow
  the existing walker rules. Empty tables, capacity growth before the loop, and collision clusters
  need explicit tests.

## Scope

- Walker members/source or native primitives, frontend walker headers/where-clause support,
  lowering and lens producers in typed/concrete IR and all supported backends.
- Reference/TypeScript/C/Go/Wasm implementations and tests, including borrow-while-iterating
  rejections, mutation through index/field places, early exit/throw unwinding, linear values and
  generic walker functions.
- Language guide, cheatsheet, builtin docs, and examples replacing `entries()` list copies.

## Done when

- `for` loops over Map/Set traverse entries in every header form with no intermediate list;
  supported mutations and rejected structural mutations are covered by tests.
- Entry lenses follow the lens rules and work through ordinary field/index places and generic
  walker clauses.
- All backends agree on traversal order and cleanup behavior, including throwing loop bodies.

## Depends on

- The Map and Set profiles, layouts, and core natives must exist; see
  [`docs/done/map-and-set.md`](../done/map-and-set.md).
- Dot-call/bundled member conventions from the [growable vectors plan](../plans/growable-vectors.md)
  are useful for method-style traversal but are not required for loop syntax itself.

## Plan

[Keyed `for` loops, and loops over Map and Set](../done/map-set-iteration.md)
