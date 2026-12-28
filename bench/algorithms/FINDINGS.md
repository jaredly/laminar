# Initial findings and prioritized improvements

For the longer 31-sample execution run, use the
[extended measurements](extended-results.md). The initial timing table below is
historical; the lifetime/resource findings remain independently recorded.

Evidence: [final-evidence.json](final-evidence.json); full generated sources, commands,
inputs, output, samples and RSS logs remain in the artifact directories recorded
there. This is one uncontrolled arm64 macOS machine. Timings are informational.

| Workload | Symptom / user impact | Evidence and cause | Remedy / status |
| --- | --- | --- | --- |
| Sort and batched containers | Generated C retained each batch’s buffers across recursive calls, inflating memory and invalidating a matched-lifetime comparison | Generated C drops the intermediate output and scratch **after** recursive `batch`; source scope owns both. 512-record sort at 10,000 batches: RSS 223,051,776 bytes before, 2,916,352 after. Independent C stays 1,540,096 bytes. This is source lifetime / cleanup placement evidence, not a compiler correctness defect. | Separate `kernel` from batch control; discard intermediate output in a block before recursion. Fixed; all affected families rerun. Saved minimal shape: probes/batch-lifetime.lm. |
| Sort | Remaining process-time gap | Generated C/IR includes scattered tuple lens materialization at key reads; downstream C assembly has no call to `key`. Separate Go CPU profiles (240–260ms sampled CPU) show `merge`, allocation and runtime work. Profiles are too short and mixed to quantify individual mechanisms. | Investigate a larger kernel-only harness, comparator/lens variants and C sampling before proposing a compiler change. No claim that emitted scaffolding survives optimization. |
| Heap | Same-vector exchange needs a temporary | `buf[i] := dup(~buf[j])` gets `alias-conflict`. Runnable workaround is in laminar/heap.lm; full-output models pass. | Language-rule/diagnostic improvement candidate (F8); no performance claim. |
| Queue | Grow cannot borrow the owner while field aliases remain in scope | `use-while-borrowed`; `full(~q)` ends its aliases before `grow(~q)`. | Documented workaround (F1). No deep-copy claim. |
| CRC/FNV/SHA and general DEFLATE | Ordinary word/bit implementations unavailable | Saved checker rejection for bitOr/shiftRight/shiftLeft; no registered bitwise/unsigned source API. | P1: specify integer widths, wrapping, unsigned compares/shifts/rotates and cross-backend known-answer tests (F2). Blocked workloads stay visible. |
| Binary workloads | Int vectors use eight bytes per byte value | All matched Adler/stored-zlib paths deliberately use int64 slots. | P2: packed bytes, binary input and views, then separate packed practical baselines (F3). |
| Measurement | Process times mix startup, parsing, construction, kernel, validation and cleanup | No source clock import. RSS is a separate system measurement; shared allocation/copy/retain counters are unavailable. | P2: portable monotonic clock and shared cost instrumentation (F6/F7), rather than interpreting RSS or context counts as allocation volume. |

## Lifetime change

Before, allocation and cleanup belonged to the recursive batch scope:

```lm
let mut a = Vector.array(n, (0, 0))
let mut scratch = Vector.array(n, (0, 0))
// fill, sort, digest
if b == 1 { (a, d) } else { batch(b - 1, ~values, d) }
```

After, the worker returns its final result, and intermediate batches discard that
result before the next batch runs:

```lm
let d = { let (_, value) = kernel(~values)
          value }
batch(b - 1, ~values, (acc + d) % 1000000007)
```

The C RSS experiment used 100, 1,000 and 10,000 batches with the same runtime
fixture and compiled revisions. Go RSS did not show the same large change; its GC
and liveness model differ. Residual stack/runtime memory can still vary with batch
count. No claim of constant total process memory or a compiler fix is made.

## Recorded process results

The following medians use 100 batches and five independent samples. All listed
boundaries include startup and full validation output. AVL additionally audits
the entire reachable tree after every operation on every path. Rows therefore
do not isolate steady-state data-structure operations. Raw samples, p10/p90 and
descriptive bootstrap ratio intervals are in the evidence; small differences are
not conclusions.

| Fixture | Laminar C ms | C ms | Laminar Go ms | Go ms |
| --- | ---: | ---: | ---: | ---: |
| adler-0-512 | 5.593 | 5.810 | 7.021 | 6.755 |
| avl-tree-random-512 | 16.174 | 11.964 | 31.639 | 14.252 |
| hash-map-random-512 | 7.058 | 5.298 | 8.422 | 6.532 |
| heap-0-512 | 7.536 | 5.563 | 9.546 | 6.896 |
| queue-grow-drain-512 | 7.123 | 5.564 | 8.070 | 6.842 |
| sort-random-512 | 10.889 | 5.590 | 10.054 | 6.786 |
| zlib-stored-0-512 | 7.241 | 5.559 | 7.782 | 6.366 |

The first timing snapshot predates the scope correction and uses different batch
counts; do not compare its wall times directly with this table. Compiler revision
and dirty markers distinguish the source workaround from compiler changes.

## Validation and remaining work

- 28 ordinary builds; 384 four-way fixture comparisons with five process samples each.
- 14 ASan/UBSan C builds; 144 fixture comparisons after the scope change. C’s built-in live-context guard also checks cleanup.
- 12 targeted reference/harness tests and 121 assertions, including missing-toolchain failure behavior.
- 104 native stored-zlib decoder checks against independent zlib streams, malformed input and the 65,535-byte boundary.
- Generic tuple-shape scaling cases (1/4/16 reachable shapes) build and run on all four paths.
- TypeScript checking is blocked by three existing errors in print-concrete.ts and infer-representations.ts. The repository suite finishes with 4,866 passed, 486 skipped and one unchanged parser-generator/reconciliation.test.ts mismatch, reproduced independently.

Secondary source variants and practical standard-library baselines remain explicit
in README.md. Full unsigned hashes and fixed/dynamic Huffman compression require
F2; general binary/streaming ergonomics require F3. Broader source-complexity axes,
warm in-process compilation, controlled memory-sized performance cases and shared
resource counters remain follow-up work. No timing threshold is installed in CI.
No compiler defect was confirmed in this delivery, so no compiler change or
compiler-resource regression is claimed.
