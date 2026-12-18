# 03 — A list wire shape across the platform boundary

**Status: landed** (see [the plan](../platform-unions-03-boundary-lists.md)). `List(t)` and `Vector(t)`
cross as one `list` wire shape on all six profiles; `Option(t)` was left to [07](../../tasks/07-boundary-option.md).
The sections below are the original task text.

Part of the platform-unions set; see [`README.md`](../../tasks/README.md).

## Goal

Make `List(t)` (and `Vector(t)` for `t` other than `U8`) transferable at a hosted signature.

## Why

tea-ui's `Node(m)` is `Column(List(Node(m)))`. A recursive union alone (04) does not let the view
tree cross the boundary natively, because the children are a list. Without a list shape the "tree
is a string at the wire" workaround stays.

## Current state

- `List(t)` and `Option(t)` are rejected with `boundary/unsupported-nominal`.
- `Vector(t)` for any `t` but `U8` is rejected with `boundary/unsupported-collection`.
- The guide's workaround is a count plus an indexed accessor, or a resource handle with typed
  accessors (`sqlite` reads columns through a statement handle).

## Scope

- A list/vector wire shape in the wire graph and fingerprint.
- Marshalling in the C and Go emitters and the TypeScript lowering, including ownership and release
  of the element storage in C and Go (outputs are producer-owned, inputs are borrowed for the call).
- Element types: anything already transferable, including payload unions once 02 lands.
- Diagnostics and conformance tests on each profile; update the guide's tables.
- Decide whether `Option(t)` is handled here or separately (it is rejected by the same diagnostic).

## Open questions

- One list shape for both `List` and `Vector`, or two?
- Copy policy for large lists (the convention is `deep-copy-at-boundary`; see 05 and 06 for
  performance).

## Done when

- A hosted signature taking and returning a list of records transfers on C, Go and TypeScript
  profiles, with conformance tests.

## Depends on

02 for lists of unions. Required by 04.
