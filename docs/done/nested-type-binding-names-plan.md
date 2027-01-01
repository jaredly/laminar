# Readable names for nested boundary types

Implements [Readable generated names for nested boundary types](../done/tasks/nested-type-binding-names.md).

## Design decisions

- **Names come from the checked program, not from hashes.** Build a source-name table in the
  boundary plan from declared `type` and `alias` names in the checked module graph, keyed by wire
  fingerprint. Use `nominalId` on nominal record/union wire shapes and `TypedProgram.typeAliases`
  where they already carry names, and extend the plan input so aliases that share a structural
  shape (such as `alias Db.Value`) also reach the table. Qualified source names are
  `Module.Name` (for example `Json.Member`, `Db.Value`, `Db.Error`).
- **One canonical declaration per fingerprint, aliases for other source names.** If several source
  names map to the same structural fingerprint, choose the nominal declaration if there is one,
  otherwise the lexicographically first qualified name; that name owns the generated type and
  helpers. Emit the remaining source names as plain language-level type aliases to the canonical
  name (documented as having no helpers of their own). Anonymous shapes with no source name keep
  the existing fingerprint names.
- **Top-level signature aliases use declared names too.** A union at a top-level parameter or
  result uses its declared name when it has one; only unnamed structural unions keep the
  signature-local `<Base>Arg<i>`/`<Base>Result` alias. This removes two naming schemes in favour of
  one and updates the example hosts that relied on the old spelling.
- **Backend spelling and collision handling.** Shared code in `src/backend/boundary-wire.ts`
  derives the canonical identifier per backend: `Json.Member` → `JsonMember` in Go and TypeScript,
  `JsonMember`-style C spelling with the existing prefix rules. Names are claimed against the
  backend's reserved set (language keywords, runtime helpers, generated member names), with a
  deterministic module-qualified suffix when two modules collide. Names never enter fingerprints or
  ABI layout.
- **Scope: all three emitted targets, Go first.** The naming table is shared; Go proves it against
  go-chat's `Db.Value` and `Json.Member`, then C and TypeScript consume the same table. Field names
  (`F_6b6579`) and error-row helper spelling beyond the type itself are out of scope unless the
  table makes them trivial.

## Phase 1 — Shared source-name table in boundary plans (complex) — complete

- Extend the boundary plan's input with source names per wire fingerprint (from nominal shapes,
  type aliases and type declarations in the checked graph), and add canonical-name selection and a
  deterministic collision policy shared by backends.
- Carry the readable name on `WireRecordPlan`, `WireUnionPlan` and `BoundaryErrorPlan` in
  `src/boundary/emit/wire-plan.ts`, `src/backend/boundary-plan.ts` and `src/boundary/types.ts`
  without changing fingerprints, field order or wire layout.
- Unit-test the naming table: nested record/union, alias of a structural shape, recursive types,
  identical shapes with different names, module collisions, keywords and reserved helper names.
- Add a snapshot test proving wire fingerprints and layouts for existing fixtures are unchanged.

Delivered: `ValidatedBoundary.sourceNames` (`src/boundary/source-names.ts`), `sourceNames` on
record, union and error plans, and `claimTypeNames` in `src/backend/boundary-wire.ts`. Emitters
do not use them yet. Generic nominals get no name of their own (an alias of one instantiation
does), and an error row whose name a union or record holds is `<Name>Row`.

## Phase 2 — Go emitter and go-chat host (complex) — complete

- Update the Go boundary emitter (`src/backends/go/boundary-*.ts`) to declare nested named records
  as readable type aliases, nested named unions with readable constructors/tags/`is`/`get` helpers,
  and checked-error rows with readable names. Use the canonical name throughout signatures, helpers
  and recursion references; keep mapped field names unchanged.
- Replace `claimAliases` usage for named unions with the shared table, keeping signature-local
  aliases only for anonymous unions and preserving collision rejection for derived helper names.
- Update Go golden snapshots and example hosts in the repo, then migrate go-chat: delete
  `platform/host/go/names.go`, update `db.go`, `json.go` and `main.go` to use the generated names,
  keep the quick-value/constructor calls reading naturally, and check the Go build and
  `bun test ./test/platforms/go-chat.test.ts`.

Delivered: `GoBoundaryOptions.typeNames` and `takenNames` (the lowerer's own names avoid the
latter). go-chat has no `json.go`; `db.go` and `main.go` were migrated. The go-chat test was not
run (`go vet` of the migrated host passes).

## Phase 3 — C and TypeScript emitters (simple) — complete

- Switch the C and TypeScript boundary emitters to the same shared names and spelling rules for
  nested records, nested unions and error rows, updating their golden snapshots and any example
  hosts that name nested types.
- Add backend tests for keyword avoidance, module collisions and unchanged ABI fingerprints.
- Document generated naming (qualified source names, collision suffixes, canonical-name aliases) in
  the platform-author guide.

Delivered: the C and TypeScript emitters declare named records, unions and error rows under their
claimed names (`claimTypeNames('c' | 'ts')`, claimed after every signature, with signature-local
aliases only for unnamed unions). `cWireType` is shared in `src/boundary/emit/wire-plan.ts`, and
`cDeclaredType`/`tsDeclaredType` in `boundary-wire.ts` resolve a fingerprint to its name. Deviations:
the copy-ABI TypeScript emitter declares every record with a name (not only recursive ones) as an
exported alias; TypeScript declares no checked-error rows, so no error names are claimed there; the
TypeScript reserved list gained the runtime names the program imports (`Vector`, `LifecycleError`,
`HashMap`, and others); the ABI 3 reference interface is unchanged. The example C hosts
(`image-draw`, phase6-stage0) use the new names. Test expectations for the recursive, union and
C/TS header tests were moved to declared names. The `recursive-plan.test.ts` snapshot and the C and
TypeScript declaration tests in `type-names.test.ts` were added afterwards. The C ASan and
TypeScript driver tests cannot run on this Windows host.

## Verification

Run `bun test ./test/platforms/go-chat.test.ts`, the boundary conformance tests for Go, C and
TypeScript, and focused golden tests for the emitters. Confirm `names.go` is gone and that a change
to `Db.Value` or `Json.Member` no longer requires copying a hash into host code.

Outcome (2026-12-31): `names.go` is gone, typecheck passes and the naming tests pass.
`go-chat.test.ts` was not run, and the full boundary conformance suites were not run to completion.
Go host code was checked by building or vetting, with little runtime coverage on Windows.
