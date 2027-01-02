# Compiler architecture

The public command-line entry point is `cli/laminar.ts`. `src/compiler-core.ts` exposes browser-safe checking and compilation; `src/compiler.ts` also exposes Node-side helpers, including `buildCompiled` from `src/build.ts`. `src/node-host.ts` supplies Node-specific services for the reference evaluator.

The main path through the compiler is:

1. `src/frontend/`: syntax tree, generated Laminar parser, checking, inference and elaboration. The parser uses the grammar runtime in `parser-generator/grammar-lexer.ts`.
2. `src/typed-ir/`: lowering to typed IR and verification of its invariants. `src/eval-typed.ts` is the reference evaluator.
3. `src/optimized-ir/`: target-neutral preparation before backend lowering.
4. `src/specialize/` and `src/representations/`: specialize lens and callable behavior and infer representations for concrete lowering. A program that shows a Float also gets the bundled `laminar:float-display` functions here (`float-display.ts`).
5. `src/concrete-ir/`: concrete layouts, lowering, verification and printing for C, Go and direct Wasm. The generic TypeScript backend instead lowers optimized IR without requiring concrete layouts.
6. `src/backend/`: target descriptions and shared backend machinery; `src/backends/` contains the target emitters.

See the [language feature × backend matrix](backend-feature-matrix.md) for which features each backend and host profile supports.

A platform application's boundary is emitted through a target registry rather than a switch. `src/boundary/` is target-neutral: it validates the boundary, plans the wire graph (`emit/wire-plan.ts`), and its `emitBoundary` driver composes what every profile shares — `loweringFingerprint`, `bindings.json`, the inventory, `build/recipe.json` and the shared recipe fields. Each backend owns its boundary emission in `src/backends/<target>/boundary.ts` as one `BoundaryTarget` (C covers `c-native` and `c-android`; Go and TypeScript cover their own profiles; direct Wasm covers `wasm-direct-node` and `-browser`), returning its source files and target-specific recipe fields. `src/backend/boundary-compile.ts` holds the shared lowered-program compile (`compileBoundary`) that targets call. Assembly follows the same rule: each backend owns one `AssemblyDriver` (C keeps `c-native` in `src/backends/c/assembly.ts` and `c-android` in `src/backends/c/android-assembly.ts`) describing its staging, tool invocation, build flags, output recording and toolchain hooks, while the neutral assembler in `src/boundary/assemble/` enforces path safety, inventory verification, caching and publishing and looks the driver up by profile. `src/boundary-targets.ts` is the composition root: it builds `defaultBoundaryTargets` and `defaultAssemblyDrivers` from the backend implementations, supplies the host interpreter source read from disk, and re-exports `compileBoundary`. `test/import-rules.test.ts` holds the import layers for `src/`, `cli/`, `web/` and `examples/`: it fails if any file under `src/boundary/` imports a backend, the concrete or optimized IR, or the specialize layers (with no exceptions), and it lists every other cross-layer import that is allowed only as a known exception. The same file fails on any runtime import cycle. `test/boundary/fake-target.test.ts` proves the boundary composes with a stub target alone.

Adding a profile or backend means implementing one `BoundaryTarget` and one `AssemblyDriver` and registering both in `src/boundary-targets.ts`; no switch in boundary emission or assembly needs an edit. The profile rules in `src/boundary/validate.ts` and `src/boundary/bindings.ts`, which decide what each platform contract allows, remain in `src/boundary/` as a deliberate follow-up.

A platform's contract may list other platforms in a `uses` header. `src/platform/packages.ts` resolves those into a graph of packages, each with its id, contract, alias table and exposed names. The core reads package files only through a `loadPackage` callback: `prepareProject` supplies one from disk, and the playground supplies one over its bundled files. `src/platform/module-options.ts` resolves each import against the package that owns the importing file, so an application sees only exposed names, and a package sees its own modules and its `uses` aliases. Ownership is per declaration: `declaringPackage` in `src/frontend/identity.ts` gives each type, operation and resource the package that declares it, so two routes to one package give one identity, and the boundary accepts operations and runtime services from every owner in the build.

Checking is one graph-first pipeline. `checkSource`, `checkSourceWithItems`, `checkTests` and `checkProgram` all end in `analyzeProgram` (`src/module-check.ts`) on a module graph: a single source is a one-unit graph with no host, and a program is a graph loaded from its root through the host. Each unit is checked by `analyzeUnit` (`src/frontend/unit-check.ts`) from its items, with its imports' interfaces; imports and the platform header are the loader's business, not the checker's. The result is one `CheckedProgram`. `summarize` in `src/frontend.ts` derives the `items` and throw and effect provenance that `checkSourceWithItems` returns from the root unit, and `checkProgramTests` runs the root unit's tests.

`analyzeProgram` takes the units in dependency order. `checkModule` reads the program state and returns one outcome for a unit: `skipped` when a dependency has no interface, `failed` with its diagnostics, or `checked` with its interface, bindings and named definitions. Only `addOutcome` and `addSupplied` (for a unit whose interface the host supplied) write to the state, and `finishProgram` adds import chains to the diagnostics and either throws them or returns the program. The steps of `checkModule` are in `src/module-check/`, which no other source file imports:

1. `imports.ts` binds what the unit imports, and refuses or poisons what it cannot.
2. `names.ts` rewrites the unit's names to identities, when `analyzeUnit` calls it. `report.ts` shows identities as source names again.
3. `exports.ts` collects the exports, withdraws those that leak a private type, and checks that a published library states every type.
4. `publish.ts` builds the interface and the bindings. `metadata.ts` holds the definitions of every unit so far, which later units resolve transitive types against.

[Typed IR](done/typed-ir.md), [optimized IR](optimized-ir.md), [representations](done/representations.md), [concrete IR](done/concrete-ir.md), and the [backend contract](done/backend-contract.md) describe the phase boundaries. The older pointer evaluator and legacy decomposition have been removed; the path above is the only checking and lowering path in `src/frontend/` and `cli/`. The interactive hot-reload runtime is separate from this compile pipeline: `src/hot/` holds the session, which `session-core.ts` shares between a reference engine (`session.ts`) and a compiled TypeScript engine (`ts-session.ts`), and the CLI adapters, and `web/hot.worker.ts` with `web/hot-driver.ts` is the browser side (see [hot reload and the live REPL](hot-reload.md)). Compiled C and Go programs hot-reload from the CLI through `src/hot/compiled/`, which builds each edit as a new version and loads it into the running binary. The slots and the forwarding prologue are in `src/backend/hot.ts`, and the runtime text is in `src/backends/c/hot-runtime.ts` and `src/backends/go/hot-runtime.ts`; see [compiled programs](hot-reload.md#compiled-programs).

`laminar dev`, the browser dev server, runs outside the compile pipeline and calls into it. In `src/dev/`,
`session.ts` builds a `ts-browser` application into the files a page loads, one generation per build;
`swap-key.ts` decides which generations a page may swap to; `facade.ts` emits the stable module a host
imports; and `host-check.ts` and `mirror.ts` check the host and write its declarations into the platform
package. In `cli/dev/`, since nothing under `src/` uses the network, `server.ts` serves the files and the
socket, and `client.ts` runs in the page. See [browser pages](hot-reload.md#browser-pages-laminar-dev).

## Shared types

`ElaborationBuilder.finish` gives each solved type of a definition, and each position (`SemanticFlow`), one object,
made through a `TypeTable` (`src/core/type-table.ts`) that lives for that one call. Lowering and the item codec
keep the sharing. Two rules follow for every pass that reads an elaboration or a typed program:

- **Nobody may change a type.** It would change everywhere the object is shared. A pass that needs another type
  makes a new one, or writes to a copy of its own. A normal run does not check this, as freezing costs time;
  under `LAMINAR_VERIFY_IR=1`, which the Bun tests set, `freezeChecked` freezes the data and such a write
  throws. Use `freezeChecked` for compiler data, and do not freeze it in every run.
- **Identity proves equality, not inequality.** If `a === b`, they are the same type. If not, they may still be
  equal: equal types of two definitions are separate objects, as are those that a later pass builds, and two
  arrows whose different effect variables came to hold the same effects. Compare with `structuralEqual` or
  `typeKey`, and do not use a type object as a map key except to remember what was computed for that object.

## Backend lowering

Each target's lowering lives in `src/backends/<target>/lower/`, one file per concern, with `lower.ts` in the target directory as its entry point. Lowering is top-level functions over a few named state objects, not methods on one context. Each target has a module object for the whole program (`WasmLowering`, `CLowering`, `GoLowering`, `TsModule`) and a `FunctionState` for what is known at one point of one function. TypeScript adds `BlockState` (`block.ts`) and a read-only `FunctionPlan` (`plan.ts`), which holds what can be decided before printing; the `FunctionState` holds what printing changes. Each instruction is one function, grouped by kind (`calls.ts`, `branches.ts`, and so on), and `instructions.ts` switches on the instruction's `op` and ends in `satisfies never`. Lowering a nested block is passed in as a `LowerBlock`, because instructions hold blocks, which keeps the import graph free of cycles. C and Go use the same file and object names (`names.ts`, `layouts.ts`, `code.ts`, `registry.ts`, `state.ts`), so the two can be compared file by file.

A `ConcreteLayout` states what it is in `origin` (`LayoutOrigin` in `src/concrete-ir/concrete-ir.ts`): data of a semantic type, an aggregate, a lens, an environment or a callable. Its `key` is derived from the origin; the verifier rebuilds it and refuses a mismatch (`src/concrete-ir/verify-concrete.ts`). A `synthetic` origin marks a layout that a backend makes up while lowering, and it never appears in a `ConcreteProgram`. Keys are opaque: compare or hash them, never parse them. Their text is kept exactly, because C and Go names contain a hash of it.

`src/definition-names.ts` is where the `native/` and `constructor/` prefixes are built and taken apart (`nativeDefinition`, `nativeName`, `constructorDefinition`, `isConstructor`). A native's name may be an operator, so it is never split at its last slash: `native//` is division.

To show that a refactor changes no emitted code, run `scripts/emit-backend-snapshot.ts` on the old and the new commit with the same `--shard` count, and compare the two output directories with `diff -r`. It writes the emitted text of every target and variant over a fixed set of programs, one manifest row per job (emitted, rejected, crash or skipped), with a hash of the Wasm binary and the TypeScript `castCount`. Its usage is in the script's header.

## Phase-owned caches

Caching follows one rule ([phase-owned-caches.md](done/phase-owned-caches.md)): generic storage is written once, and each phase owns its key and codec. `src/cache-types.ts` defines the two generic shapes — a `CacheStore` is bytes by key, a `Memo<In, Out>` is values by the input a phase keys on — and `CompileSession` is the composition a host builds and hands the pipeline: `{ parse, check, verified, lowering, optimization, emit }`, which every source-compiling entry takes in its
`session` option (`sessionOf` composes one from an `ItemCache`). The check layer owns the checked-item keys, the item codec (`src/cache/item-codec.ts`) and the `ItemBacking` tiers (directory, IndexedDB, prebuilt, tiered), which sit behind `CacheStore` through the `ItemBackingStore` adapter; `parse` is `parseSource` with its reports remembered and shared, so nobody may change one (tests freeze them); `typed-ir` owns the lowering memo; `optimized-ir` the optimization memo, and emission is `EmitCache` as it is, passed to backends as an optional decorator. A phase never reads another phase's keys: `BuildCache` and `BoundaryArtifactCache` keep their own keys and terminology. The key strings and hit/miss stats are pinned by `test/cache-keys.test.ts`, so any drift in a key is a deliberate, visible change.

## Parser generation

The shared lexer, grammar runtime, generator, and its tests live in `parser-generator/`. Laminar source uses the default lexer configuration, which recognizes character literals. The generator uses `grammarConfig` when reading grammar files so their embedded JavaScript can contain single-quoted strings.

The Laminar grammar is `src/frontend/laminar.cst`; regenerate its checked-in parser with `bun run laminar-parser`. `bun run self` regenerates the generator's self parser. Run both after changes to generator behavior and commit any resulting parser changes.

A `.cst` rule has a header and alternatives. The header may carry a layout, as in `Rule @layout(loose) { ... }`, which names a layout declared with `@layout name = ...`. An alternative may carry a label, written before its pattern with no space after the `@`: `@match_expression [" " "match" ...] -> (...)`. A label is a lowercase identifier starting with a letter (`[a-z][a-z0-9_]*`), so it can name a tree-sitter node. Several alternatives may share one label. `layout` is reserved. The two annotations cannot be confused: `@layout(...)` follows a rule name, and a label comes before an alternative. Labels are data for the editor syntax description (`labels` in `SyntaxDescription`, by rule and alternative index). The strict parser ignores them, and the generated parser is the same with or without them.

In the generated tree-sitter grammar (`bun run tree-sitter`), a labelled alternative is a node with that name, its bindings are the fields, and an unlabelled one adds nothing to the tree. On a statement alternative such as `["\n" [" " "let" ...] ...body:*Linear]` the label names the statement, not the rest of the block after it. Generation fails for a label that can never appear, and for alternatives that share a label but disagree about what a field holds. The command also writes `highlights.scm`, from the keywords and captures in `parser-generator/highlight-metadata.ts` that the web highlighter uses, and fails for a capture that is not a field of the tree. `bun run tree-sitter -- --print-nodes` lists every node and field. After changing the grammar or its labels, run `bun parser-generator/editor/tree-sitter/golden.ts --update` and read the diff of the golden trees. The [tree-sitter plan](plans/tree-sitter-generation-plan.md) has the details. The steps for the editor, from generating the grammar to pinning it in Zed, are in [tree-sitter-workflow.md](tree-sitter-workflow.md).

## Tests

For local iteration, start with [an explicit test file or filter](../CONTRIBUTING.md#pick-a-test-slice). The broader tiers below are for targeted lanes (with a path or name filter) or deliberately scheduled integration runs.

| Command | Coverage |
| --- | --- |
| `bun run test:core` | Frontend, parser generator, IR, reference, and backend unit regressions. Keeps the corpus rejection snapshot and omits the corpus execution/emission batches, C reachability scan, and extended tier. |
| `bun run test:reference` | Every regression file, including the reference corpus, C and Go emission, C reachability, and extended reference tests. |
| `bun run test:execution` | Discovers the full suite with native C and Go execution enabled, including shared corpus programs, targeted backend checks, host exports, command-line builds, and compiled random seeds. Use `bun run test:native` or `bun run test:go` for one lane. |
| `bun run test:extended` | Reference execution of the random owned-lens, task, and throw seeds, and the algorithm reference fixtures. |
| `bun run test:wasm` | Direct Wasm: the shared corpus on Bun and Node, runtime, platform, and bridge tests. |
| `LAMINAR_BACKENDS=wasm bun run test:random` | 40 random owned-lens seeds and 40 throw seeds compiled and compared with the reference. Use `ts` for the TypeScript backend. |
| `bun run test:algorithms` | Algorithm differential checks, native interoperability and malformed-input checks, and C sanitizer benchmarks. Prints the output directory for the run. |
| `bun run test:full` | TypeScript checking, full reference and emission coverage, both execution backends, and all algorithm gates. |

`bun run test` runs the default reference/emission regression suite with four
isolated file workers. `bun run test:serial` runs Bun in one process for
diagnosis. Both accept Bun flags and respect `LAMINAR_BACKENDS` or the legacy
`LAMINAR_EXEC=1` opt-in. The named tiers select their backends explicitly and
accept Bun test flags and filters, except `test:algorithms` and `test:full`.
For example, `bun run test:native ./test/corpus` runs the native corpus with
sanitized `-O0` and plain `-O2` builds.

Regression tests use clang for native target detection, Go for the CLI emission
tests, and Python 3 for the algorithm reference fixtures. The named execution
tiers require clang for native and Go with gofmt for Go. The native lane
runs four isolated file workers and the Go lane runs two. Each worker runs one
compiled case at a time, with Go builds limited to one build action at a time
and two Go runtime schedulers per process. The algorithm gates require clang,
Go, and Python 3.

The default suite and `test:reference` exercise the accepted corpus with the
reference evaluator and, separately, the value-passing `linear` backend
([linear-ir.md](linear-ir.md)). `test/linear-corpus.test.ts` runs supported
cases and tracks unsupported cases in a rejection snapshot, independently of
`LAMINAR_BACKENDS`.

[CI](../.github/workflows/backend.yml) does not run for a change that touches only Markdown files.
After editing docs, `bun test ./test/docs-links.test.ts` checks their links, and
`bun test ./test/impl.test.ts -t 'examples in the documentation'` runs the examples read from them.

In [CI](../.github/workflows/backend.yml) no job may run longer than 15 minutes.
The regression, TypeScript, native and Go jobs are split into shards, balanced by
the per-file durations in `test/ci-timings.json`. When a job comes near the limit,
add a shard. The files in `test/dedicated-tests.ts` have jobs of their own, so the
corpus jobs pass `--skip-dedicated` to leave them out.

Shared samples and backend helpers live in `test/backend/`. The corpus file
workers live in `test/corpus/`, and `test/corpus.test.ts` checks negative
classifications and backend restrictions. Reproduce a random failure with its
half-open seed interval, for example
`LAMINAR_LENS_SEEDS=29-30 bun run test:go owned-lens-random`. The throw
generator uses `LAMINAR_THROW_SEEDS` with the same interval syntax. For Wasm and
TypeScript, select the backend directly, for example
`LAMINAR_BACKENDS=wasm LAMINAR_THROW_SEEDS=29-30 bun test throws-random -t 'on seed'`.

CI runs the regression, TypeScript, direct Wasm, native, Go, algorithm, platform,
and playground jobs independently. A push to `main` runs all of them. A pull request
runs those that [ci-plan.ts](../test/ci-plan.ts) picks from its changed files, and
each one picked must pass. A branch without a pull request runs nothing. The
TypeScript and direct Wasm jobs also run `test:random` for their backend. The regression job reuses compatible per-file
timings to schedule work and publishes fresh timings on each run.

### Change-aware local feedback

`bun test --changed=HEAD --parallel=4` uses Bun's static import graph to select
regressions for the current working-tree diff. Compare branch changes against an
explicit base revision with `bun test --changed=<base-revision> --parallel=4`.
For changes since the branch point, resolve that revision first, for example
`bun test --changed="$(git merge-base HEAD origin/main)" --parallel=4` (substitute
your integration branch). An explicit base includes committed branch changes as
well as staged and unstaged changes; `HEAD` covers local edits only.

Use `bun run test:changed --dry-run` to preview change-aware selection. It supplements static imports
with the file-read dependencies below. Use
`bun run test:changed --base <base-revision> --dry-run` for branch changes. The dry run prints JSON
containing changed paths, commands, and fallback reasons without executing anything. Check the plan
before removing `--dry-run`: both full-validation fallbacks and broad static-import selections may
be too large for local iteration. The wrapper includes nonignored untracked files. Git inspection
failures, including missing base revisions in shallow clones, select full validation.

| Changed input | Additional coverage or fallback |
| --- | --- |
| `src/systematic.test.lm`, `test/flow.test.lm` | Snapshot corpus classifications, every reference/C/Go corpus batch. |
| `test/diagnostics/**/*.lm` or `.txt` | Diagnostic messages and diagnostic-code coverage. |
| `examples/*.lm` | Reference examples, diagnostic mutations, and Go task/example checking. |
| `lib/**/*.lm` | The module `test` blocks of the state library, the randomized walk and todo example tests, the direct Wasm walk, and the formatter check. Native and Go lanes run when `executionEnabled` selects them. |
| `test/state/*.lm` fixtures | The randomized walk on reference and TypeScript, and its Wasm test. |
| `examples/state/*.lm` | The todo example's exact output, the playground picker, and the formatter check. |
| `parser-generator/self.cst` | Generator self-hosting tests. |
| `src/frontend/laminar.cst` | Full validation; first regenerate the checked-in parser with `bun run laminar-parser`. Other grammar inputs without a narrow owner also require full validation. |
| Algorithm workload `.lm` files, shared `laminar/io.lm`, and `probes/{integers,bitwise}.lm` | Algorithm reference assertions plus the differential, interoperability, and sanitizer gates. Unowned probes require full validation. |
| Existing `.test.ts.snap` files | Their test file, including snapshots outside `test/`. |
| Frontend/checker source text read by the diagnostics coverage guard | Diagnostic-code coverage in addition to Bun's static import selection. |

The selected local tier pins the reference backend and runs C/Go emission;
it does not enable compiled execution, except for the standalone algorithm gates
when their fixtures change. Code and fixture selections run as separate passes
so Bun's `--changed` filter cannot discard the explicit fixture owners. A test
selected by both passes can run twice. Existing test edits and new test files
are also selected directly. No passing test results are cached.

Changes to shared test helpers, build/test runners, package dependencies,
configuration, toolchain files, removed/renamed paths, new non-test modules, or
any input without a reliable rule select `bun run test:full`. The contributor guides
and Markdown under `docs/` are not test inputs. The wrapper accepts only `--base`
and `--dry-run`, so filters cannot narrow a full-validation fallback. Use explicit
test files or a filtered backend lane instead. Changes to installed toolchains or
environment variables have no Git diff and are not detected by this wrapper.

This is local feedback, with no claim of complete change selection. Leave broad
integration coverage to the CI gate or an explicitly requested full run. Maintain
the rules in `test/changed.ts` whenever a test begins reading a new runtime input.

### Reusing backend builds

The C and Go execution helpers and `buildCompiled` cache successful external
compiler outputs in a shared directory. Checking, specialization, emission and
Go formatting still run. Every execution uses a fresh directory and a copy of
the binary, then checks the current result, stdout, stdin-driven effects and
runtime failures. Sanitized `-O0` and ordinary `-O2` are separate artifacts;
timeouts and `ASAN_OPTIONS` continue to apply on every run. No test outcome is
cached.

| Environment variable | Behavior |
| --- | --- |
| `LAMINAR_BUILD_CACHE=0` | Bypass lookup and publication for cold validation. |
| `LAMINAR_BUILD_CACHE_DIR` | Shared directory, default `$TMPDIR/laminar-backend-cache-v1` (using the OS temporary-directory default). Set an absolute persistent path to share across shells/worktrees with different temporary roots. |
| `LAMINAR_BUILD_CACHE_SALT` | Additional key input; change after an uncaptured system-library/SDK update or a compiler wrapper's hidden input changes. |
| `LAMINAR_BUILD_CACHE_STATS=1` | Emit one JSON event per successful build request on stderr: hit/miss/bypass, key when available, and external build milliseconds. Normal output stays unchanged. |
| `LAMINAR_BUILD_CACHE_MAX_MB` | Soft disk limit, default 4096 MiB. |
| `LAMINAR_BUILD_CACHE_MAX_DAYS` | Entry age limit during pruning, default 7 days. |

Cache keys include complete generated source bytes, language, the supplied full
target (or a host/toolchain profile for older direct helper calls), exact flags
with only the harness-created input/output arguments normalized, resolved
compiler executable identity/version, build environment fingerprints, OS
identity and toolchain/SDK probes. Go's derived `GOGCCFLAGS` probe contains a
fresh Go build-directory mapping; only that generated mapping is normalized.
Relevant build environment variables and all explicit Go helper environment
overrides are hashed; raw values are absent from entry manifests. Paths
embedded in the source remain significant. The shared corpus passes its full
target to both build helpers.

Entries publish atomically under a per-key process lock, include executable
checksums/source fingerprints, and copy into the caller's temporary directory.
Concurrent builders wait for the publisher; failed/dead builders release or
relinquish their lock. A synchronous call encountering an async build in its own
process builds independently to avoid blocking the callback that would release
its lock. Missing, incomplete or corrupt entries rebuild. Unavailable cache
storage or identity probes fall back to ordinary builds. Per-run failure
directories retain generated source and build diagnostics.

Retention prunes older entries after publication, at most every 16 builds or
10 seconds per process by default. Explicit retention settings prune each
publication. The limit can briefly be exceeded by concurrent/active publishers;
a cached executable copy remains safe if its entry is evicted. Abandoned
publication directories older than one hour are removed during pruning. Delete
the configured cache directory to clear it, with no test coverage impact.

Wasm caching is deferred: its JavaScript/Wasm companion-file execution remains
unchanged. Host-export/library helpers that build extra inputs retain their
existing uncached paths. C local/nonstandard/macro includes, source-path/time
macros, extra include/tool flags, and Go external imports, cgo directives,
embedded files and overlay-like flags bypass caching. Supported standard
headers and Go imports use conservative allowlists; an unfamiliar form rebuilds.
Automatic probes do not hash entire SDKs or system libraries, nor arbitrary
compiler-wrapper dependencies. Use the salt or bypass after those inputs change.
Cache directories are local trusted build storage, not a source for untrusted
executables.

A small reproducible probe always checks/emits eight cases and verifies their
results (native runs both profiles):

```sh
LAMINAR_BUILD_CACHE_DIR=/tmp/laminar-probe-native LAMINAR_BUILD_CACHE_STATS=1 bun bench/backend-cache.ts native
# Repeat for a warm run, then change one case:
LAMINAR_BUILD_CACHE_DIR=/tmp/laminar-probe-native LAMINAR_BUILD_CACHE_STATS=1 bun bench/backend-cache.ts native partial
LAMINAR_BUILD_CACHE=0 bun bench/backend-cache.ts native
# Substitute `go` to probe Go; use GOFLAGS=-p=1 GOMAXPROCS=2 for the CI budget.
```

`bun test test/build-cache.test.ts` checks artifact invalidation, concurrent and
failed publication, corruption, cross-worktree reuse, retention, execution
assertions and cleanup isolation. CI restores/saves execution-lane artifacts
partitioned by runner platform, architecture, backend and detected toolchain.
The internal key still validates each restored entry against the current build.
