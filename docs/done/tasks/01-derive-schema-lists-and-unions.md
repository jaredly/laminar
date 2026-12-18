# 01 — `derive schema` for lists and payload unions

Part of the platform-unions set; see [`README.md`](../../tasks/README.md) for the order and dependencies.

## Goal

`type X derives schema` should accept `List(t)` fields and payload unions (cases that carry
values). Recursion is a later extension (see [04](04-boundary-recursive-types.md)).

## Why

The tea-ui platform's `Msg` and `Model` are shaped as a "kind enum plus payload slots" only because
`derive schema` cannot carry lists or payload unions
([`platform-author-guide.md`](../../platform-author-guide.md), "Application-supplied types and a
host-held model"). A collection in the model is something the application has to encode itself, and
an ineligible type fails the contract with `schema-unsupported`.

## Current state

- `src/frontend/schema-derive.ts` supports scalars, `Option`, records, enums and nominal
  references. Its shapes are `scalar`, `option`, `record`, `enum` and `nominal`.
- Lists, payload unions and cycles are rejected with `schema-unsupported`.
- The runtime in `src/schema-js.ts` already has a `schema-cycle` code.
- This work is independent of the wire format: tea-ui snapshots are `Vector(U8)`, the canonical
  `Schema.Input` encoding.

## Scope

- New shapes for `List(t)` and payload unions in the derive-schema shape model.
- The canonical `Schema.Input` encoding and its writers and readers learn the new shapes:
  `Schema.decodeBytes`, the generated TypeScript codecs (`encodeInput`), and the Laminar writer in
  `examples/platforms/tea-ui/platform/Snapshot.lm`. The tests assert that the generated TypeScript
  codec and the Laminar writer agree on every frame, so keep that.
- Diagnostics for what remains unsupported (recursion until 04 lands).
- Then simplify tea-ui's `Msg` and `Model` so they use real lists and unions.

## Out of scope

- Crossing the platform boundary with these types (02, 03).
- Recursion (04).

## Decisions

- A byte-format version bump is fine (transport 1 → 2). The new tags are additive, so existing
  snapshots keep decoding.
- Union cases are ordered alphabetically by case name, matching the error-row convention (see 02).

The implementation plan is
[`docs/plans/platform-unions-01-derive-schema-lists-and-unions.md`](../platform-unions-01-derive-schema-lists-and-unions.md).

## Done when

- A record with a `List` field and a payload union round-trips through `Schema.encode` /
  `Schema.decodeBytes`, and the TypeScript codec and the Laminar writer produce identical bytes.
- tea-ui's `Msg` and `Model` use a real list and union, and its tests still pass.

## Depends on

Nothing. It can land first.
