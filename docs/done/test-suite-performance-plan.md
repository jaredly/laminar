# Plan: faster test feedback and reusable backend builds

Phases 1, 2, 3, and 4 are complete. The initial investigation completed on 2026-11-30 at
`9f83eb3`.

## Outcome

Reduce the time needed for local feedback and full CI validation while preserving
the existing regression cases, reference comparisons, sanitizer checks, and
optimized execution checks. Start with Bun's existing file workers, then remove
large scheduling bottlenecks and cache successful backend build artifacts.

Keep a documented full-validation command. A faster local tier must make its
coverage explicit; it must not silently replace full validation.

## Measurements and findings

These are single local runs on an arm64 host reporting 18 available CPUs, using
Bun 1.4.2, the version pinned by the backend CI workflow. Existing dependencies
were shared into the new worktree through a `node_modules` symlink. No other
benchmark from this investigation ran concurrently with the suite measurements.
Treat the numbers as directional rather than statistically stable benchmarks.

| Command | Wall time | Result |
| --- | ---: | --- |
| `bun test --timings=/tmp/laminar-serial-timings.json --update-timings` | 174.01 s | 5,122 pass, 569 skip, 32 snapshot-access failures |
| `bun test --parallel=4 --timings=/tmp/laminar-parallel-timings.json --update-timings` | 58.32 s | Same pass, skip, and failure counts |
| `bun test --parallel=4 --no-isolate --timings=/tmp/laminar-no-isolate-timings.json --update-timings` | 52.45 s | 5,154 pass, 569 skip, zero failures |

All three runs discovered 5,723 tests across 143 files. The first two ran inside
a sandbox that allowed reading snapshots but denied opening them read-write.
Bun opens existing snapshots read-write even during comparison. The final run
had the required access and passed, including those 32 snapshot tests. Thus the
first two timings are not passing-suite baselines. A complete backend execution
suite and remote CI were not measured.

Four isolated file workers reduced elapsed time by approximately 3x. Reusing
modules within each worker saved another six seconds in this sample. Prefer the
isolated mode initially; passing once with shared modules does not establish
that every future ordering is safe.

Largest files in the serial run, including file setup:

| File | Time |
| --- | ---: |
| `test/corpus.test.ts` | 49.24 s |
| `test/owned-lens-random.test.ts` | 19.85 s |
| `test/throws-random.test.ts` | 13.30 s |
| `test/c/functions.test.ts` | 12.28 s |
| `test/algorithm-benchmarks.test.ts` | 8.75 s |
| `test/deferred-storage.test.ts` | 5.23 s |
| `test/go/execute.test.ts` | 4.83 s |
| `test/diagnostics-mutations.test.ts` | 4.40 s |

### Scheduling and repeated work

- The default corpus runs 814 C/Go emission cases. Their reported test durations
  total approximately 37.53 seconds; reference cases total another 7.22 seconds.
  File workers cannot divide this file. It still took 45.71 seconds in the
  passing parallel run, making it the principal remaining scheduling bottleneck.
- The random-program files run hundreds of seeds in synchronous loops within
  individual tests. Marking these tests concurrent would not give those loops
  additional CPU cores.
- The C functions test scans every shared execution sample inside one test.
  This is another candidate for deterministic batching.
- `test/corpus.test.ts` checks snapshot acceptance during registration and again
  during classification. Emission calls `compileSource` separately for C and Go,
  which repeats checking. Sharing checked programs through `compileProgram` is
  worth measuring, after verifying that lowering does not mutate shared input.
- The corpus and Go execution harness already use async subprocesses and cap
  their own concurrent build jobs at four. Those limits are local to each
  harness/process, not a machine-wide compiler budget.

### Suite boundaries

At the start of this plan, most compiled execution required `LAMINAR_EXEC` or
`LAMINAR_BACKENDS`. The Go harness tests in `test/go/execute.test.ts` and
`test/go/phase0.test.ts` still built programs whenever Go was installed.

`.github/workflows/backend.yml` ran regression tests, an explicitly
listed execution gate, algorithm differential checks, interoperability checks,
and sanitizer benchmarks sequentially in one job. Its explicit execution list
must be reconciled with newer execution tests when defining replacement tiers.
Preserve tests outside `test/`, including `parser-generator/` and `src/`.

### Artifact reuse

The async C and Go helpers create fresh temporary directories and delete
successful programs. `src/build.ts` provides a separate synchronous build path;
`src/compiled-test-runner.ts` removes its successful build directories too.

A probe compiled three shared execution samples and ran each resulting binary
five times. Approximate observed ranges were:

| Stage | Time |
| --- | ---: |
| Laminar checking/emission | 35–53 ms |
| C build, each of sanitized `-O0` and plain `-O2` | 77–88 ms |
| Go build | 120–132 ms |
| Run existing sanitized C binary, median per sample | 72–85 ms |
| Run existing optimized C binary, median per sample | 10–11 ms |
| Run existing Go binary, median per sample | 5–7 ms |

These probes used `buildCompiled`; they are not whole-suite cache benchmarks.
In particular, sanitizer startup remains substantial on this host. Executable
caching will not accelerate the default suite's reference evaluation or emission.

A separate minimal Go probe, verified with access to Go's normal build cache,
showed identical source in a fresh directory invoking both compiler and linker
(approximately 137–144 ms). Rebuilding in the same directory reused both
(approximately 58 ms). With `-trimpath`, a fresh directory reused compilation
but still linked (approximately 130 ms after initial cache population). Merely
enabling Go's existing cache or adding `-trimpath` does not eliminate executable
construction in this harness.

## Phase 1: enable file workers and retain timing evidence

- [x] Make the normal package test script use `bun test --parallel=4`, preserving
  argument forwarding and an explicit serial command for diagnosis.
- [x] Add the same bounded file parallelism to the regression CI step; choose a
  smaller worker count if runner CPU or memory measurements justify it.
- [x] Record per-file timing JSON as a CI artifact. Use `--timings` to improve
  scheduling when a previous compatible timing file is available; missing or
  stale timing data must affect scheduling only, never test inclusion.
- [x] Compare repeated serial and parallel runs without overlapping benchmarks.
  Record medians, runner configuration, test/skip counts, and peak memory.

Exit criteria: full regression coverage passes with isolated workers, counts and
snapshot results match serial execution, and representative runs show a material
wall-time reduction. Keep `--no-isolate` optional until ordering and state leakage
have been assessed. Do not globally enable `--concurrent` as a substitute for CPU
parallelism.

### Phase 1 measurements

On 2026-12-01 at `7bb9c6c` with the Phase 1 changes, the package scripts ran
alternating serial and parallel regressions with fresh timing files and JUnit
reports. The runs did not overlap. The local runner was arm64 macOS 26.6.2 with
18 available CPUs, 48 GiB RAM, Bun 1.4.2, Go 1.26.3, and Apple clang 21.

| Mode | Wall times | Median | Sampled peak RSS |
| --- | ---: | ---: | ---: |
| `bun run test:serial` | 174.42 s, 162.52 s | 168.47 s | 1,586 MiB, 1,705 MiB |
| `bun run test` with four isolated workers | 61.15 s, 60.59 s | 60.87 s | unavailable, 4,624 MiB |

Four isolated workers reduced median wall time by 64% (2.77x faster). Peak RSS
sums the processes' resident memory at 100 ms sample intervals, including
compiler subprocesses in scope. The serial sampler used the command's process
group. For parallel runs the sampler used the descendant process tree because
Bun moves processes outside the original group. The first parallel run lacked
that sampler.

One additional four-worker run loaded the first parallel run's timing file.
It finished in 53.39 s with a sampled peak RSS of 4,011 MiB.

Each run reported 5,154 passes, 569 skips, zero failures, and 33,986 assertions
across 143 files. The JUnit reports agreed on each test's file, name, and
outcome, and all 143 file paths appeared in the timing JSON. Serial reported
62 snapshot comparisons and the tracked snapshot files retained their hashes.
A two-file fixture ran the CI regression command with missing, stale,
malformed, and incompatible timing history. It covered both files and produced
fresh timing JSON in every case, including an intentional snapshot mismatch
that returned a failing status.

The backend workflow targets `ubuntu-24.04` with four isolated workers,
Bun 1.4.2, and Go 1.26.x. These measurements cover local regression runs.
GitHub Actions elapsed time and memory remain unmeasured.

## Phase 2: partition expensive tests and define coverage tiers

- [x] Move corpus discovery and case definitions into helpers that register no
  tests. Split reference, C emission, and Go emission into separate scheduling
  units, and batch cases further where necessary to avoid one dominant file.
- [x] Divide random seeds and the C reachability scan into deterministic batches
  that file workers can distribute. Preserve every current seed, coverage guard,
  case identity, failure source, and seed-reproduction environment variable.
- [x] Cache snapshot acceptance/classification within one invocation. Measure
  reuse of checked programs before changing compiler intermediate-state reuse.
- [x] Document explicit commands for core regression tests, full reference and
  emission coverage, compiled execution, and extended randomized/benchmark work.
- [x] Make Go execution gating consistent with the chosen tiers. Missing selected
  CI toolchains must fail, rather than turn a required tier into successful skips.
- [x] Separate native and Go CI jobs, then consider independent sanitizer and
  optimized native lanes. Preserve both native configurations and the existing
  algorithm correctness, interoperability, and sanitizer gates.
- [x] Coordinate worker and subprocess limits. Four workers each admitting four
  builds can exceed the intended budget, especially with Go's internal parallelism.
  Audit fixed `/tmp` fixture paths before allowing previously separate runs to
  overlap; use isolated runtime fixtures without needlessly varying emitted code.

Exit criteria: the union of tiers retains all prior coverage, batches have no
missing or duplicated case IDs, and full CI still runs every required tier.
Measure load imbalance and total CPU cost as well as elapsed time: repeatedly
loading corpus fixtures in many workers can offset partitioning gains.

### Phase 2 measurements and coverage

On 2026-12-01, four isolated workers on the Phase 1 host ran the regression
suite with and without prior file timings. CPU time sums user and system time
reported by `/usr/bin/time -p`. Total file time sums the Bun duration of each
file, including setup. It measures worker occupancy.

| Run | Wall time | CPU time | Total file time | Longest file |
| --- | ---: | ---: | ---: | ---: |
| Phase 1 without timings | 60.59–61.15 s | Unmeasured | 205.65–210.47 s | 51.73–52.64 s |
| Phase 1 with timings | 53.39 s | Unmeasured | 204.40 s | 53.21 s |
| Phase 2 without timings | 64.02 s | 321.41 s | 245.09 s | 11.14 s |
| Phase 2 with timings | 57.01 s | 297.22 s | 223.14 s | 10.18 s |

The longest reference, C, or Go corpus batch took 7.62 s in the timing-guided
run. Partitioning removed the dominant file and increased total file time. Each
isolated corpus worker reloads the fixture preludes and checks whether the
cases in its batch are accepted. The snapshot summary memoizes classification
for each case. The emission batches avoid evaluating expected results. Full
regression wall time increased in these samples. `test:core` provides a
smaller local tier with explicit coverage.

A probe on 31 sources compared independently checked C and Go compilation
with compiling both targets from each checked program. The emitted code was
identical, and the serialized checked programs did not change. Across two
probes the independent checks took 1.09 and 1.03 s, and the shared checks took
1.08 and 0.91 s. The corpus continues to check each target independently.

The timing-guided regression passed 5,956 tests, with 603 skips and zero
failures across 166 files. JUnit comparison with Phase 1 matched all 817
reference case names and all 814 emission cases per target. The two existing
samples named `tuple` have distinct case sources and batch paths. Timed file
inventories and test outcomes under `src/` and `parser-generator/` matched.
Tracked snapshots retained their contents. The comparison accounts for
separate emission registrations, batched reachability and generators, three
new partition checks, and backend-specific execution registrations.

The seed checks cover the default 300 reference seeds per generator mode, the
40 compiled seeds per applicable backend and generator, and the 20 compiled
Go task seeds. Focused tests also cover an uneven custom range, single-seed
reproduction, and malformed and unsafe ranges. Each batch enforces its share
of the existing cleanup and throw coverage thresholds. Failure messages carry
the seed and source.

The [test tiers](../architecture.md#tests) include full validation and targeted
reference, execution, and extended commands. CI runs native, Go, regression,
and algorithm validation in separate jobs behind the existing `backend` check.
The execution jobs discover the full test suite with backend-specific gates,
covering execution files added since the original CI allowlist. The native job
keeps both sanitizer and optimized configurations together so a shared case
checks both configurations. Emscripten cases run when its toolchain is
available. Missing selected clang or Go failed the named execution tiers in
an empty-PATH fixture. With a failing Go stub on PATH, the reference tier's
Go harness files made no toolchain calls and both Go layout assertions ran.

The native job runs four file workers. The Go job and combined execution
command use two workers with `GOFLAGS=-p=1` and `GOMAXPROCS=2`. Compiled cases
run sequentially within each worker. Corpus file outputs use fresh temporary
directories with paths supplied via stdin, and runtime-import probes use an
isolated fixture directory. The algorithm job uses fresh output directories
for each run. A two-file fixture verified that absent, stale, malformed, or
incompatible timing history still covers both files and propagates a snapshot
failure.

The expanded execution gate exposed four stale fixtures. Structural equality
and shared vector storage now use the checked-entry adapter and still assert
their returned values. The indexed-assignment bounds case asserts the value's
stdout before the late bounds failure. The test-runner comparison registers an
unmatched pattern as a checker rejection and compares status, output, and the
common failure message. Reference-only excerpts and the additional formatted
assertion operands have separate reference tests.

The first native run passed all 817 corpus executions. Its failures included
the four stale fixtures and 91 Wasm cases with the local Homebrew Emscripten
build unable to resolve system-library paths. A focused run without Emscripten
passed 66 tests (one optional Wasm skip), including the four corrected fixtures
on both compiled targets, native host exports, and both C optimization
profiles. The Wasm host-export probe passed with canonical writable
`TMPDIR` and `EM_CACHE` paths on this host. The native tier resolves the
existing temporary-directory path on macOS and leaves Emscripten's cache
location under the caller's control.

The full Go lane passed 5,620 tests with 311 skips and zero failures in
581.49 s. The native and Go JUnit reports matched the reference inventory of
817 corpus cases and confirmed all 80 native and 100 Go compiled random cases.

All 91 previously failing Wasm/optimization checks subsequently passed with
canonical temporary paths. A separate fresh-cache host-export probe confirmed
that resolving the existing macOS temporary path is sufficient; the runner does
not replace the caller's persistent Emscripten cache. The core tier passed
3,482 tests with 603 skips in 24.08 s, and the extended tier passed all 25 tests
in 15.06 s.

CI-mode validation exposed an existing `it.only` in the parser-generator self
tests. Removing it restored six previously hidden cases. Their fixtures now use
the complete line reader, the current comma-list/wrapper grammar and AST
snapshots, and the production module generator for two-generation self-hosting
(including grammar helper functions). All seven self tests pass with `CI=true`.
The algorithm interoperability harness also needed to unwrap successful checked
Laminar results before comparing them to plain C/Go results. It now passes all
104 interoperability cases while retaining strict failure handling.

The existing algorithm differential gate passed 288 results from 28 builds;
the sanitizer gate passed 144 results from 14 builds. Both summaries reported
`status: ok`. The initial combined algorithm command stopped at the stale
interoperability assertion; the corrected interoperability and remaining
sanitizer stages were then rerun successfully. GitHub Actions itself has not
been executed remotely.

Final CI-mode reference validation passed 5,962 tests with 603 skips and zero
failures across 166 files in 66.16 s (33,976 assertions). TypeScript and
`git diff --check` passed. This final count includes the restored self tests.

## Phase 3: cache successful backend build artifacts

Always run Laminar checking and emission. Look up the external build only after
the complete generated source is known. This naturally invalidates a cached
executable when a compiler change affects emitted code, while retaining hits
when source changes leave the generated program identical.

- [x] Define a versioned cache key containing generated code, language, complete
  target identity, resolved compiler identity/version, normalized build flags,
  relevant build environment, and SDK/system-library identity. Separate sanitized
  `-O0`, plain `-O2`, native, Go, and Wasm artifacts. Provide a cache salt/bypass
  for toolchain or system changes not captured reliably by automatic detection.
- [x] Normalize harness-generated input/output directory arguments in the key,
  rather than hashing fresh temporary paths. Do not erase meaningful path literals
  from generated source. Include any additional headers, host code, or other build
  inputs before extending caching to library/host-export builds.
- [x] Implement shared artifact storage for the async C/Go helpers and synchronous
  `buildCompiled` path, preserving their diagnostics and cleanup contracts.
  Cache successful builds only; never cache a passing test result.
- [x] Publish complete entries atomically and coalesce concurrent builds of the
  same key. Incomplete/corrupt entries become misses. A failed builder must not
  leave waiters stuck or a partial artifact visible.
- [x] Run artifacts in isolated execution contexts. Retain all Wasm companion
  files if Wasm is supported; otherwise explicitly defer Wasm caching. Existing
  callers must never recursively delete the persistent cache entry as cleanup.
- [x] Always rerun binaries with current stdin, runtime environment, sanitizer
  settings, timeout, expected result, expected stdout, and file-effect assertions.
  Changing an expectation must immediately produce the new assertion outcome.
- [x] Add hit/miss/build-time reporting, a configurable shared cache directory,
  bounded disk retention, and a straightforward bypass for cold validation.
- [x] Add focused correctness tests for flag/toolchain/source invalidation,
  concurrent publication, failed builds, corruption, current assertions, and
  cleanup isolation. Avoid timing assertions as correctness tests.
- [x] Benchmark cold, warm, partially changed, and bypassed runs on the same
  backend subset. Only then measure the full execution suite and integrate CI
  artifact-cache restore/save, partitioned by platform and toolchain.

Exit criteria: cold and warm runs execute the same assertions and catch the same
intentional failures; unchanged builds hit across worktrees; changed build inputs
miss; failures retain useful diagnostics. Report measured savings without
assuming that cache hits eliminate emission, runtime, or sanitizer startup.

### Phase 3 implementation and validation

The shared `src/build-cache.ts` wraps only the external compiler callback in the
async C/Go helpers and synchronous `buildCompiled`. Each call keeps its fresh
source/build directory and copies a checked immutable artifact into it. Existing
runtime invocations and assertions remain outside the cache. Wasm companions
and the separate host-export/library build paths remain uncached.

Persistent identities use compiler/configuration/SDK content digests and stable
resolved paths, with stat fields used only to memoize local digest reads. This
allows identical toolchain installations with fresh inodes/timestamps to reuse
restored entries. The Go environment probe normalizes its generated temporary
`GOGCCFLAGS` file-prefix mapping; meaningful source paths and caller flags stay
significant. Unknown include/import forms and extra-input directives bypass.

Focused tests cover source/flags/target/toolchain/environment/salt invalidation,
identical compiler recreation, async/sync reuse, concurrent publication across
processes/worktrees, failure/dead/malformed-lock recovery, corruption, retention,
current stdin/file effects/sanitizer settings/result/output assertions, and
cleanup isolation. TypeScript passed. The initial final reference run passed
5,973 tests with 603 skips and zero failures across 167 files in 58.40 s
(34,048 assertions). Subsequent focused tests add retention/identity assertions.

The eight-case probe always rechecks and emits; native builds both sanitized
`-O0` and plain `-O2`. Run profiles sequentially with one cache directory per
backend, then repeat with `partial` (one changed source) and
`LAMINAR_BUILD_CACHE=0`. Logs and JUnit reports for this phase are under
`/tmp/laminar-p3-verify`. Measurements and full-lane outcomes follow below.

The final stable-key subset used Bun 1.4.2 on the Phase 1 arm64 macOS host,
with `GOFLAGS=-p=1 GOMAXPROCS=2 GOCACHE=/tmp/laminar-p3-go-build-cache`.
The Go package cache was already populated; “cold” means a fresh Laminar
artifact directory, not an empty Go package cache. No benchmark overlapped
another benchmark. These are single observations, not medians.

| Backend/profile | Wall | Hits / misses / bypasses |
| --- | ---: | ---: |
| Native cold | 5.88 s | 0 / 16 / 0 |
| Native warm | 3.25 s | 15 / 0 / 1 |
| Native one changed case | 3.44 s | 14 / 2 / 0 |
| Native bypassed | 5.88 s | 0 / 0 / 16 |
| Go cold | 5.27 s | 0 / 8 / 0 |
| Go warm | 1.87 s | 8 / 0 / 0 |
| Go one changed case | 2.33 s | 7 / 1 / 0 |
| Go bypassed | 4.86 s | 0 / 0 / 8 |

The native warm run included one safe uncached fallback. Checking/emission
still took 0.13–0.15 s per eight-case invocation. Both backends' `wrong` probes
hit an existing artifact and failed the new result expectation immediately,
retaining the current source/build directory. No timings are correctness
assertions.

Full native execution with four workers completed a fresh-artifact run in
460.93 s (530.11 user + 286.74 system seconds): 5,488 passes, 329 skips and
91 failures, all the existing Homebrew Emscripten system-library path issue.
Its successful requests reported 63 hits, 2,569 misses and 19 bypasses.
Resolving the caller's existing `EM_CACHE` from `/tmp/laminar-em-cache` to
`/private/tmp/laminar-em-cache` preserved its contents and fixed those paths.
The warm run passed all 5,579 tests, with 329 skips and zero failures across
167 files, in 449.27 s (544.57 user + 217.20 system seconds; 34,406 assertions).
It reported 2,527 hits, 105 misses and 121 bypasses, including uncached Wasm,
with a 139 MiB artifact footprint. About 96% of cache lookups hit; changing
fixture source paths still correctly missed. The nonpassing cold run is not
a valid baseline for a full native speedup claim. Wasm success also performs
more work than the failed builds in that run.

The retained full Go logs and JUnit reports from the Phase 3 investigation
also completed on 2026-12-01, before this completion update. Both runs passed
5,637 tests with 311
skips and zero failures across 167 files, with 34,423 assertions. Comparing the
JUnit inventories by file and case name (including multiplicity) matched every
outcome between the cold and warm runs.

| Full Go profile | Wall | User / system CPU | Hits / misses / bypasses |
| --- | ---: | ---: | ---: |
| Cold artifacts | 645.65 s | 468.51 / 141.67 s | 75 / 1,449 / 1 |
| Warm artifacts | 372.72 s | 288.79 / 37.15 s | 1,504 / 20 / 1 |

Warm execution reduced elapsed time by 42.3% (1.73x faster) in this single pair.
Compiler callback time summed across requests fell from 231.63 s to 5.69 s;
this sum is not wall time because workers overlap. The cold lane includes reuse
within that invocation. The warm lane hit 98.7% of lookups and still reran every
test. Its cache occupied approximately 3.4 GiB. These reports are
`/tmp/laminar-p3-verify/full-go-{cold,warm}.{log,xml}`; their actual shared cache
was `/tmp/laminar-p3-full2-go`. Go's package cache was already populated.

The backend execution matrix restores and saves successful artifacts with
separate OS, architecture, backend, and toolchain prefixes. The toolchain
partition hashes the kernel, compiler version, target and search paths, plus
Go version and selected Go environment when applicable. Each build still checks
its complete internal key and artifact digest after restore. Unique run/attempt
keys allow saving newly built entries after a partial restore. Cache service
errors remain nonfatal, and only successful execution lanes save entries.
Execution now enables `LAMINAR_BUILD_CACHE_STATS=1` so CI logs retain hit/miss,
bypass, and compiler-time evidence. Remote Actions restore/save performance
remains unmeasured.

Completion validation reran the focused cache suite in a fresh worktree:
11 tests passed with 75 assertions, including current expectations, failures,
concurrent publication, cross-worktree reuse, and cleanup isolation. TypeScript
also passed. Fresh eight-case warm probes hit all 16 native artifacts and all
eight Go artifacts, completing in 2.83 s and 1.80 s respectively (probe wall
time, excluding process startup). Phase 4 was not included in Phase 3.

Reproduce full lanes sequentially (the named tiers retain their worker and Go
subprocess budgets):

```sh
CI=true GOCACHE=/tmp/laminar-go-build-cache EM_CACHE=/private/tmp/laminar-em-cache LAMINAR_BUILD_CACHE_DIR=/tmp/laminar-full-native LAMINAR_BUILD_CACHE_STATS=1 bun run test:native
CI=true GOCACHE=/tmp/laminar-go-build-cache LAMINAR_BUILD_CACHE_DIR=/tmp/laminar-full-go LAMINAR_BUILD_CACHE_STATS=1 bun run test:go
# Repeat the same command/directory for warm execution; all tests execute again.
```

## Phase 4: change-aware local feedback

- [x] Document `bun test --changed=HEAD --parallel=4` for a local working-tree
  diff, and comparison against an explicit base revision for branch changes.
- [x] Add explicit dependency rules for dynamically read `.lm` files, grammar
  inputs, examples, and benchmark fixtures. Static imports alone do not describe
  all test inputs in this repository.
- [x] Fall back to full validation for changes to shared harnesses, runner
  configuration, dependencies, toolchains, or inputs without reliable ownership.
  Shared compiler changes may legitimately select most tests.

Exit criteria: representative code and fixture edits select their dependent
tests. Retain a full CI gate until selection completeness is established. Defer
persistent passing-result caches or a new task-graph framework: file workers,
partitioning, and artifact reuse offer substantial benefits with fewer hidden
dependencies.

### Phase 4 implementation and validation

`bun run test:changed` compares the working tree with `HEAD`, or with an
explicit `--base <revision>`, and includes staged, unstaged, committed branch,
and nonignored untracked changes. `--dry-run` prints the changed paths, reasons,
and exact tier commands without executing them. The
[test documentation](../architecture.md#change-aware-local-feedback) also
records the raw Bun `--changed=HEAD`/explicit-base commands and their static
import-graph limitation.

The wrapper runs Bun's static selection and explicit fixture-owner selection
as separate reference-tier passes. It covers both shared corpus inputs and all
corpus batches, diagnostic inputs and expected messages, examples and the Go
example checker, self-hosting grammar tests, snapshot owners, and the diagnostic
coverage guard's source-text reads. Known algorithm sources select reference
assertions and all standalone algorithm correctness/sanitizer gates. Shared
frontend grammar changes require regeneration followed by full validation.

Shared test/build helpers, dependencies, runner/toolchain configuration,
removed/renamed paths, new non-test modules, unknown fixtures/probes, and failed
Git inspection conservatively run the existing `test:full` command. Filters
cannot narrow that fallback. Installed toolchain/environment changes need an
explicit full run because Git cannot detect them. CI continues to run its full
existing gates; this local tier does not establish selection completeness or
cache passing results. Static and fixture passes may run a test twice.

Validation uses temporary Git repositories, including staged/unstaged edits,
committed branch changes against a base revision, untracked tests, filenames
with spaces, renames, missing revisions, and an empty tree. A real Bun subprocess
checks a mixed code/fixture edit: the static pass selects its importer and
excludes an unrelated failing sentinel; the explicit fixture pass executes all
three consumers and fails their current assertions. Failure propagation stops
later commands. Focused rule checks cover all dynamic input categories and full
fallback categories. The CLI's real worktree dry-run correctly chooses full
validation for this change to package configuration and selection infrastructure.

On 2026-12-01 with Bun 1.4.2, the six focused selector tests passed with
109 assertions. `CI=true bun run test:reference` passed 5,979 tests with 603
skips, zero failures, and 34,157 assertions across 168 files in 52.69 seconds.
TypeScript (`bunx --no-install tsc --noEmit`) and `git diff --check` passed.
The backend execution and standalone algorithm lanes were not rerun for this
selection/tooling change; their existing commands and CI gates are unchanged.
No Phase 4 speedup or remote CI performance claim was measured.

## References

- [Bun parallelism, isolation, sharding, and timings](https://bun.sh/docs/test/parallel).
- [Bun import-graph-based change selection](https://bun.com/blog/release-notes/bun-v1.3.13).
- [Go build and test caching](https://pkg.go.dev/cmd/go#hdr-Build_and_test_caching).
- [ccache limitations](https://ccache.dev/): the current one-step C compile/link
  commands are not a drop-in fit for its single-file object compilation cache.
  Splitting compilation from linking is an alternative to evaluate if a custom
  executable cache proves too costly to maintain.
