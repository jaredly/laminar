# Platform build in place: generated files in the source tree

Status: implemented (2026-12-18). Task: [docs/done/tasks/platform-build-in-place.md](tasks/platform-build-in-place.md).

## Problem

Platform host files import generated code at a stable path: TypeScript hosts such as
`examples/platforms/image-draw/host/ts-browser/index.ts` import
`../../laminar_generated/program.js` and `../../laminar_generated/schema/config.js`; Go hosts import
`<module>/laminar_generated/bindings`; direct Wasm drivers import
`../../laminar_generated/loader.mjs` and read `program.wasm` from the same directory. Those imports
currently point at nothing in the source tree.

The files are produced by `emitProject` (`src/platform-project.ts`) as an `EmittedBoundary`
inventory and staged only into a temporary artifact directory by `emitArtifact` /
`buildArtifact`. The assembler deliberately keeps generation pure and never writes into the
platform package, so the IDE sees unresolvable imports while developing host code.

## Target

After a platform `emit`, `build`, or `run` succeeds in emission, the generated files that a host
imports are also written into the platform package source tree where the imports resolve:

- `ts-node`, `ts-browser`, `wasm-direct-node`, `wasm-direct-browser`: every emitted file under
  `laminar_generated/` is written at `<packageRoot>/laminar_generated/...` (the package root is
  the artifact root the staged layout mirrors). This includes `program.ts`, `bindings.ts`,
  `host-adapter.ts`, `program-bindings.json`, `schema/*.ts`, `loader.mjs`, `loader.d.ts`,
  `program.wasm` and `program-bindings.json` as applicable.
- `go-native`: emitted files under `laminar_generated/` are written inside the declared Go module
  root, `<packageRoot>/<assembly.module>/laminar_generated/...` (e.g.
  `examples/platforms/image-draw/host/go/laminar_generated/bindings/`), matching the module import
  path.
- `c-native` / `emscripten-node`: emitted files live under `generated/`, not `laminar_generated/`,
  and C hosts do not import them by that path; no in-source files are written for these profiles.
- `wasm-browser`: emitted `laminar_generated/schema/*.js` is written at the package root like the
  other profiles. The browser host imports `./program.js` (Emscripten output) and
  `./schema/config.js` relative to its own module directory; those paths are not
  `laminar_generated/` and stay out of scope here.

Generated files are **outputs for tooling**, never build inputs. Builds continue to emit from the
in-memory `EmittedBoundary` snapshot; the assembler does not read the source-tree copies. The
source-tree copy mirrors the most recent build using that package (application-specific files
such as `program.ts` are overwritten by the next application build).

## Design decisions

- **Write at the artifact boundary, not in `emitProject`.** `emitProject` stays a pure function
  returning `EmittedBoundary` (tests and browser-free callers rely on this). `emitArtifact` and
  `buildArtifact` call a helper after `emitProject`; `runProject` gets it through `buildArtifact`.
  `check` and `test` do not emit code and are unchanged.
- **Opt out for immutable packages.** `PlatformProjectRequest` gains
  `writeGeneratedSources?: boolean` (default `true` for authored local packages). The bundled
  default platform has no package directory and never writes. Locked distribution projects are
  installed, hash-verified, and immutable, so `lockedRequest` sets `writeGeneratedSources: false`.
  `PreparedPlatformProject` carries the resolved absolute `generatedSourceRoot` (or `undefined`
  when disabled) so artifact functions need no extra arguments.
- **Idempotent, atomic writes.** Compare existing bytes and skip unchanged files so the IDE is
  not churned on repeated builds. Write changed files to a sibling temporary name and rename into
  place so an IDE never observes a half-written module. Failures propagate as a `CompileError`
  naming the path; silent skips would leave IDE errors unexplained.
- **No pruning in v1.** Multiple adapters in one package legitimately share
  `laminar_generated/` (for example `portable-cli` has TS and direct-Wasm hosts, and a package's
  schema modules differ per application). Only emitted files are overwritten; stale files from a
  removed schema are harmless. The directory remains tool-owned and reserved.
- **The tool does not edit `.gitignore`.** The repository's root `.gitignore` ignores
  `laminar_generated/` for the checked-in examples, and the author guide tells platform authors
  to add the same line if they do not want to commit generated files. Nothing requires them to
  be ignored.
- **Generated directories are excluded from inputs and packages.** A host module tree may now
  contain `laminar_generated/` (notably Go's `host/go/laminar_generated/`). Tree collection for
  platform inputs must skip files under `laminar_generated/` so a previous build's mirror does
  not change fingerprints or trip the reserved-input diagnostic. Distribution bundles must also
  skip `laminar_generated/` directories so derived files never become part of a locked,
  immutable package. `assemble.materialize` keeps rejecting caller-supplied host input in the
  reserved directory; the platform path simply does not pass generated files to it.

## Phases

### 1. Place generated files in the platform source tree — complex — complete

Add `src/platform-generated.ts` with pure path mapping and the writer:

```ts
export type InPlaceGeneratedFile = { readonly path: string; readonly bytes: Uint8Array };
/** Map an emitted boundary's laminar_generated/ files to package-relative source paths. */
export function generatedSourceFiles(emitted: EmittedBoundary): InPlaceGeneratedFile[];
export function writeGeneratedSources(
    root: string,
    files: readonly InPlaceGeneratedFile[],
): void; // compare, skip unchanged, temp + rename, mkdir -p
```

For `go-native` recipes prefix `recipe.inputs.module` (the authored module root, e.g. `host/go`)
via `joinRelative`; for every other profile use the emitted path as-is. Only paths equal to
`laminar_generated` or starting with `laminar_generated/` are mapped; `generated/`, `build/` and
assets are skipped. Guard that the resolved destination stays under `root`.

Wire it up in `src/platform-project.ts`:

- Add `writeGeneratedSources?: boolean` to `PlatformProjectRequest`.
- Add `generatedSourceRoot?: string` to `PreparedPlatformProject`, set to `packageRoot` for
  authored local packages when writing is enabled, and left unset for the default-platform branch
  and when disabled.
- Call `writeGeneratedSources` from `emitArtifact` and `buildArtifact` immediately after
  `emitProject` (before toolchain assembly, so IDE files exist even if a foreign compiler is
  missing or fails). Wrap write errors in `CompileError('build', 'generated-source', ...)`.
- In `cli/distribution/resolve.ts`, `lockedRequest` sets `writeGeneratedSources: false`.

Tests in a new `test/platforms/generated-in-source.test.ts` using temporary copies:

- `ts-node` (`test-platform`): emitted `laminar_generated/program.ts` and
  `program-bindings.json` appear under the package root byte-identical to `emitted.files`.
- `ts-browser` with schema (an `image-draw` fixture app): `laminar_generated/schema/config.ts`
  and `host-adapter.ts` appear where `host/ts-browser/index.ts` imports them.
- `go-native`: files appear under `host/go/laminar_generated/bindings/` and match emitted bytes.
- `wasm-direct-node`: `loader.mjs`, `loader.d.ts`, `program.wasm` and `program-bindings.json`
  appear under the package root.
- `writeGeneratedSources: false` writes nothing; a default-platform application writes nothing.
- Repeated `emitArtifact` leaves unchanged file bytes/mtimes in place (or at least succeeds and
  does not rewrite); unchanged skip is unit-testable if the writer is exported.

Run: `bun test ./test/platforms/generated-in-source.test.ts ./test/platforms/stage4-commands.test.ts`,
`bun run typecheck`.

### 2. Keep generated directories out of inputs and packages — simple — complete

- In `src/platform-project.ts` `deriveAssemblyFiles`, skip collected tree files whose path
  relative to the collected root is `laminar_generated` or under `laminar_generated/` (apply to
  module, source and include root trees). Explicitly listed files and assets are unchanged.
- In `cli/distribution/archive.ts` `readDirectory`, skip any directory named `laminar_generated`
  at any depth so packing and verification never include derived files.
- Repository hygiene: add `laminar_generated/` to `.gitignore`, add
  `**/laminar_generated/**` to `tsconfig.json` `exclude` and `.oxfmtrc.json`
  `ignorePatterns` so a locally generated tree does not affect repo typecheck or formatting.

Tests: after `emitArtifact` writes a Go mirror (or after placing `host/go/laminar_generated`
files in a temp copy), `prepareProject` yields the same `project.files` as a clean copy and
`emitArtifact`/`buildArtifact` succeeds. A small archive test asserts `packDirectory` ignores a
nested `laminar_generated/` directory and its hash matches the clean copy.

Run: `bun test ./test/platforms/generated-in-source.test.ts ./test/boundary/assemble.test.ts`,
plus the archive test in `bun test ./test/platforms/phase6-distribution.test.ts -t 'bundle archive'`.

### 3. Document and finish — simple — complete

- Add a short "Generated files in the source tree" section to `docs/platform-author-guide.md`
  (locations per profile, last-build-wins, tool-owned/reserved, safe to gitignore, not used as
  build input). Update the reserved-directory wording in `docs/host-bindings-assembly.md`.
- Link this plan from the task, mark phases complete, then move the plan to `docs/done/`.

Run: `bun run format:check`, `bun run typecheck`.

## Verification

- Targeted Bun tests above (no full suite).
- `bun run typecheck`.
- Manual IDE-path check: in a temp copy of `examples/platforms/image-draw`, emit a fixture app
  for `ts-browser` and confirm the three `../../laminar_generated/...` imports in
  `host/ts-browser/index.ts` resolve to existing files.
