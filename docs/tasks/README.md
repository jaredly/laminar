# Platform unions and the tea-ui performance work

The original request is [`platform-unions.md`](platform-unions.md): make value-bearing unions work at
the platform boundary, expose union constructor functions in the generated glue, allow recursive
types across the boundary, and extend `derive schema` to lists, payload unions and recursion. The
tea-ui example is hopelessly unperformant under the current snapshot-based setup.

It splits into six tasks:

| # | Task | Depends on |
| --- | --- | --- |
| 01 | [`derive schema` for lists and payload unions](01-derive-schema-lists-and-unions.md) | none |
| 02 | [Payload unions across the boundary, with constructors](02-boundary-payload-unions.md) | (01 for case order) |
| 03 | [A list wire shape](03-boundary-lists.md) | 02 for lists of unions |
| 04 | [Recursive types across the boundary and in `derive schema`; native tea-ui view](04-boundary-recursive-types.md) | 02, 03, 01 |
| 05 | [Fast snapshot codecs and a baseline measurement](05-tea-ui-fast-snapshot-codecs.md) | none |
| 06 | [Retained values and handles (no roundtrip)](06-retained-values-and-handles.md) | 05 |
| 07 | [`Option(t)` across the boundary](07-boundary-option.md) | 02, 03 (follow-up) |

## Status

- 02 (payload unions and constructors) has landed: [plan](../plans/platform-unions-02-boundary-payload-unions.md).
- 03 (lists and vectors) has landed on all six profiles: [plan](../plans/platform-unions-03-boundary-lists.md),
  conformance in `test/boundary/list-conformance.test.ts`. `Option(t)` was deliberately left out and is
  tracked as 07.
- 04 has an implementation plan (not started): [plan](../plans/platform-unions-04-boundary-recursive-types.md).
  It adds nominal-sum support as a prerequisite, which narrows 07 to `Option` alone.

## Suggested order

1. 01 and 05 first. Both are self-contained; 05 produces the baseline.
2. 02, then 03, then 04. Flip the walkthrough's `Found/Missing` test at 02.
3. Look at the 05 measurements before 04. If most of the cost is the snapshot round-trip and not the
   JSON tree, 04 alone will not fix tea-ui, and 06 is the real fix. If it is view rendering and JSON,
   04 is enough.

## Gaps noted in the original request

- Lists are not mentioned for the boundary, but `Node(m)` needs them (03, done).
- Constructors: for unions only, or also records and lists?
- Cross-adapter parity, performance measurement and generic `Node(m)` handling are open questions in
  the tasks above.

## Other tasks

- [Mutable box benchmark follow-ups](mutable-boxes-benchmark-followups.md):
  isolated compiler comparisons, allocation/GC evidence and broader workload checks.
  The compiler optimization itself has a separate
  [owned-box reuse plan](../plans/owned-box-reuse.md).
