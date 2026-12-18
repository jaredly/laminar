# 04 — Recursive types across the boundary (and in `derive schema`), then native tea-ui view

Part of the platform-unions set; see [`README.md`](../../tasks/README.md).

**Status: landed** (all six profiles; plan, log and conformance in
[the plan](../platform-unions-04-boundary-recursive-types.md)).

## Goal

1. A recursive type is allowed across the platform boundary.
2. `derive schema` supports recursion.
3. tea-ui's `view` returns a `Node(Msg)` directly, instead of a JSON string with hex-encoded
   messages, and `Model` and `Msg` cross as real values.

## Current state

- `src/boundary/transfer.ts` rejects anything nested deeper than 64 as `boundary/recursive-type`.
  The wire graph is a DAG by construction.
- `derive schema` has no cycle support (the runtime has a `schema-cycle` code).
- tea-ui's `Driver` renders the view to JSON (`Render.lm`), with every message as its canonical
  bytes in hex, and the host parses it. A recursive union is not transferable, so this is the
  workaround.

## Scope

- Recursion in the wire graph: a node may refer to itself. This changes the C and Go ownership and
  release story, since outputs are producer-owned and a recursive value has unbounded depth and
  variable-length children.
- Recursion in `derive schema` shapes and the canonical encoding (see 01).
- Rework tea-ui:
  - wrappers become `platformStep(model: Model, msg: Msg) → {status, model: Model, view: Node(Msg),
    message}`;
  - the host keeps the model as an ordinary JS value and hands it back;
  - remove `Render.lm` and the hex/JSON path.
- Check that the wire type can be generated from the application's concrete `Model`. The wrapper
  signature is in `entry.lm`, appended to the application root, so types should be concrete at link
  time. Not yet verified.
- `Node(m)` is parameterized and `boundary/unresolved-parameter` is a separate rejection, so verify
  that `Node(Msg)` is specialized before the boundary sees it.
- ts-node and ts-browser hosts: the browser host already has `vdom.ts` for diffing.

## Open questions

- Does the per-step cost stay O(model) because of `deep-copy-at-boundary`? A TS-only no-copy
  convention for immutable values is an option (see 05 and 06).
- Does tea-ui keep a `Snapshot` save/restore path for persistence? Probably yes, as an option.

## Plan

The implementation plan is
[`docs/plans/platform-unions-04-boundary-recursive-types.md`](../platform-unions-04-boundary-recursive-types.md).
It records one finding: `Msg` and `Node(m)` are *nominal sums*, which the boundary still rejects, so the plan
adds nominal-sum support as a prerequisite stage (and narrows [07](../../tasks/07-boundary-option.md)).

## Done when

- A recursive union with a list child transfers on the TS profiles (and C/Go where the platform
  advertises them), with conformance tests.
- tea-ui's tests pass with a native `Node(Msg)` and without `Render.lm`.

## Depends on

02 and 03. 01 for the recursive `derive schema` part.
