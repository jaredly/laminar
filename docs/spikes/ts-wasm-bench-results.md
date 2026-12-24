# TypeScript and direct Wasm performance on AVL tree and mergesort

**Start with repeated borrows.** On sorted AVL at size 256, a temporary Wasm
change that shortened chains of borrowed references cut median process time
from **368 to 75 ms**. It saved no allocations. In generated TypeScript, changing
just four AVL field readers cut **316 to 193 ms**. Both experiments kept the full
tree audit and produced the expected output. They point to specific compiler
changes we can test before redesigning either runtime.

Size and compilation need different work. The TypeScript emitter includes a
51,862-byte runtime in each program. Most Wasm bytes are in generated function
bodies. The largest measured contributor to Wasm compile time was concrete IR
verification.

This is an investigation of revision `5361b76`. The experiments used temporary
copies of compiler and benchmark output. No proposed optimization is enabled
in this revision.

## What the saved results measure

The local run `bench/algorithms/results/1797165513557` recorded 528 successful
executions on an Apple M5 Pro, macOS arm64, Bun 1.4.2. It used sizes 0, 1 and 16,
one batch, one sample and no warmup. Each sample includes process startup, loading
and compiling TS or Wasm in Bun, parsing, computation, output and exit. Building
artifacts is timed separately. The dashes in the difference column mean the
[ratio estimator](../../bench/algorithms/measure.ts) requires three samples per lane.

Dividing each generated time by its matching handwritten time, then taking
the median across fixtures, gives the following descriptive ratios. Each fixture
has equal weight, including variants. These are single observations per pair.

| Saved fixtures | TS median | TS range | Wasm median | Wasm range |
| --- | ---: | ---: | ---: | ---: |
| All 132 | 1.49× | 0.89–2.82× | 1.36× | 1.07–2.30× |
| Mergesort, 12 | 1.51× | 0.89–1.72× | 1.39× | 1.07–1.59× |
| AVL, 12 | 2.02× | 1.56–2.82× | 1.71× | 1.34–2.30× |

The saved execution table does **not** show a general 10× slowdown. The build
table does show much larger gaps. For example, AVL took 736 vs 59 ms to produce
TS and 4,911 vs 164 ms to produce Wasm. The handwritten TS build stages source
files, whereas Laminar also checks and lowers a program.

### Increasing the work changes the answer

I reran the retained executables with more work per process. Each cell shows
median **generated / handwritten milliseconds** and their ratio. The size-16
inputs match the saved files byte for byte. Size 256 uses a fresh
`fixtures([256], 1729)` sequence. Every run checked the complete result and digest.

| Input | Batches | TS ms | TS ratio | Wasm ms | Wasm ratio |
| --- | ---: | ---: | ---: | ---: | ---: |
| Random sort 16 | 1 | 23.94 / 14.47 | 1.65× | 22.56 / 15.85 | 1.42× |
| Random sort 256 | 1 | 45.48 / 16.38 | 2.78× | 33.43 / 17.80 | 1.88× |
| Random sort 256 | 8 | 142.65 / 17.03 | 8.38× | 59.52 / 17.40 | 3.42× |
| Sorted AVL 16 | 1 | 46.26 / 16.28 | 2.84× | 34.16 / 16.11 | 2.12× |
| Sorted AVL 256 | 1 | 331.32 / 16.67 | 19.88× | 365.84 / 18.12 | 20.19× |
| Sorted AVL 256 | 2 | 612.35 / 18.64 | 32.85× | 699.08 / 19.83 | 35.25× |

The handwritten processes still take around 15–20 ms. These ratios describe
end-to-end latency. They cannot estimate steady-state kernel throughput. The
increase with batches is strong evidence that startup alone cannot explain the
gap. Parsing the input once also cannot explain the cost of the second AVL batch.

[AVL fixtures](../../bench/algorithms/fixtures.ts) append two sweeps of 97 queries
and a deletion trace of length n. Size 16 means 226 operations and size 256
means 706. Even size zero has 194 queries. The [Laminar tree](../../bench/algorithms/laminar/avl-tree.lm)
checks ordering, height and balance after **every** operation, including lookups.
The handwritten versions do too. Laminar additionally checks depth and node index.
The 97-key limit bounds tree height, but it does not bound the length of a chain
of references passed from one operation to the next.

## How a Wasm loop grows a chain of references

The benchmark emits a binary directly. I regenerated the folded instruction
trees with [lowerWasm](../../src/backends/wasm/lower.ts) and verified that
encoding them reproduced both saved binaries byte for byte. The handwritten
[AVL](../../bench/algorithms/wat/avl-tree.wat) and
[mergesort](../../bench/algorithms/wat/mergesort.wat) modules give a useful
comparison for the actual operations.

### Follow one read

The handwritten tree reads a child with an offset load from a 16-byte node.
Generated code represents a borrow as a *lens*, a descriptor for reading,
writing and finishing access to a location. Three details interact.

1. [Wasm lowering](../../src/backends/wasm/lower.ts) emits a six-word descriptor
   for `acquire` via `b.lens(5, ref(...))`. A kind-5 lens forwards access to its
   target. Field projections can add further descriptors.
2. `selfTailJump` reassigns argument locals and branches to the loop head.
   A fresh forwarding descriptor can point to the previous iteration's descriptor.
   Reusing the call frame leaves this chain intact.
3. [lens_get and lens_set](../../src/backends/wasm/runtime.ts) recursively follow
   forwarding links. A logically constant-cost read can visit many descriptors.
   The tree audit amplifies this cost. Sort also passes both vectors through
   repeated calls to `merge` and `copyRange`.

I counted function entries in a separate instrumented module. Counts include
recursive entries and input/output work. The memory column is final linear
memory capacity, including page rounding. The allocator resets the heap cursor
at exit, so reading the final cursor would hide the growth.

| Input | Batches | allocate calls | lens_get entries | After shortening chains | Memory MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Random sort 16 | 1 | 9,089 | 9,255 | 4,988 | 0.25 |
| Random sort 256 | 1 | 219,349 | 986,063 | 130,430 | 5.81 |
| Random sort 256 | 8 | 1,517,114 | 7,368,005 | 970,892 | 42.00 |
| Sorted AVL 16 | 1 | 308,519 | 1,492,117 | 183,755 | 6.56 |
| Sorted AVL 256 | 1 | 4,648,401 | 67,113,102 | 2,949,790 | 98.56 |
| Sorted AVL 256 | 2 | 9,212,193 | 133,701,124 | 5,872,934 | 195.63 |

**Experiment.** Before constructing a kind-5 lens in `Builder.lens`, I routed
its target through a small Wasm helper equivalent to the following pseudocode.

```text
if newKind == 5 and load32(target) == 5:
    target = load32(target + 4)
```

The new descriptor still gets its own completion state. Applying this rule
at construction keeps consecutive forwarding links short. I timed binaries
without counters in a separate alternating comparison.

| Input | Original | Shortened | Time saved | Binary change |
| --- | ---: | ---: | ---: | ---: |
| Random sort 256, 8 batches | 59.45 ms | 46.11 ms | 22% | +126 B |
| Sorted AVL 256, 1 batch | 368.42 ms | 74.85 ms | 80% | +290 B |

AVL executed **96% fewer** `lens_get` calls. Allocation counts and memory
capacity were unchanged in all six cases. This isolates a major source of
runtime cost and also shows why the change alone cannot solve size or memory.

**Production change.** Give the ordinary reborrow operation an explicit
constructor. Only bypass a forwarding link when reads and writes are transparent
and doing so preserves restoration responsibility. Keep projections, aggregate
lenses, deferred callbacks and owned completion boundaries intact. A borrowed
handle must never gain permission to finish the parent. Test sibling mutation,
nested slices, errors during argument evaluation, and exactly-once restoration.
Add a long tail loop over a fixed vector and count forwarding visits as the
iteration count doubles. Visits should grow linearly.

### The next Wasm cost is allocation

[Builder.scalar, own and lens](../../src/backends/wasm/lower.ts) and the
[boxed layout](../../src/backends/wasm/layout.ts) explain why so much memory
remains. A scalar requests eight bytes. An owned place can add a cell and a
24-byte descriptor. The [arena](../../src/backends/wasm/runtime.ts) adds an
eight-byte header and aligns allocations. Aggregate fields are pointers.
The one-batch size-256 AVL run made 2,812,648 eight-byte requests and 1,665,824
24-byte requests. Sizes alone cannot identify every allocation's purpose.

- Keep non-address-taken scalar parameters, loop indices, comparisons and
  arithmetic temporaries in typed Wasm locals. Keep Laminar Int semantics and
  checked failure paths. Box at an escaping or generic boundary.
- Resolve local element and tuple-field access to checked loads and stores.
  Start with a known, non-escaping vector of numeric tuples. Then evaluate
  inline records and bulk copies for sort. The handwritten module moves one
  pair of i32 values with an i64 load/store. Laminar's two Int fields require
  a different width unless range analysis proves narrowing safe.
- Measure memory again before choosing reclamation machinery. For long
  batches, investigate arena checkpoints where escape analysis proves all
  surviving values, error payloads and pending restorations live outside the
  region. Resetting the arena at every tail jump would invalidate live inputs
  or results. Raising the memory limit only postpones the problem.

## How a TypeScript field read can write the record back

The generated files are `avl-tree-laminar-ts/program.ts` and
`mergesort-laminar-ts/program.ts` under the saved run. Line numbers below refer
to those files. The reusable compiler code is in
[TS lowering](../../src/backends/ts/lower.ts) and the [TS runtime](../../src/backends/ts/runtime.ts).

**AVL.** In lines 1464–1532, `key`, `left` and `right` borrow the vector,
prepare it with `replace(peek())`, acquire an element lens, borrow a field,
prepare the field again, copy its value and finish the element. A projected
`replace` calls `setPath`, which copies the tuple, then calls `Vector.put`,
which updates completeness bookkeeping and propagates the write to the parent.
The [handwritten tree](../../bench/algorithms/ts/avl-tree.ts) reads a property.
Generated `audit` at lines 2195–2331 repeats these calls throughout the traversal.

**Mergesort.** Lines 1519–1544 rebuild both candidate pairs before calling
`key`. Lines 1552–1577 rebuild and copy the selected pair into scratch.
`copyRange` at lines 1614–1652 copies it back through another pair of lenses.
The [handwritten sort](../../bench/algorithms/ts/mergesort.ts) moves references
to records it never mutates. Generated `merge` already uses a loop. Eliminating
tail recursion again would leave the expensive operations in place.

The runtime already flattens reborrows with a WeakMap. Even an empty path
creates a path array, reference and projection objects, closures and a WeakMap
entry. The following counts come from wrapping the runtime methods used by
generated code. Calls within the runtime bypass these counters.

| Size 256, one batch | Empty-path borrows | Other borrows | Element lenses | Scalar reads | Copies |
| --- | ---: | ---: | ---: | ---: | ---: |
| Random sort | 24,228 | 3,460 | 12,676 | 60,171 | 8,068 |
| Sorted AVL | 526,917 | 126,270 | 170,345 | 1,298,281 | 125,847 |

### Two diagnostic edits to generated TS

I compared four temporary versions in rotating order. Every version produced
the expected complete output and digest on the timed fixture.

| Input | Original | Direct reads | Skip preparation | Both |
| --- | ---: | ---: | ---: | ---: |
| Random sort 256, 8 batches | 139.73 ms | 103.97 ms | 101.76 ms | 85.38 ms |
| Sorted AVL 256, 1 batch | 316.36 ms | 193.46 ms | 243.76 ms | 176.38 ms |

- **Direct reads** used `rt.element(i, nodes, false).peek()[field]` in the four
  AVL readers, retaining the negative-index height case. Sort used the same
  pattern for the two comparison keys. This retains element bounds checks.
- **Skip preparation** removed generated temporary `replace` statements whose
  value was derived from the same temporary's `peek`, including tuple rebuilds.
  That removed 54 sites in sort and 117 in AVL. This intentionally broad edit
  is unsafe for arbitrary programs. Its benefit overlaps with direct reads.

**Production change.** Extend the existing `call.materialization` facts used by
normal and tail calls in `lower.ts` around lines 1532 and 1986. Recognize
read-only access to a known complete local vector, with an inert finish and
no observable replacement. Emit a checked element read plus a field projection.
Specialize small generic accessors at known scalar call sites where necessary.
Keep the generic path for opaque incoming lenses, debug checks, partial moves,
parent replacement and nontrivial restoration. The `copy-read` case around line
1732 explicitly documents that even identity-shaped writes can be observable.

Next, avoid an empty reborrow adapter when the caller retains completion and
the callee cannot consume or escape it. For mergesort, prove records immutable
across both vectors before sharing references. Otherwise use a fixed-width
tuple copy. Test duplicate keys, stable positions, writes through siblings,
and throwing calls with pending borrows.

## Where the bytes go

The saved report counts TypeScript **source** and Wasm **binary** separately.
The TS baseline includes its driver and imported kernel. The Wasm binary column
excludes both hosts. Generated Wasm also ships a 284-byte launcher and a
5,857-byte bundled host here, versus a 1,834-byte handwritten host.

| Artifact | Sort generated / hand | Ratio | AVL generated / hand | Ratio |
| --- | ---: | ---: | ---: | ---: |
| TS source bytes | 87,232 / 1,881 | 46.4× | 130,733 / 3,936 | 33.2× |
| Minified JS bundle bytes | 25,684 / 743 | 34.6× | 33,745 / 1,664 | 20.3× |
| Wasm binary bytes | 30,371 / 645 | 47.1× | 56,770 / 1,082 | 52.5× |

**TS.** The common prefix before the generated `type List<T>` is 51,862 bytes
in both files, about 59% of sort and 40% of AVL. [compileTs](../../src/compiler.ts)
prepends [runtimeSource](../../src/backends/ts/build.ts), including task,
channel, file, generic ownership and numeric support. Even subtracting that
entire prefix leaves 35,370 and 78,871 bytes. The minified row uses
`Bun.build({entrypoints: [program], target: 'bun', minify: true})` for both sides.
It is a size experiment only. Type erasure and minification leave a large gap.

Split the runtime by reachable services and emit static imports or a small
program-specific runtime. Measure both a standalone bundle and the incremental
size of a second program sharing the runtime. Then reduce the repeated
preparation, immediately invoked functions, temporary bindings and exceptional
cleanup emitted for simple reads. Preserve the readable standalone TS mode.

**Wasm.** I parsed section lengths and mapped binary function bodies to the
function order in the byte-identical regenerated modules. Body sizes below
exclude their length prefixes. The last three rows are subsets of the code
section.

| Bytes | Sort | AVL |
| --- | ---: | ---: |
| Entire binary | 30,371 | 56,770 |
| Code section payload | 27,599 | 53,472 |
| Generated `codeN` bodies | 21,518 in 14 | 46,623 in 24 |
| `wrapperN` bodies | 1,732 in 92 | 2,008 in 117 |
| Result printer bodies | 2,076 in 8 | 2,351 in 8 |

The generated bodies alone account for 71% and 82% of the binaries. They
include parsing, application logic and cleanup. Removing all wrapper bodies
would save at most 6% and 4% directly. Removing the custom section would
save roughly 1.9 and 2.3 KB while losing diagnostic information. Prioritize
scalar locals, direct field access and avoiding repeated descriptor construction.
Then inspect duplicated unwind sequences in the `invoke` case and specialize
known call targets where this also eliminates their environment setup.
Track bytes per function so inlining does not silently increase total size.

## Why building Wasm takes seconds

I timed three fresh compiler processes per workload with the benchmark's
optimized direct Wasm target and verification settings from a normal shell.
Every binary matched the saved artifact. These are median milliseconds per
phase, rounded independently. The verification column is separated from
[Wasm lowering](../../src/backends/wasm/lower.ts), which invokes it internally.

| Workload | Frontend | Optimize | Specialize | Infer representations | Lower concrete IR | Verify concrete IR | Remaining Wasm lowering | Encode |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Sort | 321 | 54 | 77 | 36 | 357 | 667 | 7 | 7 |
| AVL | 568 | 92 | 149 | 88 | 1,229 | 2,550 | 8 | 13 |

The first compile-time investigation should be
[verifyConcreteProgram](../../src/concrete-ir/verify-concrete.ts). It calls
`verifyRepresentations`, canonicalizes structures for equality, and reconstructs
layout and ABI keys. Time these separately before choosing a fix. Look for
repeated traversals of identical immutable structures and repeated key
serialization. Cache within one compilation when safe. The above timings do
not identify which subroutine dominates.

[Concrete lowering](../../src/concrete-ir/lower-concrete.ts) also verifies its
output when `LAMINAR_VERIFY_IR=1`. Check for duplicate verification in that
configuration. Keep validation for detached or untrusted IR, and retain negative
tests for malformed inputs. The ordinary run already spends substantial time in
one verification pass. Eliminating a duplicate in tests alone will not fix it.

## Implemented: reborrow flattening

Production revision `9feae27` implements the first recommendation; the phase 4 commit that
records these numbers changes only documentation and benchmark artifacts. Direct Wasm now
builds every transparent borrow through `Builder.reborrow`, which routes its target through a
private `reborrow_target` helper. That helper collapses one immediate kind-5 link and leaves
every barrier kind, projection and restoration callback intact. See the
[plan](../done/wasm-reborrow-flattening-plan.md). Measurements used Bun 1.4.2, seed 1729 and
the same machine, comparing `8e9f96f` (before) with `9feae27` (after), 9 samples per fixture.
Date: 2026-12-13.

Visit counts come from a test-only instrumented copy of the lowered module on the exact
benchmark inputs, never from timed binaries. Instrumented and plain modules produced identical
output.

| Workload | Input | `lens_get` before → after | `allocate` before → after |
| --- | --- | ---: | ---: |
| Sorted AVL | 256, 1 batch | 67,113,102 → 2,949,790 (-95.6%) | 4,648,401 → 4,648,401 |
| Random sort | 256, 8 batches | 7,368,005 → 970,892 (-86.8%) | 1,517,114 → 1,517,114 |

These match the prototype reference, including unchanged allocation counts. `lens_set` entries
also fell on AVL (799,178 → 637,616) because writes forwarded through the same chain;
`lens_finish` was unchanged.

Process wall time, median of 9 samples, from
[the AVL comparison](../../bench/algorithms/suggestion-results/reborrow-flattening-avl-tree.md)
and
[the sort comparison](../../bench/algorithms/suggestion-results/reborrow-flattening-mergesort.md):

| Workload | Fixture | Before ms | After ms | Speedup | Time change (95%) |
| --- | --- | ---: | ---: | ---: | --- |
| AVL | `avl-tree-sorted-256` | 230.498 | 48.315 | 4.77× | -79.0% (-79.5% to -78.9%) |
| Sort | `sort-random-256` | 38.414 | 30.187 | 1.27× | -21.4% (-24.0% to -18.6%) |

The other AVL inputs improved by 2.91–4.81× (-65.6% to -79.2%); the other sort inputs by
1.27–1.29× (-21.0% to -22.6%). Every interval excludes zero, and the handwritten Wasm controls
were unchanged, so only generated code moved. Generated binary growth was **+439 bytes** for
AVL (56,768 → 57,207) and **+193 bytes** for sort (30,384 → 30,577). The prototype reported
growth of 290 and 126 bytes; production adds a private 54-byte helper (emitted only when a
program constructs a reborrow) together with the defensive callback guard.

No short-input regression was found. The `--quick` sweep (sizes 0, 1 and 16 across all
workloads) built and produced correct results with both compilers; it has one sample per case,
so it is a correctness check rather than a short-input timing comparison. The change removes
forwarding hops and adds no per-iteration work.

## Suggested order and acceptance checks

| Order | Change | First evidence to collect |
| --- | --- | --- |
| 1 | Shorten Wasm reborrows (implemented; see above) | Reproduce the drop from 67.1M toward 3M lens reads on sorted AVL 256. Check completion order and stack depth on a long trace. |
| 2 | Specialize checked TS field reads | Count projected writes and empty borrows removed. Verify the four AVL readers and sort comparisons avoid tuple reconstruction on proven paths. |
| 3 | Reduce Wasm boxing and TS runtime inclusion | Track allocation requests, memory growth per extra batch, Wasm body bytes, standalone JS bytes and incremental JS bytes separately. |
| Parallel | Profile concrete verification and lowering | Retain byte-identical outputs and rejection tests. Report stage times separately from process execution. |

Use the current [runner](../../bench/algorithms/run.ts) for correctness and
process latency. Keep the audit, checked failures, full result and digest.
For throughput, add a separate mode that loads one module, prepares input once,
warms the same instance and measures repeated kernels with a consumed digest.
Report parsing and serialization separately. Laminar currently parses decimal
lines through `String.charList` and `digits`, while the handwritten Bun hosts
use `Number`. The Wasm baseline reserves reusable memory and uses i32 fixture
slots. These differences matter when interpreting any residual gap.

### Reproduction notes

Run from the repository root with Bun 1.4.2 and watr 5.13.9. Use fresh output
directories. These commands reproduce the fixture sets and batch choices with
the standard runner's sampling policy.

```sh
bun bench/algorithms/run.ts --quick --backends ts,wasm --workloads mergesort,avl-tree
bun bench/algorithms/run.ts --backends ts,wasm --workloads mergesort,avl-tree --sizes 256 --batches 1 --samples 9
bun bench/algorithms/run.ts --backends ts,wasm --workloads mergesort --sizes 256 --batches 8 --samples 9
bun bench/algorithms/run.ts --backends ts,wasm --workloads avl-tree --sizes 256 --batches 2 --samples 9
```

The follow-up measurements above instead reused retained builds. For each
fixture I discarded one fresh process per implementation, rotated the starting
implementation each round, and took the midpoint of the fourth and fifth
sorted times from eight further processes. The prototype tables have their
own contemporaneous controls. Counter runs were separate from timings.
The host was uncontrolled, and these two inputs were chosen to expose work
in sorting and auditing. Treat the numbers as directions for experiments,
not performance guarantees across the suite.

## Phase 1 baseline: direct Wasm boxing and allocation costs

Baseline for [the Wasm boxing and allocation plan](../plans/wasm-boxing-and-allocation-plan.md),
at revision `37a596c2` with the phase 1 test-only measurement helper in the working tree, Bun
1.4.2, seed 1729. Reproduce with `bun test/wasm/measure-costs.ts --json` (normal compilation) and
`bun --preload=./test/setup.ts test/wasm/measure-costs.ts --json` (test-preload verified
compilation), or regenerate `test/wasm/cost-baselines.json` with `--capture-baseline`. Both
settings produced byte-identical, valid binaries and equal counts/results for every case. The
counted module is a copy instrumented between `lowerWasm` and `encodeWasm`; ordinary binaries and
the production host stay counter-free, and counted and ordinary runs agree.

Allocation sites are classified by capture category: scalar boxes, place cells, lens
descriptors, tuples, vector data, restoration environments, and an unclassified bucket. Host
calls to the exported allocator (for example `read_line` input frames) are reported separately as
`external`. Category entries plus `external` reconcile with allocator entries; category bytes
reconcile with requested and aligned bytes including the eight-byte header. Counters are i32 with
an overflow flag that stayed clear. Timings below are single descriptive observations, not
assertions.

| Workload (size 256) | Input hash | Batches | Binary bytes | Code bytes | Generated bodies | Wrapper bodies | Allocations | Aligned bytes | Peak heap offset | Peak memory pages | `lens_get` | `lens_set` | `lens_finish` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Random sort | `de8d9111b174` | 1 | 30,894 | 28,150 | 22,275 in 14 | 1,733 in 92 | 219,349 | 6,063,120 | 6,063,224 | 93 | 130,430 | 23,767 | 42,148 |
| Sorted AVL | `2df42d4fde92` | 1 | 58,668 | 55,405 | 48,831 in 24 | 2,009 in 117 | 4,648,401 | 103,347,256 | 103,347,384 | 1,577 | 2,949,790 | 637,616 | 865,619 |
| Random sort | `720d879af240` | 8 | 30,894 | 28,150 | 22,275 in 14 | 1,733 in 92 | 1,517,114 | 44,006,928 | 44,007,032 | 672 | 970,892 | 158,342 | 330,002 |
| Sorted AVL | `8235f043b061` | 2 | 58,668 | 55,405 | 48,831 in 24 | 2,009 in 117 | 9,212,193 | 205,082,400 | 205,082,528 | 3,130 | 5,872,934 | 1,263,674 | 1,728,412 |

The one-batch allocation totals and memory capacity match the spike's original table. Every
workload is dominated by lens descriptors: 79,384 in random sort one batch (36.2% of entries) and
1,663,892 in sorted AVL one batch (35.8%). Scalar boxes, place cells, tuples, restoration
environments, vector data and unclassified entries are the remaining Wasm sites; sort one batch
also has 516 external host allocations (2,813 requested bytes, 8,256 aligned bytes), and AVL has
1,416 (7,492 requested bytes, 22,656 aligned bytes). At these sizes high-water bytes equal
cumulative aligned bytes because the arena has not begun reuse; both are recorded separately.
Restoration callbacks and disposer calls are also counted, while lowered dynamic wrapper calls
are zero for these workloads.

The three small fixtures plus the last-iteration retention fixture vary iterations (0, 1, 8, 64)
independently of their fixed data size (8 for the vector fixtures). Their full expected results,
output and caught-error payloads are recorded in `test/wasm/cost-baselines.json`. At 64
iterations the scalar recurrence makes 1,231 allocations (22,816 aligned bytes), the vector
read/swap loop 3,199 (72,368), the pair-copy loop 2,013 (51,880), and the last-iteration fixture
1,200 (22,432); the last fixture also records `built\n` output and the `IndexOutOfBounds` catch
payload. Ordinary compile observations were about 311 ms for sort and 808 ms for AVL; verified
compilation was about 1,186 ms and 4,202 ms. Ordinary execution observations were 5.2, 32.1,
14.1 and 63.6 ms for the four workload cases.

## Phase 6 baseline and generated code size

Baseline before phase 6 was re-measured at `e6f6afcd` (the phase 5 commit) with
`bun test/wasm/measure-costs.ts --json` and
`bun --preload=./test/setup.ts test/wasm/measure-costs.ts --json`, Bun 1.4.2, seed 1729.
Both verification settings produced byte-identical, valid binaries and identical counts and
outcomes; the fresh capture matched the committed phase 5 baseline. Input hashes identify the
exact stdin batch. Allocations, aligned bytes, peak heap offset and memory pages were unchanged
by phase 6; only emitted bytes, helper counts/bodies and custom-section bytes moved. Timings are
single descriptive observations, not assertions; verified compilation is slower while emitted
bytes are identical.

| Workload (size 256) | Input hash | Batches | Binary bytes | Code bytes | Custom bytes | Generated bodies | Wrapper bodies | Helpers | Largest body | Allocations | Aligned bytes | Peak heap offset | Pages | Normal compile/run ms | Verified compile/run ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Sort, before | `de8d9111b174` | 1 | 18,870 | 16,353 | 1,682 | 10,605 in 14 | 1,920 in 92 | 121 | 1,870 | 38,725 | 666,192 | 666,296 | 11 | 302 / 2.0 | 1,159 / 2.2 |
| Sort, after | `de8d9111b174` | 1 | 16,053 | 14,380 | 919 | 10,006 in 13 | 939 in 33 | 55 | 1,752 | 38,725 | 666,192 | 666,296 | 11 | 314 / 2.3 | 1,173 / 2.2 |
| AVL, before | `2df42d4fde92` | 1 | 35,748 | 32,707 | 2,123 | 26,189 in 24 | 2,328 in 117 | 147 | 3,789 | 799,991 | 12,957,288 | 12,957,416 | 198 | 791 / 6.3 | 3,987 / 12.8 |
| AVL, after | `2df42d4fde92` | 1 | 30,585 | 28,586 | 1,182 | 23,493 in 20 | 1,128 in 49 | 71 | 3,456 | 799,991 | 12,957,288 | 12,957,416 | 198 | 791 / 6.1 | 4,076 / 6.1 |
| Sort, before | `720d879af240` | 8 | 18,870 | 16,353 | 1,682 | 10,605 in 14 | 1,920 in 92 | 121 | 1,870 | 141,261 | 2,364,224 | 2,364,328 | 37 | 302 / 3.1 | 1,159 / 2.9 |
| Sort, after | `720d879af240` | 8 | 16,053 | 14,380 | 919 | 10,006 in 13 | 939 in 33 | 55 | 1,752 | 141,261 | 2,364,224 | 2,364,328 | 37 | 314 / 2.8 | 1,173 / 2.9 |
| AVL, before | `8235f043b061` | 2 | 35,748 | 32,707 | 2,123 | 26,189 in 24 | 2,328 in 117 | 147 | 3,789 | 1,540,468 | 24,869,888 | 24,870,016 | 380 | 791 / 8.1 | 3,987 / 7.9 |
| AVL, after | `8235f043b061` | 2 | 30,585 | 28,586 | 1,182 | 23,493 in 20 | 1,128 in 49 | 71 | 3,456 | 1,540,468 | 24,869,888 | 24,870,016 | 380 | 791 / 7.5 | 4,076 / 7.6 |

Whole-module bytes fell 14.9% for mergesort and 14.4% for sorted AVL; the largest bodies fell
from 1,870 to 1,752 bytes and 3,789 to 3,456 bytes. Reachability pruning removed dead generated
codes, wrappers, clone/disposer helpers and unreachable runtime helpers (`lens_finish`,
`string_concat`). Shape-keyed helpers collapsed duplicate disposers/printers and all no-op
disposers. `customSectionBytes` is tracked separately: the name section shrank with the removed
functions, while `laminar.traps` diagnostics and kept function names remain; the refreshed
`test/wasm/cost-baselines.json` (schema 2) also records `helpers` and `largestBodies`.

Cold failure cleanup outlining was compared against inline code with the same compiler settings
(seed 1729, size 256, normal compilation, call-site bytes included in the whole-module and code
section comparison). Mergesort kept two shared helpers (80 bytes total): 16,127 → 16,053 bytes
(code 14,484 → 14,380; +28 custom bytes for their names). Sorted AVL kept one 21-byte helper:
30,704 → 30,585 bytes (code 28,720 → 28,586; +14 custom bytes). The helpers contain only
the cleared-error cleanup and error restore, never a branch or trap; checked handler branches and
uncaught traps stay at their call sites. Single-occurrence cleanup shapes stay inline because
the helper body and call overhead would not be smaller. Failure edges with no cleanup use a
single `br_if`/trap instead of save/clear/restore. The hot direct-reader inlining from phases 4–5
was left unchanged, so no intentional size increase was introduced.

## Phase 1 baseline: TypeScript vector-read traffic

Baseline for [the TypeScript benchmark improvements plan](../plans/ts-benchmark-improvements-plan.md),
taken at revision `88b2c24` with uncommitted phase 1 tests, Bun 1.4.2, default integers.
Reproduce with `bun test/ts/measure-vector-reads.ts`; it writes a fresh
`test/ts/results/vector-reads-<timestamp>/results.json` with fixture hashes, the runtime hash,
raw fresh-process samples and the diagnostics below. Timings include process startup and one
batch and are observations only.

The counted build wraps `borrow`, `element`, `scalarRead`, `copy`, `swap` and `Vector.put`
after emission, and was checked to return the same result as the ordinary build. Counts are
generated calls only; runtime-internal calls are excluded. Inputs are seed 1729, size 256,
one batch: `avl-tree-sorted-256` and `sort-random-256`.

| One batch at size 256 | Empty borrows | Path borrows | Element lenses | Scalar reads | Copies | Swaps | `Vector.put` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Sorted AVL | 526,917 | 126,270 | 170,345 | 1,298,281 | 125,847 | 5,885 | 127,779 |
| Random sort | 24,228 | 3,460 | 12,676 | 60,171 | 8,068 | 4,608 | 16,136 |

**A read writes.** A pure-read fixture setup builds and fills a four-node vector, then reads it
128 times without any semantic write. Subtracting the zero-iteration build leaves 384 empty
borrows, 128 path borrows, 128 element lenses, 896 scalar reads, 128 copies, no swaps and
**128 `Vector.put` calls**. None of those writes changes an observable value.

**Lowering path.** The generic field reader is `copy-read`/`scalar-read` in
[lower.ts](../../src/backends/ts/lower.ts) lines 1721–1793. When the source place is an
incoming or element lens, the copy-view branch emits
`adapter.replace(materialize(adapter.peek()))` and then `rt.copy(rt.read(adapter))`; both AVL
readers and the sort's `key` take it. The element parent is borrowed by `slot()` at lines
881–907 and prepared by the call/native argument preparation at lines 1979–1989 (tail calls at
1524–1536), which emits another `replace(peek())` before `rt.element`. The optimized IR shows
the matching `acquire`, `native:native/[]` with materialization
`["scalar-identity","unknown"]`, a `borrow`, a `copy-read` on field path `[0]`, and a
`release` of the field loan.

**Bytes and compilation.** Prefix is `runtimeSource()`; body is the remainder of `compileTs`
output. The bundle is `Bun.build({minify: true})` over the same launcher used for both builds.

| Workload | Standalone source | Runtime prefix | Workload body | Minified bundle | Compile ms | Median fresh run |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Sorted AVL | 130,404 | 51,861 | 78,542 | 33,799 | 75.2 | 209.4 ms |
| Random sort | 86,903 | 51,861 | 35,041 | 25,738 | 31.5 | 26.4 ms |

These counts reproduce the earlier spike's one-batch adapter table exactly. The tests in
[vector-reads.test.ts](../../test/ts/vector-reads.test.ts) fix only semantics and the
hand-derived results; later phases may remove the adapters and preparation writes measured
here.

## Phase 3: checked reads without write-back

Phase 3 of [the TypeScript benchmark improvements plan](../plans/ts-benchmark-improvements-plan.md)
emits an eligible reader as one checked `rt.readElement` (vector-field) or one
`rt.scalarRead` over the borrowed tuple (tuple-field), with no element lens, field adapter,
tuple reconstruction or generic scalar copy. Ineligible readers, debug and optimization-disabled
builds, suspending programs, library/reference/host-module builds and exported definitions keep
the generic body. The runtime gained `readElement`, which peeks the parent once and reuses the
existing empty-parent trap and index validation.

Re-run `bun test/ts/measure-vector-reads.ts <fresh-dir>` at `d2d9652` (before) and at the Phase 3
commit (after). Inputs are unchanged: seed 1729, size 256, one batch, default integers. Counts are
generated calls into the public runtime object; runtime-internal calls are excluded.

| One batch at size 256 | Empty borrows | Path borrows | Element lenses | Scalar reads | Copies | Swaps | `Vector.put` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Sorted AVL, before | 526,917 | 126,270 | 170,345 | 1,298,281 | 125,847 | 5,885 | 127,779 |
| Sorted AVL, after | 363,357 | 3,864 | 6,785 | 1,215,422 | 3,441 | 5,885 | 5,373 |
| Random sort, before | 24,228 | 3,460 | 12,676 | 60,171 | 8,068 | 4,608 | 16,136 |
| Random sort, after | 24,228 | 0 | 12,676 | 63,631 | 4,608 | 4,608 | 12,676 |

The pure-read fixture now constructs its vector directly in the entry so the eligibility analysis
can seed it (a `setup()` call result is opaque). After setup its 128 reads add no element lens,
no path borrow, no copy and **zero `Vector.put`**; 256 empty borrows remain for argument
preparation, which Phase 4 targets. The counted build still returns the ordinary build's value.
The sort's element lenses are unchanged because they are built while preparing `key`'s argument
at the call site, also Phase 4 work.

Generated bodies show the change directly: `key`/`left`/`right` emit
`return rt.scalarRead<T>(rt.readElement<...>(i,nodes,false),[field]);`, `height` emits the
negative-index guard before that read, and the tuple readers emit
`return rt.scalarRead<T>(item.peek(),[0]);`. The runtime prefix grows from 51,861 to 52,498 bytes;
the AVL workload body shrinks from 78,542 to 76,173 bytes. Timings were not part of the pass/fail
tests; the separate before/after harness comparison is recorded with the phase commit.

Fresh-process timing comparison with `bench/algorithms/compare.ts`, `--backends ts`, size 256,
samples 7, AVL at one batch and mergesort at eight batches. The compared artifacts bracket this
phase; the runner records revision `d2d9652` for both because the after build included the phase's
working tree. Times include startup, parsing and output. The host was uncontrolled.

| Fixture | Target | Before ms | After ms | Speedup | Time change |
| --- | --- | ---: | ---: | ---: | ---: |
| avl-tree-sorted-256 | laminar-ts | 209.48 | 133.01 | 1.57× | -36.5% |
| avl-tree-reverse-256 | laminar-ts | 209.98 | 135.30 | 1.55× | -35.6% |
| avl-tree-random-256 | laminar-ts | 90.25 | 57.35 | 1.57× | -36.5% |
| avl-tree-churn-256 | laminar-ts | 78.11 | 50.46 | 1.55× | -35.4% |
| sort-random-256 | laminar-ts | 95.76 | 78.07 | 1.23× | -18.5% |
| sort-sorted-256 | laminar-ts | 87.25 | 73.06 | 1.19× | -16.3% |
| sort-reverse-256 | laminar-ts | 86.59 | 73.55 | 1.18× | -15.1% |
| sort-duplicates-256 | laminar-ts | 94.70 | 76.95 | 1.23× | -18.7% |

## Phase 4: transparent call arguments

Phase 4 of [the TypeScript benchmark improvements plan](../plans/ts-benchmark-improvements-plan.md)
stops creating a borrowed adapter, an identity `replace(peek())` preparation and a caller-side
finish for a direct call argument that is already the caller's own lens parameter. The analysis
in [vector-access.ts](../../src/backends/ts/vector-access.ts) marks an `(call, position)` only
when all of the following hold:

- the callee is a direct `global` definition with an IRUnit, not detached, shared or a task;
- the actual value is an empty-path, permit-free `acquire` with exactly one computational use
  (this call);
- the caller's place is one of its own lens parameters, and every direct-call edge into that
  parameter comes from compiler-created local storage or another trusted parameter (a
  first-class, exported, capture or non-`acquire` path vetoes it; unseeded cycles stay opaque);
- the callee's corresponding parameter is a non-owned flow lens whose body never gives, moves,
  captures, returns, ends or passes it to an owned flow argument. Writes through the handle are
  allowed; the local scan is per callee and bounded;
- the argument's read type is not a tuple or record, because the skipped preparation is
  `replace(materialize(peek()))` and lowering's `materialize` rebuilds those types into fresh
  storage. Only inert (identity) materializations may drop the preparation.

Lowering passes the handle directly, skips the `replace` preparation and skips the argument's
`finish`. Discard unwind steps that named the not-yet-consumed adapter are dropped: that
adapter's `finish` was already a no-op, and finishing the raw handle would be wrong. Opaque
incoming lenses, element projections, permitted loans, non-parameter places, debug,
optimization-disabled, suspending and library/reference/host-module builds keep the previous
path, as does the WeakMap borrow fallback.

Re-run `bun test/ts/measure-vector-reads.ts <fresh-dir>` before (at `61c1690`, Phase 3) and after
(Phase 4). Inputs are unchanged: seed 1729, size 256, one batch, default integers. Counts are
generated calls into the public runtime object; runtime-internal calls are excluded.

| One batch at size 256 | Empty borrows | Path borrows | Element lenses | Scalar reads | Copies | Swaps | `Vector.put` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Sorted AVL, before | 363,357 | 3,864 | 6,785 | 1,215,422 | 3,441 | 5,885 | 5,373 |
| Sorted AVL, after | 112,849 | 3,864 | 6,785 | 1,215,422 | 3,441 | 5,885 | 5,373 |
| Random sort, before | 24,228 | 0 | 12,676 | 63,631 | 4,608 | 4,608 | 12,676 |
| Random sort, after | 13,448 | 0 | 12,676 | 63,631 | 4,608 | 4,608 | 12,676 |

Only empty-path borrows move. The remainder are element and native argument parents
(`~a[i]`, `Vector.size(~nodes)`), which Phase 4 deliberately leaves alone. The pure-read
fixture's 128 reads now add **zero** empty borrows (previously 256); 32 and 256 iterations
differ by zero adapter calls.

Generated bodies show the change directly. `update` emits
`left<T,number,number,number,U>(tmp, nodes as unknown as Lens<...>)`,
`height<...>(tmp_2, nodes as unknown as Lens<...>)` and similarly `right`, with no `rt.borrow`,
`replace` or `finish` for those arguments. `insert` passes `nodes` and the `next` handle
to `key`, recursive `insert`, `setLeft`, `setRight` and `balance` the same way. In mergesort,
`runs` and `passes` contain no `rt.borrow` at all; `merge` stages `a_2`/`scratch_2` before
rebinding the tail parameters and only its element lenses (`~a[i]`, `~scratch[i]`) still borrow.
`sumKeys` contains no borrow, no `replace` and no `finish`. The first-class forwarding fixture
still emits `rt.borrow(nodes,[])`, `tmp.replace(tmp.peek())` and a no-op adapter finish, so an
opaque hand-written lens observes its replacement and the owner is finished exactly once.

| Workload | Standalone source | Runtime prefix | Workload body | Minified bundle |
| --- | ---: | ---: | ---: | ---: |
| Sorted AVL, before | 128,672 | 52,498 | 76,173 | 33,333 |
| Sorted AVL, after | 105,481 | 52,498 | 52,982 | 29,016 |
| Random sort, before | 87,442 | 52,498 | 34,943 | 25,791 |
| Random sort, after | 82,985 | 52,498 | 30,486 | 24,887 |

Fresh-process timing comparison with `bench/algorithms/compare.ts`, `--backends ts`, size 256,
samples 7, warmups 1, AVL at one batch and mergesort at eight batches. The compared artifacts
bracket this phase (`bench-p3-after-*` at `61c1690` and `bench-p4-*` at the Phase 4 working tree).
Times include startup, parsing and output. The host was uncontrolled; the handwritten `ts`
control shows its own 0-11% noise, so treat the laminar-ts column as the phase signal.

| Fixture | Target | Before ms | After ms | Speedup | Time change |
| --- | --- | ---: | ---: | ---: | ---: |
| avl-tree-sorted-256 | laminar-ts | 133.01 | 86.52 | 1.54× | -35.0% |
| avl-tree-reverse-256 | laminar-ts | 135.30 | 89.72 | 1.51× | -33.7% |
| avl-tree-random-256 | laminar-ts | 57.35 | 40.55 | 1.41× | -29.3% |
| avl-tree-churn-256 | laminar-ts | 50.46 | 36.92 | 1.37× | -26.8% |
| sort-random-256 | laminar-ts | 78.07 | 66.16 | 1.18× | -15.3% |
| sort-sorted-256 | laminar-ts | 73.06 | 60.95 | 1.20× | -16.6% |
| sort-reverse-256 | laminar-ts | 73.55 | 60.56 | 1.21× | -17.7% |
| sort-duplicates-256 | laminar-ts | 76.95 | 63.53 | 1.21× | -17.4% |

## Phase 7: bounded arena growth for proven discard regions

Final measurements for [the Wasm boxing and allocation plan](../plans/wasm-boxing-and-allocation-plan.md),
2026-12-24. The parent revision is `9e281549` (phase 6); phase 7 changes are in the same working
tree/commit. Bun 1.4.2, macOS arm64, seed 1729, size 256, inputs unchanged from the phase 1/6
tables. Counts, emitted bytes and outcomes were captured with
`bun test/wasm/measure-costs.ts --json` and, with the test preload,
`bun --preload=./test/setup.ts test/wasm/measure-costs.ts --json`. Normal (`LAMINAR_VERIFY_IR`
unset) and verified compilation produced byte-identical valid binaries, identical counts and
identical outcomes; `test/wasm/cost-baselines.json` is refreshed (schema 2). Verified compilation
is only slower to compile (about 1,198 vs 316 ms for sort and 4,103 vs 801 ms for AVL); run times
are single descriptive in-process observations.

Before values are the phase 6 baseline (`9e281549`). `peak cursor` is `heap` high-water
(`peakOffset`); `high-water bytes` subtracts the arena start. Linear-memory capacity is reported
separately: it does not shrink on a rewind.

| Workload (size 256) | Input hash | Batches | Binary before → after | Code before → after | Generated bodies | Allocations | Cumulative aligned bytes | Peak cursor before → after | High-water bytes before → after | Pages/capacity before → after |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Random sort | `de8d9111b174` | 1 | 16,053 → 16,069 | 14,380 → 14,396 | 9,934 → 9,950 in 13 | 38,725 | 666,192 | 666,296 → 666,296 | 666,192 → 666,192 | 11 → 11 (720,896 B) |
| Sorted AVL | `2df42d4fde92` | 1 | 30,585 → 30,601 | 28,586 → 28,602 | 23,493 → 23,509 in 20 | 799,991 | 12,957,288 | 12,957,416 → 12,957,416 | 12,957,288 → 12,957,288 | 198 → 198 (12,976,128 B) |
| Random sort | `720d879af240` | 8 | 16,053 → 16,069 | 14,380 → 14,396 | 9,934 → 9,950 in 13 | 141,261 | 2,364,224 | 2,364,328 → 666,744 | 2,364,224 → 666,640 | 37 → 11 (2,424,832 → 720,896 B) |
| Sorted AVL | `8235f043b061` | 2 | 30,585 → 30,601 | 28,586 → 28,602 | 23,493 → 23,509 in 20 | 1,540,468 | 24,869,888 | 24,870,016 → 12,957,480 | 24,869,888 → 12,957,352 | 380 → 198 (24,903,680 → 12,976,128 B) |

At one batch the discard region is on an untaken intermediate-batch path, so counts, peak cursor,
capacity and outcomes are unchanged; the binary grows by 16 bytes (a checkpoint local and the
guarded rewind; custom-section, wrapper and helper sizes are unchanged). Across multiple batches
the intermediate kernel scratch is reclaimed: random sort 8 batches drops peak cursor 71.8% and
capacity 70.3% (2,364,224 → 666,640 high-water bytes, three times the single-batch cumulative);
sorted AVL 2 batches drops peak cursor 47.9% and capacity 47.9% (24,869,888 → 12,957,352
high-water bytes). Allocation counts and the complete outputs/digests are unchanged.

The benchmark `batch` function recurses; each extra recursive frame keeps 64 bytes of call setup
outside the proven region. Thus sort 8 batches has 448 bytes (7 × 64) and AVL 2 batches 64 bytes
more peak cursor than their one-batch controls (666,744 vs 666,296; 12,957,480 vs 12,957,416).
That is a small fixed per-frame overhead, not the multi-megabyte per-batch kernel working set. A
tail-lowered discard loop whose recursive call is a loop jump has a flat peak cursor (below).

Fresh-process timing distributions after phase 7, 9 samples with 1 warmup each, normal
compilation, from targeted `bench/algorithms/run.ts` runs:

| Workload | Fixture / batches | Median ms | p10–p90 ms | Min–max ms | Build source-to-executable ms (frontend / lower+emit) |
| --- | --- | ---: | ---: | ---: | ---: |
| Mergesort | `sort-random-256`, 8 | 19.16 | 17.06–20.21 | 17.06–20.53 | 437.4 (140.0 / 237.6) |
| Sorted AVL | `avl-tree-sorted-256`, 1 | 22.59 | 21.17–23.78 | 21.17–24.46 | 960.0 (224.1 / 672.4) |

These are end-to-end process times including startup, parsing and full output; the controlled
before/after evidence for this phase is the deterministic count, byte and peak-cursor table, not
a temporal comparison. Single in-process observations after phase 7 were normal compile/run
315.6/2.19 ms (sort 1 batch), 315.6/2.70 ms (sort 8), 801.1/6.08 ms (AVL 1), 801.1/7.13 ms (AVL
2); verified compile/run 1,198.2/2.21, 1,198.2/2.79, 4,102.9/6.19 and 4,102.9/7.08 ms.

`test/wasm/arena.test.ts` fixes the region contract with small fixtures (same minimal
kernel/batch shape, fixed input size, `Vector.array(8192, 0)` scratch in the kernel):

| Check | Result |
| --- | --- |
| Proven discard loop, batches 1 / 2 / 4 / 8 | Peak cursor 66,632 B and high-water 66,568 B at every batch count; cumulative aligned bytes 66,568 → 132,720 → 265,024 → 529,632; capacity 2 pages / 131,072 B at every count (capacity unchanged while cumulative exceeds it 4×) |
| Escaping control retaining every kernel output (`Vector(Vector(Int))`), batches 1 / 2 / 4 / 8 | Peak cursor 1,800 → 2,760 → 4,688 → 8,544 B; all retained rows equal and intact |
| Throwing loop after earlier successful rewinds | Caught `IndexOutOfBounds` payload `3232` intact; peak cursor equal for batches 4/8 while cumulative grows from 2,256 to 4,656 B |
| Live output + print + later caught error | Final vector `[3 × 32]`, digest `708,844,512`, caught payload `503`, output `built\n`, intervening vector value `12` all intact |
| Mutated input vector across 8 rewinding batches | Output `[1, 2, 3, 4]` and digest `32,820` intact |
| Test-only `poisonReclaimed` build (fills reclaimed range with `0xA5`) | Byte-identical outcomes to ordinary builds for all discard/escaping/error fixtures; about +36 bytes for a one-region discard fixture; counts and peak cursor unchanged; fresh headers/completion state verified |
| Hard page limit | A 16,384-element scratch request still traps as `Laminar trap 1` with `maxMemoryPages: 1` |

Accepted changes: the effect-summary and discard-region analysis (`lower/arena.ts`), checkpoint
and guarded rewind in lowering (`lower/instructions.ts`, `lower/state.ts`, `lower/functions.ts`),
the test-only `WasmOptions.poisonReclaimed` build option, refreshed cost baselines, and the arena
contract in `docs/wasm-backend.md`. Existing top-level reset, loader per-entry rewind, computed
constants and `maxMemoryPages` behavior are unchanged.

Deferred: general region reuse or escape analysis beyond scalar/unit extraction of a discarded
call; regions whose results are aggregates, whose cleanup is deferred or captured, or whose
callees have unknown effects; reclamation across errors/tail jumps; and a free list or Wasm GC
profile. The recursive benchmark's outer call setup remains outside the region as noted above.
