# Readable generated names for nested boundary types

Status: done, 2026-12-31. From the [go-chat README](../../../examples/platforms/go-chat/Readme.md#what-was-awkward-or-missing-in-laminar)
(item 15); listed in the [standard-library plan](../standard-library-from-go-chat.md).

## Problem

The boundary generator gives readable names only to a union that is directly a whole parameter or
result of a hosted operation or entry. Every other aggregate is named by a content hash, so Go
host code cannot name nested application types without copying hashes by hand.

In go-chat [`platform/host/go/names.go`](../../../examples/platforms/go-chat/platform/host/go/names.go)
spells:

- `Db.Value`, a union alias that appears inside `List(Db.Value)`, as `LmU_e987fe...`;
- `Json.Member`, a nominal record nested in `Json`, as `Lm_019df3...`;
- and then hand-writes constructors/getters (`newText`, `getInteger`, ...) for the hashed union.

The comment in that file warns that changing either Laminar type changes the hash, so every host
edit must copy new hashes from `laminar_generated/bindings`. The same fingerprint names appear in
C and TypeScript bindings; the generated Go field names for records (`F_6b6579` for `key`) are a
separate readability gap and are not required here.

## Goal

Named source types (declared `type` and `alias` names, including nominal sums and records) keep a
readable, stable name wherever they appear in a boundary plan, not only at a top-level parameter or
result. The host can use generated names for nested types and their union helpers without
content hashes.

## Design decisions to settle

- **Source of names.** The boundary model already carries `nominalId` on nominal record/union wire
  shapes, and [`TypedProgram.typeAliases`](../../../src/typed-ir/typed-ir.ts) retains alias names for
  presentation. Use those rather than inventing names from hashes or file paths. Decide how to
  expose alias names for shapes that currently have no nominal id (for example `alias Db.Value`),
  and whether an aggregate gets one readable name or aliases for every source name that maps to
  it. If two source types share one structural fingerprint, choose a deterministic primary name
  and document it (or emit aliases for both without changing the canonical declaration).
- **Nested vs top-level naming.** Keep the existing signature-local alias API
  (`<Base>Arg<i>`/`<Base>Result`) for unions at top-level positions, or replace it consistently
  with the declared-type name where available; avoid breaking existing generated host code
  unnecessarily. Define the derivation for qualified/module-scoped names (`Json.Member` →
  `JsonMember` in Go, analogous C/TS spellings).
- **Collisions and stability.** Names must be deterministic across build order, file paths and
  cache state, avoid language keywords and every generated helper/runtime name, and be
  collision-safe when two modules declare the same short name (extend `claimAliases`/reserved
  names or qualify as needed). Names must not change wire fingerprints or ABI layout.
- **Which aggregates.** Cover nested unions (with constructors, tag constants, `is`/`get`
  helpers), nested records (a readable type alias), and consider checked-error rows (for example
  `Db.Error`, currently `LmE_<fingerprint>`). Decide whether C and TypeScript bindings receive the
  same readable names in this task or whether Go lands first with shared planning underneath.
- **Compatibility.** Changing generated names should move cache keys as any generated-output
  change does, but must not alter ABI fingerprints. Check golden/snapshot tests and host code in
  other example platforms.

## Scope

- Boundary plans and wire metadata: [`src/boundary/emit/wire-plan.ts`](../../../src/boundary/emit/wire-plan.ts),
  [`src/backend/boundary-plan.ts`](../../../src/backend/boundary-plan.ts),
  [`src/boundary/types.ts`](../../../src/boundary/types.ts).
- Naming helpers ([`src/backend/boundary-wire.ts`](../../../src/backend/boundary-wire.ts)) and
  emitters under `src/backends/{go,c,ts}/boundary-*.ts`.
- go-chat: delete `names.go`, update `db.go`/`json.go`/`main.go` to use generated readable names,
  and confirm `bun test ./test/platforms/go-chat.test.ts` and the Go build still pass.
- Tests for nested named records/unions, recursive types, identical shapes with different names,
  name collisions, and unchanged ABI fingerprints; platform-author guide naming section.

## Done when

- go-chat's Go host names `Db.Value` and `Json.Member` through generated readable bindings and
  `names.go` is gone; changing a Laminar type no longer requires hand-copying a hash.
- Nested named unions expose readable constructors/getters; nested records have readable type
  names; collisions and reserved names are covered by tests.
- Wire layout and ABI fingerprints for existing programs are unchanged (a snapshot test proves
  it), and all affected boundary/test snapshots are updated deterministically.

## Plan

- [Readable names for nested boundary types](../nested-type-binding-names-plan.md).
