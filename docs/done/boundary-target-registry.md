# Boundary target registry: backends own their boundary emission

Status: implemented (2026-12-18); phases 1–6 shipped, and the optional phase 7 was split into
[boundary-assembly-drivers.md](../plans/boundary-assembly-drivers.md). Independent of steps 6–7;
implements step 8 of [tech-debt spike §10.4](../spikes/tech-debt.md) (§5.2). Coordinate with
[shared-backend-core.md](../plans/shared-backend-core.md): it changes `backends/c` and
`backends/go` lowerers, and this plan only moves boundary-specific files out of
`src/boundary/emit/`.

## Problem

`src/boundary` is supposed to be target-neutral (validation, wire graph, marshalling plans,
assembly recipes), but emission and assembly switch on profile and import every backend.

- `emit/source.ts` imports `lowerC`/`printC`, `lowerGo`/`printGo`, `lowerTs` and the TS
  reference helpers.
- `emit/index.ts` imports `backends/ts/build` (`runtimeSource`), and `backends/wasm/{loader,
  bridge,emit}`. `emitBoundary` (`index.ts:99-367`, 270 lines) is one if/else-if chain over
  four profile families (C, Go, direct Wasm, TS). Each chain builds its files and its recipe.
- `emit/plan.ts` (1,597 lines) imports `optimized-ir/optimize`, `concrete-ir/lower-concrete` and
  the Wasm bridge.
- `emit/c.ts` (543), `emit/go.ts` (398), `emit/ts.ts` (455) and `emit/host-adapter.ts` (87)
  generate target-specific binding text. They already depend only on `src/backend/boundary-*.ts`
  and the `ValidatedBoundary` type, so they are movable as they are.
- `emit/index.ts` reads `browser-host-interpreter.ts` with `readFileSync`, so the "pure" emitter
  needs Node.
- Profile switches are also in `validate.ts` (`:69-160`, `:325-654`), `bindings.ts:28`,
  `assemble/toolchain.ts`, `assemble/manifest.ts`, and `assemble/assemble.ts` (per-recipe
  sections at `:235`, `:374`, `:678`, `:776`, `:962`, and the tool name at `:1104`).

Adding a backend today means touching about eight boundary files, and boundary tests cannot run
without compiling every target.

## Target

```ts
// src/boundary/target.ts — target-neutral, imports no backend
interface BoundaryTarget {
    readonly profiles: readonly BoundaryProfile[];
    /** Source files and the target-specific part of the recipe for a validated boundary. */
    emit(boundary: ValidatedBoundary, ctx: TargetEmitContext): TargetEmission;
}
type TargetEmission = { files: readonly EmittedFile[]; recipe: TargetRecipe };
type BoundaryTargets = ReadonlyMap<BoundaryProfile, BoundaryTarget>;

emitBoundary(boundary, targets: BoundaryTargets, options): EmittedBoundary
```

- Neutral `emitBoundary` still owns what is common: `loweringFingerprint`, `bindings.json`,
  `build/recipe.json`, the inventory, and the shared recipe fields (`schemaVersion`, `targetKey`,
  `abiVersion`, `generatorVersion`, `abiFingerprint`, `assets`, `generated`,
  `additionalFingerprints`). It calls `targets.get(boundary.profile)!.emit(...)`.
- `src/backends/c/boundary.ts`, `go/boundary.ts`, `ts/boundary.ts` and `wasm/boundary.ts` each
  export one `BoundaryTarget` (C covers `c-native`, `emscripten-node` and `wasm-browser`; TS covers
  `ts-node` and `ts-browser`; Wasm covers `wasm-direct-node` and `-browser`).
- A composition module (`src/boundary-targets.ts`, at the same level as `platform-target.ts`)
  builds the default registry. Only it, and the entry points that already know the backends
  (`platform-project.ts`, `web/platform-emit.ts`, `cli/laminar.ts`), import the backend
  boundary modules.

## Design decisions

- **The registry is an explicit parameter**, not a global. It makes `src/boundary` testable with a
  fake target, which is the point of the change. `emitBoundary(boundary, options)` callers in
  `platform-project.ts:550` and about a dozen tests pass `defaultBoundaryTargets`.
- **Targets own the compile step.** `compileBoundary` (optimized IR → concrete IR) and
  `planWasmBoundary` move out of `boundary/emit/plan.ts` into a shared helper under
  `src/backend/` (`boundary-compile.ts`) that targets call. `boundary` stops importing
  `optimized-ir` and `concrete-ir`. The neutral planning functions (`planTsBoundary`,
  `planReferenceBoundary`) go to the backend that uses them. Phase 2 inventories `plan.ts` to
  decide what is neutral; the split line is "needs a lowered program" versus "needs only the
  wire graph".
- **Recipe shape stays as it is.** `AssemblyRecipe` is a union by `kind`; recipes are persisted
  JSON and hashed, so this plan does not change any field. A byte-identical recipe is the test.
- **The host interpreter source is injected.** `TargetEmitContext.hostInterpreterSource()` is
  provided by the composition root, so `boundary` and the TS target no longer `readFileSync`.
  This also resolves the browser-safety claim in `source.ts`'s header.
- **Assembly and validation are a second slice.** Phases 1–6 cover emission. Phase 7 gives each
  target an `AssemblyDriver` (the per-kind sections of `assemble.ts` plus `toolchain.ts`
  requirements). Validation's profile rules (`validate.ts`) are left in place and listed as
  follow-up: they are rules about what the *platform contract* allows per profile, not code
  generation, and would turn into a larger interface than this plan should carry.
- **Enforce the rule.** Phase 6 adds a test that fails if any file under `src/boundary/` (outside
  an explicit allowlist for `assemble/`) imports `src/backends/`, `src/concrete-ir/`,
  `src/optimized-ir/` or `src/specialize/`. This is a slice of the step 13 boundary test and
  should use the same helper if that exists by then.

## Risks

- **Snapshots.** `test/boundary/__snapshots__` covers emitted text; any accidental change shows as
  a diff. That is the safety net, so run those tests on every phase.
- **Cache fingerprints.** `loweringFingerprint` and the recipe feed build-cache keys
  (`assemble/cache.ts`). They must be byte-identical before and after.
- **Vite bundle.** `web/platform-emit.ts` is bundled for the browser. After moving files, run
  `bun run web:build` and confirm no Node-only import (`node:fs`) landed in the browser graph.
- **Concurrent work.** `shared-backend-core.md` slices edit `backends/c/lower.ts` and
  `backends/go/lower.ts`. Moving `emit/c.ts` etc. does not touch them, but rebase carefully.

## Phases

### 1. Pin the current output — simple — complete
Add `test/boundary/emit-golden.test.ts`. For every profile, using fixtures from
`test/boundary/fixture.ts`, record the `EmittedBoundary` summary: inventory (path, role, sha256,
bytes), `loweringFingerprint`, `abiFingerprint` and the full recipe JSON. Cover at least: scalar,
union/list, recursive, hosted-operation and ABI 3 (reference) boundaries. Check in as snapshots.
These must be byte-identical through phase 6.

Run: `bun test ./test/boundary/emit-golden.test.ts ./test/boundary/emit.test.ts`.

### 2. Inventory and split `plan.ts` — simple — complete
No code moves. Write a table in this plan (or a comment atop `plan.ts`) listing each exported
function of `emit/plan.ts` as neutral, TS-only, C/Go-only or Wasm-only, with who calls it.
This decides what phase 4 moves. It is a reading task with a fixed output.

Run: `bun run format:check` (no code changes).

Inventory of `src/boundary/emit/plan.ts` (1,607 lines). "Lowered" = needs a lowered program
(`prepareProgram` + `compileOptimizedConcreteProgram`); "wire" = needs only the wire graph
(`ValidatedBoundary.wireTypes` and the validated entries). The split line for phase 5 is that
column.

#### Exports

| Export | Kind | Target | Needs | Callers |
| --- | --- | --- | --- | --- |
| `planTsBoundary` | function | TS-only (ABI 1/2 copy ABI; rejects ABI 3) | wire | `emit/source.ts:68` (`emitTsBoundarySource`); tests `test/boundary/recursive-plan.test.ts`, `list-plan.test.ts`, `retained-values.test.ts`, `union-plan.test.ts`. Not re-exported from `src/boundary/index.ts`. |
| `planReferenceBoundary` | function | TS-only (ABI 3 reference interface) | wire | `emit/source.ts:53`; re-exported from `src/boundary/index.ts:74`, used by `test/ts/retained-values-calls.test.ts` and `test/ts/retained-values.test.ts`; direct from `test/boundary/retained-values.test.ts`. |
| `compileBoundary` | function | C/Go-only (one plan holds both the C and Go options) | lowered (then wire) | `emit/source.ts:23,32`; `cli/laminar.ts:687`; re-exported from `src/boundary/index.ts:74`; tests `test/boundary/list-plan.test.ts`, `union-plan.test.ts`, `recursive-plan.test.ts`, `emit.test.ts`. |
| `planWasmBoundary` | function | Wasm-only (direct profiles, ABI 1) | lowered (then wire) | `emit/index.ts:236` (direct-Wasm branch); re-exported from `src/boundary/index.ts:74`; tests `test/wasm/{platform,platform-compound,platform-lowering,platform-repeatable}.test.ts`, `recursion-probe.ts`, `test/platforms/wasm-direct-browser.test.ts`. |
| `CompiledBoundary` (type) | type | C/Go-only (plus `optimized`/`concrete` from the shared lowered program) | lowered | Not imported anywhere outside `plan.ts` (callers use `ReturnType<typeof compileBoundary>` in `test/boundary/list-plan.test.ts`). |
| `goWireType`, `goErrorType`, `cErrorType`, `suffixOf`, `utf8Hex`, `goPascal` | re-export (`plan.ts:1176`) | C/Go-only helpers (used inside `compileBoundary`) | n/a (pure) | **No importers.** `emit/go.ts` and `backends/go/lower.ts` define their own local `goWireType`. Phase 5 can drop the re-export; the functions move with the lowered-program pieces. |
| `DIRECT_WIRE_MAX_DEPTH` | const (`= LM_WIRE_MAX_DEPTH`) | Wasm-only | n/a | Not imported anywhere; mentioned only in `docs/wasm-backend.md`. Moves with the Wasm branch or stays as a re-export of `LM_WIRE_MAX_DEPTH`. |

Neutral: nothing in `plan.ts` is target-neutral as written. Every exported function is
profile-specific; `planTsBoundary`/`planReferenceBoundary` are wire-only, the other two need the
lowered program.

#### Private helpers (which side of the split they fall on)

| Helper | Needs | Used by |
| --- | --- | --- |
| `concreteOrder`, `utf8Hex`, `wireFingerprint`, `positional`, `PlanSite`, `PendingDefinition`, `WirePlans` | wire | everything (the wire-graph plan builder) |
| `errorFingerprint`, `errorPlan`, `signaturePlan` | wire | `planTsBoundary`, `compileBoundary`, `planWasmBoundary` |
| `suffixOf`, `unique`, `goPascal`, `goWireType`, `goErrorType`, `cErrorType`, `AliasSite`, `aliasSites`, `claimAliases`, `cDerived`, `goDerived`, `tsDerived`, `reserveUnionNames`, `aliasSuffix` | wire (naming) | `planTsBoundary` (ts/Go-style aliases), `compileBoundary` (C/Go aliases) |
| `ReferencePlans`, `planReferenceBoundary` | wire | TS ABI 3 |
| `LoweredConcreteBoundary`, `wrapperParameters`, `lowerConcreteBoundary`, `findBytesLayout` | lowered | `compileBoundary`, `planWasmBoundary` |
| `CompiledBoundary`, `compileBoundary` | lowered | C/Go |
| `WASM_LAYOUT_KIND`, `concreteFieldLayout`, `vectorElementLayout`, `WasmWireBuild`, `wasmWireValue`, `wasmWireErrors`, `planWasmBoundary`, `DIRECT_WIRE_MAX_DEPTH` | lowered | Wasm direct |

Shared between the lowered-program pieces: `lowerConcreteBoundary` and `WirePlans`/`signaturePlan`
are the common core. `WirePlans`/`signaturePlan`/`wireFingerprint`/`concreteOrder`/`utf8Hex`
(`boundary-plan.ts` types only) are the wire-graph-only half and can stay behind the neutral
`boundary-plan.ts` or move to `src/backend/boundary-plan.ts`; `lowerConcreteBoundary`,
`wrapperParameters`, `findBytesLayout` and the `optimized-ir`/`concrete-ir`/`backends/wasm/bridge`
imports are what phase 5 moves into `src/backend/boundary-compile.ts`.

### 3. Introduce the interface and the neutral driver — complex — complete
Add `src/boundary/target.ts` with the types above. Rewrite `emitBoundary` as the neutral
driver that takes a registry. For now build the registry in `emit/index.ts` itself from small
adapters wrapping the existing four if-branches (each branch body moves verbatim into a function
returning `TargetEmission`). No file leaves `boundary/` yet, so imports are unchanged. Update the
callers to pass a registry. Phase 1's snapshots must not change.

Run: `bun test ./test/boundary/emit-golden.test.ts ./test/boundary/native.test.ts
./test/boundary/ts-recursive.test.ts`, `bun run typecheck`.

### 4. Move target code into the backends — simple (per target; do them one at a time) — complete
In four separate commits, in this order, because each is independent of the next:
1. **Go:** `emit/go.ts` → `backends/go/boundary-bindings.ts`, plus the Go branch and
   `emitGoBoundarySource` → `backends/go/boundary.ts`.
2. **C:** `emit/c.ts` → `backends/c/boundary-bindings.ts`, branch → `backends/c/boundary.ts`.
3. **Wasm direct:** the branch and `planWasmBoundary` → `backends/wasm/boundary.ts`.
4. **TS:** `emit/ts.ts`, `emit/host-adapter.ts`, and the branch (with `emitTsBoundarySource`) →
   `backends/ts/boundary*.ts`. Last, because it has the host-adapter and reference-ABI
   details.

Each commit updates imports (`web/platform-emit.ts`, `cli/laminar.ts`, the boundary tests) and
re-exports nothing from the old path. Phase 1's snapshots stay green after each commit.

Run, per commit: `bun test ./test/boundary/emit-golden.test.ts` plus the target's tests
(`./test/boundary/c-unions.test.ts`, `go-unions.test.ts`, `./test/platforms/wasm-direct-browser.test.ts`,
`./test/boundary/ts-recursive.test.ts`).

### 5. Move the compile step out of `boundary/` — complex — complete
Create `src/backend/boundary-compile.ts` with `compileBoundary` and the pieces of `plan.ts` that
phase 2 marked as needing a lowered program. Neutral wire-graph planning stays in `boundary/` or
moves to `src/backend/boundary-plan.ts`. Targets call the helper. Export `compileBoundary` from
the composition root for `cli/laminar.ts:677` and the plan tests. Inject
`hostInterpreterSource` through `TargetEmitContext`.

Run: `bun test ./test/boundary/list-plan.test.ts ./test/boundary/recursive-plan.test.ts
./test/boundary/emit-golden.test.ts`, then `bun run web:build`.

### 6. Composition root and dependency test — simple — complete
Add `src/boundary-targets.ts` with `defaultBoundaryTargets`; delete the temporary registry in
`emit/index.ts`. Add `test/boundary/no-backend-imports.test.ts` enforcing the import rule from the
design decisions. Update `docs/architecture.md` and `docs/platform-author-guide.md` where they
describe how to add a backend. Add a fake-target test that runs `emitBoundary` with a registry
containing only a stub target, to prove the boundary compiles without backends.

Run: `bun test ./test/boundary/no-backend-imports.test.ts ./test/boundary/emit-golden.test.ts`,
`bun run typecheck`, `bun run format:check`.

### 7. Assembly drivers — complex (optional slice; deferred to [boundary-assembly-drivers.md](../plans/boundary-assembly-drivers.md))
Split `assemble/assemble.ts` and `assemble/toolchain.ts` by recipe kind into
`AssemblyDriver`s owned by each backend (`stage`, `build`, `run`, `tool name`). The neutral
assembler keeps path safety, caching, the manifest and the runner. This depends on how cleanly
phase 3's `TargetRecipe` carries the per-kind inputs; if the drivers need more than a few shared
helpers, stop and write a separate plan.

Run: `bun test ./test/boundary/assemble.test.ts ./test/boundary/cache.test.ts
./test/boundary/native.test.ts` (the native tests need a C compiler and Go; skip lanes the
machine lacks and say so).

## Follow-up

Phase 6 leaves the profile rules in `src/boundary/validate.ts` (and the profile lookup in
`src/boundary/bindings.ts:28`) in place, per the design decisions above: they decide what the
*platform contract* allows per profile, not how code is generated, and moving them would need a
larger interface than this plan carries. `src/boundary/assemble/` keeps its per-recipe switches
until an optional phase 7 gives each target an `AssemblyDriver`; the `assemble/` allowlist in
`test/boundary/no-backend-imports.test.ts` is the marker for that remaining work.

## Done when

- `src/boundary/` imports nothing from `src/backends/`, `concrete-ir`, `optimized-ir` or
  `specialize` (outside the documented `assemble/` allowlist until phase 7).
- Adding a profile means adding one `BoundaryTarget` and registering it, with no switch edits in
  `emit/`.
- Phase 1's golden output is unchanged.
- Follow-up recorded: profile rules in `validate.ts` and `bindings.ts:28`.
- This plan is moved to `docs/done/`.
