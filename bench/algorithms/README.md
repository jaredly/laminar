# Algorithms experiments

This suite keeps independent handwritten C11 and Go implementations alongside
Laminar sources. See [FRICTION.md](FRICTION.md) for capability evidence and blocked
families. Fixture scalar values stay within exact JS integer arithmetic.

Implementation is tracked phase by phase in the benchmark plan. Timings are
informational; a missing backend, wrong result or timeout is a failed experiment.

Run from the repository root (Bun, clang and Go required):

```sh
bun bench/algorithms/run.ts --quick --out /tmp/algorithm-check
bun bench/algorithms/run.ts --out /tmp/algorithm-timings
bun bench/algorithms/run.ts --sanitize --quick --out /tmp/algorithm-sanitizers
```

Use a fresh output directory. `--quick` validates complete results over small
cases; the default run adds independent process samples and repeated batches.
Sanitizers are a separate C-only correctness profile. Both generated targets and
independent baselines use identical runtime input files and stable record output.
The queue model checks every operation, including empty pop, wraparound and growth.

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
round trip. All have independent C/Go sources, reference/model checks, and four-way
runner support. Heap capacity and tree node slots are reserved to operation count;
tree deletion does not recycle slots. AVL includes a full order/height/balance
invariant audit after each operation **in its timing boundary**. Map traces cover
updates, misses, deletion churn, collisions and resizing; exhaustive final queries
observe all keys. The map has one fixed half-live-occupancy growth policy.

The zlib profile is deliberately limited: exactly header `78 01`, one final stored
block, 0–65535 bytes, LEN/NLEN agreement, exact input consumption, valid bytes and
Adler trailer. Decoder returns None on malformed/truncated/unsupported streams.
No fixed/dynamic Huffman, LZ77 match search, streaming or dictionaries. Byte vectors
use int64 elements throughout the matched comparison. Encoded size is n+11 bytes;
the benchmark includes encoding, decoding and complete round-trip validation.
Python's standard zlib is the independent interoperability oracle in tests. No
claim of a full zlib replacement or practical compression performance is made.

Secondary variants remain future work: recursive/generic-comparator/list sorting,
linked queues, boxed/unbalanced trees, byte-key maps, varying map load factors,
packed-byte practical baselines, Adler streaming tests and standard-library
sort/map performance. CRC,
FNV, SHA and full compression prerequisites are recorded in FRICTION.md. The suite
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

For a longer sampling run, use `--samples 31 --warmups 5 --batches 32
--target-ms 40 --max-batches 20000`. Calibration chooses a common batch count for
all four implementations of each fixture, aiming for the fastest pilot process
to reach the target. Pilot outputs are validated and retained separately; pilots
are not timing samples. Tiny cases may reach the batch limit below the target.
Reports include signed percent difference from the matching handwritten baseline
and descriptive 95% bootstrap intervals. Positive percent difference means slower.

The [extended measurement report](extended-results.md) contains the full fixture
table with median milliseconds, signed percentage differences and uncertainty
markers. [Portable samples](extended-samples.jsonl) retain all 31 measured samples
per implementation/fixture; the report links the raw artifact directory.
