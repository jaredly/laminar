# Platform split: manifest, link, check, project; compatibility-based requirements

Status: complete. Implements step 9 of [tech-debt spike §10.4](../spikes/tech-debt.md)
(findings in §6.1–§6.3). Builds on [graph-first-checking.md](graph-first-checking.md) (the
`SplitOptions` = graph/check/authority split), [phase-owned-caches.md](phase-owned-caches.md),
[boundary-target-registry.md](boundary-target-registry.md) and
[retire-implicit-main.md](retire-implicit-main.md) (all done). The implicit-main prerequisite
named in §6.4 is therefore already met: `src/implicit-main.ts` is gone.

## Problem

`src/platform.ts` (1,419 lines) is the coordinator for turning source + platform package + config
into a checked, lowered application. It mixes:

- manifest parsing and adapter selection: `loadPlatformConfig` (:253), `selectPlatformAdapter` (:407);
- module/authority option construction: `platformModuleOptions` (:453);
- requirement checking and uncaught-`main` analysis: `checkPlatformApplication` (:648), `uncaughtMain` (:581);
- link text helpers: `importInsertionPoint`, `headerItems` (:749, :771), duplicated in part by
  `linkApplication` in `platform-project.ts:310`;
- `preparePlatformProject` (:823–:1419, ~600 lines): contract/config identity checks, module
  inventory, contract-name rewriting, runtime-service resolution, the two-pass check, schema
  derivation, lowering, hosted-operation/entry binding derivation, resource authorization, and
  `BoundarySpec` construction.

Requirement checking is the worst part. For each `value` requirement, `checkPlatformApplication`
appends synthetic declarations to the root text and re-runs `analyzeProgram`, then filters
diagnostics by source offset (`inProbe`). A platform with `n` value requirements runs the graph
`n + 1` times, and twice that when runtime-service slots exist (the whole check repeats at :218).
`uncaughtMain` adds another permissive pass. The result couples platform checking to
`linkStart`/`generatedStart` text offsets and to rewriting `Module.` qualifiers in signature text
with regexes (:1010).

## Target

```
platform/manifest.ts   load + validate contract & config -> LocalPlatform; select adapter
platform/link.ts       link application root: injected imports + wrapper source -> LinkedSource
platform/requirements  compare checked root scope against requirements (no re-check)
platform/check.ts      options assembly, two-pass check, uncaught-main, schema resolution
platform/prepare.ts    thin orchestration of the above + lowering + BoundarySpec
platform-project.ts    stays: Node filesystem, assembly, build, run (already split by §5)
```

`src/platform.ts` becomes a re-export barrel for one phase, then is deleted with callers updated.
Import direction: `manifest` and `link` are pure (no checker, no `boundary/`); `requirements` and
`check` depend on the checker; `prepare` is the only module that also imports `boundary/` and
`typed-ir/`. Existing public names (`preparePlatformProject`, `loadPlatformConfig`,
`selectPlatformAdapter`, `PlatformAdapter`, `LocalPlatform`, `platformModuleOptions`) keep their
signatures through the split, so the 8 test files and `web/bundled-platforms.ts` change only imports.

Requirement checking becomes a query on the checked program:

```ts
interface PlatformRequirementChecker {
    check(checked: CheckedProgram, platform: LocalPlatform, locator: SourceLocator): readonly Diagnostic[];
}
```

For each value requirement the signature is elaborated once into a `Scheme` in the platform
contract's scope, then compared to the root's published scheme using the checker's own
coercion/compatibility code (the same `throws`/effect/ownership coercion the probe exercised by
passing the value to a `(signature) => ()` parameter). No source is synthesized and the graph is
not re-run.

## Design decisions

- **Clean design over compatibility.** Probe text, `inProbe`, and the `generatedStart` filter for
  requirements are deleted, not kept behind a flag. Diagnostic wording may change where the
  new path gives a better location; tests pin the codes (`type-mismatch`, label
  `required <name> interface`), which stay.
- **Compatibility lives in the checker, not in platform code.** Platform code must not re-implement
  unification. Phase 3 adds one exported function on the frontend (`isCompatible(actual, required)`
  returning a structured `Mismatch`) built from the existing `expect`/coercion path in `infer.ts`
  (:712, `coercedThrows` :7933). If the existing path cannot run without an enclosing inference
  session, the minimum viable session is created inside that function, not in platform code.
- **Contract names resolve by scope, not by regex.** The `${Module}\.` -> `PlatformContractN.`
  rewrite goes away: the signature is resolved in the contract's own import scope (the same
  `rootImports` aliases `contractPrefix` creates today), so effect names equal to module names no
  longer need the special-case comment at :1013.
- **`uncaughtMain` keeps its permissive re-check** (it must observe throw coercions at the generated
  driver call) but runs only on the failure path and only when the strict error is entirely in the
  generated call; it is unchanged in this plan except for moving. Replacing it with a direct
  `throws` query on `main`'s scheme is noted as follow-up, not scope.
- **Second-pass check for runtime-service slots stays** (it resolves slot schemes from the first
  pass) but is isolated in `check.ts` as one named step with its own test, instead of a copy of
  the call. Removing the second pass is out of scope.
- **`platform-project.ts` is not restructured here.** It is already the Node/toolchain driver;
  only its `linkApplication` is replaced by `platform/link.ts` so the browser path can share it.
- No new global registries; options are passed explicitly, as in the boundary plans.

## Risks

- Error-quality regressions: requirement mismatches are user-visible. `phase5-requirements.test.ts`
  pins labels; add snapshot-style tests for effect-mismatch, throws-mismatch, arity, polymorphic
  and ownership-mode requirements before changing the mechanism (phase 1).
- Polymorphic requirements: the probe accepted anything the checker would let you pass as that
  parameter type, including instantiation and effect/throws widening. The compatibility function
  must match that direction exactly (actual is a subtype/instance of required), not mere equality.
- The `checked.rootScope.values` entry may be a recovery signature when the root had deferred type
  errors (`typeErrors: 'defer'`); compare only when the definition checked cleanly, else skip.
- Cache keys: `analyzeProgram` is keyed on options; the probe path never populated caches with
  probe text because roots differed. Verify no cache fingerprint changes (`item-cache.ts` consumes
  `preparePlatformProject`'s options) with `test/option-split.test.ts` and `phase5-cache.test.ts`.
- The default platform builds its package in memory (`default-platform.ts`) and sets
  `generatedStart`; it must keep working through `link.ts` and `prepare.ts`.

## Phases

Run targeted tests only (`bun test ./test/<file>.test.ts`); never the full suite. Each phase is one
commit and leaves `bun run typecheck` and `bun run format:check` clean.

### 1. Pin current behavior: simple (complete)

Characterization tests, no source changes. Add to `test/platforms/phase5-requirements.test.ts`
(or a new `platform-requirements-matrix.test.ts`): per requirement shape (value with matching
signature, wrong result type, wrong arity, extra effect, extra throw, narrower effect, polymorphic
signature, module-qualified effect names including a module whose effect shares its name, missing
value, missing type, `derives schema` type). Record code, label and primary source id for each.
Also count `analyzeProgram` invocations for a 3-requirement platform (spy via the
`sessionMemos`/cache test hooks) so phase 4 can assert the drop. Run:
`phase5-requirements`, `phase2`, `effect-identities`, `option-split`.

### 2. Split manifest, link and helpers out of `platform.ts`: simple (complete)

Pure moves into `src/platform/manifest.ts` (`loadPlatformConfig`, `selectPlatformAdapter`, types,
`fail`, `failRequirement`, `duplicateJsonKey`) and `src/platform/link.ts` (`importInsertionPoint`,
`headerItems`, and `linkApplication` from `platform-project.ts`). Keep `src/platform.ts`
re-exporting everything. No behavior change. Run the phase 1 tests plus `default-platform`,
`web-platforms`, and `platform-project` callers.

### 3. Checker compatibility query: complex (complete)

Add the frontend function described under Design decisions, with unit tests directly against
`checkSource` fixtures (matching, narrower/wider effects and throws, arity, polymorphism, ownership
modes, resource types). Do not touch platform code yet. Reuse the existing mismatch machinery
(`src/frontend/mismatch.ts`) for the reported reason so messages stay consistent with ordinary
call-argument errors. The signature text must be elaborated through the same annotation path as a
declaration signature, in a scope that sees contract aliases.

**API added (for phase 4).**

- `isCompatible(actual: Scheme, required: Scheme, options?: CompatibilityOptions): Compatibility`
  in `src/frontend/compatibility.ts`. `Compatibility` is `{ compatible: true }` or
  `{ compatible: false; error: TypeDiagnostic; mismatch?: Mismatch }`; `error.code` is the code
  an ordinary bad call argument would have (`type-mismatch`, `arity-mismatch`, `mode-mismatch`,
  `throws-mismatch`, `undeclared-effect`, ...) and `error.message` is built with
  `explainMismatch` ("the definition must be `X`, but it is `Y`. They differ in ..."). Phase 4
  maps it to a `Diagnostic` with `typeDiagnostic(source, error)` and replaces the primary mark
  with the `required <name> interface` label; the `loc` in `error` is meaningless. Options:
  `linearTypes` (dual mode), `allowEntryThrows` (defer mode, enables the `coercedThrows`
  widening), `types` (`checked.root.interface.types`). It runs `Inferencer.acceptsAsArgument`
  (`infer.ts`), which replays what the probe's call `f(main)` did: read the name as a value
  (`widen`, `convert`, `relaxEffects`), fit it to the parameter (`argumentType`, `coercedThrows`),
  unify, and settle effects, conversions and bounds. The required type is instantiated as the
  parameter of a callee, not as a top-level function, so effect limits stay the callee's.
- `UnitAnalysis.elaborateSignature(signature: string): Scheme`, i.e. `checked.root.elaborateSignature(text)`
  (`src/frontend/unit-check.ts`, backed by `Checker.signatureScheme` in `check.ts`). It elaborates
  `signatureOf :: (<text>) => ()` appended to the unit's items through the same
  `prepareFile`/`transform`/scope as the unit itself, then `recoverySignature`, and returns the
  scheme of the parameter. It therefore sees the root's own types and the injected
  `PlatformContractN` aliases, which removes the `Module.` regex rewrite. It defines nothing; a
  bad signature throws a `TypeDiagnostic` whose `loc` counts from the start of `text`.
- The actual scheme is `checked.root.interface.values` entry whose `definition` equals
  `checked.rootScope.values.get(name)`. Phase 4 must skip the comparison when the root has
  deferred errors (see Risks): a signature naming a type that failed to define reports
  `unknown-type` where the probe was silent.
- Known semantic carry-overs (kept to match the probe, pinned in
  `test/frontend-compatibility.test.ts`): variables of `required` are flexible (`(a) => a` accepts
  `(x: Int) => Int`), extra effects or thrown errors on the actual are accepted when the
  requirement lists none, and `(~Token) => ()` against an owned linear parameter is a
  `mode-mismatch`.

### 4. Replace probe requirement checking: complex (complete)

Create `src/platform/requirements.ts` implementing `PlatformRequirementChecker` on top of phase 3.
In `checkPlatformApplication`: delete `compare`, `inProbe`, `reportMismatch`, the dependency
interface map and the per-requirement `analyzeProgram`. Keep the missing-requirement loop (it is
already a scope lookup). Remove the signature `Module.` regex rewrite in `preparePlatformProject`
once signatures resolve in contract scope. Phase 1 matrix must pass unchanged except for noted
wording; assert the new analyze count is 1 (2 with runtime-service slots) instead of `1 + n`.
Run: `phase5-requirements`, `phase2`, `effect-identities`, `phase5-cache`, `option-split`,
`phase6-extensibility`.

**As built.** `platformRequirementChecker({ root, allowEntryThrows, contractAliases }).check(checked,
platform)` returns diagnostics (no `SourceLocator`: the mark is the definition's `loc`).
`elaborateSignature(signature, qualifiers?)` gained `qualifiers`, a module-name -> scope-alias map
(`Clock` -> `PlatformContract0`) applied to the parsed signature with the checker's own
`resolveType`, so a contract's `Module.Name` spellings resolve to the injected aliases without
touching text. It also finds its own declaration by name, since `derive schema` expansion appends
items after it. A root with deferred errors skips every comparison.

### 5. Extract check orchestration: simple (complete)

Move `checkPlatformApplication`, `uncaughtMain`, `applicationTypeLocation`, and the runtime-service
resolution + two-pass block of `preparePlatformProject` into `src/platform/check.ts` with named
functions (`resolveRuntimeServices`, `checkWithSlots`). Pure restructure; `preparePlatformProject`
calls them. Run the phase 1 tests plus `runtime-services`, `allow-toplevel-errors`.

**As built.** `src/platform/check.ts` holds `checkPlatformApplication` (re-exported from
`src/platform.ts`), `applicationTypeLocation`, `uncaughtMain`, `resolveRuntimeServices(config,
runtimeTable, dual, modules, extras)` (operation/effect lookup and compiler slot bindings), and
`checkWithSlots` (the first check, then the scheme-resolved second check when there are slots).
One ordering change: `runtimeAuthority` construction now runs after both passes rather than between
them, so its `hostedDeclarations` come from the final check. The two passes yield the same
declarations; only a program that fails both the runtime-authority and the second pass reports
a different one first.

### 6. Extract prepare orchestration: complex (complete)

Split the remainder of `preparePlatformProject` into `src/platform/prepare.ts` plus helpers:
contract/config identity validation (to `manifest.ts`), module inventory and rootImports
construction, schema requirement resolution, hosted operation/entry binding derivation
(`deriveBindings`), resource authorization (`authorizedResources`), and `BoundarySpec`
construction. The result type keeps its fields. Delete `src/platform.ts`, update imports in
`src/platform-project.ts`, `src/default-platform.ts`, `src/item-cache.ts`, `web/bundled-platforms.ts`
and the 8 test files. Run: `phase2`, `phase5-resources`, `retained-values`, `emit`, `resources`,
`hosted-signatures`, `default-platform`, `web-platforms`; preview `bun run test:changed --dry-run`
and pick a filtered backend tier if it selects the full suite.

**As built.** `src/platform.ts` is deleted and every importer points at the owning module
(`manifest.ts`, `link.ts`, `check.ts`, `module-options.ts`, `prepare.ts`). `prepare.ts` (168 lines)
holds `PlatformProjectInput` and `preparePlatformProject`, which now only sequences the steps; its
result keeps every field. Helpers: `contract.ts` (`resolvePlatformContract`: app header, package
path, contract headers, config identity, inventories, derivations), `module-options.ts`
(`platformModuleOptions`), `inventory.ts` (`platformGraph`: module authority, inventory sources,
`rootImports`, contract aliases), `schemas.ts` (`resolveSchemaRequirements`), `bindings.ts`
(`hostedOperations`, `runtimeAuthorityFor`, `deriveBindings`, `authorizedResources`) and
`boundary-spec.ts` (`boundarySpec`, with the entry-policy check). Deviations: contract/config
identity validation lives in `contract.ts`, not `manifest.ts`, because it needs `headerItems` from
`link.ts`, which already imports `manifest.ts` (a cycle); `defaultPlatformId`, `defaultPlatformRoot`
and `defaultPlatformAlias` moved into `manifest.ts`. `test:changed --dry-run` selected nothing, so
only the targeted tests ran; the largest file in `src/platform/` is `manifest.ts` (397 lines).

### 7. Close out (complete): simple

Remove stale comments naming the probe, update `docs/architecture.md` and
`docs/platform-author-guide.md` references to `platform.ts`, mark this plan complete, update the
spike's step 9 row (done + link), and move this plan to `docs/done/`. Add a `dependency-cruiser`
style assertion only if a dependency-boundary test already exists; otherwise defer to step 13.

**As built.** Stale probe comments and test titles are reworded (`src/document-cells.ts`,
`src/platform-project.ts`, `test/entry.test.ts`, `test/frontend-compatibility.test.ts`,
`test/web-platforms.test.ts`, `test/item-tiers.test.ts`, `test/platforms/platform-requirements-matrix.test.ts`).
Neither `docs/architecture.md` nor `docs/platform-author-guide.md` named `src/platform.ts`, so they
needed no edit. A dependency-boundary test does exist (`test/platforms/phase6-distribution.test.ts`,
"compiler core stays free of filesystem and network access"); its core entry list named
`platform.ts`, which phase 6 had deleted, so the entry is now `platform/prepare.ts`. The step 9 row
of the spike and its §10.4 link point here.

## Done when

- `src/platform.ts` is gone; no file in `src/platform/` exceeds ~500 lines.
- Value requirements are checked without synthesizing source or re-running `analyzeProgram`.
- No `inProbe`, probe prefix, or module-qualifier regex remains.
- The phase 1 matrix passes; analyze count per platform check is 1 (2 with runtime slots).
- `bun run typecheck`, `bun run format:check`, and the targeted tests above pass.
