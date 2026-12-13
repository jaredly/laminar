# Flatten transparent reborrows in direct Wasm

Proposed implementation for the first recommendation in the
[TypeScript and Wasm benchmark spike](../spikes/ts-wasm-bench-results.md).
The spike measured revision `5361b76`. The Wasm implementation is unchanged
at `8e9f96f`.

## Outcome

Passing the same borrowed location through a loop should cost a bounded
number of forwarding steps per access, independent of the number of previous
iterations. Preserve which location each handle denotes, which updates it
observes, and who finishes each borrow. Make this a direct Wasm representation
invariant in both optimized and ordinary compilation. No language change or
new compiler flag is needed.

The temporary prototype cut sorted AVL at size 256 from 67,113,102 to
2,949,790 entries into `lens_get` and from 368 to 75 ms per process. It still
made 4,648,401 allocation calls. Use visit counts to guard the improvement.
Wall time is supporting evidence. This work does not aim to reclaim arena
memory, unbox scalars, change the tail-call transformation, or optimize TS,
C, Go or Emscripten.

## Design and safety argument

In [lower.ts](../../src/backends/wasm/lower.ts), `Builder.lens` allocates six
i32 words. [runtime.ts](../../src/backends/wasm/runtime.ts) interprets them
as follows.

| Byte offset | Meaning | Required for a new transparent borrow |
| ---: | --- | --- |
| 0 | Kind | 5 |
| 4 | Target | Pointer to a live lens, possibly shortened |
| 8 | Index, arity or tag | 0 |
| 12 | Restoration callback table slot | 0 |
| 16 | Callback environment | 0 |
| 20 | Finished flag | 0, private to this descriptor |

Today the `acquire` instruction and the leaf of `focus` both construct
kind 5. During a self tail jump, the argument can be a new borrow of the
previous parameter. Reassigning the local reuses the Wasm frame but leaves
the old descriptor reachable. The runtime recursively forwards reads and
writes through each descriptor.

**Invariant.** A newly constructed transparent borrow never points directly
to another transparent borrow. A transparent borrow is an ordinary kind-5
descriptor with no restoration callback. Its target pointer is fixed for the
descriptor's lifetime. The underlying location can change freely.

For a chain `new → borrowed → destination`, build `new → destination`.
Leave `borrowed` intact for its other users. Always allocate `new`.

- **Read and write.** The kind-5 cases in `lens_get` and `lens_set` delegate to
  the target without transforming either value. Removing one such hop preserves
  the access. Store the target lens pointer, never the current contents of the
  location. Later replacements must remain visible.
- **Finish.** `lens_finish` marks its own descriptor finished. For kind 5 it
  does not recurse into the target. Both the original and shortened child
  therefore leave the parent's flag and restoration obligations alone. Reusing
  the parent descriptor would break this reasoning.
- **Lifetime.** The arena retains the target throughout execution. No pointer
  is freed, moved or rewritten by this change. Revisit the assumption if
  descriptors are ever recycled within an execution.
- **Bound.** When a target is first created it is already canonical. If it
  is a transparent borrow, its target is not another transparent borrow.
  One conditional load therefore suffices by induction over construction.
  A projection or other real operation can still separate two forwarding
  links. Only adjacent transparent links are subject to the bound.

| Immediate target | Action |
| --- | --- |
| Ordinary kind 5 | Use its target at offset 4 |
| Kind 0 cell or vector element | Keep the lens. Its target is a storage address. |
| Kind 1 aggregate or kind 3 tagged reconstruction | Keep the lens and all child handling. |
| Kind 2 field or kind 6 representation-dependent projection | Keep the projection and its current-parent lookup. |
| Kind 4 deferred restoration | Keep the callback boundary, environment and completion order. |
| Unknown kind or callback-bearing descriptor | Leave it unchanged. |

For example, `borrow(borrow(project(borrow(x), 1)))` may become
`borrow(project(borrow(x), 1))`. The field selection and the inner borrow
remain. Do not walk through the projection to find a deeper base.

## Phase 1 — Lock down behavior and capture the baseline

Add `test/wasm/reborrow.test.ts`. Reuse the compilation and reference patterns
in [tail-calls.test.ts](../../test/wasm/tail-calls.test.ts) and
[runtime.test.ts](../../test/wasm/runtime.test.ts). Use the existing checked
entry wrapper, compare the complete outcome including error payloads, and
check observable output separately where appropriate.

1. Write a small dual-mode function that takes a counter and a borrowed
   one-element vector. Read and increment element zero, then tail-call with
   the same borrowed vector. Return the final value and read the caller's
   vector after the function returns. Both must reflect exactly N updates.
   Include zero, one and several iterations. Check the generated loop and
   back edge as in the existing tail-call tests.
2. Add a read-only variant with a final read after many forwards, and a
   variant that passes two distinct borrowed locations in alternating order.
   Give the locations different starting values and asymmetric updates so
   early assignment or conflation is observable.
3. Exercise reborrowing a projected field of a vector element, writing a
   sibling field and reading the original field again. Include a supported
   type-changing replacement followed by a projection, using the existing
   nominal-wrapper test as a model. Use only alias patterns the checker
   accepts.
4. Exercise a destructured borrow whose leaves pass through `focus`, as well
   as plain `acquire`. Confirm the intended lowering paths in the folded
   module. Include an actual deferred restoration on success and a checked
   error after a borrow has been acquired. Verify the value visible after
   recovery and the order of effects. Use the descriptor tests in phase 3
   for internal states that cannot be observed in source.
5. Compare small cases to the evaluator and hand-derived expectations.
   Run with optimization enabled and disabled. Keep the pre-change semantic
   tests green. Record the resource failure before making the new bound
   mandatory in phase 3.

For the baseline, instrument a **test-only** module returned by `lowerWasm`
before `encodeWasm`. Add a mutable i32 global for each of `lens_get`,
`lens_set`, `lens_finish` and `allocate`. Prepend a counter increment to
each named function and export the counters on that module only. Read them
from the instance returned by `runWasm`. Count recursive entries too. Use a
fresh instance per data point and verify the counted and uncounted modules
return the same result. Record N = 64, 128 and 256 for the increment loop.
Commit behavioral tests and the reusable test helper together.

## Phase 2 — Canonicalize targets at construction

Production changes should be confined to
[the Wasm builder](../../src/backends/wasm/lower.ts) and
[the Wasm runtime](../../src/backends/wasm/runtime.ts).

1. Introduce a named constant for the transparent kind and a dedicated
   `Builder.reborrow(target: I)` constructor. Route both `acquire` and the
   final branch of `focus` through it. Check all literal kind-5 creation
   sites before landing. Reserve the generic constructor for other kinds,
   or restrict its kind type so a future caller cannot accidentally bypass
   canonicalization. Keep kind-5 callback and environment fields zero.
2. Emit one internal Wasm function, for example `reborrow_target(p0: i32)
   -> i32`, using the existing folded instruction helpers. Register it
   alongside the runtime functions. It needs no import, public export,
   indirect-call table entry or memory allocation. Use a conditional return
   so other kinds do not follow a target with a different interpretation.

   ```text
   reborrow_target(p):
       if load32(p + 0) != 5: return p
       if load32(p + 12) != 0: return p
       return load32(p + 4)

   reborrow(target):
       return words([5, call(reborrow_target, target), 0, 0, 0, 0])
   ```

   The callback check conservatively protects the boundary if the
   representation evolves. The current producer never sets that field on a
   kind-5 descriptor. No loop, path mutation or recursive call is necessary.
3. Pass the folded target expression as a single argument. Avoid duplicating
   it in a condition and both branches. Keep `Builder.words` allocation and
   store order. Preserve the original independent completion flag. Do not
   rewrite `lens_get`, `lens_set`, `lens_finish`, `defer`, `selfTailJump` or
   the loan ownership maps.
4. Document the one-hop invariant beside the constructor, including why
   returning the incoming handle itself would be wrong. Keep the helper
   private to generated Wasm. Check whether emitting it unconditionally
   affects programs without reborrows. If appreciable, emit it only when
   referenced, following existing lazy helper generation.

The layout and host contract stay the same. Verify both printed WAT and
binary encoding resolve the new function. Avoid changes to shared IR or the
target ABI. Commit the implementation with the regression checks below.

## Phase 3 — Prove the boundary and guard against quadratic work

Extend the phase 1 test module with the following independent checks.

- **Descriptor identity.** In a test-only module expose the internal helper
  and runtime lens operations as needed. Use `allocate` and a fresh
  `DataView` after allocations to build representative descriptors. Assert
  that the helper returns exactly the input pointer for every barrier in
  the table and the immediate target for an ordinary kind 5. Include
  kind 5 pointing at a kind-4 lens. Test the callback guard directly with
  a nonzero slot without invoking an invalid function pointer.
- **Real construction.** Observe emitted kind-5 descriptors in the small
  loop, using a test-only probe after initialization if needed. Check that
  successive handles have distinct addresses, that no transparent descriptor
  targets another, and that their finished flags start clear. Finish a child
  twice. The parent must still be usable and its completion flag unchanged.
  Finish the owner and check a restoration callback runs exactly once.
  Use a valid test callback with a counter or an existing source-level
  restoration fixture. A helper-only test cannot detect a missed creation site.
- **Resource bound.** Let G(N) be all `lens_get` entries for the fixed-vector
  increment loop. Compare G(256) − G(128) with G(128) − G(64). For linear work
  the ratio is about 2, while a quadratic chain approaches 4. Require positive
  work and a ratio below 3 after confirming the fixture distinguishes old and
  new code. Check writes as well if the fixture generates repeated forwarding
  writes. If the getter is optimized away later, replace the positive-count
  check with evidence of direct access. Never make higher counts desirable.
- **Bounded stack.** Run a long final-read loop well beyond ordinary recursive
  stack depth. Start at 20,000 iterations, check the result, and choose an
  explicit page limit from measured allocation growth. Distinguish a stack
  trap from arena exhaustion. Keep large runs off the reference evaluator.
- **Negative controls.** Temporarily make the helper return its argument
  unchanged and confirm the visit bound fails. Temporarily bypass a projection
  or reuse a parent handle and confirm a semantic or completion test fails.
  Restore production behavior before committing. Avoid timing thresholds and
  whole-module WAT snapshots.

## Phase 4 — Verify the improvement on real workloads

Use the same harness, Bun version, input seed and machine for both compilers.
Save a baseline before editing or use `--compiler-root` with a matching
pre-change checkout. Use distinct fresh output directories for each run.
The benchmark uses direct binary emission for Laminar and `watr` only for the
handwritten baseline.

```sh
bun test ./test/wasm/reborrow.test.ts ./test/wasm/tail-calls.test.ts
bun test ./test/wasm/runtime.test.ts ./test/wasm/execute.test.ts
bun run typecheck
./node_modules/.bin/oxfmt --check src/backends/wasm/lower.ts src/backends/wasm/runtime.ts test/wasm/reborrow.test.ts

bun bench/algorithms/run.ts --quick --backends wasm
bun bench/algorithms/run.ts --backends wasm --workloads avl-tree --sizes 256 --batches 1 --samples 9
bun bench/algorithms/run.ts --backends wasm --workloads mergesort --sizes 256 --batches 8 --samples 9
```

Keep the artifact paths printed by the runner. For each workload run
`bun bench/algorithms/compare.ts BEFORE AFTER OUTPUT.md` with the two
corresponding timing directories. Confirm the input hashes and batch counts
match. Use the test-only counters separately on the exact sorted AVL and
random sort inputs. Never use instrumented binaries for process timing.

| Check | Pre-change spike | Prototype reference |
| --- | ---: | ---: |
| Sorted AVL 256, 1 batch, lens reads | 67,113,102 | 2,949,790 |
| Random sort 256, 8 batches, lens reads | 7,368,005 | 970,892 |
| Sorted AVL allocation calls | 4,648,401 | unchanged |
| Random sort allocation calls, 8 batches | 1,517,114 | unchanged |
| AVL / sort binary growth | — | +290 / +126 bytes |

The prototype omitted the defensive callback check. Expect small differences
in bytes and timing. Investigate any change in allocation count, arena capacity
or output, any remaining consecutive transparent links, or a failure to remove
most forwarding visits. Report wall-time distributions and binary deltas for
both workloads and note any regressions on short inputs.

## Completion

Land once both creation paths are covered, reference behavior and cleanup
agree, the growth test catches the old behavior, and the Wasm benchmark
checks pass. Record measured results and the tested revision in the
[spike](../spikes/ts-wasm-bench-results.md), then move this plan to
`docs/done/`. If a counterexample violates the forwarding assumption, keep
the original descriptor path for that case and add the reproducer before
widening eligibility. The change can be rolled back at the constructor
without altering source programs, serialized IR or the host interface.
