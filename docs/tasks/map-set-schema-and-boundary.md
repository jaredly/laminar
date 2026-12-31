# Map and Set in schemas, JSON, and platform boundaries

Status: open. Follow-up to the [Map and Set plan](../plans/map-and-set.md).

## Problem

The initial Map/Set plan deliberately rejects Map and Set at host boundaries and in `derive
schema`. A program can build a map or set internally, but it cannot persist it through `Schema`/
`Json`, derive a schema descriptor for it, or pass it to a platform host operation on C, Go,
TypeScript or Wasm. That blocks ordinary configuration/state and network payload code once maps and
sets are available.

## Goal

Give Map and Set canonical, documented representations in schema derivation, JSON codecs and the
host boundary, with clear rules for keys, duplicate entries, iteration order and ABI compatibility.

## Design decisions to settle

- **Schema representation.** Decide how a generic `Map(k, v)` is described and encoded. JSON
  objects only support string keys, while generic maps can have any `Hashable` key; options are an
  array of `[key, value]` entries, an object for string-keyed maps only (with a separate generic
  form), or a schema-dependent encoding. Set similarly becomes an array of values. Decide whether
  JSON encoding preserves insertion order or canonical table order, whether duplicate decoded keys
  are an error or last-wins, and how size/depth limits and validation error paths work. Keep the
  mapping independent of hash-table capacity and slot order.
- **Schema descriptors and codecs.** Decide whether Map/Set add new descriptor shapes to
  `Schema`/`derive schema` or are composed from existing list/pair descriptors, how key/value
  schemas are derived recursively, and how `Schema.decodeJson`/`encodeJson` report duplicate keys
  and missing values. Decide whether `Map`/`Set` derive automatically when their parameters derive
  or require explicit opt-in.
- **Host-boundary wire shape.** Decide whether Map crosses as a list of key/value entry pairs and
  Set as a list of values (reusing the existing sequence wire model), or as new nominal wire kinds
  with their own fingerprint/version rules. Settle ordering on encode/decode, duplicate handling,
  empty collection handling, and whether the host sees an ordered array or a map-like API in C,
  Go and TypeScript bindings.
- **ABI and ownership.** Decide how copying collections across the boundary interacts with
  ownership: values are transferred/snapshotted, not lent as mutable tables; linear/non-Copyable
  contents follow existing boundary restrictions. Check ABI levels and generated binding helpers
  for all profiles (`c-native`, `go-native`, `ts-node`, `ts-browser`, Wasm direct profiles) and
  whether unsupported combinations keep a clear diagnostic.
- **Reference/playground hooks.** Decide how reference foreign hooks and browser host adapters
  represent Map/Set when testing platform operations, consistent with the existing wire/JSON
  behavior.

## Scope

- `Schema`/`derive schema` in `src/frontend/schema-derive.ts` and `src/frontend/schema-library.ts`,
  including descriptors, validation errors, decode/encode and JSON conversion.
- Boundary validation, transfer/wire plans, and generated bindings/adapters under `src/boundary/`
  and `src/backends/*/boundary-*.ts`, plus documentation in `docs/host-bindings-*.md` and the
  platform author guide.
- Reference and every supported compiled profile tests: round trips, duplicates, empty
  maps/sets, nested collections, string and record keys, malformed input, limits, ABI fingerprints
  and cross-profile conformance tables.
- Language guide/builtin-modules docs for schema/JSON behavior.

## Done when

- `derive schema` and `Schema.decode`/`encode` support Map/Set (or return a documented, tested
  decision for a restricted key form) and JSON round-trips valid values identically on all targets.
- Map/Set values cross hosted operation boundaries on every supported profile with a stable wire
  contract, generated host bindings, duplicate/order rules, and tests for malformed and oversized
  input.
- Unsupported key/value combinations fail with clear diagnostics rather than internal errors, and
  ABI fingerprints for existing programs are unchanged.

## Depends on

- The Map and Set builtin types and layouts from
  [`docs/plans/map-and-set.md`](../plans/map-and-set.md).
- Existing schema boundary support for lists, records and unions; see the
  [platform unions tasks](README.md#platform-unions-and-the-tea-ui-performance-work).
