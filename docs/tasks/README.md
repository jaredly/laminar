# Platform unions and the tea-ui performance work

The original request is [`platform-unions.md`](../done/tasks/platform-unions.md): make value-bearing unions work at
the platform boundary, expose union constructor functions in the generated glue, allow recursive
types across the boundary, and extend `derive schema` to lists, payload unions and recursion. The
tea-ui example is hopelessly unperformant under the current snapshot-based setup.

It splits into six tasks:

| # | Task | Depends on |
| --- | --- | --- |
| 01 | [`derive schema` for lists and payload unions](../done/tasks/01-derive-schema-lists-and-unions.md) | none |
| 02 | [Payload unions across the boundary, with constructors](../done/tasks/02-boundary-payload-unions.md) | (01 for case order) |
| 03 | [A list wire shape](../done/tasks/03-boundary-lists.md) | 02 for lists of unions |
| 04 | [Recursive types across the boundary and in `derive schema`; native tea-ui view](../done/tasks/04-boundary-recursive-types.md) | 02, 03, 01 |
| 05 | [Fast snapshot codecs and a baseline measurement](../done/tasks/05-tea-ui-fast-snapshot-codecs.md) | none |
| 06 | [Retained values and handles (no roundtrip)](../done/tasks/06-retained-values-and-handles.md): done on TypeScript as values by reference (ABI 3) | 05 |
| 07 | [`Option(t)` across the boundary](../done/tasks/07-boundary-option.md): done, see [status](#status) | 02, 03 (follow-up) |

## Status

- 02 (payload unions and constructors) has landed: [plan](../done/platform-unions-02-boundary-payload-unions.md).
- 03 (lists and vectors) has landed on all six profiles: [plan](../done/platform-unions-03-boundary-lists.md),
  conformance in `test/boundary/list-conformance.test.ts`. `Option(t)` was deliberately left out and was
  tracked as 07.
- 04 (recursive types, nominal sums, `derive schema` recursion and the native tea-ui view) has landed on all six
  profiles: [plan](../done/platform-unions-04-boundary-recursive-types.md) and its
  [log](../done/platform-unions-04-boundary-recursive-types.log.md), conformance in
  `test/boundary/recursive-conformance.test.ts`. Nominal-sum support was a prerequisite and landed with it, which
  narrows 07 to `Option` alone. Generator version was 4 then; it is 5 since the reference interface.
- 06 (no roundtrip) has landed on the TypeScript profiles, as values passed by reference rather than as retained
  handles: [plan](../done/platform-retained-value-bindings.md), [measurements and completion
  checklist](../done/platform-retained-value-bindings-stage6.md), author-facing description in the
  [platform author guide](../platform-author-guide.md#passing-values-by-reference-on-typescript-abi-3). tea-ui uses it
  (ABI 3 on `ts-node` and `ts-browser`). C and Go have ABI 3 since, by [another plan](../done/c-go-abi3-plan.md); Wasm has none.
- 07 (`Option(t)`) has landed on all six profiles under ABI 1 and 2, and on every ABI 3 profile: [plan](../done/platform-unions-07-boundary-option.md)
  and its [log](../done/platform-unions-07-boundary-option.log.md). `Option` is an ordinary nominal sum everywhere; the
  `TransferPolicy.allowOption` stop-gap is gone. The public forms are in the
  [platform author guide](../platform-author-guide.md#option-at-the-boundary).

## Suggested order

1. 01 and 05 first. Both are self-contained; 05 produces the baseline.
2. 02, then 03, then 04. Flip the walkthrough's `Found/Missing` test at 02.
3. Look at the 05 measurements before 04. If most of the cost is the snapshot round-trip and not the
   JSON tree, 04 alone will not fix tea-ui, and 06 is the real fix. If it is view rendering and JSON,
   04 is enough. (What happened: 04 landed, then 06 as values by reference; the measurements are the plan's stage 0
   baseline and stage 6 comparison.)

## Gaps noted in the original request

- Lists are not mentioned for the boundary, but `Node(m)` needs them (03, done).
- Constructors: for unions only, or also records and lists?
- Cross-adapter parity, performance measurement and generic `Node(m)` handling are open questions in
  the tasks above.

## Other tasks

- Host boundary, from the [declarative UI note](../spikes/declarative-ui.md): [C leaks](../done/tasks/c-boundary-leaks.md),
  [read-only lens parameters](readonly-lens-parameters.md) and
  [functions in TypeScript programs that use tasks](../done/tasks/functions-in-task-programs.md).
  [Data lenses and functions on C and Go](../done/tasks/native-boundary-lending.md) are done.
- [Unions in the plain-value TypeScript host adapter](host-adapter-plain-unions.md), left over from task 07.
- [Hot reload next steps](hot-reload-next-steps.md): TypeScript hot reload in the CLI, then the
  control channel and dynamic-code story for compiled C (and optionally Go or Wasm).
- [Mutable box benchmark follow-ups](mutable-boxes-benchmark-followups.md):
  isolated compiler comparisons, allocation/GC evidence and broader workload checks.
  The compiler optimization itself has a separate
  [owned-box reuse plan](../plans/owned-box-reuse.md).
- [Unify browser host adapters](../done/unify-browser-host-adapters.md): one implementation per platform,
  shared by the reference and compiled TypeScript engines.
- [Reuse inferred and lowered modules between compiles](module-level-backend-caching.md): cache the C, Go
  and Wasm pipeline per module, starting with the Float formatter.
- [Make function record layouts depend only on the type](function-record-layouts.md): no function value
  for direct calls, and a fixed `invoke0`. Helps the task above.
- Left over from closed plans: [code generation candidates](codegen-optimization-candidates.md),
  [comments in generated code](compiler-output-comments.md),
  [highlighting large files](highlight-large-files.md) and
  [measuring async coloring in TypeScript](ts-async-coloring-measurement.md).
- Playground speed on large apps: [direct Wasm preparation and compilation](wasm-prep-and-compile-time.md)
  and [building the compiler views](compiler-view-printing-time.md).

## Text, ordering, and collection follow-ups

Beyond the [Map and Set plan](../done/map-and-set.md) and
[growable vectors plan](../done/growable-vectors.md):

- [String builders and a Bytes type](../done/tasks/string-builder-and-bytes.md) (done): efficient mutable string
  building and UTF-8 byte sequences; independent foundation for parsers, codecs and protocols.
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

From the [go-chat README](../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar).
The compiler-bug, standard-library, codec and typed-row items (1–8) are covered by the
[standard-library plan](../done/standard-library-from-go-chat.md). The rest:

- [Line breaks around binary operators](../done/tasks/operator-line-breaks.md) (9)
- [Name and reuse effect rows across a platform contract and driver](../done/tasks/effect-row-reuse.md) (10)
- [Or-patterns in match and catch arms](../done/tasks/catch-or-patterns.md) (11)
- [Mutual tail calls become loops](../done/tasks/mutual-tail-calls.md) (12)
- [Check and test explicit platform applications without a forced C target](../done/tasks/platform-check-test-targets.md) (13–14)
- [Supply fake hosted operations to platform test blocks](../done/tasks/fake-hosted-operations-in-tests.md) (13)
- [Readable generated names for nested boundary types](../done/tasks/nested-type-binding-names.md) (15)
- [Shared state across connections: one long-running instance](shared-state-server-orchestration.md) (16)
- [Prepare third-party Go modules without hand-running `go mod vendor`](../done/tasks/go-module-vendoring.md) (17)
