# Collection libraries and data structures

Status: open.

## Problem

Once `Vector` is growable and Map/Set exist, the standard library still lacks the ordinary
algorithms and containers programs expect:

- no sorting or binary search on `List`/`Vector`;
- `List` has `map`, `filterMap`, `all` and `tryMap`, but no `fold`, `find`, `any`/`exists`, `zip`,
  `enumerate`, `flatMap` or general filtering;
- no `Deque` with O(1) operations at both ends, no priority queue, and no ordered map/set;
- there is no settled way to ship these as reusable Laminar modules rather than adding a new
  compiler builtin for each one.

The [growable vectors plan](../plans/growable-vectors.md) explicitly leaves `Deque`, `reserve`,
sorting and vector `map`/`filter` out of scope. The
[algorithms benchmark plan](../plans/algorithms-and-data-structures-benchmark-plan.md) already has
hand-written Laminar mergesort, a ring queue, a vector AVL tree and an integer-probing map in
`bench/algorithms/`, which can serve as prototypes and performance baselines.

## Goal

Ship a focused set of reusable collection algorithms and data structures as ordinary Laminar
library code, built on growable vectors, Map/Set and the ordering capability, with documented
complexity and ownership behavior and no unnecessary compiler special cases.

## Design decisions to settle

- **Packaging and discovery.** Decide how collection modules are distributed and named: bundled
  Laminar member definitions installed in the prelude, compiler-supplied modules imported
  explicitly like `Json`/`Rng`, or source modules under a standard library path. Avoid bloating
  every program with unreachable code; decide whether members live on `List`/`Vector` or in
  modules/types (e.g. `Sort`, `Deque`, `PriorityQueue`, `TreeMap`). Keep stable module identities
  for cache/tooling integration if using compiler-supplied modules.
- **Sorting API.** Decide whether sorting is in-place on a mutable `Vector` (with scratch buffer
  reuse), returns a new `List`, or both; whether it takes a comparator closure, an `Ordering`
  capability, or both; and whether the default is stable. Specify behavior for equal elements,
  NaN/float ordering (coordinating with
  [ordering and comparators](../done/tasks/ordering-and-comparators.md)), empty/singleton inputs, linear
  elements, allocation/scratch policy and checked errors from callbacks. Reuse the existing
  mergesort benchmark design rather than inventing a new algorithm without measurements.
- **List/collection helpers.** Choose the initial set of helpers and callback contracts (pure vs
  effectful, shared vs owned elements, short-circuiting and error propagation like `List.tryMap`).
  Decide whether helpers live on `List` only or are shared with `Vector`/`Set` via walkers.
  Keep ownership rules clear for linear elements and `Option`/`Result` returns.
- **Deque and PriorityQueue.** Decide whether `Deque` is a ring-buffer record over a growable
  vector (needing capacity/start/count fields and wraparound) or a new type; ensure O(1) push/pop
  at both ends and predictable growth. Define `PriorityQueue` over a binary heap with a comparator/
  ordering, including `push`, `pop`, `peek`, duplicate priorities and stable tie-breaking only if
  promised. Decide whether these are bundled types or library modules and whether they support
  linear values/removal.
- **Ordered map/set.** Define an ordered collection over the ordering capability (AVL tree or
  B-tree based on the benchmark experiences) with lookup, insert/replace, remove, ordered
  iteration/walkers, range/neighbor queries if cheap, and clear key ownership. Decide whether it is
  a separate `TreeMap`/`TreeSet` library type (not a compiler builtin) and whether persistent or
  mutable-by-lens semantics are the default.
- **Performance and tests.** Reuse the algorithms benchmark harness or add focused benchmarks for
  sorting, deque churn, heap operations and tree operations against the handwritten baselines.
  Record complexity and avoid quadratic implementations that only look fine on small tests.

## Scope

- Bundled/library Laminar source and registration (bundled members and/or compiler-supplied module
  table), tooltips/docs, and any small native primitives strictly needed (for example vector move
  helpers once growable vectors exist).
- Implementation and tests for sorting, chosen List/Vector helpers, `Deque`, `PriorityQueue` and
  `TreeMap`/`TreeSet` (or an explicitly prioritized subset with the rest recorded as follow-ups),
  including reference/TypeScript/C/Go/Wasm execution and ownership/cleanup cases.
- Examples/documentation and benchmark comparison notes; update the self-hosting standard-library
  table.

## Done when

- Programs can sort and search collections, use common List/Vector helpers, and use Deque,
  PriorityQueue and ordered Map/Set without writing them from scratch or importing ad hoc files.
- Each shipped structure has stated complexity, ownership/error behavior and tests on every
  supported backend, including empty/boundary cases, comparator callbacks, linear values where
  supported and long-running growth loops.
- Benchmarks show no accidental quadratic behavior or avoidable copies for the shipped operations,
  and the library is discoverable through docs/tooltips without adding unused code to programs that
  do not reference it.

## Depends on

- [Growable vectors](../plans/growable-vectors.md) for in-place vector operations, queue growth
  helpers, and in-place sorting/walkers.
- [Ordering and comparators](../done/tasks/ordering-and-comparators.md) for sorting, priority queues and
  ordered collections.
- [Map and Set plan](../done/map-and-set.md) for hash collections and, if implemented, their
  [iteration](../done/tasks/map-set-iteration.md) support for collection combinators.
