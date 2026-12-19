# Remove the Emscripten targets and make profiles the recipe discriminator

Status: complete.

Delete `emscripten-node` and `wasm-browser`, then collapse the remaining recipe
kinds into `BoundaryProfile`. After the deletion the two lists are 1:1, so a second
`AssemblyRecipe['kind']` list is redundant; `profile` becomes the discriminant.

## Design decisions

- No compatibility shims: remove `--target wasm32` / `--target wasm-browser`,
  `wasm32Emscripten`, the `emscripten` compiler/runtimes, `wasm-browser` recipe kind,
  `stackBytes` and `LM_WASM_RECURSIVE_STACK_BYTES`. Stored recipes/caches need no
  migration; recipe bytes and cache keys change and old caches miss.
- Drop `image-draw`'s `wasm-browser` adapter and its C/JS host; `ts-browser` remains
  the browser adapter. Keep the C backend for `c-native`.
- Keep direct Wasm's profile/target names (`wasm-direct-node`, `wasm-direct-browser`,
  `--target wasm`, `--target wasm-direct-browser`). Its `wasmTarget` runtime spelling
  `wasm-browser` (playground web) is a different namespace; leave or rename it in the
  same cleanup only if it does not sprawl.
- `AssemblyRecipe` becomes a union discriminated by `profile`; delete `kind` from
  emitted recipes and switch assembly/recipe consumers to `profile`. Update the
  follow-up [boundary-assembly-drivers.md](../plans/boundary-assembly-drivers.md) to key
  drivers by profile.

## Phases

### 1. Remove the Emscripten profiles at the core — complex (complete)
Drop `emscripten-node` and `wasm-browser` from `BoundaryProfile`, predicates, target
types/validation (`wasm32Emscripten`, `emscripten` compiler and runtimes), C target
profiles, `validate.ts`/`bindings.ts` rules, `AssemblyWasmBrowserSection` and manifest
parsing, `stackBytes`, and the `wasm-browser` recipe variant. Keep `c-native` C
emission intact.

### 2. Remove Emscripten assembly and build paths — simple (complete)
Delete `invokeEmscripten`, `WASM_BROWSER_FLAGS`, `copyBrowserHost`,
`recordEmscriptenOutputs`, Emscripten fingerprint flags/env, the `emcc` toolchain
probe, `build.ts`'s `wasm` branch, and wasm-browser staging/recording branches in
`assemble.ts`/`toolchain.ts`/`manifest.ts`.

### 3. Remove web, platform, example and CI surface — simple (complete)
Remove `emscripten-node`/`wasm-browser` adapters from `default-platform*.ts` and
`platform-target.ts`; remove `c-wasm32` from `web/backends.ts` and `web/platform-emit.ts`;
drop `image-draw`'s `wasm-browser` adapter, host dir and bundled manifest entry; remove
Emscripten jobs/lanes from `.github/workflows/backend.yml` and the wasm-browser cases in
`phase5-browser`, `phase5-conformance`, `image-draw-corpus`, conformance and
`print-concrete` tests. Update docs (`wasm-backend.md`, `platform-author-guide.md`,
`architecture.md`) and `examples/platforms/image-draw/Readme.md`.

### 4. Make `profile` the only recipe discriminator — complex (complete)
Rewrite `AssemblyRecipe` as a per-profile union with no `kind`; update C/Go/Wasm/TS
boundary targets, `platform-generated.ts`, assembly switches, `recipe.kind` assertions
and golden snapshots. Remove duplicate section/kind spellings where the profile already
says the same thing, and revise [boundary-assembly-drivers.md](boundary-assembly-drivers.md)
to key `AssemblyDriver`s by profile (optional phase 7 gets smaller).

### 5. Verify and close out — simple (complete)
Grep for leftover `emscripten`, `emcc`, `wasm32`, `c-wasm32`, `stackBytes` and
`recipe.kind` references; check tests and docs. Run typecheck, format check, web build,
golden snapshots, boundary/assembly/platform suites and the direct-Wasm Node/browser
tests (toolchain-less lanes always; C/Go/TS lanes where installed). Record that
Emscripten was retired in the tech-debt roadmap, mark the plan complete and move it to
`docs/done/`.

## Done when

- No Emscripten profiles, targets, toolchain, assembly code, web backend, example host
  or CI lane remains, and docs describe only the six slice profiles.
- `BoundaryProfile` and `AssemblyRecipe` share one discriminant; no `recipe.kind` list
  exists.
- Direct Wasm Node/browser tests and the remaining profile suites pass; `web:build` is
  clean.
