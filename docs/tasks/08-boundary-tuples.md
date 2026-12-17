# 08 — Tuples across the platform boundary (C and Go)

Part of the platform-unions set; see [`README.md`](README.md). Same shape as
[07](07-boundary-option.md): a data shape the TypeScript profiles accept and the native ones reject.

## Goal

Make a tuple transferable at a hosted signature on the C and Go profiles, so `hosted bounds ::
(~Canvas) => (Int, Int)` works everywhere the TypeScript profiles already accept it.

## Why

Both native boundaries reject a tuple with `boundary/unsupported-tuple: result: tuples are not
transferable; use a closed record` (the guide's "What still needs compiler work" table lists it as
needing "tuple layout"). The TypeScript profiles on ABI 3 already carry tuples as JS arrays, and the
ABI 1/2 wire form rejects them too, so today a platform that wants a pair must be written as a
closed record.

`image-draw`'s `Canvas.bounds` hit this: it was added returning `(Int, Int)` for the browser hosts,
and C and Go could not build it. It is now `{width: Int, height: Int}` on every profile, so the
tuple form is only a convenience; this task is about not forcing that workaround on the next
platform.

## Scope

- Decide the native layout: most likely a tuple is an anonymous record with positional fields
  (`f0`, `f1`, ...), so it reuses the closed-record wire shape and generated struct. Decide the
  Go and C binding names (the record hash is content-derived, so equal tuples should share one type).
- Enable tuples as parameters, results, record fields, union payloads and list elements on the C and
  Go profiles, including ownership/cleanup for tuples that hold strings, lists or unions.
- Decide whether ABI 1/2 TypeScript keeps rejecting them or accepts them as arrays like ABI 3, so the
  guide's profile table (`Tuples, opaque nominals, Vector(t)`) is uniform.
- Conformance on all six profiles; update the guide's `a tuple` row and the profile table.
- Once done, consider restoring `Canvas.bounds` to `(Int, Int)` in `examples/platforms/image-draw`
  (or keep the record; it reads better at call sites). Either way, add a tuple case to the native
  conformance corpus rather than relying on the example.

## Done when

- A hosted signature taking and returning `(Int, String)` transfers on every profile, with
  conformance tests, and `boundary/unsupported-tuple` is gone from the diagnostics table.

## Depends on

- Nothing hard. Easiest after [07](07-boundary-option.md), since both reuse the nominal/record
  conversion paths from [04](04-boundary-recursive-types.md).
