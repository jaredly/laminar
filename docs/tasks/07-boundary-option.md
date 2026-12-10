# 07 — `Option(t)` across the platform boundary

Part of the platform-unions set; see [`README.md`](README.md). Follow-up to
[03](03-boundary-lists.md), which handled `List` and `Vector` and left `Option` out on purpose.

## Goal

Make `Option(t)` transferable at a hosted signature.

## Why

`Option` is a nominal sum (`None` / `Some(t)`), so the boundary rejects it with
`boundary/unsupported-nominal` (with its own message, "handled separately from lists"). A closed
structural union (`[Found(t), Missing]`) is the supported way to say "may be absent" today, but
existing code and `derive schema` use `Option`, so a hosted operation cannot take or return one
without a hand-written mapping.

## Scope

- Map `Option(t)` onto the union layout from 02 (cases `None` and `Some`), or give it a dedicated wire
  shape if a nullable form is clearly better for hosts. Decide the public TypeScript form
  (`{ tag: 'Some', items: [t] }` versus `t | null`).
- Wire graph, fingerprint, the C, Go and TypeScript emitters and ownership, as for unions.
- Conformance on all six profiles; update the guide's table row for `Option(t)`.

## Done when

- A hosted signature taking and returning `Option(String)` transfers on every profile, with
  conformance tests, and nominal sums other than `Option` still report `boundary/unsupported-nominal`.

## Depends on

02 and 03 (both landed).
