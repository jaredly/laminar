# Mutual tail calls become loops

Status: open. From the [go-chat README](../../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar)
(item 12); listed in the [standard-library plan](../standard-library-from-go-chat.md).

## Problem

The shared tail-call pass in
[`src/backend/imperative/tail-calls.ts`](../../../src/backend/imperative/tail-calls.ts) (used by C and
Go, with target dialects in `src/backends/*/tail-calls.ts`) only turns a function's call **to
itself** into a loop. Neither Go nor C at `-O0` otherwise removes a tail call.

A session written as two loop functions, for example:

```laminar
fn guestLoop(state) {
    // ...
    if ... { guestLoop(next) } else { roomLoop(next) }
}
fn roomLoop(state) {
    // ...
    guestLoop(next)
}
```

grows the stack on every transition. On Go the stack grows until memory is exhausted for a
long-lived connection; on C it overflows sooner. go-chat avoids this today by keeping one
`chat(state)` function with a self tail call, which blocks expressing the protocol as separate
state handlers.

## Goal

Lower mutual tail recursion to constant stack on Go (and on C if the shared pass makes it clean),
without changing behaviour for calls that are not in tail position or that still have cleanup to
run.

## Design decisions to settle

- **Scope of the group.** Implement strongly connected components of direct tail calls among
  known top-level functions in a compilation unit. Decide whether cross-module direct calls join
  a group; if not, leave those calls as calls and document the limit.
- **Mechanism.** Prefer merging a mutually tail-recursive group into one dispatcher loop over a
  trampoline:
  - assign each function in the group a state tag;
  - the dispatcher stores the group's parameters (a tagged union/record of their representations)
    and loops, with each state's body running until its tail call sets the next state/tag and
    arguments;
  - callers keep calling the original named functions via thin entry wrappers, so ordinary and
    non-tail calls are unchanged.
  A trampoline (returning a next-call thunk/descriptor to a driver loop) works across more
  shapes but must not allocate per transition in the hot loop; compare before choosing if the
  merge does not fit.
- **Compatibility of members.** Members may have different parameter lists and local variable
  names; decide whether they must share result and checked-error representations. If the group
  has non-unit results, each tail call must become a return value through the dispatcher.
  Reject/leave alone groups whose result shapes cannot be represented uniformly.
- **Existing safety rules still apply.** Do not transform a call with cleanup, restoration, or a
  value still to be taken apart after it; preserve checked-error pass-through; reject functions
  whose parameters are observed by closures or whose address is taken; stage all next arguments
  before rebinding any parameter (parallel update). Go `defer` refuses the function as it does
  today.
- **C parity.** The README notes Go specifically, but C uses the same shared pass and `-O0` has
  the same problem. Decide whether C lands in the same change or in a follow-up.

## Scope

- Generalize or add a pass over the finished target statement trees; update the C and Go dialects
  (and IR-dispatch if tests need a way to target Go only).
- Lowering/optimization ordering: run after cleanup is placed, as self-tail-call lowering does.
- Tests in [`test/tail-calls.test.ts`](../../../test/tail-calls.test.ts) and any Go-specific
  runtime/stack tests; verify reference-evaluator parity where feasible.
- Update compiler notes and the guide's explanation of tail calls if the guarantee changes.

## Done when

- A two-function mutual tail loop runs for at least 1,000,000 transitions on Go in constant stack
  and without proportional heap growth; the same pattern works with `if`/`match` dispatch,
  parameter order changes and intermediate values.
- Checked errors thrown/propagated from a mutually tail-called function, cleanup/lens restoration
  at returns, and non-tail mutual calls keep their current semantics.
- A long-lived go-chat-shaped session (guest loop ↔ room loop) can be written without growing the
  stack; a focused fixture reproduces it.
- If C is included, the same fixture runs on C under the existing tail-call tests; otherwise the
  task records why C remains a follow-up.

## Plan

[Lower mutual tail calls to loops in Go](../../plans/mutual-tail-calls-plan.md).
