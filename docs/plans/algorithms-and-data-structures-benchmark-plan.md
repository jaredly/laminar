# Algorithms and data structures benchmark plan

Status: in progress in `bench/algorithms/`.

- Phase 1: initial capability audit and saved probes complete. Per-family checks continue before expansion.
- Phase 2: complete four-way bottom-up stable mergesort / growing ring-queue slice; full-result model checks and retained build/execution artifacts.
- Phase 3: initial execution/build measurement slice complete: distributions, ratio intervals, separate RSS, explicit caches, generic tuple-shape scaling. Full resource instrumentation and additional scaling axes remain tracked prerequisites/extensions.
- Phase 4: core workload expansion and CI correctness profiles implemented (heap, vector AVL, integer map, Adler-32, bounded stored-zlib milestone). Secondary variants remain listed in the benchmark README; unsigned hashes and full DEFLATE have explicit prerequisites.
- Phase 5: initial findings and source-lifetime improvement complete, with a saved reproducer, separate CPU profile, before/after RSS, and rerun comparisons. No compiler optimization claim; remaining variants and resource prerequisites are explicit in the README and findings.

See [capability audit](../../bench/algorithms/FRICTION.md).

Implement a representative collection of algorithms and containers in Laminar, with independent C and Go implementations, to answer two questions: where is ordinary systems programming cumbersome, and where does Laminar's compilation or execution model impose avoidable costs? Each implementation should produce both a usable example and a reproducible experiment. Success means explaining the observed costs and identifying concrete improvements; it does not require winning every benchmark.

Start with mergesort and a ring-buffer queue, establish the complete measurement workflow, then expand to trees, hash maps, hashing, and compression. Treat zlib-compatible compression as the final integration workload, with smaller milestones that remain useful if language prerequisites block progress.

## Existing foundations

Use the current TypeScript/Bun compiler and native C and Go targets described in [compiler usage](../compiler.md). The [compiler API](../../src/compiler.ts) separates checking, specialization/emission, and [native building](../../src/build.ts). Reuse its target discovery, diagnostics, and retained build artifacts.

Coordinate with [optimization reports and cost measurements](optimization-reports-and-costs-plan.md), which proposes resource counters and a small optimization benchmark suite. That plan owns shared counter semantics and instrumentation; this plan adds realistic workloads and external baselines. Use the same runner infrastructure where practical. Full reporting support is not a prerequisite for the first timing runs. The [resource regression plan](optimization-resource-regressions-plan.md) is the destination for small deterministic regressions extracted from findings.

The current C runtime has allocation/retain/release helpers and a live-context count; this is not yet a measure of total allocation volume. Also distinguish Laminar emitter optimization from the downstream compiler's `-O2`: audit the effective options rather than assuming the CLI enables every optimization.

## Comparison design

Run these four implementations for each supported workload:

| Implementation | Purpose |
| --- | --- |
| Laminar compiled through C | Measure Laminar's native C path |
| Laminar compiled through Go | Separate common lowering costs from backend and runtime effects |
| Handwritten C11 | Establish an independent native baseline |
| Handwritten Go | Establish an independent Go baseline |

Use the typed-IR reference evaluator for small correctness cases, outside performance tables. Wasm can follow after the native suite is useful; it does not block this work.

Maintain two explicitly separate comparison groups:

1. **Matched implementations.** Use the same algorithm, scalar widths, data layout where expressible, capacity policy, collision strategy, operation sequence, and observable results. These comparisons help locate compiler overhead. C arithmetic must implement the specified wrapping and shifts without undefined behavior. Align overflow, bounds, and failure semantics; record any unavoidable difference in safety checks or memory management.
2. **Practical implementations.** Compare a reasonable Laminar implementation with normal C/Go choices, such as Go's map and sort facilities or C zlib. These answer what a programmer gives up today. They cannot by themselves attribute a gap to code generation. Library calls and bindings do not count as implementing the algorithm in Laminar.

Implement the matched C and Go versions independently from the shared specification, not by cleaning up Laminar-generated source. Keep initial straightforward implementations before adding tuned variants. Label representation changes, custom allocators, disabled safety checks, SIMD, assembly, or runtime tuning as separate experiments. The default Go baseline keeps normal GC behavior.

## Workload sequence

| Stage | Implementations and variants | Questions exercised |
| --- | --- | --- |
| 1. Controls and sorting | Flat integer reduction; vector construction/growth; stable array mergesort with one reusable scratch buffer; recursive and bottom-up variants; linked-list mergesort | Loop/recursion lowering, buffer access, restoration, allocation reuse, copying, comparator calls, stack depth |
| 2. Queues and heaps | Ring-buffer queue with growth; linked queue where ownership permits; binary heap priority queue | Wraparound, empty/full state, amortized growth, nested updates, moving values out of containers |
| 3. Search trees | Unbalanced binary search tree as a control; AVL tree with lookup, insertion, deletion, and ordered traversal; boxed and vector-indexed forms where useful | Recursive data, rotations, ownership of subtrees, borrowing, reconstruction, allocation, cleanup |
| 4. Hash maps | Linear-probing map with tombstones, resizing, update, lookup, and deletion; integer keys first, byte-sequence keys next | Mutation through lenses, probing, modulo/bit operations, retained values, hashing/equality interfaces, capacity costs |
| 5. Checksums and hashes | Adler-32; CRC-32 with bitwise and table variants; FNV-1a; SHA-256; optional xxHash64 after integer support is established | Binary input, unsigned arithmetic, shifts/rotates, table lookup, word loading, endian handling, tight loops |
| 6. Compression | Bit reader/writer; LZ77 match finder; canonical Huffman coding; DEFLATE decoder; staged encoder; zlib framing and Adler-32 | Integration of maps/heaps/buffers, sliding windows, streaming state, partial input/output, error handling, code size |

Mergesort must verify stability using records containing a sort key and original position. Compare direct integer ordering with a generic comparator API, including supported closure forms. This should expose whether a reusable abstraction changes specialization, allocation, or invocation costs. Linked-list mergesort adds a distinct ownership and node-reuse test rather than just another sort timing.

For queues, include enqueue/drain, alternating operations, wraparound, and growth. For trees, include sorted insertion to expose the unbalanced control's degeneration; compare balanced implementations to balanced implementations. For maps, use shared operation traces with hit/miss mixes, repeated updates, deletion churn, multiple load factors, and deliberately colliding keys. Keep the hash function identical within matched map comparisons so map and hash costs can be examined separately.

Compression is a series of deliverables, not a monolithic zlib port. First support stored/fixed-Huffman blocks and validate individual components; then add dynamic-Huffman decoding and encoding. Specify the supported zlib profile, including streaming, dictionary support or explicit rejection, malformed-input behavior, and resource limits. Do not describe a subset as a complete zlib replacement.

Use established zlib and Go compression implementations as interoperability oracles and practical baselines. Compare encoders at recorded settings, measuring compressed size alongside time. Different valid encoders need not emit identical bytes. A matched compression comparison requires the same parsing, match-search effort, window, and coding strategy; a common level number is insufficient.

## Phase 1: Establish feasibility and record language friction

Before implementing each family, write its API and a minimal Laminar sketch. Check the current source interfaces and backend behavior for:

- Integer widths, wrapping, unsigned comparisons, shifts/rotates, conversions, and literal precision across reference/C/Go.
- Actual byte storage, binary I/O, slicing/views, endian loads, vector growth, and moving elements out without deep duplication.
- Recursive and mutually recursive types, node representation, restoration after structural updates, reusable callbacks, and generic constraints.
- Module/library composition, recursion limits, diagnostics, and the ability to express incremental state and recoverable errors.

The compiler guide currently describes `Int` as `int64_t` and vectors as owned buffers. Do not assume that this supplies packed bytes, unsigned word operations, or efficient slices. Check those capabilities directly. If bytes must initially use `Vector<Int>`, label it explicitly, include a representation-matched baseline, and separately compare with packed-byte implementations.

Classify each obstacle as a missing primitive/library API, awkward language rule, confusing diagnostic, compiler correctness defect, or performance problem. Record a minimal source example, desired ordinary implementation, workaround, and impact. Keep blocked workloads visible with their prerequisites. Do not silently replace bit operations with arithmetic emulation and report the result as representative hash performance.

Use the smallest capability probes and the first sort/queue cases to establish feasibility; avoid designing a complete standard library first. Any language or compiler fixes become separate scoped changes with their own tests and a recorded before/after benchmark revision.

## Phase 2: Build one reproducible experiment end to end

Proposed location: `bench/algorithms/`, with a manifest, TypeScript runner, shared specifications/fixtures, per-workload `laminar/`, `c/`, and `go/` sources, and usage instructions. These are proposed files, not existing commands. Reuse common tooling from the cost-measurement work rather than creating competing runners.

Each manifest entry specifies algorithm/variant, implementation group, supported targets, input sizes and seeds, operation trace, expected results/invariants, timing boundary, build settings, timeout, and known representation differences. Generate identical input artifacts outside the timed kernel. Where input parsing is necessary, report it separately or include it consistently in an end-to-end measurement.

First complete array mergesort and the ring queue on all four paths. Use runtime-provided data, preserve observable output, and consume a deterministic result digest to prevent dead-code elimination. Validate full results on correctness runs; a digest is only a compact benchmark result. If the current host interface cannot expose a kernel timer, use an equivalent repeated-work batch and report its included setup/cleanup costs rather than subtracting noisy process timings.

Retain generated C/Go, exact commands, input identity, output, timings, revision/dirty-state marker, and tool versions. Distinguish unsupported features, missing toolchains, compile failures, wrong results, crashes, timeouts, and unavailable metrics. A skipped backend must not produce a successful benchmark result.

Exit gate: one command reproduces correct sorting and queue results, execution distributions, build costs, and an initial friction report on one recorded machine.

## Phase 3: Measure execution and compilation separately

### Execution

Build once and time the resulting executable; do not time `go run` or Laminar's compile-and-run command as execution. Run one implementation at a time, randomize/interleave implementation order, use warmups and multiple independent process samples, and choose batch lengths long enough to overwhelm timer noise. Record repetition counts and raw samples; report medians and spread, with uncertainty on ratios when drawing conclusions.

Use geometric input sizes from tiny cases through cache-sized and memory-sized cases, subject to documented time/memory limits. Cover random, sorted, reverse, duplicate-heavy, sparse, and skewed inputs where relevant. Compression inputs should include empty/tiny buffers, repetitive data, text-like data, binary data, and incompressible data, with corpus provenance and hashes.

Report throughput or time per operation, plus end-to-end startup-to-exit time including cleanup. Distinguish construction, steady-state operations, resizing, and destruction so setup does not hide a slow operation. Preserve allocation/GC work inherent to the workload. Record machine/OS/architecture, power mode where available, compiler versions/flags, process/thread settings, and default Go runtime settings.

Resource runs use separate instrumented binaries: allocations/frees, requested and peak live bytes, retains/releases, and copied bytes within documented counter coverage. Peak process RSS is a separate platform measurement. For handwritten Go and generated Go, use an equivalent harness for Go allocation/GC measurements; do not equate Go heap statistics with Laminar C context counts. Timing runs have counters, profilers, and sanitizers disabled.

### Compilation

Measure clean-process source-to-executable wall time and peak memory, then separately measure the Laminar frontend, specialization/concrete lowering, emission, and downstream build/link where instrumentation permits. If a phase is not separately measurable, report the combined boundary. Also measure repeated compilations in one compiler process where supported, clearly separated from CLI startup costs.

Record emitted source bytes, executable size, reachable specialization/layout/function counts where available, and downstream build time. For Go, use isolated caches for cold builds and label warm-cache builds separately; do not delete a user's global cache. Apply equally explicit cache conditions to Laminar and C runs, and distinguish toolchain-cache coldness from OS filesystem-cache state.

Add a compilation scaling family: increase reachable generic instantiations, element types, comparator/capture shapes, lens representations, and composed library size. Keep runtime input size separate from source-program complexity. Compare the marginal cost of handwritten C/Go variants as well as absolute builds; a large one-time standard-library build should not be mistaken for specialization blowup.

Exit gate: tables explain both runtime and build cost for a growing workload suite, without conflating compilation, initialization, or instrumentation with kernel execution.

## Phase 4: Validate and expand by workload family

Complete stages 2–6 in the table, producing a correctness suite and friction note before tuning each family. Use deterministic fixtures, seeded operation traces, and differential checks against the independent implementations. Reduce any failure to a small saved example.

- Sorts: ordering, permutation, stability, empty/singleton/duplicate cases, and large-input stack behavior.
- Queues/heaps: agreement with a simple model, FIFO/priority behavior, capacity transitions, and complete cleanup.
- Trees/maps: model agreement after every operation on small traces, structural/balance/probe invariants, missing keys, collisions, updates, and deletion.
- Hashes: independently sourced known-answer vectors, boundary lengths, overflow-sensitive cases, and streaming versus one-shot equivalence. Check all digest bytes rather than relying on another checksum.
- Compression: cross-decode in both directions, exact round trips, chunk-boundary variation, truncated/malformed streams, and bounded resource behavior. Agreement between the Laminar encoder and decoder alone is insufficient.

Run C correctness profiles with ASan/UBSan and optimization-sensitive cases at ordinary `-O2`; keep these separate from timing. Use the existing reference/native/Go corpus for compiler changes. Large performance cases need not execute in the reference evaluator.

## Phase 5: Turn findings into improvements

For each material gap, reproduce it, inspect generated code and IR, and obtain a profile before proposing a compiler change. Use the four-way comparison to narrow the cause: a gap shared by both generated targets suggests shared lowering or source representation; a gap isolated to one suggests backend/toolchain/runtime behavior. These are investigation leads, not proof.

Check for repeated allocation, accidental `dup`, missed box reuse, expensive restoration, indirect comparator calls, bounds checks that survive downstream compilation, recursive cleanup, aggregate copies, and excessive specialization. Use resource counters and assembly where needed to distinguish source-level intent from executed work. Compare optimization variants only when the switch actually controls the suspected mechanism.

Maintain a findings table with workload, symptom, minimized reproducer, user impact, measured cost, suspected/confirmed cause, proposed remedy, and validation evidence. Keep language ergonomics and runtime/build performance as separate axes: a verbose workaround can be fast, and concise source can hide copying. Capture attempts and diagnostics during implementation, then show before/after source for any usability improvement rather than treating line counts as the sole measure.

Extract a small semantic/resource/compiler regression for every confirmed compiler defect or avoidable cost. Re-run affected matched and practical comparisons after a fix; record the compiler revision separately from algorithm tuning. A source workaround that repairs performance remains a language-friction finding.

## Completion criteria

- Mergesort, queues, a balanced search tree, a hash map, and representative checksums/hashes have correct Laminar/C/Go implementations and reproducible four-way results, or explicit minimized blockers with tracked prerequisites.
- Compression has independently validated milestones and a precise compatibility statement; completion of the full compression stage requires the declared zlib profile, not just a round trip through one implementation.
- Results include runtime distributions, allocation/memory observations with coverage, compile time/memory, emitted/binary size, effective settings, and raw reproducibility artifacts. Unsupported metrics remain explicit.
- The friction report includes concrete examples and a prioritized improvement backlog. Performance findings distinguish algorithm/layout differences, unavoidable semantic costs, backend/runtime effects, and confirmed compiler problems.
- Small correctness and deterministic resource checks run in CI. Timings remain informational until a controlled runner and stable variance justify narrowly targeted regression thresholds. Do not use a single aggregate score to hide workload-specific regressions.

The first useful delivery is the complete mergesort/queue slice with its findings. The full suite then grows by family, preserving useful results even when a missing language capability delays hashing or compression.
