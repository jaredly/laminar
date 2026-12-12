# Stage 1 results: versioned reference interface planning

Status: complete, 2026-12-12. Implements "1. Add versioned reference interface planning" of
[platform-retained-value-bindings.md](platform-retained-value-bindings.md). ABI 3 is accepted by
validation on `ts-node` and `ts-browser`, the reference interface is planned, and fingerprints and
the generator version move. Nothing is emitted yet: `emitBoundary` refuses an ABI 3 boundary
("not implemented yet") rather than generating the ABI 1/2 conversions under an ABI 3 label.
Tests: `test/boundary/retained-values.test.ts` (48 tests).

```sh
bun test ./test/boundary/retained-values.test.ts
```

## What changed

| Area | Change |
| --- | --- |
| `src/boundary/types.ts` | `SUPPORTED_ABI_VERSIONS` is `[1, 2, 3]`; `REFERENCE_ABI_VERSION`, `isReferenceAbi`, `isTsProfile`, `abiAvailableOnProfile`. `DEFAULT_GENERATOR_VERSION` 4 to 5. `BoundaryConventions` gains `representation`, `ownedArguments` and (ABI 3 only) `reference: {layoutVersion, helperApiVersion}`; `inputs`, `outputs` and `copies` become per-ABI. `REFERENCE_CONVENTIONS`; `conventionsFor(profile, entryPolicy, abiVersion)`. Wire shapes `tuple`, `vector`, `opaque`, produced only for ABI 3. |
| `src/boundary/validate.ts`, `src/platform.ts` | ABI 3 off the TS profiles is `boundary/unsupported-abi` (validation) and `abi-version` (platform adapter selection), with a message naming the profile. The reference policy flag reaches the transfer checks. An ABI 3 wrapper that can throw is `boundary/wrapper-throws`. |
| `src/boundary/transfer.ts` | Under the reference policy: non-empty tuples (items at `item <n>`), `Vector(t)` as its own `vector` node (its container is part of the identity; no per-position `containers`), declared opaque nominals as `opaque` nodes (identity is the type key, so `Box(Int)` and `Box(String)` differ). Everything else, including every ABI 1/2 refusal, is unchanged. |
| `src/backend/boundary-plan.ts`, `src/boundary/emit/plan.ts` | `ReferenceBoundaryPlan` and `planReferenceBoundary(boundary)` beside the wire plans. `planTsBoundary` and `compileBoundary` throw for ABI 3; the copy planner refuses reference shapes. |
| `src/boundary/fingerprint.ts` | Canonical shapes for the new nodes; conventions add `representation`, `ownedArguments` and the `reference` versions to every fingerprint. |

## The reference plan

A plan is position independent: it depends only on the checked type. That removes everything the
wire plan needs to expand a recursive nominal once and to remember a list's container per position.

- **Uses** (`ReferenceTypePlan`): scalars, `bytes` (the runtime `Vector` of numbers, not a
  `Uint8Array`), `resource`, `tuple` (a JS array), structural `record` and `union`, `list`,
  `vector`, and `named`. A declared nominal (record, sum including `Option`, opaque) is always a
  `named` use carrying its fingerprint. Recursion can only pass through a nominal, so a plan walk
  never expands a type below itself and `Node(Msg)` is one declaration.
- **Declarations** (`ReferenceDeclarationPlan`): `record` (boxed under a case named like the
  type: `tag` is the nominal name; fields in checked field order), `union` (cases in canonical
  case-name order, each with its runtime `tag`, which is the case name and never a numbered public
  discriminator), `opaque` (identity only: no fields or cases are published). `recursive` is set
  for types on a cycle. The table is sorted by nominal name then fingerprint, so it does not depend
  on the order signatures were validated in.
- **Signatures**: every parameter and the result carry `mode` (`shared`, `owned`, `borrowed`, the
  validated `OwnershipModel`) with their plan, plus checked-error payload plans by reference.
  Exports and hosts keep the validated order.
- Distinct nominals with one layout (`Id` and `Tag`), `List(t)` versus `Vector(t)`, and
  `Option(Int)` versus `Option(String)` have distinct fingerprints and declarations.

## Behavior table updates (against the stage-0 table)

| Signature | ABI 1/2 (unchanged) | ABI 3 plan |
| --- | --- | --- |
| Non-empty tuple | `boundary/unsupported-tuple` | admitted: `tuple` of plans |
| `Vector(t)` / `List(t)` | one wire `list`, container per position | `vector` / `list`, distinct types |
| `Vector(U8)` | `bytes` (a `Uint8Array` copy) | `bytes` (the runtime `Vector`) |
| Declared opaque nominal | `boundary/opaque-transfer` | admitted as a `named` opaque, layout unpublished |
| `Char` | `boundary/unsupported-type` | **still `boundary/unsupported-type`** |
| Borrowed non-resource lens, owned lens, lens result | `boundary/lens` | `boundary/lens` (stage 3 may bridge call-scoped flows) |
| Function value, generic, dependency row | `boundary/function-field`, `unresolved-parameter`, `wrapper-needs` | same |
| Owned resource at a wrapper, nested resource | `boundary/resource-placement` | same |
| Wrapper that can throw | validation accepts, the TS backend raises `ts-export` at emit | `boundary/wrapper-throws` at validation (the backend check stays as the backstop) |
| ABI 3 off the TS profiles | n/a | `boundary/unsupported-abi` / platform `abi-version` |

The two rejection layers stay consistent: every row the TS backend (`ts-export`) refuses for a
wrapper is either refused by the validator under ABI 3 or was already refused (lens, resource,
function, generic, dependencies); the one that was late, a throwing wrapper, is now early too.

## Fingerprints and the generator version

The generator version is 5, so every ABI 1/2 fingerprint and build key changes once (a cached build
is rebuilt) and tests that pin them were updated (`unions.test.ts`, the contract and recursive
snapshots, `ts-lists`, `ts-unions`, `fingerprint`). Besides the version, the conventions metadata
no longer claims every ABI deep-copies: `representation`, `ownedArguments` and, for ABI 3, the
runtime layout and helper API versions are fingerprinted. Nominal identities and the runtime
container are part of the wire node ids, as before. Snapshot formats and schema fingerprints are
untouched.

## Decisions and deviations

- **Tuples are admitted for ABI 3; Char is not.** The plan table listed tuples and not Char, so the
  table stays as written and Char is added to the rejected list above.
- **Owned arguments transfer.** The conventions record `ownedArguments: 'transfer'` for ABI 3
  (`'defensive-copy'` for ABI 1/2). This is a behavior change for hosts, documented in the
  conventions and fingerprint, not in code yet; stage 2 declarations and generated comments must
  state it.
- **Aggregate lenses are not planned yet.** The plan's "flow/lens parameter" row needs stage 3's
  call-scoped bridge. Planning keeps `shared`, `owned` and the `borrowed` `~Resource` modes and
  leaves `boundary/lens` for the rest, so nothing is promised that no stage can lower.
- **Emission refuses ABI 3** until stage 2. A platform can already name `abiVersion: 3` on a TS
  adapter and pass validation; building it fails with an explicit error. Stage 4/5 own
  platform-project assembly.
- **One shared wire graph.** The reference plan reuses the graph and its identity machinery
  (`WireShape` gained three ABI 3 shapes) instead of a second discovery pass; the shapes are never
  produced for ABI 1/2, and the copy planners throw if handed one.

## Open for later stages

- Naming `named` uses readably (two instantiations of one nominal share `nominal`; stage 2 needs
  deterministic collision handling from `fingerprint`).
- Scalar runtime representation under `ints: 'exact'` (`Int`/`U64` as bigint) is not in the plan;
  stage 2 reads it from the emitter, not from the wire kind.
- Whether `LaminarThrow` payload conversion for an undeclared host error tag (silent fall-through
  today) gets a decision in stage 3.
- `docs/host-bindings-api.md` describes the validator for ABI 1 only; stage 6 updates the public
  docs.
