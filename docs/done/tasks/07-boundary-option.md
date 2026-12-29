# 07 — `Option(t)` across the platform boundary

**Status: landed** (see [the plan](../platform-unions-07-boundary-option.md) and its
[log](../platform-unions-07-boundary-option.log.md)). `Option(t)` crosses on all six profiles under ABI 1 and 2, and on
every ABI 3 profile, as an ordinary nominal sum; the `TransferPolicy.allowOption` stop-gap is gone. The sections below are the original task text.

Part of the platform-unions set; see [`README.md`](../../tasks/README.md). Follow-up to
[03](03-boundary-lists.md), which handled `List` and `Vector` and left `Option` out on purpose.

**Narrowed by [04](04-boundary-recursive-types.md).** Declared nominal sums in general (and recursive
types) now cross on every profile with the union wire layout, so what remains here is **`Option` only**: its
public form and its special-casing. A stop-gap exists: the TypeScript profiles accept `Option` as an
ordinary nominal sum (`TransferPolicy.allowOption`, added in 04 stage 6 because tea-ui's `Model` holds
options), crossing as `{ tag: 'Some', items: [t] }` / `{ tag: 'None' }`; the C and Go profiles still reject
it with `boundary/unsupported-nominal`.

## Goal

Make `Option(t)` transferable at a hosted signature on every profile, with a deliberate public form.

## Why

`Option` is a nominal sum (`None` / `Some(t)`), so the C and Go boundaries reject it with
`boundary/unsupported-nominal` (with its own message, "handled separately from lists"). A closed
structural union (`[Found(t), Missing]`) is the supported way to say "may be absent" today, but
existing code and `derive schema` use `Option`, so a hosted operation cannot take or return one
without a hand-written mapping.

## Scope

- Decide whether `Option(t)` keeps the nominal-sum union layout (cases `None` and `Some`, which the
  TypeScript stop-gap already uses) or gets a dedicated wire shape if a nullable form is clearly better for
  hosts, and decide the public TypeScript form (`{ tag: 'Some', items: [t] }` versus `t | null`).
- Enable it on C and Go (the nominal-sum conversions from 04 apply), and replace the TypeScript stop-gap with
  the decided form.
- Conformance on all six profiles; update the guide's table row for `Option(t)`.

## Done when

- A hosted signature taking and returning `Option(String)` transfers on every profile, with
  conformance tests. (Other declared nominal sums already cross; see 04.)

## Depends on

02, 03 and 04 (all landed).

## Plan

The implementation plan is
[`docs/done/platform-unions-07-boundary-option.md`](../platform-unions-07-boundary-option.md).
