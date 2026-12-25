# Algorithms experiments

This suite keeps independent handwritten C11, Go, TypeScript and WebAssembly text
implementations alongside the same Laminar sources compiled to each target.
See [FRICTION.md](FRICTION.md) for capability evidence and blocked families.
Fixture scalar values stay within exact JS integer arithmetic.

Implementation is tracked phase by phase in the benchmark plan. Timings are
informational; a missing backend, wrong result or timeout is a failed experiment.

Run from the repository root (Bun, clang, Go and the `watr` CLI required for all targets):

```sh
bun bench/algorithms/run.ts --quick --backends ts,wasm --out /tmp/algorithm-bun
bun bench/algorithms/run.ts --quick --out /tmp/algorithm-check
bun bench/algorithms/run.ts --out /tmp/algorithm-timings
bun bench/algorithms/run.ts --sanitize --quick --out /tmp/algorithm-sanitizers
```

Use a fresh output directory. `--quick` validates complete results over small
cases; the default run adds independent process samples and repeated batches.
Sanitizers are a separate C-only correctness profile. All generated targets and
independent baselines use identical runtime input files and stable record output.
The queue model checks every operation, including empty pop, wraparound and growth.

Use `--backends c,go,ts,wasm` to select any subset of matched pairs. The default
includes all eight implementations. Each Laminar ratio uses the handwritten
implementation for its target. The sanitizer profile selects only C.

Bun runs both TypeScript programs and hosts both Wasm modules. TypeScript
transpilation and Wasm instantiation are inside process timings. The build worker
assembles `wat/common.wat` and the workload fragments into `program.wat`, then runs
`watr program.wat -o program.wasm` before sampling (CI uses watr 5.13.9).
The handwritten Wasm host parses decimal input, reserves linear memory and formats
the result. The batch loop, kernel, audits and digest run in Wasm. The Laminar
module uses direct binary emission with synchronous line input enabled, and
parses decimal lines in Laminar. Each build retains its runner and dependencies.

Timing runs including Wasm default to two batches for every selected implementation
and cap automatic calibration at four batches by default. Direct Wasm retains arena
allocations until exit. The benchmark gives it up to 1 GiB, and a size-256 AVL
audit can consume about 100 MiB per batch. Increase sizes and batch counts with
care. Runs without Wasm retain the 1,000-batch timing default. Explicit
`--batches` and `--max-batches` override these defaults.

Artifacts retain inputs and SHA-256 identity, source/generated code, target details,
exact build commands, build diagnostics, full process output, samples, machine and
revision/dirty marker. Build failures are retained and make the command fail.
Native builds remove CPATH/C_INCLUDE_PATH/CPLUS_INCLUDE_PATH, as `buildCompiled`
does, to avoid treating SDK headers as project headers. Go keeps normal GC.

Execution controls: `--sizes 0,1,64,512 --batches 1000 --samples 5`. Input sizes
are bounded at one million; increase only after checking memory/stack behavior.
Tiny cases intentionally expose startup. Increase batches for steady workloads;
no startup subtraction is performed. The default runs are modest smoke experiments,
not evidence about cache/memory-sized inputs. p10/p90 and bootstrap ratio intervals
are descriptive, especially with few samples on an uncontrolled machine.

`--cold-go` uses a fresh per-build GOCACHE for **both** Go paths; no global cache
is removed. It is cold toolchain cache, not cold OS cache. Resource rebuilds use
that now-warm cache and are separately labelled. Peak RSS uses a separate system
`time` invocation. Generated frontend and combined lowering/emission are timed in
one worker; downstream build/link is separate. Fresh-process wall includes compiler
startup and target discovery. Missing instrumentation is explicit in summary.json.

`bun bench/algorithms/scale.ts /tmp/algorithm-scale` varies reachable generic tuple
shapes (1/4/16) separately from runtime input size. Independent C struct functions
and Go generic struct identity functions expose matching source growth. Total fields
grow quadratically; this is one scaling axis, not isolated specialization causality.
Comparator/capture/lens composition axes and warm in-process compilation remain
future extensions.

Implemented families: stable bottom-up record mergesort; growing ring queue; binary
min heap; vector-indexed AVL set; integer linear-probing map; Adler-32; stored zlib
round trip. All have independent baselines, reference/model checks, and eight-way
runner support. Heap capacity and tree node slots are reserved to operation count;
tree deletion does not recycle slots. AVL includes a full order/height/balance
invariant audit after each operation **in its timing boundary**. Map traces cover
updates, misses, deletion churn, collisions and resizing; exhaustive final queries
observe all keys. The map has one fixed half-live-occupancy growth policy.

The zlib profile is deliberately limited: exactly header `78 01`, one final stored
block, 0–65535 bytes, LEN/NLEN agreement, exact input consumption, valid bytes and
Adler trailer. Decoder returns None on malformed/truncated/unsupported streams.
No fixed/dynamic Huffman, LZ77 match search, streaming or dictionaries.
The handwritten TS baseline uses JS numbers and the WAT baseline uses i32 slots
for unpacked values. Both use one byte per packed value. The WAT digest
uses i64 arithmetic. Encoded size is n+11 bytes. The benchmark includes encoding,
decoding and complete round-trip validation.
Python's standard zlib is the independent interoperability oracle in tests. No
claim of a full zlib replacement or practical compression performance is made.

Secondary variants remain future work: recursive/generic-comparator/list sorting,
linked queues, boxed/unbalanced trees, byte-key maps, varying map load factors,
copy-eliminating practical binary baselines, Adler streaming tests and standard-library
sort/map performance. CRC-32/FNV-1a-32 are now matched workloads. SHA throughput and full compression
remain future work; see FRICTION.md. The suite
makes useful progress without labelling these missing variants as completed.

See [FINDINGS.md](FINDINGS.md) and [final-evidence.json](final-evidence.json) for the
recorded machine, sample results, limitations and prioritized follow-up work.
`initial-results.json` predates the batch lifetime correction and is historical;
it must not support current overhead claims. C executions retain the compiler's
live-context leak guard; this checks complete cleanup, not allocation volume.

Additional reproducible checks:

```sh
bun bench/algorithms/interop.ts /tmp/algorithm-interop
bun bench/algorithms/profile.ts /path/to/Go-build /path/to/batched.input /tmp/algorithm-profile
bun bench/algorithms/lifetimes.ts /path/to/before-root /path/to/after-root /path/to/sort.input /tmp/algorithm-lifetimes
```

Profiles are separate Go binaries with runtime/pprof instrumentation and are never
used as timing samples. Native interoperability includes the 65535-byte boundary,
truncation, corrupt checksums, invalid bytes and explicit unsupported-profile
rejection. Valid multi-block zlib streams are outside the declared decoder profile.
Keep the result directories when comparing revisions; the scripts retain source
and exact build commands. Reported ns per input item includes startup and all
listed batch work; it is not kernel latency.

For a longer native sampling run, use `--backends c,go --samples 31 --warmups 5 --batches 32
--target-ms 40 --max-batches 20000`. Calibration chooses a common batch count for
all selected implementations of each fixture, aiming for the fastest pilot process
to reach the target. Pilot outputs are validated and retained separately; pilots
are not timing samples. Tiny cases may reach the batch limit below the target.
Reports include signed percent difference from the matching handwritten baseline
and descriptive 95% bootstrap intervals. Positive percent difference means slower.

The [extended measurement report](extended-results.md) contains the full fixture
table with median milliseconds, signed percentage differences and uncertainty
markers. [Portable samples](extended-samples.jsonl) retain all 31 measured samples
per implementation/fixture; the report links the raw artifact directory.

## Language feature workloads

The families above are almost entirely integer loops over vectors. These ten cover the rest of
the language, with the same eight implementations, fixtures and checks. The models in
[features.ts](features.ts) are their specification.

| Workload | Features |
| --- | --- |
| `string-build` | Interpolation, appending to an accumulator, `String.charList` |
| `word-count` | String equality, strings and tuples shared inside a list |
| `float-format` | Shortest round-trip `Float` display |
| `particles` | `Float` arithmetic, record update syntax |
| `list-pipeline` | List building and matching, generic functions taking closures |
| `expr-tree` | Recursive nominal union, nested patterns, boxed allocation |
| `checked-errors` | `throw`, `try`/`catch`, partial recovery and rethrow |
| `dispatch` | Stored closures, `where` methods, `inject`, a `const` table |
| `grid` | Vector of vectors, nested index lenses |
| `snapshots` | Copying a shared record and vector before editing |

Not covered: tasks and channels, platform boundary marshalling, schemas, computed lenses,
multi-module programs, and the `U64` and `Char` operations.

### Growth with input size

A ratio at one small size hides quadratic work. After an experiment has built its programs,
`growth.ts` runs them at increasing sizes and reports how time and peak memory grow:

```sh
bun bench/algorithms/run.ts --quick --workloads string-build,list-pipeline --out /tmp/algorithm-build
bun bench/algorithms/growth.ts /tmp/algorithm-build /tmp/algorithm-growth
```

An exponent near 1 is linear and near 2 is quadratic. `growth.md` marks generated programs that
crash, time out, or grow much faster than the handwritten version. Those are findings and do not
fail the command; a wrong result or a failing handwritten program does. It is not run in CI.
See the [feature results](feature-results.md) for what it found.

## Implemented suggestion comparisons

The original seven sources remain controls. Added workloads:

- `adler32-packed`, `zlib-stored-packed`: one-byte elements in Laminar, C and Go.
  Adler retains the original signed accumulator arithmetic, isolating storage.
  Stored zlib omits redundant byte-range checks guaranteed by its element type.
  Both profiles still include full parsing/validation/output and decoding copies.
- `adler32-view`: full-buffer borrowed slice passed to packed Adler. The native
  baselines reuse packed Adler. This measures view overhead; it does not remove a copy.
- `heap-indexed`: direct same-vector last-element assignment instead of a temporary.
- `heap-swap`: `swapElements` instead of the scalar exchange helper. Both heap
  variants reuse the unchanged handwritten heap controls.
- `crc32`, `fnv1a32`: matched packed-input wrapping U32 implementations. CRC is
  deliberately bit-at-a-time on all four paths. Known ASCII answers and all 256
  byte values are included. These are newly enabled workloads, not a speedup over
  a previously runnable Laminar hash. SHA-256 throughput remains unmeasured.

Select a subset with `--workloads heap,heap-indexed,heap-swap`. Select another
compiler checkout (or Git archive with its exact revision in `REVISION`) using
`--compiler-root /path/to/compiler`. The harness and workload sources always come
from this checkout; only compiler imports change. Environment metadata records
both revisions and dirty state. The selected compiler must support the harness's
`preparePlatformProject`/`compileProgram`/`buildCompiled` API.

The corpus is an application of `platform/`, a minimal benchmark platform whose
`Console.getInput` is the compiler's `runtime.getInput` service. This keeps the
reference evaluator and all four compiler backends on the same checked operation while source
itself has no ambient input global. `laminar/io.lm` carries the `app` header, so
the web playground classifies each benchmark as platform-only.

For reproducible source comparisons, use identical fixed sizes and batch counts
for all cases; independently calibrated batches may differ and cannot be directly
compared. Retain at least three samples (15 or more recommended). For example:

```sh
bun bench/algorithms/run.ts --backends c,go --sizes 512 --batches 1000 --samples 15 --warmups 3 \
  --out /tmp/suggestions-current
bun bench/algorithms/compare.ts /tmp/suggestions-before /tmp/suggestions-current \
  /tmp/suggestions-comparison.md
```

`compare.ts` validates input hashes, batches, status, timing profile and unchanged
source hashes for compiler comparisons before
reporting time changes, descriptive intervals, and separate RSS readings. It
compares matching fixtures across compiler revisions and each new source variant
against its original control **within the after experiment**. Its adjacent JSON
retains compared samples and both environments. A source control must be selected
alongside its variant. Hash performance versus native implementations is in each
run's report. Archive the compiler immediately before and after a single
change to attribute its effect; comparing distant revisions measures their combined
changes. Runs are sequential cohorts, so host drift remains a limitation.

Binary file I/O throughput, a copy-eliminating practical decoder, byte-key maps,
SHA throughput, full compression, last-use borrowing, earlier cleanup and shared
allocation counters are outside these additions. In C and Go, packed storage reduces
8-byte slots to one byte per element; process RSS includes runtime and allocator overhead and
need not fall eightfold. Missing RSS support is reported as unavailable.

For source A/B results, interleave the variants and controls after building once:

```sh
bun bench/algorithms/paired.ts /tmp/suggestions-current /tmp/suggestions-paired
bun bench/algorithms/compare.ts /tmp/suggestions-paired /tmp/suggestions-paired \
  /tmp/suggestions-source-comparison.md
```

`paired.ts` inherits sizes, samples, batches and warmups from the successful timing
experiment, verifies the retained input hashes, and revalidates complete results.
Each fixture runs its controls, variants and handwritten baselines in common,
deterministically shuffled sample rounds. It writes fresh samples and outputs;
compilation is not repeated or timed. Builds still reference their original raw
artifact directory, which must be retained. Hash workloads remain in the original
run because they have no legacy source counterpart. Passing the same
experiment twice to `compare.ts` requests only source comparisons. The view's
control is packed Adler, so that comparison isolates view overhead.

The [implemented-suggestions results](suggestion-results/README.md) record the
isolated tail-call comparison, interleaved source A/B results, larger packed-byte
cases, new hash throughput, environments, portable samples and validation.

See the historical [four-way benchmark tables](suggestion-results/README.md#four-way-benchmark-tables)
for median milliseconds on Laminar C, handwritten C, Laminar Go and handwritten Go,
with signed percentage differences in both Laminar columns.
