# Host bindings assembly and cache

Status: implemented for stage 3 of
[host bindings and artifacts](done/host-bindings-and-artifacts-plan.md). Stage 1 validates the
boundary, stage 2 emits C/Go code, and stage 3 validates an adapter's assembly declaration, stages
host inputs and generated files, invokes only the selected profile's tools, and publishes a
versioned artifact inventory. Stage 4 adds complete verified cache storage/restoration and the
native conformance corpus.

See [host-bindings-api.md](host-bindings-api.md) and
[host-bindings-codegen.md](host-bindings-codegen.md) for the earlier stages.

## Entry points

```typescript
import {
    validateAssemblyDeclaration,
    emitBoundary,
    assembleArtifact,
    writeEmittedArtifact,
    writeLibrarySourceArtifact,
    diskInputMaterializer,
    memoryInputMaterializer,
    localToolchainResolver,
    runArtifact,
} from '../src/boundary/index.ts';
import { defaultAssemblyDrivers } from '../src/boundary-targets.ts';

validateBoundary(program, spec); // validates spec.assembly.declaration when present
emitBoundary(boundary); // folds the validated section into recipe
assembleArtifact(emitted, options, defaultAssemblyDrivers); // build + publish
writeEmittedArtifact(emitted, options, defaultAssemblyDrivers); // stage an emitted inventory, no tools
```

All entry points are synchronous. Assembly performs filesystem and subprocess I/O; validation and
emission remain pure. `assembleArtifact` and `writeEmittedArtifact` require an explicit
`AssemblyDrivers` registry (`ReadonlyMap<BoundaryProfile, AssemblyDriver>`), just as `emitBoundary`
requires its `BoundaryTargets`: pass `defaultAssemblyDrivers` from `src/boundary-targets.ts` or a
caller-supplied registry built with `createAssemblyDrivers([...])`.

### Declaration validation during validation

`assemblySection` is a field on `ValidatedBoundary`. When `BoundarySpec.assembly.declaration` is
supplied, `validateBoundary` structurally validates it for the caller-selected profile. Declaration
diagnostics use `stage: 'backend'` and codes beginning with `assembly/`, so boundary/declaration
validation stays distinct from tool failures.

`BoundarySpec.assembly.files` is the in-memory input list. `InputMaterializer` decides how
bytes are read. Low-level boundary callers can use `BoundarySpec.assembly.bindings` to stage a
caller-supplied binding file. `BoundarySpec.assembly.assets` is a legacy fallback used only
when no declaration is present.

### `BuildOptions`

| Field            | Meaning                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `destination`    | Artifact root. Absent, empty, or left by an unfinished build; else never overwritten.           |
| `inputs`         | `InputMaterializer` (`memoryInputMaterializer` or `diskInputMaterializer`).                     |
| `resolver`       | `ToolchainResolver`; required for `build`, never called by `emit`.                              |
| `knownToolchain` | Pre-resolved `{ id, fingerprint, runtime? }` used by `emit` without probing.                    |
| `environment`    | Build environment. Explicit injection variables are rejected.                                   |
| `optimization`   | C compiler optimization: `0`, `1`, `2`, `3` or `'s'` (default `0`).                             |
| `sanitizers`     | C sanitizer list (`address`, `undefined`, `thread`, `memory`). Accepted for Go but not applied. |
| `cache`          | Opt-in `{ mode: 'enabled', directory, salt? }`; defaults disabled.                              |
| `mode`           | `emit` or `build`; the two exported entrypoints force this.                                     |

`assembleArtifact(emitted, options, drivers)` and `writeEmittedArtifact(emitted, options, drivers)` return:

```typescript
type AssemblyResult =
    | { ok: true; value: CompletedArtifact }
    | { ok: false; diagnostics: AssemblyDiagnostic[]; stagingPath?: string };

type CompletedArtifact = {
    root: string;
    description: ArtifactDescriptionV1;
    files: ArtifactFileEntry[];
    assemblyFingerprint: string;
    cacheStatus?: 'hit' | 'miss' | 'disabled' | 'bypassed';
};
```

An artifact is built in `destination` itself. The directory holds `.laminar-incomplete`, naming
the building process, until `artifact.json` has been written. A failed or interrupted build leaves
the marked directory behind for inspection, and the next build to the same destination clears it.
`stagingPath` is that directory. A destination whose builder is still running is refused.

`AssemblyDiagnostic` extends the compiler diagnostic with `category`
(`validation`, `input`, `tool`, `publish`) and the retained `stagingPath`. Boundary/declaration
failures have `category: 'validation'`; materialization failures `'input'`; toolchain/subprocess
failures `'tool'` with `stage: 'build'`; inventory/publish failures `'publish'`. A failed build
never publishes `state: "built"`.

## Adapter assembly declaration

A platform package declares an optional `assembly` object in each adapter of `platform.json`. Only the
selected adapter's declaration is validated and assembled; the other adapters' declarations are
not read. Unknown fields, wrong types and fields belonging to the other profile are rejected. A
field that the declaration omits takes the default of its profile (see
[the author guide](platform-author-guide.md#assembly-defaults)), so most adapters state none.

```json
"adapters": {
    "c-native": {
        "assembly": {
            "sources": ["host/c/main.c", "host/c/console.c"],
            "sourceRoots": ["host/c"],
            "includeRoots": ["host/c/include"],
            "assets": [{ "source": "data/help.txt", "destination": "assets/help.txt" }]
        }
    },
    "c-android": {
        "assembly": {
            "sources": ["host/android/main.c", "host/common/game_host.c"],
            "sourceRoots": ["host/android", "host/common"],
            "androidLibraries": ["sdl2"]
        }
    },
    "go-native": {
        "assembly": { "module": "host/go", "assets": [] }
    }
}
```

| Profile                 | Required                                                     | Optional                                                                                                                                                           |
| ----------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| C (`c-native`)          | `sources` (non-empty; defaults to `["host/c/main.c"]`)       | `sourceRoots` (default: unique parent dirs of `sources`), `includeRoots` (default `[]`), `pkgConfig` (default absent), `assets` (default `[]`)                     |
| C Android (`c-android`) | `sources` (non-empty; defaults to `["host/android/main.c"]`) | `sourceRoots` (default: unique parent dirs of `sources`), `includeRoots` (default `[]`), `androidLibraries` (default absent; only `sdl2`), `assets` (default `[]`) |
| Go                      | `module` (defaults to `host/go`)                             | `assets` (default `[]`)                                                                                                                                            |

A `ts-browser` declaration may also state `page`, an `.html` file inside `module` that the build copies beside the
compiled entry. It has no default, and every other profile rejects it. See
[the author guide](platform-author-guide.md#browser-playground-support).

The platform coordinator derives the set of host bytes from the declaration: the listed C
sources, the trees under `sourceRoots`/`includeRoots`, the Go, TypeScript and direct Wasm
module trees, and asset sources. Those files are read once as immutable snapshots through the shared path policy, so
there is no second file list to disagree. The adapter's `product` (`executable` or `embedded`) is
the platform manifest's only output field; the assembly driver chooses the artifact kind:
`native-executable` for `c-native`, `android-apk` or `android-aab` for a `c-android` package,
`library-source` for library emission, and the host-specific kinds for other profiles.
Application-level Android metadata is not in `platform.json`: an optional `android.json` (or
`<app-name>.android.json` for an app sharing a directory) beside the `.lm` file supplies it; see
[the author guide](platform-author-guide.md#android-c-hosts-and-packaging-c-android).

Emission writes the canonical binding map under the staged host module's `laminar_generated/`.
The recipe's `bindings` field gives its artifact-relative path.

`platform.json` is version 2 (`"schemaVersion": 2`). The loader rejects other versions, duplicate
JSON keys and unknown fields, including the removed adapter `hostFiles` and `output`. The author
guide lists every field and how to convert a version 1 manifest.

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
- Platform host tree collection skips `laminar_generated/` directories at any depth. The
  assembler rejects caller-supplied host inputs under that reserved directory.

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
flags, arbitrary libraries or external include roots are accepted. An Android `c-android` build
compiles each ABI's generated C (under `<module>/laminar_generated/<abi>/` for multi-ABI packages)
and host sources with NDK clang directly (`--target=<triple><minSdk>`, `-std=c11`, existing
warnings/optimization, `-fPIC -shared`, `-Wl,--no-undefined`, `-Wl,-z,max-page-size=16384`,
`-lSDL2 -llog -lm`), copies the prepared `libSDL2.so` and SDL Java sources into the staged
`android/` Gradle project, and invokes Gradle (`assembleDebug` for a debug APK, `bundleRelease`
for a signed release AAB). Gradle does not compile C.

Go builds use a module-root `go.mod`/`go.sum` (empty sum allowed with no dependencies),
`package main` at the module root and the generated `laminar_generated/bindings` package inside
the module. `replace` and `toolchain` directives are rejected. External requirements require
vendoring; `vendor/modules.txt` is verified with `go list -mod=vendor ./...` immediately before
the build. Builds force `GOWORK=off`, `GOTOOLCHAIN=local`, `GOPROXY=off`, `GOSUMDB=off`,
`CGO_ENABLED=0` and an empty `GOFLAGS`, using `-mod=vendor` when vendored and `-mod=readonly`
otherwise. Assembly never fetches modules or toolchains.

Preparing a Go platform's third-party modules is the explicit network step before assembly:
`laminar deps <application.lm> [--target go]` locates the selected Go adapter's module, probes
`go version` with `GOWORK=off`, `GOTOOLCHAIN=local`, `CGO_ENABLED=0` and an empty `GOFLAGS` (while
keeping the caller's `GOPROXY`/`GOSUMDB`), downloads the required modules with `go mod download <module>@<version>` and runs `go mod vendor`, and is
idempotent: an existing `vendor/` tree that passes the offline `go list -mod=vendor ./...` check is
left untouched. Because `go mod vendor` scans host imports of `laminar_generated/bindings` that may
not exist on a fresh checkout, preparation places a temporary placeholder package there and removes
it afterwards when it created it. A missing vendor tree fails assembly with
`assembly/go-vendor-required` and names the exact `laminar deps <app.lm> --target go` command;
vendor contents are fingerprinted inputs, so a dependency version change changes the build cache
key.

The default `localToolchainResolver` delegates to the selected driver's `toolchain` hook: C probes
`clang`/`gcc --version` (and the Apple SDK on macOS), Go probes `go version` and supplies its
environment defaults, TypeScript probes the pinned `tsc` through `process.execPath`, and direct
Wasm is tool-free. `c-android` probes the Android SDK platform/build-tools, NDK clang, Gradle and
pinned wrapper, Java, adb, the prepared SDL2 root (`ANDROID_SDL2_ROOT` or the documented cache),
the Android template and any release-signing configuration; each joins a `sha256:` fingerprint.
Its explicit preparation command is `bun run android:prepare-sdl2`; ordinary builds never fetch
tools or SDL2. Every profile's probe records a `sha256:` fingerprint; emission never calls it. The neutral
`sanitizeEnvironment(supplied, defaults)` keeps the allowlist and injection checks; defaults from
the driver's `toolchain` hook are applied after scrubbing and before fingerprinting.

## Artifact layout and `artifact.json`

C, TypeScript and direct Wasm host snapshots keep their declared paths. A Go module is staged
at `host/<module>`. The recipe's `module` field gives the staged root. For C, it is the common
parent directory of the declared sources, or `.` when there are no sources. Generated files sit
under `<module>/laminar_generated/` (`<module>/laminar_generated/<abi>/` per ABI on `c-android`).
The paths in the emitted inventory and in the recipe's `generated` list are relative to the
artifact root.

Assets are staged at their declared `assets/…` destinations. The recipe is at
`build/recipe.json`. Native executables are at `bin/program` (`bin/program.exe` for Windows
triples). A `c-android` artifact stages the rendered Gradle project under `android/` (generated
native libraries under `android/app/src/main/jniLibs/<abi>/`), records the recipe's per-ABI
`abiTargets`, template version and canonical app metadata, and copies the package to the artifact
root as `<app>.apk` or `<app>.aab`.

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
        { "path": "host/c/laminar_generated/program.c", "role": "source", "sha256": "...", "executable": false },
        { "path": "assets/help.txt", "role": "asset", "sha256": "...", "executable": false },
        { "path": "bin/program", "role": "executable", "sha256": "...", "executable": true }
    ],
    "execution": { "command": "bin/program", "args": [], "cwd": "." },
    "exports": [{ "definition": "...", "symbol": "platform_run" }],
    "requirements": {
        "toolchain": { "id": "clang", "fingerprint": "sha256:..." },
        "runtime": ["native"]
    }
}
```

- `artifact.json` lists only regular files and never itself.
- File SHA-256 values are lowercase hex; fingerprints use `sha256:`.
- `execution` exists only for built executable artifacts; `state` is `emitted`/`built`; `kind` is
  `native-executable`, `node-script`, `browser-module`, `library-source`, `android-apk` or
  `android-aab`. Unknown versions/fields and invalid combinations are rejected by
  `parseArtifactDescription`. A built `android-apk`/`android-aab` carries an `android` package
  description (application id/label/versions/SDK bounds/orientation, ABI list and per-ABI target
  keys and ABI fingerprints, template version, optional SDL2 version) and no `execution`
  descriptor; it is installed or uploaded with Android tools, not `runArtifact`.
- Emitted native inventories contain sources/bindings/recipe/assets but no executable and no
  `execution`. Built inventories add the executable and require a non-null toolchain fingerprint.
- All paths, the command and `cwd` are artifact-relative. Copying the whole directory preserves
  usability; the inventory contains no secrets or machine-specific staging paths.

`runArtifact` validates the description, requires an execution descriptor, requires the command to
name an inventoried executable, resolves `cwd` inside the artifact, appends caller arguments after
`execution.args`, and propagates exit status. It never guesses a command from a file name.

### Low-level library emission

`compileLibrary` is unchanged. Existing library output can be described without platform selection
using `writeLibrarySourceArtifact({ destination, files, ownerId, adapterId, … })`: it publishes a
`library-source` artifact in state `emitted` with no execution descriptor and no tool invocation.

## Assembly fingerprint and complete cache

`CompletedArtifact.assemblyFingerprint` (also `computeAssemblyFingerprint`) is a deterministic
`sha256:` over canonical JSON containing:

- emitted files (path, role, content hash);
- every materialized host input (assembly-root-relative path and content hash), including complete
  source/include trees, the module tree and vendor contents;
- assets (source, destination, content hash);
- profile, `targetKey`, ABI/generator versions and ABI fingerprint;
- selected toolchain and SDK fingerprints (may be null for emitted artifacts);
- mode, optimization, sanitizers and a hash of the sanitized build environment;
- owner/adapter/export and runtime requirement metadata, plus optional cache salt.

The recipe includes the lowering fingerprint (checked program, compiler build identity,
ownership/type-error policy, optimization and generated inputs).

It deliberately excludes built binary bytes; the cache verifies those against the stored inventory
before reuse. Explicit build-environment injection variables (`CFLAGS`, `CPATH`, `GOFLAGS`,
`GOWORK`, `GOTOOLCHAIN`, …) are rejected when the caller supplies an environment; defaults from
`process.env` are scrubbed.

## Deviations and choices

- **Synchronous assembly.** The implementation uses `spawnSync`, matching validation/emission's
  deterministic style. Existing async build helpers are untouched.
- **Go staging.** The module is snapshotted under `host/<module>` (rather than at the artifact
  root) so generated imports resolve while host inputs stay under `host/`. The recipe records the
  staged module root.
- **Emitted native inventories** use `kind: "native-executable"` with `state: "emitted"` and no
  executable/execution (a `c-android` emission uses its `c-android` recipe and becomes an
  `android-apk` or `android-aab` at build); `library-source` is always emitted in this version.
- **Sanitizers** apply to C only. They are validated and fingerprinted for Go but not passed to
  `go build`.
- **Binary reproducibility** is not promised: toolchains may embed host metadata. The assembly
  fingerprint and inventory paths/roles are deterministic.
- **Remote distribution** remains outside this version.

### Eligibility and restoration

Enable caching with `cache: { mode: 'enabled', directory }`. Both build and emit return a
`cacheStatus`; caching never changes the caller's absent/empty destination requirement. Emitted
inventories can be cached without probing tools. A built artifact can be reused only when its
`ResolvedToolchain` sets `cacheable: true`. This is an explicit resolver obligation: fingerprint
compiler and linker bytes, the complete selected SDK/system-header inputs (C) or distribution (Go),
and all implicit tool inputs. A version string or SDK path alone is insufficient. The default
local resolver reports a build identity but cannot attest those complete inputs, so it deliberately
returns `bypassed` for builds. This conservative fallback is part of the supported cache policy.

Time/file macros, unusual C preprocessing, assembly inputs and Go link/cgo directives bypass
build reuse. Every declared C source/include file and every Go module/vendor file is hashed,
including unused nested headers and dependency locks; assets and generated binding/recipe files
are included too. Explicit environment injection (`CFLAGS`, include paths, Go flags/workspaces,
module/target/distribution overrides and SDK selection) is rejected; inherited injection settings
are scrubbed. Effective controlled Go settings include `GOENV=off`, `GO111MODULE=on`,
`GOWORK=off`, `GOTOOLCHAIN=local`, `GOPROXY=off`, `GOSUMDB=off` and `CGO_ENABLED=0`.

Each local entry contains the canonical inventory, its separate SHA-256 digest, and every listed
file with its executable bit. Restoration checks the entry version/key, inventory digest/schema,
all relative paths, regular-file/symlink policy, file hashes and executable bits before copying
into a fresh sibling stage. Missing or corrupt companions are cache misses. Only a complete
stage is renamed into the destination; generated bindings, host snapshots and assets are restored
alongside the executable. Cache writes are best effort; cache failures cannot turn a successful
build into a failure. No raw build environment values are stored in cache metadata.
