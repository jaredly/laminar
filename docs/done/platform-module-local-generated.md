# Plan: module-local generated files for platform hosts

Status: complete.

## Goal

Each host module owns its generated files under `<module>/laminar_generated/`, so:
- TS hosts import `./laminar_generated/program.js`;
- direct-Wasm hosts import `./laminar_generated/loader.mjs`;
- C hosts `#include "./laminar_generated/bindings.h"`;
- Go already works this way (`host/go/laminar_generated/bindings`).

For example, a C host's files go in `host/c/laminar_generated/`. Also add a package script to generate mirrors for all example platforms.

## Design decisions

- `laminar_generated/` becomes module-local in artifact staging and the in-source mirror for all
  profiles: TS (`ts-node`, `ts-browser`), direct Wasm (`wasm-direct-node`,
  `wasm-direct-browser`), C (`c-native`), and Go (already local).
- C adapters have no `module` field; derive the C host root from the common directory of declared
  `sources` (falling back to `.` when there are no sources). Generated C files (`bindings.h`,
  `bindings_internal.h`, `bindings.c`, `program.c`, `bindings.json`) move under
  `<hostRoot>/laminar_generated/`; recipe source/include roots and host includes follow.
- `EmittedBoundary.files` paths are artifact-relative and include the module prefix. Remove the
  Go-only staging remap; recipe `generated`, `bindings`, and `schema` paths follow the same prefix.
- Schema artifacts gain the selected module prefix in the emitter (adapter `assembly.module`; C
  uses its derived host root; the default platform uses its bundled module path).
- In-source placement maps artifact module prefixes (`recipe.module`) to authored module roots
  (`recipe.inputs.module` / C host root), so TS/direct-Wasm are identity and Go/C drop special
  cases. Writes stay atomic, skip unchanged bytes, and remain disabled for locked/installed
  packages; the default platform stays in-memory.
- Boundary emission and staging now live with each backend, in `src/backends/<target>/boundary.ts`
  and `assembly.ts`. Each driver changes its own paths. The shared reserved-directory rule in
  `src/boundary/assemble/path.ts` and the mirror in `src/platform-generated.ts` change once.
- Multiple applications sharing one host module still last-build-wins; per-host isolation solves
  only the two-hosts problem.

## Phases

1. **Recipe and staging layout** (complex, complete): make generated paths artifact-relative
   under each profile's host root (TS/direct-Wasm, C with derived root, Go); update recipe paths,
   C source/include roots, and `tsconfig` includes; remove the Go staging remap. Update boundary
   emission and assembly snapshots and tests.
2. **Host imports and default platform** (simple, complete): change example TS/direct-Wasm hosts to
   `./laminar_generated/...` and C hosts to `#include "./laminar_generated/bindings.h"`; update
   `defaultPlatformHostFiles` strings and documentation samples. Go hosts stay unchanged.
3. **In-source writer and collectors** (simple, complete): map module-prefixed emitted paths back to source
   module roots for TS/direct-Wasm/Go/C; drop Go-specific prefixing; verify `deriveAssemblyFiles`
   skips nested `laminar_generated` in every module tree.
4. **Example generation script** (simple, complete): add `scripts/generate-platforms.ts` and
   `"platforms:generate": "bun scripts/generate-platforms.ts"` in `package.json`. The script
   discovers example platform packages/apps, emits each valid app for every adapter profile
   without probing toolchains, writes the module-local mirrors, and reports skipped/failed apps.
5. **Tests and docs** (simple, complete): update generated-in-source and platform expectations; add a
   two-host test (e.g. `retained-values` `ts-node` + `ts-browser`) proving each host gets its own
   directory and one build does not clobber the other; cover C in-source headers and the generator
   script; update guide/assembly docs. Move the plan to `docs/done/` when complete.

## Trade-offs

- Older `../../laminar_generated` imports, C includes, emitted inventories and recipes all change;
  this is a deliberate layout break with no compatibility layer.
