# 02 — Payload unions across the platform boundary, with constructor functions

Part of the platform-unions set; see [`README.md`](../../tasks/README.md).

## Goal

Make value-bearing unions transferable at a hosted signature, and have the generated glue code
expose **union constructor functions**: given the data for a case, produce the appropriate value.

Step 3 of the author walkthrough declares

```text
hosted lookup :: (String) ={!Read}> [Found(String), Missing]
```

which is accepted by `laminar check` and rejected on every adapter today with
`boundary/unsupported-type: result: structural unions are not transferable; use a closed record`.
After this task that declaration is accepted, and the walkthrough test that records the diagnostic is
flipped.

## Current state

- `WireShape` (`src/boundary/types.ts`) has scalars, `bytes`, `resource` and `record`. There is no
  union shape.
- `src/boundary/transfer.ts` rejects `union` types with `boundary/unsupported-type`.
- Checked-error rows are the only tagged unions supported, and they use their own layout: case
  numbers are one-based and ordered alphabetically by case name.

## Scope

- A `union` wire shape in the wire graph, with fingerprint inclusion.
- Marshalling in the C and Go emitters (`src/boundary/emit/`) and the TypeScript lowering
  (`src/backends/ts/lower.ts`).
- **Constructor functions** in the generated bindings, one per case (`Found(v)`, `Missing()`), so
  hosts do not hand-build tagged structs.
- Host-side inspection of a union result. The task as first written does not mention it, but a host
  that receives a union needs a matching `match` or accessor.
- ts-node representation: a JS shape such as `{tag, items}`, as `LaminarThrow` uses. Decide it up
  front.
- Reuse the error-row discriminator convention (one-based, alphabetical by case name) so there is a
  single rule.
- Conformance tests on each profile; update the guide's "second boundary" table.

## Open questions

- Are constructors for unions only, or also records and lists?
- Cross-adapter parity: if an adapter cannot support the layout, the platform advertises less
  instead of diverging.

## Done when

- The `hosted lookup` declaration above is accepted on C, Go and TypeScript profiles, and a
  conformance test exercises both cases on each.
- The walkthrough test no longer expects `boundary/unsupported-type` for it.

## Depends on

Nothing strictly, but it is simpler if 01 has chosen the canonical case order. 04 builds on this.
