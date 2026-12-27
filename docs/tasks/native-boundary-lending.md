# Data lenses and functions across the C, Go and Wasm boundaries

Status: open; needs a plan. From the
[declarative UI note](../spikes/declarative-ui.md#signatures-the-boundary-rejects). This is the
[roadmap's](../roadmap.md#general-direction) "retained values for C and Go".

## Problem

On C, Go and Wasm a host can only exchange copies of data:

- **A lens to data** (`~T`, `mut ~T`) is `boundary/lens`. Only a resource can be lent, on C.
- **A function** is `boundary/function-field`, or `boundary/unresolved-parameter` for some callback parameters.

So a host that holds a program's state copies it in and out of every entry. On C, an entry that returns its
1,000-row argument unchanged takes 69 µs, or about 38 µs without the [leak](c-boundary-leaks.md). An in-place
update of a list that size takes under 3 µs. `step :: (mut ~State, Input)` in `game-2d` is written to update in place,
but its driver copies the state several times around it. A native UI could not hold its event handlers at all.

## Goal

On C first:

1. A host can hold a program's value without copying it, and lend it to an entry as `~T` or `mut ~T`.
2. A host can hold and call a function the program gave it.

TypeScript solved both with ABI 3, by passing the program's own objects. The same is not possible as is: C has reference
counts, and the host cannot be shown the compiler's layouts without freezing them.

## Part 1: hold a value by handle

The proposal is an opaque handle, for types the contract leaves to the application (`State`, `Model`):

```c
lm_state *state;                                   /* owned by the host */
platform_start(instance, &state);
platform_step(instance, state, &input, &outcome);  /* (mut ~State, Input): updates in place */
lm_state_release(instance, state);
```

The handle points to a cell holding the program's value, as the entry glue already makes for a lent resource
(`convertResource` in `src/backends/c/boundary-marshal.ts`). The host never looks inside, so no layout is exposed.

To decide:

- **How a type asks to cross by handle.** By its declaration in the contract, by the signature, or for every nominal
  type in a new ABI. A `type opaque` is a natural fit but would force applications to declare their state opaque.
- **Failure during an update.** A trap leaves a half-updated value in the host's hands. TypeScript documents this and
  leaves it to the host. C must at least leave a value that is safe to release.
- **Lifetime.** Release before `lm_destroy`, or let destroy free everything that is left.
- **Go** is easier, since the garbage collector keeps the value alive: a struct with an unexported field would do. Go
  would also gain lending for resources (`boundary/unsupported-lending`).
- **Wasm** is harder. The arena is rewound before each entry, so nothing survives between them. Leave it out until
  there is storage that outlives an entry.

## Part 2: call a function

The [existing plan](../plans/boundary-function-values-plan.md) covers this for C and Go, with a registry,
generation-tagged tokens and call counts. It was written before TypeScript shipped functions with none of those, by
trusting the host. Revise it before implementing:

- **Start from a small design:** a generated struct with an invoke function, the closure, and a release call. Hosts are
  already trusted to release outcomes correctly.
- **Allow a function to be kept from the start**, instead of first supporting only calls during a hosted operation. A
  UI keeps every handler until the next view.
- **Allow functions nested in data**, which the plan excludes at first. A view tree is nothing but that. A view then
  needs to cross by handle or be copied out with a reference to each closure.
- **Use part 1 for arguments.** A handler is `(mut ~Model) ={![]}> ()`, so functions are of little use to a UI until
  the model can be lent.

## Suggested order

1. Fix the [leaks](c-boundary-leaks.md). Handles make an instance live longer, which makes them worse.
2. Write a plan for part 1 on C, using `game-2d` as the example. Go can follow.
3. Revise the function plan on top of it.

## Done when

- `game-2d` holds its state by handle, and a step on a large state costs what the update costs, not what the state
  weighs.
- The handle and function tests run in a loop with a flat heap, under AddressSanitizer.
- The type table in the [platform author guide](../platform-author-guide.md#the-wire-subset-what-an-operation-may-mention)
  and the [feature matrix](../backend-feature-matrix.md#host-boundary-and-platform-profiles) say what each
  backend accepts.

Plan: [ABI 3 for C and Go](../plans/c-go-abi3-plan.md).
