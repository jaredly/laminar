# Unions in the plain-value TypeScript host adapter

Follow-up to [task 07](../done/tasks/07-boundary-option.md). The adapter that lets a TypeScript host work with plain
JavaScript values under ABI 3 has no plain form for `Option(t)`, any other declared sum, or a structural union such as
`[Found(String), Missing]`. A hosted operation whose signature mentions one cannot be implemented through it, even
though the same type crosses the boundary on every profile under ABI 1 and 2, and by reference under ABI 3.

## Where it shows

`planType` in `src/browser-host-plan.ts` accepts scalars, tuples, closed records, `Vector`, `List`, resources and
nominal wrappers, and refuses everything else with "this type has no plain form". Both users of that plan are affected:

- the generated `laminar_generated/host-adapter.ts` (`src/backends/ts/boundary-host-adapter.ts`).
  `createHostOperations` throws a `TypeError` if the host implements such an operation;
- the in-process adapter (`src/browser-host-adapter.ts`), which the browser playground and CLI hot reload use.

A host can still pass the program's own values to `createProgram` and skip the adapter. That means depending on the
generated classes and layouts, which the adapter exists to avoid.

## Goal

A host writes such an operation once, over plain values, in parameters, results, checked-error payloads and inside
records, lists and vectors.

## Scope

- Choose the plain form. The obvious one is the public form that ABI 1 and 2 already use,
  `{ tag: 'Some', items: [t] }` / `{ tag: 'None' }`, so that a host does not change shape with the ABI. Do not use the
  `derive schema` option form (`{ tag: 'Some', value }`) or `t | null`; see
  [Option at the boundary](../platform-author-guide.md#option-at-the-boundary).
- Add the codec plan kind to `src/browser-host-interpreter.ts`, for both engines it serves (the reference evaluator and
  compiled TypeScript), and emit it in the generated adapter. That file is embedded verbatim in the product, so it must
  stay free of compiler imports.
- Decide how recursive types are planned. A `CodecPlan` is a finite tree today, so a recursive sum needs a named or
  shared plan, and a depth limit on values coming from the host. Refusing recursive types for now, with a diagnostic
  that says so, is an acceptable first step.
- Invalid host values (unknown tag, wrong payload count or type) are rejected the way other malformed values are.
- Update the tests that pin the refusal (`test/browser-host-adapter.test.ts`, `test/ts/host-adapter-emit.test.ts`) and
  the limit described in the guide.

## Done when

- A hosted operation taking and returning `Option(String)` works through both the generated and the in-process adapter,
  with tests.
- A user-declared sum and a structural union work the same way.
