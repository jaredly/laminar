# Host bindings assembly: stage 3

Status: implemented for stage 3 of
[host bindings and artifacts](plans/host-bindings-and-artifacts-plan.md). Stage 1 validates the
boundary, stage 2 emits C/Go code, and stage 3 validates the assembly manifest, stages host
inputs and generated files, invokes only the selected profile's tools, and publishes a versioned
artifact inventory. Stage 4 (cache storage/restore) is not implemented.

See [host-bindings-api.md](host-bindings-api.md) and
[host-bindings-codegen.md](host-bindings-codegen.md) for the earlier stages.

## Entry points

```typescript
import {
    validateAssemblyManifest,
    emitBoundary,
    assembleArtifact,
    writeEmittedArtifact,
    writeLibrarySourceArtifact,
    diskInputMaterializer,
    memoryInputMaterializer,
    localToolchainResolver,
    runArtifact,
} from '../src/boundary/index.ts';

validateBoundary(program, spec); // parses spec.assembly.manifest when present
emitBoundary(boundary); // folds the validated section into recipe
assembleArtifact(emitted, options); // build + publish
writeEmittedArtifact(emitted, options); // stage an emitted inventory, no tools
```

All entry points are synchronous. Assembly performs filesystem and subprocess I/O; validation and
emission remain pure.

### Manifest parsing during validation

`validatedAssemblySection` is a new field on `ValidatedBoundary`. When
`BoundarySpec.assembly.manifest` is supplied, `validateBoundary` parses the TOML and validates the
caller-selected profile's section. Manifest diagnostics use `stage: 'backend'` and codes beginning
with `assembly/`, so boundary/manifest validation stays distinct from tool failures. Without a
manifest, stage-2 emission is unchanged.

`BoundarySpec.assembly.files` remains the in-memory input list; `AssemblyMaterializer` (below)
decides how bytes are read. `BoundarySpec.assembly.assets` is a legacy fallback used only when no
manifest is present.

### `BuildOptions`

| Field            | Meaning                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `destination`    | Artifact root. Must be absent or an empty directory; never overwritten.                         |
| `inputs`         | `InputMaterializer` (`memoryInputMaterializer` or `diskInputMaterializer`).                     |
| `resolver`       | `ToolchainResolver`; required for `build`, never called by `emit`.                              |
| `knownToolchain` | Pre-resolved `{ id, fingerprint, runtime? }` used by `emit` without probing.                    |
| `environment`    | Build environment. Explicit injection variables are rejected.                                   |
| `optimization`   | C compiler optimization: `0`, `1`, `2`, `3` or `'s'` (default `0`).                             |
| `sanitizers`     | C sanitizer list (`address`, `undefined`, `thread`, `memory`). Accepted for Go but not applied. |
| `cache`          | Shape-only placeholder; stage 4 owns storage.                                                   |
| `mode`           | `emit` or `build`; the two exported entrypoints force this.                                     |

`assembleArtifact` and `writeEmittedArtifact` return:

```typescript
type AssemblyResult =
    | { ok: true; value: CompletedArtifact }
    | { ok: false; diagnostics: AssemblyDiagnostic[]; stagingPath?: string };

type CompletedArtifact = {
    root: string;
    description: ArtifactDescriptionV1;
    files: ArtifactFileEntry[];
    assemblyFingerprint: string;
};
```

`AssemblyDiagnostic` extends the compiler diagnostic with `category`
(`validation`, `input`, `tool`, `publish`) and the retained `stagingPath`. Boundary/manifest
failures have `category: 'validation'`; materialization failures `'input'`; toolchain/subprocess
failures `'tool'` with `stage: 'build'`; inventory/publish failures `'publish'`. A failed build
never publishes `state: "built"`.

## Assembly manifest (TOML, version 1)

Only the caller-selected profile is assembled; the other `[targets.*]` table may be present but is
not read. The parser accepts exactly this assembly data (it may be extracted from a larger parent
manifest). Unknown top-level fields, unknown profile tables, duplicate keys/table headers, wrong
types and fields belonging to the other profile are rejected.

```toml
schema_version = 1

[targets.c-native]
sources = ["host/c/main.c", "host/c/console.c"]
source_roots = ["host/c"]
include_roots = ["host/c/include"]
bindings = "host/c/bindings.json"
assets = [{ source = "data/help.txt", destination = "assets/help.txt" }]
output = "executable"

[targets.go-native]
module = "host/go"
bindings = "host/go/bindings.json"
assets = []
output = "executable"
```

| Profile | Required                          | Optional                                                                                                                                              |
| ------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| C       | `sources` (non-empty), `bindings` | `source_roots` (default: unique parent dirs of `sources`), `include_roots` (default `[]`), `assets` (default `[]`), `output` (default `"executable"`) |
| Go      | `module`, `bindings`              | `assets` (default `[]`), `output` (default `"executable"`)                                                                                            |

`executable` is the only assembled output kind in version 1. OS/architecture restrictions belong
to the selected `TargetConfig`/adapter, not free-form manifest fields. Every C source must lie
under a declared source root. The declared `bindings` file is a required input and participates in
the assembly fingerprint; stage 1/2 already validated the resolved binding map.

### Path policy (shared by disk and in-memory inputs)

- Paths are relative to the caller's assembly root and use `/` separators.
- Reject absolute paths (`/…`, drive letters, `~`), empty/`.`/`..` segments, backslashes and NULs.
- Reject symlinks and non-regular files, exact duplicate normalized paths and case-folding
  collisions. Portability never depends on the staging filesystem.
- Source/include roots designate complete file trees; every member is materialized and
  fingerprinted, including unused headers and vendor contents.
- Quoted `#include "…"` directives must resolve inside a source/include root (or the generated
  include root). `<…>` system headers are allowed. Non-literal include directives are rejected.
- Asset destinations are artifact-relative, must start with `assets/`, and may not collide with
  generated paths or with one another.
- Go reserves `laminar_generated/` inside the module; host input there is rejected.

## Staging, tool invocation and publication

1. Validate the destination (absent or empty) and materialize every declared input from the
   `InputMaterializer`. No destination path is touched until all input validation succeeds.
2. Stage generated files, host snapshots, the recipe and assets in a fresh sibling staging
   directory (`mkdtemp` next to the destination).
3. Invoke only the selected profile's tools with argument arrays and no shell.
4. Walk the staging tree, require only regular files, verify every emitted hash, write
   `artifact.json`, then rename the staging directory into the absent/empty destination.
5. On failure, the staging directory is retained and reported; on success, the rename publishes
   it (there is no surviving temporary directory).

C builds use `-std=c11`, `-Wall -Wextra -Werror -pedantic`, the structured optimization/sanitizer
options, the generated include root plus declared source/include roots, the generated
`program.c`/`bindings.c` and all host sources, and the toolchain's `-lm`. No shell commands, raw
flags, arbitrary libraries or external include roots are accepted.

Go builds use a module-root `go.mod`/`go.sum` (empty sum allowed with no dependencies),
`package main` at the module root and the generated `laminar_generated/bindings` package inside
the module. `replace` and `toolchain` directives are rejected. External requirements require
vendoring; `vendor/modules.txt` is verified with `go list -mod=vendor ./...` immediately before
the build. Builds force `GOWORK=off`, `GOTOOLCHAIN=local`, `GOPROXY=off`, `GOSUMDB=off`,
`CGO_ENABLED=0` and an empty `GOFLAGS`, using `-mod=vendor` when vendored and `-mod=readonly`
otherwise. Assembly never fetches modules or toolchains.

The default `localToolchainResolver` probes `clang`/`gcc --version` or `go version` (and the Apple
SDK on macOS) and records a `sha256:` fingerprint. Emission never calls it.

## Artifact layout and `artifact.json`

C host snapshots are staged under `host/` + the declared input path (for example
`host/host/c/main.c`). A Go module is staged as a host snapshot at
`host/<module>` with the generated package inside that module
(`host/<module>/laminar_generated/bindings/…`). Assets are staged at their declared
`assets/…` destinations. The recipe is at `build/recipe.json`; the executable at `bin/program`
(`bin/program.exe` for Windows triples).

```json
{
    "schemaVersion": 1,
    "state": "built",
    "kind": "native-executable",
    "profile": "c-native",
    "targetKey": "...",
    "ownerId": "...",
    "adapterId": "...",
    "abiVersion": 1,
    "abiFingerprint": "sha256:...",
    "files": [
        { "path": "generated/program.c", "role": "source", "sha256": "...", "executable": false },
        { "path": "assets/help.txt", "role": "asset", "sha256": "...", "executable": false },
        { "path": "bin/program", "role": "executable", "sha256": "...", "executable": true }
    ],
    "execution": { "command": "bin/program", "args": [], "cwd": "." },
    "exports": ["app_0"],
    "requirements": {
        "toolchain": { "id": "clang", "fingerprint": "sha256:..." },
        "runtime": ["native"]
    }
}
```

- `artifact.json` lists only regular files and never itself.
- File SHA-256 values are lowercase hex; fingerprints use `sha256:`.
- `execution` exists only for built executable artifacts; `state` is `emitted`/`built`; `kind` is
  `native-executable`/`library-source`. Unknown versions/fields and invalid combinations are
  rejected by `parseArtifactDescription`.
- Emitted native inventories contain sources/bindings/recipe/assets but no executable and no
  `execution`. Built inventories add the executable and require a non-null toolchain fingerprint.
- All paths, the command and `cwd` are artifact-relative. Copying the whole directory preserves
  usability; the manifest contains no secrets or machine-specific staging paths.

`runArtifact` validates the description, requires an execution descriptor, requires the command to
name an inventoried executable, resolves `cwd` inside the artifact, appends caller arguments after
`execution.args`, and propagates exit status. It never guesses a command from a file name.

### Low-level library emission

`compileLibrary` is unchanged. Existing library output can be described without platform selection
using `writeLibrarySourceArtifact({ destination, files, ownerId, adapterId, … })`: it publishes a
`library-source` artifact in state `emitted` with no execution descriptor and no tool invocation.

## Assembly fingerprint (stage-4 handoff)

`CompletedArtifact.assemblyFingerprint` (also `computeAssemblyFingerprint`) is a deterministic
`sha256:` over canonical JSON containing:

- emitted files (path, role, content hash);
- every materialized host input (assembly-root-relative path and content hash), including complete
  source/include trees, the module tree and vendor contents;
- assets (source, destination, content hash);
- profile, `targetKey`, ABI/generator versions and ABI fingerprint;
- selected toolchain and SDK fingerprints (may be null for emitted artifacts);
- mode, optimization, sanitizers and a hash of the sanitized build environment.

It deliberately excludes built binary bytes. Stage 4 consumes this key; stage 3 does not store or
restore cache entries. Explicit build-environment injection variables (`CFLAGS`, `CPATH`, `GOFLAGS`,
`GOWORK`, `GOTOOLCHAIN`, …) are rejected when the caller supplies an environment; defaults from
`process.env` are scrubbed.

## Deviations and choices

- **Synchronous assembly.** The implementation uses `spawnSync`, matching validation/emission's
  deterministic style. Existing async build helpers are untouched.
- **Go staging.** The module is snapshotted under `host/<module>` (rather than at the artifact
  root) so generated imports resolve while host inputs stay under `host/`. The recipe records the
  staged module root.
- **Host binding snapshot.** The manifest's `bindings` file is staged as a host snapshot and
  fingerprinted. The artifact's canonical binding role remains the generated
  `bindings.json` (`generated/bindings.json`, or its copy inside the Go module).
- **Emitted native inventories** use `kind: "native-executable"` with `state: "emitted"` and no
  executable/execution; `library-source` is always emitted in this version.
- **Sanitizers** apply to C only. They are validated and fingerprinted for Go but not passed to
  `go build`.
- **Binary reproducibility** is not promised: toolchains may embed host metadata. The assembly
  fingerprint and inventory paths/roles are deterministic.
- **No cache, conformance corpus or remote distribution.** Stage 4 remains outstanding.
