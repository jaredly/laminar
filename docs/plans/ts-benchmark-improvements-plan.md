# TypeScript backend improvements for AVL tree and mergesort

Proposed follow-up to the [benchmark spike](../spikes/ts-wasm-bench-results.md)
and the [TypeScript codegen plan](../done/ts-codegen-plan.md), phase 10. This work
targets the generic TypeScript emitter and its runtime. The direct Wasm work
can proceed independently.

> **Status (2026-12-13):** Phases 1–4 are implemented and verified on branch
> `worktree-ts-bench-improvements`. Phase 5 (owned tuple copies) was finished on
> 2026-12-24 as phase 5 of the
> [performance architecture plan](performance-architecture-plan.md), which has its
> results; sharing immutable pairs was declined. Phase 6 (standalone runtime size)
> was finished the same day. Evidence, adapter counts and timing tables
> are in [the spike](../spikes/ts-wasm-bench-results.md); the measurement helper
> is `test/ts/measure-vector-reads.ts`. Commits: Phase 1 `0b091e4`, Phase 2
> `d2d9652`, Phase 3 `61c1690`, Phase 4 `9dcbb69` plus `970961a`. Cumulative
> Laminar TS at size 256: sorted AVL 209.48 → 86.52 ms (2.42×) and random sort
> 95.76 → 66.16 ms (1.45×).

## Goal and evidence

Make a read of a scalar field in a known vector of tuples compile to a
checked read, without rebuilding the tuple or writing it back. Preserve
Laminar's copy semantics, checked errors and restoration order. Reduce the
amount of runtime code each standalone program carries.

The spike used revision `5361b76`, Bun 1.4.2 and an Apple M5 Pro. Its temporary
edits to generated TS provide a useful ordering for the work. All times below
are median milliseconds per fresh process, including startup and I/O.

| Workload | Original | Direct field reads | Skip preparation | Both |
| --- | ---: | ---: | ---: | ---: |
| Sorted AVL 256, one batch | 316.36 | 193.46 | 243.76 | 176.38 |
| Random sort 256, eight batches | 139.73 | 103.97 | 101.76 | 85.38 |

**Start with field reads.** The broad preparation-removal experiment skipped
observable operations in the general case. Its numbers estimate opportunity,
not a safe transformation or a speed target. The effects overlap. Measure each
phase against the last accepted compiler as well as the initial baseline.

| One batch at size 256 | Empty reborrows | Other reborrows | Element lenses | Calls to rt.copy |
| --- | ---: | ---: | ---: | ---: |
| Sorted AVL | 526,917 | 126,270 | 170,345 | 125,847 |
| Random sort | 24,228 | 3,460 | 12,676 | 8,068 |

These are calls from generated code into the runtime. Recursive calls inside
the runtime are excluded. Keep the one-batch count fixtures separate from
the eight-batch sort timing fixture.

## Design constraints

- Keep the generic emitter, public lens interface, default and exact integer
  modes, and existing host contracts. Use the same lowering decisions for
  standalone TS and [embedded JavaScript](../../src/backends/ts/javascript.ts).
  Do not change the separate linear JS backend.
- Use the current optimized program and its facts. Keep TS object representation
  decisions in the TS backend. Never mutate the frozen program. Gate new paths
  on `optimized.passesEnabled && !options.debug`. Initially exclude suspending
  code and detached operations. Preserve the existing fallback in every case.
- A lens is a handle with `peek`, `replace` and `finish`. Proving that a value
  can be read cheaply does not prove that a write or completion is invisible.
  Treat read, preparation, copy and finish as four independent decisions.
- Keep bounds checks, exact error payloads, integer overflow behavior,
  comparisons, input parsing, AVL audits, stable sort and result serialization
  unchanged. No dependency on benchmark function names or fixture ranges.

## Phase 1 — Establish semantic and cost baselines

Add focused tests in `test/ts/vector-reads.test.ts` and a small, explicitly
invoked measurement helper in `test/ts/measure-vector-reads.ts`. Follow
[shared-reads.test.ts](../../test/ts/shared-reads.test.ts) for function-scoped
emission assertions and [measure-vectors.ts](../../test/ts/measure-vectors.ts)
for batched compilation. Keep timing out of pass/fail assertions.

1. Make minimal dual-mode fixtures for AVL field readers, a generic pair-key
   reader, two consecutive comparisons, a loop forwarding a vector, and a
   pair copied between two vectors. Give each a hand-derived expected result
   and compare to the typed evaluator. Also capture the generated bodies for
   the real [tree](../../bench/algorithms/laminar/avl-tree.lm) and
   [sort](../../bench/algorithms/laminar/mergesort.lm) using the benchmark's
   checked entry and platform setup.
2. Record what the compiler actually sees after optimization. Trace the
   native index operation, loan, field path, `copy-read` or `scalar-read`,
   normal release, unwind uses and any calls between them. Record the
   concrete argument types visible at direct calls to generic helpers.
   Keep these diagnostics in the measurement helper, outside production.
3. Wrap the generated program's runtime methods in a test-only build. Count
   empty and nonempty `borrow`, `element`, `scalarRead`, `copy`, `swap` and
   `Vector.put`. Distinguish real writes from preparation by measuring a pure
   read fixture after initialization. Verify counted and ordinary builds
   return identical values. Keep instrumented builds out of timing runs.
4. Record bytes for standalone source, runtime prefix, workload bodies,
   minified Bun bundle and compilation time. Use the same launcher for both
   compiler revisions. Retain fixture hashes, compiler revision, integer mode,
   runtime version and raw samples in a fresh results directory.

**Exit check.** Demonstrate that the current generic field reader causes a
write during a read, identify its lowering path, and reproduce substantial
adapter traffic on both workloads. The tests in this phase lock down semantics
without requiring the old inefficiency to persist.

## Phase 2 — Prove eligibility at the point of use

Add a small TS-specific analysis, proposed `src/backends/ts/vector-access.ts`,
consumed by [lower.ts](../../src/backends/ts/lower.ts). Keep the decision
separate from printing expressions. Reuse
[SymbolicView](../../src/backends/ts/views.ts), verified use counts, storage
facts, completion edges and [provenance](../../src/optimized-ir/provenance.ts).

The current `scalar-identity` materialization fact describes a type.
An `acquire` can have empty completion while its parent is opaque. Escape
information is conservative outside a narrow single-use copy case.
None of these facts alone authorizes removing a parent write. Do not
reclassify every vector or tuple as `scalar-identity`.

### Initial proof rules

| Decision | Required evidence | Otherwise |
| --- | --- | --- |
| Read a field directly | Known vector storage, immediate scalar projection, one computational consumer, no escaping element handle or intervening effects | Keep the element lens and its original completion |
| Omit preparation | Same physical representation, complete storage, inert replacement, no required parent refresh or observable reconstruction | Keep materialization and replace |
| Pass an existing borrow | Empty path, borrowed-only use, inert completion or a proven no-finish call convention, no retention or ownership transfer | Keep the borrowed adapter |
| Copy a pair cheaply | Fixed complete tuple of copyable primitive scalars, with no nested identity or disposal obligations | Keep language copy |

Implement these as separate positive decisions with a conservative default.
Record rejection reasons in test diagnostics. Check computational **and**
cleanup uses. An apparently single-use value can still appear in an unwind
edge, capture, returned lens or deferred cleanup.

### Reaching the actual generic readers

The AVL readers take a borrowed parameter. Treating every incoming parameter
as opaque forever would miss the main case. Use a bounded analysis of known
direct calls within a compilation unit.

1. Seed eligible roots from complete, compiler-created local vectors with
   known element representation. Track invalidation on replacement, moves,
   unknown calls, capture, escaping aliases and control-flow joins. Preserve
   the logical location across permitted mutations. Never cache its contents.
2. Summarize small direct readers by parameter, index operand, static field,
   return operation and checked effects. Begin with a single indexed scalar
   read. For `height`, keep the negative-index guard before the read. For
   sort, follow the indexed element passed to a tuple-key helper.
3. At a known call, substitute actual argument types and storage evidence.
   Require the selected field to be a concrete copyable scalar. If the body
   remains polymorphic, optimize the proven call site or emit a private
   specialized reader. Retain the generic definition for unknown callers.
   Bound specialization to one additional fast body per reader initially,
   keyed by what the emitted operation needs, never by index or caller.
4. Where a root passes through `trace`, `audit`, `passes` or `merge`, propagate
   the trusted parameter property only along verified direct edges. For a
   recursive component require a trusted external seed and every incoming
   edge to preserve the property. An unseeded cycle proves nothing. If an
   opaque entry also reaches it, keep that path generic. Do not clone the
   whole recursive component to win a microbenchmark.

Start with local plans computed from existing facts. If a missing semantic
fact blocks a useful case, add it explicitly in
[optimized-ir.ts](../../src/optimized-ir/optimized-ir.ts) and its producer.
Update [verification](../../src/optimized-ir/verify.ts) and add tests rejecting
forged, stale and foreign facts. Preserve the existing restrictions in
[copy-read.ts](../../src/optimized-ir/copy-read.ts) for scoped owners, child
loans and exceptional uses.

**Exit check.** Analysis tests show a positive decision on real AVL and sort
reads and a negative decision for an otherwise identical opaque caller.
Record which checks prevented any remaining candidates. This phase can land
without changing output.

## Phase 3 — Emit checked reads without write-back

Work in [lower.ts](../../src/backends/ts/lower.ts),
[runtime.ts](../../src/backends/ts/runtime.ts) and the TS-specific analysis.
Use the existing structured expression printer and name allocator.

1. For eligible reads, first retain `rt.element` and remove only the field
   adapter, tuple reconstruction and generic scalar copy. This matches the
   narrow prototype. Verify that the parent and element finish obligations
   remain accounted for on both success and checked failure.
2. Then avoid the element object for a proven immediate read. Factor the
   current empty-parent check and `index` validation into shared runtime
   logic. Read from the current vector once at the original access point.
   A possible shape for proven complete storage is shown below.

   ```ts
   const row = rt.readElement(indexValue, nodes, exact);
   const key = row[0];
   ```

   Retain the original evaluation order and evaluate each operand once.
   A missing parent still traps. An invalid index still throws
   `IndexOutOfBounds` with the original index and correctly typed length.
   Convert bigint indices only after validation. No unchecked TypeScript
   assertions may replace a dynamic check.
3. Use the existing path mapping for wrappers and type-changing locations.
   Initially restrict direct projections to known tuple offsets. Preserve
   the short-circuit tests in merge so an exhausted run is never indexed.
   Do not hoist a read across a write, a possible throw or an unknown call.
4. Emit direct scalar results even when the generic helper uses `dup` only
   after proving scalar copy is identity for that instantiation. Leave
   `scalarOrder` and numeric dictionaries alone unless separately justified.

**Exit check.** An eligible pure read performs zero `Vector.put` operations
after setup and creates no field or element lens on the final path. The
eligible AVL readers and both sort keys must take that path. An opaque,
throwing or type-changing control still takes its required generic path.
Check emitted function bodies as well as dynamic counts.

## Phase 4 — Remove redundant argument preparation and empty reborrows

This phase targets the high counts that remain even after cheap field reads.

1. Share the preparation decision between the ordinary call emitter,
   self-tail-call argument emitter and incoming-lens `copy-read` path.
   Preserve their different cleanup behavior. Reuse present scalar decisions
   and add the proven inert cases from phase 2. Keep generic `materialize`
   for records, tuples and opaque incoming lenses where replacement matters.
2. In `slot` and `acquire`, eliminate `rt.borrow(parent, [])` only when
   passing the parent cannot allow the callee to finish, retain or consume
   it. In particular, an empty child finish does not imply an empty parent
   finish. A scoped owner, slice, captured loan or returned lens keeps its
   adapter unless there is an explicit proof covering the lifetime.
3. For tail calls, stage all next arguments before rebinding any parameters.
   Keep the original resolution of permuted arguments and preserve the
   caller's cleanup on failure during later argument evaluation.
4. Leave the WeakMap fallback for opaque and projected reborrows intact.
   It already flattens reference paths. A global `return source` shortcut
   would transfer completion responsibility. Avoid that change.

**Exit check.** A trusted loop forwarding one fixed location creates no
additional empty-path adapter per iteration. Compare counts at 32 and 256
iterations. An opaque equivalent preserves observable replacement and
finishes the owner exactly once. Remeasure the two workloads and attribute
the change separately from phase 3.

## Phase 5 — Reduce the cost of owned tuple copies — complete

The handwritten sort shares records it never changes. Laminar explicitly
duplicates records in both `merge` and `copyRange`. Keep this distinct from
[shared reads](../done/ts-shared-reads-plan.md).

- Begin with a fresh fixed-width copy such as `[row[0], row[1]]` for a
  complete pair of numeric scalars. Evaluate the source once. This avoids
  recursive `rt.copy` dispatch and preserves independent storage. Keep
  `Vector.put`, replacement propagation and disposal where required.
- Use the same specialization budget as phase 2. A generic `T`, readonly
  annotation or ownership of a language place alone cannot prove a JS object
  is private. Keep general copies for nested vectors, closures, partially
  moved values and unknown payloads.
- Consider sharing an immutable pair only as a separately measured follow-up.
  Require proof that every reachable update rebuilds the pair, no host or
  escaping alias can mutate it, and neither copy has independent cleanup.
  Retain the fresh pair if that proof is expensive or incomplete.

**Exit check.** Show fewer generic copies in the real merge and copy-back
loops. Mutate source and destination independently after copying and compare
both observations with the evaluator. Include duplicates and original
positions, empty inputs and odd-length runs. Reject specialization that
increases bundle size without a measurable benefit.

## Phase 6 — Reduce standalone runtime size independently — complete

The spike measured a common 51,862-byte TS prefix. The complete source was
87,232 bytes for sort and 130,733 for AVL. Minified JS bundles were 25,684
and 33,745 bytes. Report all three metrics separately. This phase can proceed
after phase 1 without waiting for phases 2–5.

1. Inventory helpers required by emitted operations and the selected entry
   protocol. Record dependencies while lowering, including native calls,
   numeric dictionaries, error reporting, debug paths, host services,
   closure disposal and result conversion. Do not infer them by matching
   strings in printed source.
2. Split [runtime assembly](../../src/backends/ts/build.ts) into statically
   selectable groups. Start with synchronous programs that use vectors,
   line input and checked errors. Isolate task scheduling, channels and
   unused file services. Merely dropping top-level exports will leave
   methods reachable through the object returned by `createRuntime`.
   Factor the factory so omitted groups have no remaining references.
3. Compute the transitive dependency closure deterministically. Retain one
   instance of shared classes and symbols such as `Vector`, `EMPTY` and
   `LaminarThrow`. Keep [reserved runtime names](../../src/backends/ts/runtimeExportNames.ts)
   stable across selections. Fail closed to the full runtime for an unknown
   requirement.
4. Preserve [compileTs](../../src/compiler.ts) consumers that use the full
   runtime's public exports. Introduce minimal assembly as an explicit
   application build choice first. Keep full standalone source, external
   runtime imports and embedded JS working. Do not change the default export
   surface as a side effect of benchmarking. Label and measure the selected
   mode in retained artifacts before comparing builds.
5. Build representative sync, exact-integer, debug, task, file and exported
   library programs with strict tsc. Run under Bun and Node. Compare the
   full and reduced builds for behavior and measure the incremental cost
   of a second application sharing the runtime.

**Exit check.** Both standalone benchmark bundles shrink relative to the same
compiler with full assembly. The synchronous builds omit unused services.
There are no missing types, duplicate class identities or accidental public
API changes. Record any compile-time cost of selection.

**Result.** Done. The sizes and times before and after are in phase 6 of the
[performance architecture plan](performance-architecture-plan.md): the common
prefix goes from 54,691 to 36,840 bytes, the minified sort bundle from 24,750 to
19,403 and the AVL bundle from 29,617 to 24,239. Startup time does not change
measurably. Selection costs nothing measurable at compile time.

Decisions:

- **The choice is `compileTs(program, { runtime: 'minimal' })`.** The default is
  `full`, whose exports are unchanged. The CLI has no flag yet: its `--runtime`
  already names an external runtime directory, and its commands keep the full
  runtime. A minimal module starts with a comment that names its groups, which
  labels retained artifacts.
- **Groups are regions of the one runtime file.** `//#region tasks` marks what
  only that group needs. A minimal build drops the region and a full build drops
  only the marker. The in-repo runtime, embedded JS and external imports use the
  file as it is, so there is still one definition of `Vector`, `EMPTY` and
  `LaminarThrow`.
- **No references are left over.** A test type-checks all 16 combinations of
  groups with strict tsc.
- **Lowering records the name where it prints it**, with `m.uses('wordBits')`.
  Suspending and debug modes record the option they pass to `createRuntime`.
- **A name that no group provides selects the full runtime.** Builds for a
  platform (`hostModule`, `boundary`, `reference`) record such a name on
  purpose, since their host code may use any part.
- **The closure over dependencies is there, but no group needs another today.**
- **Reserved names do not depend on the selection**, so the program text below
  the runtime is identical in both modes.

Two applications in one bundle take 16,605 minified bytes with a minimal runtime
each, 27,236 with a full one each, and 13,938 when they share one full runtime
module (a small recursive program; one alone is 8,401 minimal and 13,709 full). So
a second application costs 8,204, 13,527 or 229 bytes, and several applications
in one bundle should share the runtime instead.

Declined:

- **Finer groups.** The largest candidates left in the prefix are value display
  (3,775 bytes of source), `resultProtocol` (1,639), slices (1,176) and the text
  of uncaught errors (1,172). Bundlers already drop the first two when unused, so
  they would shrink the source only. Dependency injection, `random` and
  synchronous input are about 500 bytes or less each.
- **Dropping the file methods of `TsHost`.** A host written for the full runtime
  must still fit.

Checked source can no longer reach the runtime's file services, because files come
from a platform. The file case is therefore tested by calling the runtime directly.

## Regression matrix

Use small named tests with hand-derived outcomes. Compare optimized,
optimization-disabled and debug execution against the reference evaluator
where supported. Test both default and exact integers and both printed TS
and type-free JS. Batch strict TS compilation with `buildTs`.

| Case | Required observation |
| --- | --- |
| Empty vector, negative index, index equal to length | Same first error, payload and effects before failure |
| Guarded negative AVL child and exhausted merge run | No speculative access on the skipped branch |
| Parent replaced between two reads, sibling field updated | Second read observes current storage and preserves the sibling |
| Same helper called with a scalar and a nested mutable value | Only the scalar invocation may drop its copy |
| Partial move, restoration, nominal wrapper change | Preserve completeness, debug traps and current field mapping |
| Scoped lens, slice, returned lens and capture | Preserve ownership, deferred restoration and exactly-once completion |
| Later argument throws after an earlier borrow | Preserve reverse argument cleanup, outer unwind and error identity |
| Aggregate reconstruction and a trap | Preserve source-order child completion and trap bypass of checked cleanup |
| Tail call with permuted loans | No early rebinding or growing adapter chain |
| Suspended task or opaque host operation | Conservative lowering and unchanged effect order |

Extend [views.test.ts](../../test/ts/views.test.ts) and
[shared-reads.test.ts](../../test/ts/shared-reads.test.ts) where their existing
fixtures already cover these properties. Test runtime-only observable lenses
with a test adapter logging `peek`, `replace` and `finish`. Do not introduce
a new public host-lens API for the tests. As a negative control, locally
disable each new guard and confirm an adversarial test detects the mistake.
Restore the guard before committing.

## Validation and completion

Run targeted lanes for the affected phases. Include any new helper and test
files in formatting checks. Run the optimized IR tests when permissions or
their consumers change.

```sh
bun test ./test/ts/vector-reads.test.ts ./test/ts/shared-reads.test.ts ./test/ts/views.test.ts
bun test ./test/optimized-ir/copy-read.test.ts ./test/optimized-ir/scalar-read.test.ts ./test/optimized-ir/permissions.test.ts
bun test ./test/ts/readability.test.ts ./test/ts/names.test.ts ./test/ts/library-tasks.test.ts
bun run typecheck
bun bench/algorithms/run.ts --quick --backends ts
bun bench/algorithms/run.ts --backends ts --workloads avl-tree --sizes 256 --batches 1 --samples 9
bun bench/algorithms/run.ts --backends ts --workloads mergesort --sizes 256 --batches 8 --samples 9
```

Run the same harness against baseline and candidate compiler roots, using
`--compiler-root` and fresh output directories. Compare corresponding timing
runs with `bun bench/algorithms/compare.ts BEFORE AFTER OUTPUT.md`. Verify
matching inputs, batch counts and complete outputs. Keep runtime-selection
experiments separate from compiler-only comparisons. The runner measures
fresh processes. If measuring warm throughput, reuse a loaded module, reset
input and state for each invocation, consume every result, and report those
numbers separately.

Commit each independently verified phase with its evidence. Record results,
remaining generic paths, source and bundle bytes, compile times and any
regressions in the [spike](../spikes/ts-wasm-bench-results.md). Revert or
narrow a transformation if it changes observable behavior or only improves
the synthetic examples. Move this plan to `docs/done/` once the accepted
changes and deferred work are documented.
