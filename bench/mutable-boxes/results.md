# Mutable box results — 2026-12-09

Decision: pursue a small, verified owned-box reuse analysis for same-constructor,
same-layout rebuilds. Keep the existing direct field lenses in both C and Go.
Their allocation-free source form has a substantial advantage in these workloads,
including on Go with its default GC. Direct field lenses have already landed;
owned rebuilds remain the next opportunity.

These are current-compiler source comparisons at `9aa00b61946a43fb46c9b80c3c1bf006d1deb30d`,
not a historical compiler before/after experiment. The owned and borrowed programs
have identical logical updates and results, but differ in allocation, recursive
control flow, and lens access. The ratios do **not** predict the speedup of an
unimplemented owned reuse optimization.

Measured on an Apple M5 Pro, macOS Darwin 25.6.0 arm64, Bun 1.4.2, Apple clang
21.0.0 (`-O2`, no sanitizers) and Go 1.26.3 (default GC). See the complete
[environment](environment.json), [samples](results.json) and [method](README.md).

Each row uses seven independent process samples after one discarded warmup.
Values are median milliseconds, followed by the observed min–max range.
Each process includes startup, one construction, 50 million visited-node updates,
a consuming checksum and cleanup. Tree depth 12 rounds up to 50,000,004 updates.

| Structure | Nodes | Target | Owned rebuild ms (range) | Borrowed update ms (range) | Owned / borrowed |
| --- | ---: | --- | ---: | ---: | ---: |
| List n=1,000 | 1,000 | C | 971.16 (936.99–1013.32) | 72.25 (68.43–74.80) | 13.44× |
| List n=1,000 | 1,000 | Go | 755.66 (736.10–773.34) | 74.02 (68.98–75.34) | 10.21× |
| List n=10,000 | 10,000 | C | 958.52 (941.97–988.77) | 79.42 (76.20–84.09) | 12.07× |
| List n=10,000 | 10,000 | Go | 812.02 (799.46–843.06) | 79.74 (77.04–83.18) | 10.18× |
| Tree depth 8 | 255 | C | 706.44 (694.03–732.15) | 27.87 (22.35–30.70) | 25.35× |
| Tree depth 8 | 255 | Go | 690.15 (685.95–729.94) | 33.23 (29.55–34.39) | 20.77× |
| Tree depth 12 | 4,095 | C | 700.96 (688.94–736.09) | 28.35 (24.87–31.73) | 24.72× |
| Tree depth 12 | 4,095 | Go | 717.12 (698.02–740.08) | 34.69 (32.45–38.85) | 20.67× |
| Tree depth 16 | 65,535 | C | 686.21 (672.71–705.29) | 31.23 (29.34–34.89) | 21.97× |
| Tree depth 16 | 65,535 | Go | 838.78 (827.09–848.40) | 37.77 (33.65–41.20) | 22.21× |

The generated update functions explain a concrete remaining cost: every visited
nonempty node in `incr` allocates a new box, and C releases the previous box.
`bump` writes into the original box without allocating. The runner audits and
retains these functions as `kernel.txt`. At these batch sizes the owned source
therefore requests about 50 million replacement boxes; this count follows from
the generated source and visit count, not from instrumented allocator/GC counters.

The tree control rebuilds only the visited path, moving its unvisited sibling
subtrees. Its full tree construction grows from 255 to 65,535 nodes, while each
update visits only 8–16 nodes. The list control rebuilds every cell each pass.
Repeated passes deliberately amortize construction; these results do not describe
a single pass over a newly built structure.

Start owned reuse with an explicit concrete IR contract for a consumed boxed
variant rebuilt with the same constructor and payload layout inside its arm.
Verify exclusive ownership, one use of the retained box, and cleanup on every
non-reusing exit. Preserve allocation for constructor/layout changes and shared
inputs. Measure the actual implementation against this unchanged owned source
before expanding to cross-branch reuse. Aliasing, exception/early-exit cleanup,
and sanitizer regressions are prerequisites for that future compiler change.

Limitations: one uncontrolled host, seven samples, fixed leftmost tree paths,
and no payload-size or GC/heap profile. Process startup remains appreciable in
the fastest tree cases. Ranges are descriptive, not confidence intervals.
Allocation and recursion effects are not isolated. No cross-backend speed ranking
or exact owned-reuse benefit is established.

Validation: empty/singleton/small fixtures agree with the reference evaluator,
optimized C and Go. The same small C fixtures pass ASan/UBSan. Larger timing
fixtures check their final checksum on every warmup and measured execution.

Reproduction:

```sh
bun bench/mutable-boxes/run.ts --out /tmp/boxes-timing
```

Original complete build/source/output artifacts: `/tmp/mutable-boxes-final-3`.
Portable environment and all 140 measured durations are checked in alongside
this report. Timing ran after the small sanitizer experiment had finished.
The earlier `/tmp/mutable-boxes-timing` exploratory run overlapped sanitizer
work and is deliberately excluded from this report.
