# Plan: module-local generated files for platform hosts

Status: proposed.

## Goal

Each host module owns its generated files under `<module>/laminar_generated/`, so TS hosts import
`./laminar_generated/program.js` and direct-Wasm hosts import `./laminar_generated/loader.mjs`.
Go already works this way (`host/go/laminar_generated/bindings`); C profiles are unchanged.
Also add a package script to generate mirrors for all example platforms.

## Design decisions

- `laminar_generated/` becomes module-local in both artifact staging and the in-source mirror for
  `ts-node`, `ts-browser`, `wasm-direct-node`, and `wasm-direct-browser`.
- `EmittedBoundary.files` paths are artifact-relative and include the module prefix
  (`host/ts-browser/laminar_generated/program.ts`). Remove the Go-only staging remap; recipe
  `generated`, `bindings`, and `schema` paths follow the same prefix.
- Schema artifacts gain the selected module prefix in the emitter (the module is the adapter's
  `assembly.module`; the default platform uses its bundled module path).
- In-source placement maps artifact module prefixes to authored module roots (`recipe.inputs.module`),
  so TS/direct-Wasm are identity and Go drops its special case. Writes stay atomic, skip unchanged
  bytes, and remain disabled for locked/installed packages; the default platform stays in-memory.
- `wasm-browser`'s `./program.js` and `./schema/config.js` remain out of scope (Emscripten
  outputs, not `laminar_generated`).
- Multiple applications sharing one host module still last-build-wins; per-host isolation solves
  only the two-hosts problem.

## Phases

1. **Recipe and staging layout** (complex): prefix TS/direct-Wasm generated paths with
   `recipe.module` in `emitBoundary` and schema artifact assembly; update recipe paths and
   `tsconfig` includes; remove Go's `stagedGeneratedPath` special case. Update boundary
   emit/assemble snapshots and tests.
2. **Host imports and default platform** (simple): change all example TS/direct-Wasm host imports
   from `../../laminar_generated/...` to `./laminar_generated/...`; update
   `defaultPlatformHostFiles` strings and documentation code samples. Go hosts stay unchanged.
3. **In-source writer and collectors** (simple): map module-prefixed emitted paths back to source
   module roots; drop the Go-specific `generatedSourceFiles` prefixing; verify `deriveAssemblyFiles`
   skips nested `laminar_generated` in every module tree.
4. **Example generation script** (simple): add `scripts/generate-platforms.ts` and
   `"platforms:generate": "bun scripts/generate-platforms.ts"` in `package.json`. The script
   discovers example platform packages/apps, emits each valid app for every adapter profile
   without probing toolchains, writes the module-local mirrors, and reports skipped/failed apps.
5. **Tests and docs** (simple): update generated-in-source and platform expectations; add a
   two-host test (e.g. `retained-values` `ts-node` + `ts-browser`) proving each host gets its own
   directory and one build does not clobber the other; cover the generator script; update
   guide/assembly docs. Move the plan to `docs/done/` when complete.

## Trade-offs

- Older `../../laminar_generated` examples/tests all change, and emitted inventories/recipes change
  shape; this is a deliberate layout break with no compatibility layer.
