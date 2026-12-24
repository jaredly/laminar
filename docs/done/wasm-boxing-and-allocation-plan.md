# Reduce boxing, arena growth and generated code in direct Wasm

All seven phases are complete.

Follow-up to the [benchmark spike](../spikes/ts-wasm-bench-results.md).
This plan covers direct Wasm after the separate
[reborrow flattening change](../done/wasm-reborrow-flattening-plan.md), which has
landed. Establish measurements and start scalar work independently. The
flattening reduction in forwarding calls is already part of the current
baseline, so do not count it again.

## Outcomes and scope

1. Keep arithmetic, comparisons and loop state in Wasm locals until an
   operation actually requires an address.
2. Avoid constructing a place, lens or tuple for a checked access whose
   complete lifetime is known.
3. Reduce bytes emitted per operation and measure memory growth per batch.
   Introduce region reuse only where surviving references can be accounted for.
4. Preserve the [direct backend contract](../wasm-backend.md), including
   checked errors, restoration, disposal, numeric behavior and output. Keep the
   versioned private bridge, platform entry and lifecycle contract, and generic
   boxed calling convention stable.

The compiler's internal IR assertions now use `LAMINAR_VERIFY_IR=1` at Wasm
lowering, matching C and Go. This affects compiler latency. It does not reduce
allocation or instructions in the emitted program. Keep the setting identical
across compiler comparisons. Never depend on optional verification to prove
an optimization safe.

### Starting evidence

The original spike measured these one-batch inputs at revision `5361b76`, before
reborrow flattening landed and before the direct platform bridge, wire codecs and
the lowering split. Memory is linear memory capacity after execution, rounded to
pages. The heap cursor does not report the peak; the standalone runner resets it
at exit and the platform loader rewinds it before each entry.

| Input           | Allocations | 8-byte requests | 24-byte requests |    Memory | Wasm bytes | Generated code bodies |
| --------------- | ----------: | --------------: | ---------------: | --------: | ---------: | --------------------: |
| Random sort 256 |     219,349 |         127,027 |           79,384 |  5.81 MiB |     30,371 |              21,518 B |
| Sorted AVL 256  |   4,648,401 |       2,812,648 |        1,665,824 | 98.56 MiB |     56,770 |              46,623 B |

An eight-byte request consumes 16 bytes with the allocation header. A
six-word lens consumes 32. Sizes alone do not identify the allocation site.
Reborrow flattening landed without changing these allocation counts; it reduced
lens forwarding instead (for example, sorted AVL `lens_get` entries fell from
67,113,102 to 2,949,790). Treat the flattened tree as the baseline and do not
count that reduction again. A second AVL batch grew capacity to 195.63 MiB.
Start with generated bodies, which account for 71% and 82% of the binaries.
Wrappers alone account for less than 6% each.

More than 40 commits touching Wasm and its IR have landed since `5361b76`,
including shared constants built at instantiation in permanent storage,
single-value result mode, physical layout origins, the stale-error fix, and the
split of lowering into `src/backends/wasm/lower/*.ts`. Re-measure memory, bytes
and wrapper categories before phase 1 and again before phase 6; the historical
table above is a starting point, not a current baseline.

## Phase 1 — Attribute costs and establish controls

Add a test-only measurement helper under `test/wasm/`. Start from the
`countedModule` and `countRun` helpers in
[reborrow tests](../../test/wasm/reborrow.test.ts), which add counters to a copy
of a lowered module; extend them with requested bytes, peak cursor and site
classification. The existing helper only counts entries to `allocate`,
`lens_get`, `lens_set` and `lens_finish`, so the additions below remain work.
Instrument the folded
[Wasm module](../../src/backends/wasm/syntax.ts) between `lowerWasm` and
`encodeWasm`. Keep the production host and ordinary binaries free of counters.

- Count allocator entries, requested bytes, aligned bytes including headers,
  peak heap offset before reset, memory growth, lens operations and dynamic
  wrapper calls. Distinguish scalar boxes, place cells, lens descriptors,
  tuples, vector data and restoration environments with test-only site
  annotations or a side table keyed by instruction identity. Keep an
  unclassified bucket and reconcile totals with the allocator.
- Use wide counters or detect overflow. Separately report high-water bytes
  and cumulative bytes once reuse begins. Record code section bytes and
  function body sizes by category from **uninstrumented** binaries.
- Capture three small cases varying iteration count independently of data
  size. Use a scalar recurrence, repeated reads and swaps in a fixed vector,
  and a vector of pairs copied into scratch. Include a case that returns a
  value allocated in the last iteration. Record the full expected result,
  output and error behavior before changing representation.
- Reproduce the two inputs above, plus eight sort batches and two AVL batches.
  Capture fresh baselines for both verification settings, checking valid
  binaries for byte equality. Use normal compilation for timing and the
  test preload's verified compilation for correctness.

**Exit check.** Counted and ordinary builds agree. The helper identifies
which constructors dominate each workload and reports no production size
change. Use structural and count assertions in CI. Keep process timings
descriptive.

## Phase 2 — Separate scalar values from addresses

**Status: complete.**

Start in [lower.ts](../../src/backends/wasm/lower.ts). Today `Builder.scalar`
allocates and stores an eight-byte value. The end of `block` saves results as
i32 pointers and can write a disposer index at `pointer - 4`. Passing a raw
i32 through that path could corrupt memory, even when Wasm validation passes.

1. Introduce a private discriminated representation for a boxed reference,
   a lens reference and a scalar with its concrete layout and Wasm value
   type. Keep unit as the existing reserved address. A raw i32 and a pointer
   must have different tags. Initially wrap existing references and emit
   identical binaries. Make value lookup, local saves and block result
   handling exhaustive over the representation.
2. Centralize conversions. Reading a scalar from a box emits the existing
   typed load. Reading a scalar local needs no load. Materializing a scalar
   uses the existing allocation and typed store, including the correct
   header. Only genuine boxed values may reach disposer-header writes,
   address arithmetic, `drop_value` or pointer-based helpers.
3. Evaluate effectful operands once in source order. Save reused results in
   typed locals. Materialize at the consuming edge, never speculatively on
   an untaken branch. Reuse a materialized pointer only when its definition
   dominates all uses and sharing is legal. Start with boxed joins at
   `case`, `try` and block boundaries.
4. Audit `callback` in [state.ts](../../src/backends/wasm/lower/state.ts) before
   enabling raw values. It currently packs every entry of `values`, `places` and
   `loans` as pointer words. Preserve boxed snapshots for deferred cleanup,
   closures, captured places, error payloads and indirect calls. Never
   truncate an i64 or f64 into an environment word. Keep unknown uses boxed.

**Exit check.** The representation-only change reproduces the baseline
binaries. Tests catch accidental stores through scalar zero, eight and a
valid-looking heap offset, plus lost high bits in captured integers.

## Phase 3 — Keep scalar computation and loop state in locals

**Status: complete.**

The existing native wrappers consume boxed arguments and return pointers.
Optimizing literals alone will just move the allocation to the next call.

1. Extend each table entry with a typed-operand path so a known native can
   consume raw operands and return a raw result while the existing boxed
   wrapper remains the fallback. Resolve canonical runtime identities, layout
   and argument modes through the table. Start with pure integer arithmetic,
   comparisons and boolean conditions. Share operation selection with the
   boxed wrapper. Preserve evaluation and any observable callee cleanup.
   Keep dynamic calls and unsupported signatures on the generic path.
2. Add exact handling for signed and unsigned operations, U8 masking, shifts,
   conversions and Float. Keep the existing division-by-zero error, signed
   minimum divided by −1 behavior, checked conversion payloads, negative
   zero and NaN protocol. Introduce checked operations only after the emitted
   failure path can unwind and branch to the same handler as the wrapper.
3. Analyze use of each bound place across nested blocks, captures, cleanup
   and unwind. A non-address-taken, fixed-type scalar with no observable
   disposal may use a typed local instead of `Builder.own` and its cell.
   Initially reject partial moves, type-changing writes, borrowed places,
   escaping references and deferred restoration. Preserve moved-state
   semantics wherever required.
4. For eligible self-tail loops, unbox incoming parameters once before the
   loop and keep a separate set of typed loop locals. Stage all next operands
   before updating any parameter, including permuted arguments. Box the
   outgoing result at the existing function boundary. Keep environment,
   table, arity and indirect-call signatures unchanged.
5. Extend joins only when all incoming paths agree on scalar type and no
   branch requires an address. Use the existing boxed join otherwise.

**Exit check.** The pure accumulator loop has constant allocation count as
iterations increase, excluding any deliberately retained boundary work.
Assert the loop body has no allocator calls or hidden allocating wrappers
for that fixture. Mixed raw and boxed callers, captured values and checked
errors agree with the evaluator and the previous backend.

## Phase 4 — Resolve short-lived accesses directly

**Status: complete.**

Introduce a Wasm-local analysis of producer and consumer relationships.
Include normal uses, cleanup edges and exceptional paths. Reuse the existing
concrete layouts and their recorded origin, comparing layout identity and origin
rather than spelling or byte size. The
[TypeScript benchmark improvements](../done/ts-benchmark-improvements-plan.md) already
implement analogous checked-read and transparent-argument paths for reference.
Keep the analysis conservative when a location escapes or an unknown call
intervenes.

- Start with `size`, then a single checked index followed by an immediate
  scalar read. Keep the original i64 unsigned comparison against the
  zero-extended length, including negative indices, before narrowing the
  index. Construct the same checked payload on failure. Load through the
  existing reference buffer on success without constructing an element lens.
- Fuse a static tuple projection into the read for proven fixed shapes.
  Preserve physical path mapping. Reject changing layouts, aggregate
  reconstruction, callbacks, opaque owners and deferred results. Re-read
  the current parent after any operation that can replace it.
- Extend to direct scalar slot swaps when the old value and all completion
  obligations are accounted for. Evaluate the address and replacement in
  their original order. Preserve the original value when returned, handle
  equal indices, and keep both bounds checks before a two-element swap.
  Never mutate a shared scalar box in place.
- Route proven direct access through dedicated builder operations. Keep
  lenses for general slice and projection paths. Preserve explicit cleanup
  even when the descriptor disappears. If the generated AVL readers still
  cross a function boundary, specialize small known direct readers only
  when the caller can supply the required storage proof. Retain generic
  indirect and escaping uses.

**Exit check.** The eligible read loop creates no element or projection
descriptor per iteration. Cover sibling updates, a replaced parent, overlapping
slices, a failing later argument and exactly-once restoration. Verify the
real AVL audit and both sort comparisons still execute.

## Phase 5 — Specialize private vector storage

**Status: complete.**

Proceed after measuring the remaining data allocations. The
[existing layout](../../src/backends/wasm/layout.ts) uses four-byte references
for vector elements and record fields. Changing one load in isolation would
break every other consumer.

1. Build one storage plan for each proven closed family of producers and
   consumers. Key each plan by operation and layout origin; layouts of the same
   byte size are not interchangeable. Start with private vectors of fixed scalar
   type. Add inline numeric pairs for sort and four-field integer nodes for AVL
   separately. Prefer scratch storage whose lifetime ends in one function.
   Reject a mixed or unknown use unless it has a verified conversion boundary.
2. Specify stride, alignment, field offsets, typed loads and stores, and
   whether values need disposal. An Int pair needs 16 bytes and four Int
   fields need 32. Handwritten i32 fixtures do not justify narrowing. Keep
   U8 storage distinct from generic i32 arithmetic. Check encoder and WAT
   printer support before introducing byte operations.
3. Compute capacity safely before multiplying by stride. Preserve language
   length and resource checks, distinguish arena exhaustion, and guard
   against wasm32 address overflow. Update allocation, initialization,
   indexing, swaps, slices, cloning, equality, rendering and disposal
   together or prove the corresponding use unreachable.
4. Use `memory.copy` only for compatible contiguous layouts with plain value
   semantics and established range checks. Preserve stable ordering and
   independent destination storage. Avoid copying references to mutable
   nested values. Keep the generic layout for recursive data, closures and
   records containing owning handles.
5. Keep private storage out of the public boxed ABI. Materialize standard
   values before an escaping result when no alias survives. If the change
   alters shared physical layout or the host contract, separate it into an
   explicit ABI revision and review the target key and encoder version.

**Exit check.** Count bytes per input element for increasing sizes. Confirm
full sort results including duplicate positions and every AVL operation.
Include zero length, odd sizes, boundary indices, aliasing and independent
copies. Decline cases whose conversion cost erases the measured gain.

**Outline of what landed.** `lower/storage.ts` defines plans keyed by element layout origin:
fixed scalars use 1/4/8-byte inline storage (U8 with byte operations), flat scalar records use
natural aligned strides (16 for an Int pair, 32 for four Int fields). All producers and consumers
share the plan: array/push initialization, direct indexes, scalar field reads/writes, tuple
writes, swaps, slices, cloning with independent `memory.copy`, equality, printing, disposal and
wire codecs. Small AVL field readers (`key`, `left`, `right`, guarded `height`) inline at direct
call sites with the original bounds check and payload. The public wire format and ABI are
unchanged. `test/wasm/vector-storage.test.ts` counts bytes per element and covers sort, AVL, zero
length, odd sizes, boundary indices, slices/aliasing, independent clones and rejected plans.

Declined cases: an element lens that escapes to an unknown consumer, a deferred restoration use,
or an unsupported element shape (recursive data, closures, strings, nested vectors, unions and
records with owning handles) declines that element layout's plan and keeps the generic boxed
layout. Escaping scalar reads from inline storage materialize a fresh box where the boxed layout
could previously share the slot's box; this adds one box to an escaped result (and one per boxed
callable read in unoptimized code) but is kept where the measured array and record-vector gains
dominate. The small fixed literal-vector fixture trades 128 aligned bytes for unchanged
allocations because each push copies a wider inline buffer; larger arrays and record scratch
loops improve (see the refreshed cost baseline and test).

## Phase 6 — Reduce generated code size

**Status: complete.**

Start this work once the scalar fast paths stabilize. Use the body-size
breakdown from phase 1 to decide which changes to keep.

- After direct-call lowering, emit only reachable wrappers, printers,
  clone helpers and disposers. Include indirect table references, restoration
  callbacks, entry dispatch, platform bridge `entry_<n>` thunks, generated wire
  codecs, loader-facing exports (`allocate`, `reset`, `bridge_version`) and
  functions named by runtime exports. Preserve null table slot zero, signature
  compatibility, the versioned bridge contract and deterministic ordering.
- Share repeated cold failure and cleanup sequences only when the handler,
  live values, error payload and cleanup order agree. Keep checked throws,
  uncaught throws and traps distinct. Compare outlining against inline code
  for hot operations and include call-site bytes in the comparison.
- Avoid generating a new specialization for each caller. Key reusable
  helpers by required physical shape and operation. Track helper count and
  total code bytes alongside execution costs.
- Keep traps, diagnostics and function names available. Measure custom
  sections separately so removing diagnostics cannot masquerade as a
  code-generation improvement.

**Exit check.** Compare bytes for the whole module and the largest bodies,
validate table dispatch on Bun and Node, and verify reproducible emission.
Record any intentional size increase justified by measured hot-path savings.

**Outline of what landed.** `lower/prune.ts` runs after direct-call lowering and
keeps only functions reachable from module exports (including `allocate`, `reset`,
`bridge_version`'s thunks and `entry_<n>`), the start function and reachable
tagged table slots (`tableIndex` marks closures, disposers, restoration callbacks
and disposer headers). Table slots are compacted in their original relative
order, tagged constants are rewritten, and the encoder still reserves null slot
zero; order and binaries are deterministic. Runtime helpers such as
`lens_finish` and `string_concat` are pruned when unreachable.

Printers, clone helpers, equality, display and disposers are keyed by required
physical shape and operation rather than by layout id, so identical nominal
sums/records and all no-op disposers share helpers. `test/wasm/measure-costs.ts`
reports helper function count and total body bytes beside execution costs, and
`largestBodies` records the largest encoded bodies.

Failure edges with no cleanup now emit only the checked branch (`br_if`) or
trap, keeping the error payload in the global. Cold cleanup sequences made of
pointer operations (finishes, disposer calls, drop-place pairs) are registered
during lowering and shared after pruning by `lower/failure-outline.ts`; the
helper key covers the cleanup operation order, constants and handler kind
(`checked` or `uncaught`; the caller's branch destination stays at the call site). The helper saves/clears/restores the global
error payload and never branches or traps; the caller keeps its handler branch
or trap, so checked throws, uncaught throws and traps stay distinct. A helper is
kept only when its estimated body, function overhead and all call sites
(including argument pushes and retained branches/traps) are smaller than the
inline spans. On sorted AVL the module drops from 30,704 to 30,585 bytes
(code 28,720 to 28,586) with one 21-byte helper; on mergesort from 16,127 to
16,053 bytes (code 14,484 to 14,380) with two helpers totaling 80 bytes. Single-occurrence
cleanup shapes stay inline because the call overhead and helper would grow the
total. No hot-path inlining from phases 3–5 was changed, so no intentional size
increase was introduced.

Whole-module results at size 256, seed 1729 (phase 5 baseline → phase 6):
mergesort 18,870 → 16,053 bytes (-14.9%; code 16,353 → 14,380; generated bodies
10,605 → 10,006; wrappers 92/1,920 B → 33/939 B; helpers 121 → 55; largest body
1,870 → 1,752 B); sorted AVL 35,748 → 30,585 bytes (-14.4%; code 32,707 →
28,586; generated 26,189 → 23,493; wrappers 117/2,328 B → 49/1,128 B; helpers
147 → 71; largest body 3,789 → 3,456 B). Name-section bytes shrink with the
removed functions; `laminar.traps` diagnostics and function names are retained,
and `customSectionBytes` is reported separately from code so diagnostics changes
cannot be mistaken for codegen changes. `test/wasm/code-size.test.ts` covers
pruning, table slot zero, shape sharing, shaping comparison, trap/name custom
sections, reproducibility, and table dispatch on Bun and Node.

## Phase 7 — Bound temporary arena growth where lifetimes permit

**Status: complete.**

Reassess after phases 3–5. If live storage is already bounded on the target
loops, defer region reuse. Otherwise start with one provable region, such as
a discarded intermediate batch producing only a raw scalar digest.

1. At a specific program point, save the arena cursor. Keep permanent constant
   storage and the platform loader's pre-entry rewind outside any region.
   Classify values allocated after the mark. Prove none are reachable at rewind
   through
   a result, surviving local, older heap object, mutable input, lens,
   closure, captured environment, global error or pending cleanup.
   Treat a pointer stored into an older object as escaping unless proven
   overwritten on every exit. Reject unknown call effects.
2. Finish logical cleanup in its existing order before reclaiming storage.
   Extract a scalar result into a raw local first. The final batch's output
   must remain live through printing. Do not rewind on an unproven branch,
   error or tail jump. In particular, a caught error payload may survive
   the region even when its normal result does not.
3. Check reuse with adversarial fixtures that retain values across iterations.
   In a test-only build overwrite reclaimed bytes before reuse to expose
   stale reads. Verify reused slots receive fresh headers and completion
   state. Preserve the existing top-level reset, loader per-entry rewind,
   permanent constant storage and hard page limit.

**Exit check.** A proven discard loop has bounded peak heap growth across
1, 2, 4 and 8 batches at fixed input size. Compare live outputs and error
payloads after intervening allocations. An escaping control must retain its
storage. Report peak cursor separately from memory capacity, which does
not shrink on rewind.

**Outline of what landed.** Phases 3–5 already bound the plain scalar and
planned-vector inner loops, but the benchmark batch loops still allocated full
kernel scratch/output tuples per intermediate batch (sort 8 batches cumulative
2.36 MiB; AVL 2 batches cumulative 24.87 MiB), so one provable region was
implemented. `lower/arena.ts` computes fixed-point call-effect summaries
(parameter mutations, external writes, return aliases, unknown effects), then
selects a discard region only when a direct call with plain-scalar/planned
parameters and result is preceded by read-only `acquire`/`make-callable` setup
and followed by a `scope` that consumes the result and returns a scalar/unit.
The callee must have no captures, no unknown effects, no parameter or external
writes, no parameter return alias, and no captured/restored state. The scope
may only bind/read fresh values and finish its cleanup inside the region; every
place it binds must be new, anything defined in the region and used outside
must be a raw scalar (or eligible scalar place), and enclosing cleanup, error
payloads, older heap objects and mutable inputs are not reachable from
reclaimed storage. No region crosses `try`/`aslens`/deferred paths.

Lowering saves the arena cursor before setup, runs the existing logical cleanup
in order, extracts surviving scalar values into raw locals, and rewinds the
cursor only on the normal path when `error` is clear. Error branches leave
without rewinding so caught payloads stay alive; `main`'s top-level reset,
loader per-entry rewind, permanent constant storage and the hard page limit are
unchanged. `WasmOptions.poisonReclaimed` is a test-only build option that fills
the reclaimed range with `0xA5` before rewinding so stale reads and reused
slots are exposed. `test/wasm/arena.test.ts` checks bounded peak cursor for
1/2/4/8 batches, escaping-control retention, mutable input across rewinds,
live outputs and caught error payloads after intervening allocations, poisoned
builds, and the page limit. On the benchmark workloads the intermediate batch
scratch is reclaimed: sort 8 batches peak cursor 2,364,328 → 666,744 and pages
37 → 11; AVL 2 batches 24,870,016 → 12,957,480 and pages 380 → 198, with
allocations and outcomes unchanged; emitted bytes grow by 16 bytes each.

Deferred: general region reuse/escape analysis beyond the scalar-extraction
discard pattern, regions for aggregate results or captured/deferred cleanup,
reclamation across unknown call effects or unproven control flow, and any
allocator/free-list or Wasm GC profile. In the benchmark's recursive batch
function the outer call's setup (64 bytes per additional intermediate batch) is
outside the proven region and still accumulates; tail-lowered discard loops
have a flat peak cursor. The [spike](../spikes/ts-wasm-bench-results.md)
records the final measurements.

## Validation and delivery

Keep each phase independently reviewable. Add proposed
`test/wasm/boxing.test.ts`, `test/wasm/vector-storage.test.ts` and
`test/wasm/arena.test.ts` as their implementations land. Reuse
[tail-call tests](../../test/wasm/tail-calls.test.ts),
[reborrow tests](../../test/wasm/reborrow.test.ts),
[native table tests](../../test/wasm/natives.test.ts) and
[runtime fixtures](../../test/wasm/runtime.test.ts). Include
`test/wasm/platform*.test.ts` and `test/wasm/bridge-compound.test.ts` in any
phase that touches entries, wrappers or the private bridge. Exercise each fast
path and a nearby case that must retain its fallback. Check the folded tree,
validate binary output, and compare complete results, protocol text, effects,
error payloads and cleanup order. Compare 64-bit values using exact text
where JSON parsing would lose precision.

Run the relevant named tests per phase from the repository root. Include
the new test files once present. Use the existing cross-engine corpus for
representation and calling-convention changes.

```sh
bun test ./test/verification.test.ts ./test/wasm/engine.test.ts
bun test ./test/wasm/runtime.test.ts ./test/wasm/tail-calls.test.ts
bun test ./test/wasm/natives.test.ts ./test/wasm/reborrow.test.ts
bun test ./test/wasm/execute.test.ts ./test/wasm/corpus.test.ts
bun run typecheck
bun bench/algorithms/run.ts --quick --backends wasm
bun bench/algorithms/run.ts --backends wasm --workloads avl-tree --sizes 256 --batches 1 --samples 9
bun bench/algorithms/run.ts --backends wasm --workloads mergesort --sizes 256 --batches 8 --samples 9
```

Run the same harness with `--compiler-root` for the baseline and candidate.
Use the current flattened tree as BEFORE; do not use `5361b76` as a runnable
baseline after the lowering split. Use fresh directories and compare each pair
with `bun bench/algorithms/compare.ts BEFORE AFTER OUTPUT.md`. Preserve the
original size-256 seed sequence. Keep counts and latency runs separate.
Avoid increasing batch counts on the old allocator past its arena limit.

Record the compiler revision, verification setting, workload, input hash,
batches, emitted bytes, allocation counts, peak memory and timing distributions
in the [spike](../spikes/ts-wasm-bench-results.md). Update the
[backend reference](../wasm-backend.md) when a representation changes. Retain
the conservative path for any case that fails its safety check. Move this
plan to `docs/done/` after recording accepted changes and any deferrals.
