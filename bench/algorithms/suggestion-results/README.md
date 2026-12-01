# Implemented benchmark suggestions: results

Run on November 30, 2026. The strongest effects are self-tail-call lowering in C and packed stored-zlib on both targets. Packed Adler, borrowed views and indexed assignment show little consistent execution benefit. `swapElements` helps some Go heap traces but is mixed in C.

All reported changes below are changes in process time: negative is faster. They include startup, decimal input parsing, construction, all batch work, complete validation/output and cleanup. This is one uncontrolled host, with no timing thresholds or kernel-only claims. See [machine/settings](environments.json) and [all samples](samples.jsonl).

## Isolated self-tail-call change

Unchanged benchmark sources were compiled at `12071f9` (immediately before) and `54c1411` (immediately after). This isolates that compiler change from source tuning and later compiler work. Each fixture used size 512, 1,000 batches, 3 warmups and 15 samples. Across all 16 fixture medians, C time fell by a median 38.3%; Go changed by a median −1.8%. These are unweighted medians across cases, not an aggregate throughput metric.

| Family | Laminar C time change | Laminar Go time change |
| --- | ---: | ---: |
| Sort | -43.1% to -37.2% | -1.1% to +8.0% |
| Queue | -39.7% to +1.1% | -5.8% to +11.4% |
| Heap | -51.0% to -18.0% | -7.3% to +0.9% |
| Adler | -33.9% to -28.0% | -6.9% to -0.0% |
| Stored zlib | -45.9% to -43.4% | -9.4% to -8.4% |

The fixed 11-operation wraparound traces are startup-heavy and show little reliable C improvement. Most Go changes are small/mixed; Go already had self-tail-call lowering before this commit. Unchanged handwritten controls also vary between cohorts (median C −4.3%, Go −3.0%), so the compiler experiment still has host-drift uncertainty. The larger C improvements are well beyond those median control shifts. [Every case, intervals and separate RSS](tail-calls.md).

## Source changes on the current branch

Compiler: `88cd511`. The original sources remain controls. Source controls, variants and handwritten implementations were remeasured together in deterministically shuffled rounds for each input, reusing the same successful builds. This is the preferred source A/B evidence; the earlier sequential run is retained for the complete current four-way table but is not used to claim source improvements.

| Change | Size / batches | Laminar C time change | Laminar Go time change |
| --- | --- | ---: | ---: |
| Packed stored-zlib | 65,535 / 64 | -28.3% to -25.5% | -27.7% to -26.7% |
| Packed Adler | 65,535 / 64 | -0.3% to +5.8% | -1.8% to +4.1% |
| Borrowed-view Adler vs packed | 65,535 / 64 | +0.1% to +1.5% | -2.5% to +1.3% |
| Direct indexed assignment | 512 / 1,000 | -2.6% to +2.2% | -1.7% to +6.7% |
| swapElements | 512 / 1,000 | -0.8% to +18.3% | -16.4% to +5.8% |

Packed stored-zlib is about 1.34–1.39× faster in these large cases. Its change combines one-byte storage, explicit load widening, and removal of the redundant full byte-range validation sweep guaranteed by U8; this does not isolate a cache-only effect. Encoding, allocating/copying the decoded result, checksum verification, complete round-trip validation and final full JSON output remain included. It is still a single stored block, with no actual compression.

For random 65,535-byte stored-zlib, a separate RSS run fell from 6.55 to 2.00 MiB in C and 29.30 to 9.59 MiB in Go. These are single peak-process observations, not allocation counters or guaranteed reductions. Packed payload storage is one byte per element versus eight for the controls; total RSS includes other runtime/allocator state.

Adler deliberately retains the same signed accumulator arithmetic and reduction frequency. The large packed/view changes are mostly close to zero; the all-255 C packed case regressed about 5.8% (descriptive interval +3.9% to +14.0%). Full-buffer views eliminate no copying in this experiment. Indexed assignment simplifies the source but shows no consistent benefit. `swapElements` changes range from −0.8% to +18.3% in C and −16.4% to +5.8% in Go, so it is not a blanket speedup.

[All 512-item comparisons and intervals](sources-512.md); [all 65,535-byte comparisons and intervals](bytes-65535.md). The new measurements replace no historical results.

## Newly enabled hashes

CRC-32 (bit-at-a-time IEEE) and FNV-1a-32 use packed input and wrapping U32 operations in all four implementations. Known answers for `123456789`, `hello`, empty inputs and all byte values are checked; CRC also has an independent Python zlib oracle. There was no ordinary runnable Laminar implementation in the original suite, so these demonstrate newly enabled workloads rather than a before/after speedup.

For random 65,535-byte input, 64 batches and 15 samples:

| Hash | Laminar C ms | C ms | Laminar Go ms | Go ms |
| --- | ---: | ---: | ---: | ---: |
| crc32 | 44.330 | 36.144 | 65.333 | 52.943 |
| fnv1a32 | 25.254 | 16.760 | 36.588 | 22.186 |

[Full current four-way results](current-four-way.md); [full large-byte four-way results](large-bytes-four-way.md). Positive differences there mean slower than matching handwritten implementations. Hash baseline ratios include the same whole-process boundary, not just hashing.

## Four-way benchmark tables

Each cell is the median process time in milliseconds. Laminar cells also show
`100 × (Laminar ms / matching handwritten ms − 1)`: **+ means slower, − means faster**.
Times cover the complete batch, including startup, parsing, construction, validation,
output and cleanup. They are not per-operation or kernel-only times. Each row uses
identical input and batch counts on all four paths, with 15 samples and 3 warmups.

### 512-item fixtures, 1,000 batches

This table covers every workload in the current-branch experiment. For source
controls and variants, it uses the interleaved remeasurement where available;
other workloads use the original four-way run. Fixed known-answer hash cases
are correctness checks and are omitted here. The queue/heap wraparound trace has
11 operations regardless of nominal size; growing/draining and map/tree traces
include their documented extra operations.

| Benchmark / fixture | Laminar C ms (Δ vs C) | C ms | Laminar Go ms (Δ vs Go) | Go ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| sort-random-512 | 29.566 (+99.7%) | 14.804 | 35.205 (+84.2%) | 19.115 |
| sort-sorted-512 | 28.385 (+133.3%) | 12.166 | 26.841 (+68.5%) | 15.929 |
| sort-reverse-512 | 29.098 (+106.9%) | 14.061 | 29.548 (+55.2%) | 19.043 |
| sort-duplicates-512 | 30.059 (+88.3%) | 15.963 | 34.864 (+78.8%) | 19.499 |
| queue-grow-drain-512 | 18.708 (+25.1%) | 14.949 | 23.347 (+24.9%) | 18.692 |
| queue-alternating-512 | 17.298 (+32.1%) | 13.097 | 20.322 (+26.8%) | 16.022 |
| queue-wraparound-512 | 5.471 (+1.1%) | 5.413 | 6.031 (-8.3%) | 6.575 |
| queue-mixed-512 | 11.659 (+22.3%) | 9.533 | 15.011 (+23.9%) | 12.114 |
| heap-0-512 | 20.964 (+26.8%) | 16.528 | 29.828 (+57.5%) | 18.943 |
| heap-1-512 | 10.909 (+21.8%) | 8.956 | 17.855 (+45.6%) | 12.260 |
| heap-2-512 | 4.181 (+5.0%) | 3.984 | 4.906 (-1.6%) | 4.986 |
| heap-3-512 | 9.972 (+18.3%) | 8.430 | 15.124 (+49.1%) | 10.145 |
| hash-map-random-512 | 18.579 (+33.8%) | 13.889 | 24.813 (+26.0%) | 19.692 |
| hash-map-sorted-512 | 15.820 (+16.1%) | 13.627 | 24.260 (+28.4%) | 18.893 |
| hash-map-reverse-512 | 18.595 (+23.4%) | 15.074 | 26.548 (+29.9%) | 20.441 |
| hash-map-churn-512 | 29.605 (+23.9%) | 23.900 | 37.338 (+24.8%) | 29.917 |
| avl-tree-random-512 | 101.701 (+40.4%) | 72.450 | 237.401 (+181.1%) | 84.448 |
| avl-tree-sorted-512 | 217.096 (+44.7%) | 149.998 | 529.390 (+187.1%) | 184.374 |
| avl-tree-reverse-512 | 210.938 (+46.2%) | 144.237 | 538.702 (+200.0%) | 179.561 |
| avl-tree-churn-512 | 80.833 (+47.9%) | 54.660 | 185.031 (+179.3%) | 66.237 |
| zlib-stored-0-512 | 13.116 (+28.8%) | 10.180 | 16.443 (+37.1%) | 11.995 |
| zlib-stored-1-512 | 12.738 (+29.1%) | 9.865 | 16.463 (+32.9%) | 12.391 |
| adler-0-512 | 5.707 (-5.3%) | 6.027 | 7.097 (+4.5%) | 6.792 |
| adler-1-512 | 5.977 (+2.6%) | 5.824 | 7.316 (+6.8%) | 6.849 |
| heap-indexed-heap-0-512 | 21.265 (+33.9%) | 15.884 | 29.308 (+50.4%) | 19.492 |
| heap-swap-heap-0-512 | 20.788 (+28.5%) | 16.180 | 24.949 (+30.5%) | 19.117 |
| heap-indexed-heap-1-512 | 10.655 (+17.5%) | 9.067 | 17.594 (+43.9%) | 12.224 |
| heap-swap-heap-1-512 | 12.904 (+36.2%) | 9.477 | 16.586 (+41.8%) | 11.699 |
| heap-indexed-heap-2-512 | 4.073 (+3.3%) | 3.943 | 5.237 (+1.4%) | 5.166 |
| heap-swap-heap-2-512 | 4.368 (+10.9%) | 3.941 | 5.191 (+6.8%) | 4.860 |
| heap-indexed-heap-3-512 | 10.193 (+24.1%) | 8.214 | 15.486 (+35.0%) | 11.473 |
| heap-swap-heap-3-512 | 10.128 (+21.4%) | 8.344 | 13.365 (+31.1%) | 10.193 |
| zlib-stored-packed-zlib-stored-0-512 | 12.816 (+30.7%) | 9.807 | 13.194 (+17.9%) | 11.190 |
| zlib-stored-packed-zlib-stored-1-512 | 10.864 (+1.9%) | 10.657 | 13.291 (+16.7%) | 11.392 |
| adler32-packed-adler-0-512 | 6.080 (-1.9%) | 6.199 | 7.251 (+3.9%) | 6.977 |
| adler32-view-adler-0-512 | 6.144 (-0.2%) | 6.157 | 6.984 (+1.0%) | 6.916 |
| adler32-packed-adler-1-512 | 6.545 (+6.2%) | 6.162 | 7.198 (+0.8%) | 7.137 |
| adler32-view-adler-1-512 | 6.680 (+5.0%) | 6.364 | 7.090 (+3.1%) | 6.874 |
| crc32-adler-0-512 | 10.272 (-0.3%) | 10.300 | 12.732 (+3.6%) | 12.289 |
| fnv1a32-adler-0-512 | 5.865 (+1.4%) | 5.782 | 6.809 (+3.2%) | 6.597 |
| crc32-adler-1-512 | 10.829 (+4.5%) | 10.360 | 12.999 (-2.6%) | 13.343 |
| fnv1a32-adler-1-512 | 5.921 (+0.9%) | 5.871 | 6.911 (+1.6%) | 6.803 |

### 65,535-byte fixtures, 64 batches

The byte controls and variants use the interleaved large-input run; hashes use
the large-input four-way run. These settings differ from the table above, so
compare implementations within a row rather than raw times between tables.

| Benchmark / fixture | Laminar C ms (Δ vs C) | C ms | Laminar Go ms (Δ vs Go) | Go ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| zlib-stored-0-65535 | 88.405 (+62.8%) | 54.319 | 224.016 (+268.7%) | 60.766 |
| zlib-stored-1-65535 | 89.088 (+69.6%) | 52.513 | 216.608 (+240.1%) | 63.685 |
| adler-0-65535 | 31.179 (+39.3%) | 22.379 | 41.497 (+44.2%) | 28.767 |
| adler-1-65535 | 31.802 (+38.4%) | 22.981 | 44.102 (+50.0%) | 29.393 |
| zlib-stored-packed-zlib-stored-0-65535 | 65.834 (+28.2%) | 51.335 | 162.045 (+174.0%) | 59.147 |
| zlib-stored-packed-zlib-stored-1-65535 | 63.848 (+21.8%) | 52.430 | 158.718 (+171.8%) | 58.397 |
| adler32-packed-adler-0-65535 | 31.077 (+39.8%) | 22.238 | 43.218 (+47.4%) | 29.320 |
| adler32-view-adler-0-65535 | 31.559 (+27.6%) | 24.726 | 42.148 (+43.4%) | 29.385 |
| adler32-packed-adler-1-65535 | 33.631 (+46.5%) | 22.949 | 43.293 (+47.1%) | 29.422 |
| adler32-view-adler-1-65535 | 33.678 (+37.5%) | 24.492 | 43.847 (+44.0%) | 30.446 |
| crc32-adler-0-65535 | 44.330 (+22.6%) | 36.144 | 65.333 (+23.4%) | 52.943 |
| fnv1a32-adler-0-65535 | 25.254 (+50.7%) | 16.760 | 36.588 (+64.9%) | 22.186 |
| crc32-adler-1-65535 | 44.796 (+23.8%) | 36.180 | 65.438 (+26.7%) | 51.655 |
| fnv1a32-adler-1-65535 | 25.731 (+52.9%) | 16.825 | 36.305 (+64.5%) | 22.067 |

See [samples](samples.jsonl) for every timing and [environments](environments.json)
for the exact settings. The detailed comparison reports above retain descriptive
95% intervals; small differences on this uncontrolled host may be noise.

## Reproduction and limits

Raw artifact directories (including generated sources, native commands, full outputs and fixture inputs):

- `pre-tail`: `/tmp/benchmark-pre-tail-results`
- `post-tail`: `/tmp/benchmark-post-tail-results`
- `current`: `/tmp/benchmark-current-results`
- `large-bytes`: `/tmp/benchmark-large-byte-results`
- `paired-small`: `/tmp/benchmark-paired-small`
- `paired-large`: `/tmp/benchmark-paired-large`

The two historical compiler roots were exported with `git archive` from `54c1411^` and `54c1411`, with the exact commit ID in `REVISION`. Their identical legacy workload list was `mergesort,ring-queue,heap,adler32,zlib-stored`. Both used the current harness with `--compiler-root`, `--sizes 512 --batches 1000 --samples 15 --warmups 3`. The current run used the same settings and every workload; the large run selected `adler32,adler32-packed,adler32-view,zlib-stored,zlib-stored-packed,crc32,fnv1a32` with `--sizes 65535 --batches 64 --samples 15 --warmups 3`. See the README for paired/compare commands.

Timing runs were uninstrumented. RSS was recollected using the same binaries/inputs in separate `/usr/bin/time -l` invocations outside the sandbox, which blocks macOS resource system queries; these reruns did not replace timing samples. Build resource measurements may still say unavailable. Compile timings are informational and not used to attribute execution improvements. The recorded source dirty markers include benchmark/documentation additions; compiler sources were not changed.

Validation: 22 benchmark/model/oracle tests, TypeScript checking, four-way native smoke and measured runs, and separate ASan/UBSan C correctness runs. Full payload outputs are checked for every warmup, pilot and timing sample. No compiler implementation was changed.

Not measured: SHA-256 throughput, binary file I/O throughput, a copy-eliminating practical decoder, byte-key maps, later compression milestones, last-use borrow lifetimes, earlier cleanup, kernel-only time, allocation volume or peak-live-byte counters. The latter compiler/lifetime suggestions are not implemented in this branch and are not attributed any benefit here.
