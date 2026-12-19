# Boundary assembly drivers: backends own staging and tools

Status: implemented (2026-12-19). Extracted from optional phase 7 of
[boundary-target-registry.md](boundary-target-registry.md) (tech-debt step 8, §5.2).

## Problem

Boundary emission is now target-neutral behind `BoundaryTarget`, but assembly still switches on
the profile throughout `src/boundary/assemble/`:

- `assemble.ts` switches on `emitted.recipe.profile` / `emitted.profile` for staged host inputs
  (~170 lines), build flags in the assembly fingerprint, untracked-input detection, tool invocation and output
  recording, artifact kind and execution, default toolchain id (~line 1104), and the default
  wasm-direct toolchain identity.
- `toolchain.ts` chooses the compiler command and probe args per profile in
  `localToolchainResolver`, and adds Go-only environment defaults in `sanitizeEnvironment`.
- `manifest.ts` keeps the per-profile assembly declaration rules.

There are about a hundred profile references across those files. Splitting them needs more
than a few shared helpers: staging, fingerprint inputs, toolchain probing, invocation, output
recording and environment setup are interleaved with path safety and caching. That is why phase 7
of the emission plan was deferred here instead of being forced into the `BoundaryTarget` slice.

## Target

```ts
// src/backend/boundary-assemble.ts — backend-neutral driver contract
interface AssemblyDriver {
    readonly profiles: readonly BoundaryProfile[];
    readonly toolFree?: boolean;
    /** Human/toolchain identity when no real probe runs (emission mode). */
    toolName(emitted: EmittedBoundary): string;
    /** Stage declared host inputs and validate their profile-specific rules. */
    stage(emitted: EmittedBoundary, ctx: AssemblyDriverContext): AssemblyStageContribution;
    /** Invoke the selected toolchain, or record why no tool runs. */
    build?(emitted: EmittedBoundary, ctx: AssemblyBuildContext): AssemblyDiagnostic | undefined;
    /** Add files the build produced but the recipe could not enumerate ahead of time. */
    recordOutputs?(emitted: EmittedBoundary, ctx: AssemblyOutputContext): void;
    /** Fingerprint-visible flags and untracked input rules. */
    buildFlags(emitted: EmittedBoundary, options: BuildOptions): readonly string[];
    untrackedInput?(emitted: EmittedBoundary, entry: StagedEntry): boolean;
    /** Environment defaults or special probing for this target's tools. */
    toolchain?(ctx: ToolchainDriverContext): ToolchainContribution;
}
```

- The neutral assembler (`src/boundary/assemble/`) keeps path safety, input materialization
  orchestration, the manifest, cache hit/store, inventory verification, publishing and the
  runner. It looks the driver up by `emitted.recipe.profile` and calls `stage`, `build`,
  `recordOutputs` and the toolchain hooks. No profile switch remains in `assemble.ts` or
  `toolchain.ts` except generic registry lookup.
- Each backend owns its driver next to its `BoundaryTarget`, keyed by profile:
  `backends/c/assembly.ts` covers `c-native`; `backends/go/assembly.ts` covers `go-native`;
  `backends/wasm/assembly.ts` covers `wasm-direct-node` and `wasm-direct-browser`;
  `backends/ts/assembly.ts` covers `ts-node` and `ts-browser`.
- A registry is an explicit parameter, not a global, exactly like `defaultBoundaryTargets`:
  `assembleArtifact(emitted, options, drivers = ...)` stays callable; the composition root
  `src/boundary-targets.ts` builds `defaultAssemblyDrivers` and Node entry points pass it (or a
  default helper wraps the existing signatures). Avoid making the browser graph import Node
  tooling; the drivers only need Node modules at execution time, which the Node assembler already
  imports.
- The recipe is a per-profile union discriminated by `profile` (retire-emscripten-targets phase
  4); drivers key on that profile. Assembly fingerprints, staging paths, inventory bytes and
  artifacts must stay byte-identical through the move, against the phase 1 pins; existing
  assembly and cache tests are the safety net.

## Design decisions

- **Drivers describe, the assembler enforces.** Drivers return staged entries, diagnostics and
  output paths; the neutral assembler still does collision checks, reserved `laminar_generated/`
  checks, symlink rejection, hash verification, atomic publish and cache keys. This keeps the
  path-safety rules in one place and prevents a target from bypassing them.
- **Gather shared helpers only where they are truly neutral.** `diag`, `invocationDiagnostic`,
  `recordTree`, `recordCompiledTree`, `materialize` entry construction and `write` move to a
  small shared module (`src/backend/boundary-assemble.ts`) if more than one driver uses them.
  Target-specific helpers (`invokeC`, `invokeGo`, `invokeTs`, `invokeWasmDirect`) move with
  their driver.
- **Keep the current function signatures at first.** Add the registry parameter as a trailing
  optional/defaulted argument so existing callers and tests do not churn, then remove any
  temporary switch adapters once every profile is registered.
- **Shrink the dependency allowlist.** When this lands, `src/boundary/assemble/` imports no
  backend module; `test/boundary/no-backend-imports.test.ts` removes its `assemble/` allowlist.
- **Readiness gate.** If staging a single driver needs more than the shared helpers above, stop
  and revise this plan rather than threading assembler internals into backends.
- **Phase 2 contract additions.** Preserving current behavior exactly needed a few hooks beyond
  the sketch above, all still neutral descriptions:
  - `stagedPath(emitted, path)` maps emitted paths to staged paths (the Go module nests
    generated files inside its module directory). The assembler still verifies the resulting
    paths and hashes; without this hook the mapping would have to be duplicated assembler-side.
  - `buildFlags` takes a third `state: AssemblyStageState` argument; staging returns `state`
    (currently `{ vendored?: boolean }`, set by the Go module check) so `-mod=vendor` stays a
    driver fact rather than a profile switch in the assembler.
  - `bridgeVersion(emitted)` supplies the profile-specific fingerprint field (the direct Wasm
    private bridge version), leaving no profile switch in `assemble.ts`.
  - `artifactKind(emitted, { browserProduct })` keeps the profile-dependent kind table with the
    driver. The execution descriptor remains assembler-neutral because its current rule depends
    only on mode and recipe output.
  - `toolchainIdentity(emitted)` supplies the deterministic tool-free identity (`laminar-wasm`)
    for built direct-Wasm artifacts; `toolName(emitted)` covers emission mode.
  - `toolchain?(ctx)` is declared for phase 5 (environment defaults and special probing) but not
    yet called by the assembler.
  - The Go `.go`/object-file and C preprocessor untracked-input regexes stay driver hooks; the
    assembler still excludes asset, recipe and binding roles before asking.
- **Phase 4: the registry is a required parameter.** Once every profile had a backend-owned
  driver, the temporary `src/boundary/assemble/drivers.ts` and the assembler's default registry
  were deleted. `assembleArtifact(emitted, options, drivers)` and
  `writeEmittedArtifact(emitted, options, drivers)` now require the registry, like
  `emitBoundary` requires its targets (the clean design wins over keeping the trailing-optional
  signature). Node entry points pass `defaultAssemblyDrivers` from `src/boundary-targets.ts`.
  `assemble/` still imports no backend module and has no profile switch except the
  `localToolchainResolver` / `sanitizeEnvironment` cases that phase 5 moves.
- **Phase 5: toolchain hooks own probes and environment defaults.** `ToolchainRequest` carries
  the selected `driver`, and the neutral `localToolchainResolver` delegates to
  `driver.toolchain?.(ctx).resolve`. `ToolchainContribution.resolve` takes a
  `ToolchainDriverContext` rather than a `ToolchainResolver`, which would recursively contain the
  driver. Drivers build their toolchain with neutral `probeToolchain`, `probe` and
  `fingerprintParts` helpers exported from `toolchain.ts`; C owns compiler selection and the
  darwin SDK probe, Go owns its environment defaults, and TypeScript owns the pinned `tsc`
  invocation through `process.execPath`. The assembler resolves the driver before sanitizing,
  reads `environmentDefaults` from the `toolchain` hook, and passes them to
  `sanitizeEnvironment(supplied, defaults)`, which keeps the neutral allowlist, injection checks,
  scrubbing and fingerprinting but no longer takes a profile. Defaults are applied after
  scrubbing and before fingerprinting, preserving the existing Go environment fingerprint.

## Phases

### 1. Pin assembly output and inventory — simple — complete
Add snapshots/characterization for `writeEmittedArtifact` and `assembleArtifact` across profile
families (emission mode needs no toolchain), covering staged paths, artifact description JSON and
cache fingerprints. Keep them byte-identical through the move.

Run: `bun test ./test/boundary/assemble.test.ts ./test/boundary/cache.test.ts`.

### 2. Introduce the driver contract and registry — complex — complete
Add `src/backend/boundary-assemble.ts` with the neutral types and shared helpers. Convert the
existing in-assembly branches into temporary in-module drivers with bodies moved verbatim (as
phase 3 of the emission plan did). Pass a registry through `assembleInternal`; update
`assembleArtifact`/`writeEmittedArtifact` callers and `src/boundary-targets.ts`. Verify phase 1.

Run: `bun test ./test/boundary/assemble.test.ts ./test/boundary/cache.test.ts`,
`bun run typecheck`.

### 3. Move the C driver — simple — complete
Move C staging, invocation, output recording, flags, untracked input rules and toolchain probe
into `src/backends/c/assembly.ts`; register it for `c-native`.

Run: `bun test ./test/boundary/assemble.test.ts ./test/boundary/native.test.ts`,
`bun run typecheck`.

### 4. Move the Go, direct Wasm and TypeScript drivers — simple (one commit each) — complete
In order: Go (`src/backends/go/assembly.ts`, including Go environment defaults, module staging
and vendor probe), direct Wasm (`src/backends/wasm/assembly.ts`, tool-free identity and launcher
shebang), TypeScript (`src/backends/ts/assembly.ts`, `tsc` invocation and compiled-tree
recording). Each commit registers its driver and removes its old branch; update any importer of
moved helpers and re-run assembly/cache tests. Go/TS lanes require their toolchains; report
skipped lanes.

### 5. Toolchain and environment cleanup — complex — complete
Move per-profile probe logic out of `localToolchainResolver`, and profile-specific environment
defaults out of `sanitizeEnvironment`, into driver hooks. `toolchain.ts` keeps probing primitives,
`runTool`, `sanitizeEnvironment`'s neutral allowlist and `ToolchainError`. Verify sanitizer and
environment diagnostics are unchanged.

Run: `bun test ./test/boundary/assemble.test.ts ./test/boundary/cache.test.ts
./test/boundary/native.test.ts`, `bun run typecheck`.

### 6. Close-out — simple — complete
Remove the `assemble/` allowlist from `test/boundary/no-backend-imports.test.ts`, update
`docs/architecture.md` and `docs/platform-author-guide.md`, mark this plan complete and move it
to `docs/done/`.

Run: `bun test ./test/boundary/no-backend-imports.test.ts ./test/boundary/assemble.test.ts
./test/boundary/cache.test.ts ./test/boundary/emit-golden.test.ts`, `bun run typecheck`,
`bun run format:check`, `bun run web:build`.

## Done when

- `src/boundary/assemble/` imports nothing from `src/backends/`, `src/concrete-ir/`,
  `src/optimized-ir/` or `src/specialize/`, and the allowlist in the dependency test is gone.
- Adding a profile means implementing one `AssemblyDriver` and registering it, with no
  profile switches in `assemble.ts` or `toolchain.ts`.
- Assembly output, fingerprints, cache keys and phase 1's pinned output are byte-identical.
- This plan is moved to `docs/done/`.
