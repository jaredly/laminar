# Open tasks

## Text, ordering, and collection follow-ups

Beyond the [Map and Set plan](../done/map-and-set.md) and
[growable vectors plan](../done/growable-vectors.md):

- [String access, slicing, and search](string-access-and-search.md): character/scalar and substring
  operations without allocating a `List(Char)`, with consistent Unicode behavior across targets.
- [Ordering and comparators](../done/tasks/ordering-and-comparators.md): a general ordering capability beyond
  numeric/`Char` `<`/`>` operators; foundation for sorting and ordered structures.
- [Map and Set iteration and entry access](../done/tasks/map-set-iteration.md): `for`/walker integration and
  entry lenses without materializing entry lists; depends on the Map/Set plan.
- [Map and Set in schemas, JSON, and platform boundaries](map-set-schema-and-boundary.md): canonical
  schema/JSON and host-boundary forms for the new collections; depends on the Map/Set plan.
- [Collection libraries and data structures](collection-libraries-and-structures.md): bundled
  sorting/search, List/Vector helpers, `Deque`, `PriorityQueue`, and ordered Map/Set; depends on
  growable vectors and ordering.

## go-chat follow-ups

From the [go-chat README](../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar):

- [Name and reuse effect rows across a platform contract and driver](../done/tasks/effect-row-reuse.md)
- [Mutual tail calls become loops](../done/tasks/mutual-tail-calls.md)
- [Supply fake hosted operations to platform test blocks](../done/tasks/fake-hosted-operations-in-tests.md)
- [Shared state across connections: one long-running instance](shared-state-server-orchestration.md)

## Other tasks

- [Read-only lens parameters](readonly-lens-parameters.md) at the host boundary.
- [Structural unions and recursive sums in the plain-value TypeScript host adapter](host-adapter-plain-unions.md).
  Declared sums, `Option` included, already have a plain form.
- [Hot reload next steps](hot-reload-next-steps.md): a REPL for compiled programs, and Wasm.
- [Mutable box benchmark follow-ups](mutable-boxes-benchmark-followups.md):
  isolated compiler comparisons, allocation/GC evidence and broader workload checks.
  The compiler optimization itself has a separate
  [owned-box reuse plan](../plans/owned-box-reuse.md).
- Left over from closed plans: [code generation candidates](codegen-optimization-candidates.md),
  [comments in generated code](compiler-output-comments.md),
  [highlighting large files](highlight-large-files.md) and
  [measuring async coloring in TypeScript](ts-async-coloring-measurement.md).
- Playground speed on large apps: [direct Wasm preparation and compilation](wasm-prep-and-compile-time.md)
  and [building the compiler views](compiler-view-printing-time.md).
