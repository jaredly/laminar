# Platform unions 02: boundary payload unions and constructors

Implementation plan for [task 02](../tasks/02-boundary-payload-unions.md), following
[task 01's schema plan](platform-unions-01-derive-schema-lists-and-unions.md).

## Outcome

This declaration must emit and run on C, Go and TypeScript profiles:

```text
hosted lookup :: (String) ={!Read}> [Found(String), Missing]
```

The host constructs either case through generated functions, and can inspect a returned union
without knowing Laminar's internal representation. Support union parameters as well as results,
including unions nested in records, records nested in payloads, and nested nonrecursive unions.
Exercise both hosted operations and exported wrappers in both directions.

## Scope and representation decisions

- Accept closed, nonempty **structural unions**, including all-nullary unions. Every positional
  payload must itself be transferable. Keep nominal sums (`Option` included), lists, general
  vectors, recursive types, callbacks, resources inside payloads, and open unions outside this task.
  Preserve transparent nominal-record support. Nominal sums can later reuse the wire representation
  without making nominal resolution part of this change.
- Generate constructors for union cases only. Record and list constructors are separate work.
- Sort case names with `compareCodePoints` from `src/boundary/fingerprint.ts`, then number them
  starting at one, exactly as checked-error rows do. Zero is invalid. Share the ordering/numbering
  helper with errors while preserving existing error layouts and fingerprints.
- TypeScript's public union is a discriminated object: `{ tag: "Found", items: [value] }` or
  `{ tag: "Missing" }`. Payloads are positional tuples; omit `items` for nullary cases, matching
  the schema plan. Use case names in JS and numeric discriminators in C/Go; document the mapping.
  This public form must be explicitly converted to/from the backend representation.
- C uses a tagged struct with a `uint32_t tag` and a C union of per-case payload structs, following
  the error-row layout. Go uses a struct with `Case uint32` and typed per-case payload fields,
  following its error-row layout. Inactive storage is ignored; constructors initialize it to zero.
- Constructors only assemble values. They do not allocate, copy borrowed buffers, or create owners.
  Existing call-boundary copies and outcome owners govern payload lifetime. Inspection borrows
  payload data for the lifetime of the inspected value and its owner.
- Make this an additive data-only transfer feature for ABI 1 and ABI 2. Preserve existing wire
  identities/layouts. Advance the generator version for changed generated APIs and ensure cache
  keys include it; no binding-file schema change is needed. If implementation reveals an existing
  ABI incompatibility, resolve versioning before publishing the layout.

## Current implementation points

- `src/boundary/types.ts`: `WireShape` has no union. Graph order is documented as record-first;
  it needs to describe all aggregate dependencies.
- `src/boundary/transfer.ts`: `resolveValue` rejects structural unions. `resolveErrors` already
  sorts case names and recursively resolves positional payloads. `WireGraphBuilder` deduplicates
  records by canonical shape and emits dependencies before their users.
- `src/boundary/fingerprint.ts`: `canonicalWire` serializes record fields, but other shapes only
  by tag. Union case names, discriminators and payload references must be serialized explicitly.
- `src/backend/boundary-plan.ts` and `src/boundary/emit/plan.ts`: marshalling plans distinguish
  scalars from records. `WirePlans.records()` alone cannot order mutually nested records/unions.
  `wireFingerprint` and the byte-layout discovery walk also need union traversal.
- `src/boundary/emit/{c,go}.ts` publish foreign types. The actual conversions live in
  `src/backends/{c,go}/lower.ts`; editing only the binding emitters is insufficient.
- `src/boundary/emit/index.ts` passes host imports and export identities to `lowerTs`, then stages
  `laminar_generated/program.ts`. It currently passes no wire graph to the TypeScript lowerer.
  Add boundary-specific metadata rather than changing every ordinary TypeScript module export.
- `test/platforms/phase6-extensibility.test.ts` rejects union parameters and results in the current
  compiler matrix. A separate section builds a historical compiler and verifies its rejection;
  that historical expectation remains valid.

## Stage 1: wire graph, validation and fingerprints

1. Add a union shape with `cases: { name; discriminator; payload: WireTypeId[] }[]`. Reuse a
   neutral case metadata type for value unions and errors where useful; keep their meanings distinct.
   Update scalar-only exclusions so a union cannot accidentally be built as a scalar.
2. Resolve `SemanticType`'s union row as a closed record of tuple payloads. Reject unresolved/open
   rows, empty unions and malformed payload rows with field-qualified diagnostics. Resolve each
   item at a path such as `result.case "Found".payload 0`, retaining the current nominal recursion
   state and passing `allowResource = false`. Continue reporting independent payload diagnostics.
3. Build deterministic union IDs from the shape kind, sorted case names, discriminators and ordered
   payload IDs. Preserve record field order and nominal-record identities. Insert payload dependencies
   first; deduplicate identical structural unions used by multiple signatures.
4. Extend `canonicalWire`, generated type fingerprints and graph comments for unions. Case source
   order must not affect wire identity; case spelling, arity, payload order and payload types must.
   Do not confuse the ABI fingerprint with the lowering fingerprint: source edits may still change
   the latter even when wire layout is unchanged.

Validation tests: acceptance in parameters/results/nested records/error payloads, nullary and
multi-payload cases, nested unions; precise failures for open/empty rows, unsupported payloads,
recursive payloads and resource placement. Existing rejected nominal collections stay rejected.
Fingerprint tests cover source reordering, changed case data, deduplication, Unicode case ordering,
and unchanged identities for preexisting scalar/record/error shapes.

## Stage 2: shared marshalling plan and generated API

1. Extend `WireValuePlan` with a union branch containing its fingerprint and planned cases. Replace
   record-only declaration collection with one dependency-ordered aggregate sequence, so both
   record-of-union and union-of-record compile. Keep distinct checked-error declarations afterward.
2. Audit all plan consumers, foreign type spellings, argument passing, recursive byte-layout
   discovery, and error-payload walks. A `Vector(U8)` inside a union must discover the same concrete
   bytes layout as a top-level byte value.
3. Map public cases to concrete backend cases **by name**, never by their position in either array.
   Internal tag numbering, nullary erasure and single-/multi-item payload layouts are backend details;
   they need not equal the public one-based numbering.
4. Publish a collision-safe constructor namespace per wire union: for example
   `lm_u_<fingerprint>_Found(v)` / `..._Missing()` in C,
   `LmU_<fingerprint>_Found(v)` in Go, and a TypeScript namespace/object exposing `Found(v)` and
   `Missing()`. Encode case names safely in generated identifiers and preserve original names in
   metadata/comments. Reuse the project's generated naming conventions rather than global bare names.
5. Generate named tag constants and per-case inspection helpers in C/Go. An `is` helper checks the
   discriminator; a `get` helper returns success plus typed positional outputs, writing no outputs
   on a mismatch. TypeScript exports the discriminated union type so `switch (value.tag)` narrows
   its tuple payload. Include readable signature-local aliases to the fingerprint-based union API.
   Document concrete spellings with a compiled host example before freezing them.

## Stage 3: C conversions and ownership

- Emit aggregate declarations and `static inline` constructors/accessors in `bindings.h`. Nullary
  payload structs need a reserved byte for strict C11; initialize all constructor storage.
- Extend both conversion directions in `src/backends/c/lower.ts`. Check the incoming tag before
  reading the selected C union member, then recursively validate/copy only active payloads. Convert
  the internal case back to its public discriminator when exporting.
- Preserve borrowed synchronous inputs, deep copies, producer-owned outputs and release callbacks.
  Partial-copy failures clean up allocations. Invalid tags or payloads use the existing
  `invalid-value` fatal path and lifecycle behavior; host output owners are released exactly once
  on both success and validation failure.
- Test string/byte lifetime after the producer releases its outcome, nested allocations, malformed
  active payloads, zero/out-of-range tags, nullary cases and multi-payload cases under the existing
  address/undefined-behavior sanitizers. Never inspect inactive C payload storage.

## Stage 4: Go conversions

- Publish constructors, constants and inspection helpers in the generated bindings package. Return
  typed values and a boolean from getters; inactive fields remain zero and are ignored on input.
- Extend `src/backends/go/lower.ts` to map cases by name and recursively validate/copy active payloads
  in both directions. Preserve existing panic/host-fault classification and instance lifecycle rules.
- Verify byte slices are copied across calls and cannot alias producer storage. Test invalid tags,
  nested unions, nullary/multi-item cases, and unions inside checked-error payloads.

## Stage 5: TypeScript glue and publication

- Add boundary-only wire metadata/options at the `emitBoundary` → `lowerTs` call. Generate public
  union types, constructor namespaces and recursive adapters around hosted calls and exported roots.
  Stage them as a separate generated binding module when needed so the operations module can import
  constructors without importing the program that imports those operations.
- Convert between `{tag, items}` and internal union values explicitly. Validate the case name,
  payload container, exact tuple arity and each payload type before use. Nullary input omits `items`;
  reject malformed extra payloads. Use data-property checks consistent with existing external-value
  validation, including sparse tuples/accessors/cycles where relevant, and copy mutable byte payloads.
- Preserve the TypeScript profile's existing hosted-call, exception and entry-guard behavior; union
  values are ordinary successful data, not `LaminarThrow` exceptions. Sharing the object convention
  does not merge values with the checked-error channel.
- Include generated files in artifact inventories/build inputs and verify host imports from staged
  paths for both Node and browser builds. Check emitted declarations as well as runtime behavior.

## Stage 6: conformance, walkthrough and documentation

Use one small corpus on all six profiles: `c-native`, `go-native`, `ts-node`, `emscripten-node`,
`ts-browser`, `wasm-browser`. Native/Node profiles execute it; browser profiles use the existing
browser conformance harness. Record unavailable toolchains explicitly rather than counting skips
as parity. Shared C or TS generation does not replace checking profile-specific staging.

The corpus must exercise `Found("héllo ✓")` and `Missing()` through generated constructors and host
inspection, union parameters and results in both directions, nesting, multiple positional payloads,
byte payload ownership, and a value union carried inside a checked-error payload. Keep an actual
declared error beside a successful union result to catch confusion between the two tag domains.
Run the native conversion corpus with optimization enabled and disabled.

- Extend `test/boundary/{contracts,fingerprint,emit,conformance}.test.ts` and add focused union
  fixtures/tests if that keeps the corpus readable. Refresh affected generated snapshots only.
- In `test/platforms/phase6-extensibility.test.ts`, move current-compiler union parameter/result
  probes into acceptance coverage and make step 3 run both cases with real hosts. Retain the
  historical `PHASE6_BASE` compiler rejection assertion and update its comment to explain the
  before/after distinction. Keep the `Option`/`List`/general-vector rejection probes.
- Update `examples/platforms/author-walkthrough/step3` and its application/host fixtures as needed
  to demonstrate construction and inspection on each adapter.
- Update `docs/platform-author-guide.md`'s second-boundary narrative and table: closed structural
  unions are supported; nominal sums, lists and recursion remain separate work. Document ordering,
  JS representation, generated API names, ownership and invalid-value behavior. Update walkthrough
  prose that currently calls step 3 unimplementable.

Suggested targeted checks (run newly added test files too):

```sh
bun test test/boundary/contracts.test.ts test/boundary/fingerprint.test.ts test/boundary/emit.test.ts
bun test test/boundary/conformance.test.ts test/boundary/payloadless-errors.test.ts test/boundary/resources.test.ts
bun test test/platforms/phase6-extensibility.test.ts test/platforms/phase5-conformance.test.ts test/platforms/phase5-browser.test.ts
```

## Completion criteria and risks

Complete when the example emits and both cases execute across the profile matrix, hosts use generated
constructors and inspection, current walkthrough expectations are flipped, ownership/invalid-value
tests pass, and the guide describes the implemented contract. Do not advertise support in validation
before every emitter/converter is ready; land the stages together or keep incomplete support gated.

The main risks are assuming public and internal tags coincide, declaring aggregates in an invalid
order, missing bytes hidden inside payloads, releasing a C owner before copying its payload, and a
TypeScript operations/program import cycle. Each has an explicit implementation step and conformance
case above. Keep the wire shape acyclic here; tasks 03 and 04 add lists and recursive references.
