# Finish the performance architecture review

Status: in progress, 2026-12-24. Implements what is left of the
[performance architecture review](../spikes/performance-architecture-review.md): items 7–9, 11 and 12,
its remaining bugs, and "Keep these measured".

Already done, so not here: items 1–6; item 10, by
[shared published schemes](../done/shared-published-schemes-plan.md) (`3ad1356c`, schemes are imported on
first lookup); the constants test timeout and the stale optimized-IR tests, by
[the test failure task](../tasks/existing-test-failures.md).

Each phase is reviewed and committed on its own. A phase records its measurements and anything it
declined under **Result**. Independent tracks can run at the same time: A (phases 1, 2, 7, 8),
B (3, 4), C (5, 6), D (9, 10, 11), E (12, 13). Phase 14 is last.

## Decisions

- **Last-use moves run on specialized units, not generic ones.** Types are concrete there, so the pass can
  tell a `String` from an `Int`, and every consumer (C, Go, Wasm) gets it. The generic TS emitter already
  aliases shared reads, so it would gain little and would need new cells for the moves. This also leaves
  the unit cache and `OPTIMIZER_VERSION` alone.
- **Only shared reads become moves.** A copy whose result is plain owned (`dup(~x)`) must be independent
  storage, and the place may hold a value that others share. A `copy-read` whose out mode is `shared`
  promises nothing of the kind, so giving away the place's own reference is sound.
- **Places that something acquires a lens of are left alone at first.** The verifier forbids moving out of
  them (`IRUnit.shared`).
- **Dropping early is allowed.** Copyable values have no observable disposal: a value whose disposal runs
  user code is owned, and is never read by `copy-read` as shared.
- **Verification stays sound without a "trust me" flag.** The memo holds identities of deeply frozen
  programs only.
- **Interned types are ordinary frozen `SemanticType` objects.** Their id and key are held beside them, not
  on them, so serialized IR, snapshots and structural comparisons do not change.
- **Go strings keep their type.** Appending reuses spare capacity behind an immutable prefix, instead of a
  mutable string representation.

## Phase 1 — Move at last use (complex) [item 7]

Add `src/optimized-ir/last-use.ts`, called by `specializeOptimizedProgram` after
`canonicalizeCopyReads`/`canonicalizeNativeCalls`, when `passesEnabled`.

A place is a candidate when, in one root (function body or entry):

- it is bound exactly once, by a parameter pattern without `lensPlace`, a `bind`, or a case arm's
  pattern, and is not a capture of the function;
- every other mention is a whole-place (`path: []`, no `permit`) `copy-read` or `scalar-read`, or a
  `drop-place` cleanup. Any `move`, `acquire`, `give`, loan, `aslens` hold, record spread or entry in
  `unit.shared` disqualifies it;
- its type is not a plain machine scalar. `String` counts, though `scalarCopyType` includes it.

Starting in the block that binds it, find the last instruction that reads the place, directly or in a
nested block:

- **A read in this block:** make it a `move` with the same `out`, then delete every `drop-place` of the
  place from what follows: `unwind` lists, nested blocks, arm `setup`/`restored`, and block cleanups up to
  the binding scope.
- **`scope` or `inject`:** recurse into the body, then delete the drops that follow.
- **`case` or `case-focus`:** recurse into every arm that reads the place; all of them must succeed. In
  arms that do not read it, delete its drops and add one `drop-place` to `setup`. Delete the drops that
  follow the match.
- **`try`, or a read inside an `aslens` cleanup:** decline the place.

Decide for the whole place before changing anything. A throw after the move is safe, because the moved
value is a temporary that `unwind` already discards; check that it is listed, and add it if lowering
omitted it. The typed verifier must accept every result: it already checks use after move and that joins
agree.

Then confirm that the C and Go tail-call loops fire for `build` and that Wasm no longer clones.
**Tests** (`test/optimized-ir/last-use.test.ts` plus execution on every target against the reference):
straight line, both arms, one arm, nested matches, a throw between the move and its consumer inside and
outside `try`, closures and captures, a place read twice in one call, `String`, partially used patterns,
passes disabled. Regenerate affected snapshots and checked-in emitted examples by their documented routes.
**Accept when** the list program runs at 200,000 elements in C, and Wasm memory grows linearly for 250 to
2,000 elements at the default limit.

**Result.** _Pending._

## Phase 2 — Free dead places before a tail call, and move after borrows end (complex) [item 7]

Two common shapes still block loops: a place that is never read again but is dropped after the call, and
a place that is borrowed (`Vector.size(~xs)`) before its last read.

- Extend the pass to add the drop as soon as the place is dead when its value is not moved. Do this only
  where it uncovers a tail call; elsewhere keep the existing drop.
- Allow the last shared `copy-read` of a place in `unit.shared` to be a move when every loan and lens of it
  has ended in the same block sequence. The verifier must check this from its own loan state rather than
  accept the pass's word. Decline returned, captured and computed lenses.

Keep only what measurements on the list, string and algorithm benchmarks justify.

**Result.** _Pending._

## Phase 3 — Verify each IR once (simple) [item 8]

`verifyTypedProgram`, `verifyOptimizedProgram`, `verifyRepresentations` and `verifyConcreteProgram` each
remember what they accepted, in a `WeakSet` (for representations, a `WeakMap` from program to analyses).

- Remember an object only if it is frozen at every level. Establish that with one walk; do not assume it
  from the top-level object.
- `verifyTypedProgram` with `observe` always runs, since its caller wants the observations.
- Remove a caller's second verification of an object that it just passed to a verifier.
- Test: a forged copy still fails; an unfrozen program is verified each time, and a mutation is caught; a
  counter shows fewer full verifications for `unions.lm` to Wasm than the 15 in the review.

**Result.** _Pending._

## Phase 4 — Remaining bugs (simple)

- `canonical` in `src/representations/verify-representations.ts` stringifies strings again at each level.
  Order the keys recursively, then stringify once, as `verify-concrete.ts` does. Test a deeply nested type.
- Go: a program that fills a vector and prints `"${sum}"` fails with `undefined: printString`. Record the
  dependency where the use is lowered, so `reachableGo` keeps it. Test the build.
- `bench:playground` prints 0 elaborations for a cached session, and its median includes JIT warm-up.
  Count with a fresh session, and discard warm-up runs or label the figures.

**Result.** _Pending._

## Phase 5 — Cheaper writes and tuple copies in TS (complex) [item 9] — complete

- `Vector.put` and the constructor run `full(value)`, which walks the stored value. Let lowering, which
  knows the element type and whether the value is complete, choose an entry point that skips the walk.
  Unknown and debug paths keep it.
- `setPath` rebuilds each container along the path on every field write. Rebuild once for consecutive
  writes, or write in place where the container is proven private. Decline otherwise.
- Phase 5 of the [TS benchmark plan](ts-benchmark-improvements-plan.md): inline fixed-width copies of
  complete scalar tuples.

**Result.** Done; 14 tests in `test/ts/vector-writes.test.ts`. Medians of 11 interleaved runs of
`bench/algorithms` at size 256, user CPU on Bun, against `ce2b728`, with identical output:

| Fixture | Before, ms | After, ms |
| --- | ---: | ---: |
| sort, random, 32 batches | 1,079 | 678 |
| sort, sorted, 32 | 980 | 620 |
| AVL, sorted, 4 | 1,717 | 1,695 |
| AVL, random, 8 | 1,301 | 1,259 |
| heap, 32 | 980 | 1,002 |
| queue 64 / hash map 16 / Adler 128 / zlib 32 | 553 / 373 / 140 / 346 | 550 / 371 / 137 / 355 |

Only mergesort (1.6×) moved beyond noise. Small programs that stress one path, ms per run:

| | Bun before | Bun after | Node before | Node after |
| --- | ---: | ---: | ---: | ---: |
| Cons onto a list held in a vector, 3,000 writes | 1,130–1,220 | 10–12 | not recorded | not recorded |
| Write one field beside a 500-element list | 1,130 | 103 | not recorded | not recorded |
| Two field writes to a tuple | 101 | 64 | 185 | 195 |
| Four field writes to a matched payload | 89 | 59 | 85 | 86 |

So the gain from in-place field writes is on Bun only. A numeric fill did not change clearly on either.

- **Writes skip the walk.** The verifier lets only complete values leave a place, so lowering marks a write
  `complete`, or `updated` when complete parts were written into what the lens held. After `updated`, an
  element counts as whole only if it was before. In one mergesort batch the walks fell from 12,676 to 7,814.
- **Field writes.** `setPath` rebuilds in one pass. A write to a matched payload happens in place when the
  match built that array itself and the arm never uses the whole place.
- **Tuple copies.** `dup(~v[i])` of a proven complete scalar tuple prints its fields after one read. In the
  same batch `rt.copy` calls fell from 4,608 to 256.
- **Size.** AVL source 105,714 → 108,040 bytes, minified bundle 29,066 → 29,636. Mergesort source
  83,218 → 83,742, minified 24,937 → 24,769. AVL pays about 2% and does not get measurably faster.

This also fixed two miscompiles already in `ce2b728`, where TS aliased a tuple that the reference copies:
a fast reader stayed trusted after a write that changed the type at the vector's place, and when its caller
was also used as a first-class value. Both have regression tests.

Declined:

- Types that mention a type variable, and debug, unoptimized and suspending builds, keep the walk.
- Tuples inside vectors or behind runtime lenses are not written in place: nothing proves them private.
- Tuples outside a proven vector read still go through `rt.copy`, which is cheaper now. Library, reference
  and host-module builds do no vector analysis, so they get no field copies.
- Immutable pairs are not shared.

## Phase 6 — Smaller standalone TS runtime (complex) [item 9]

Phase 6 of the [TS benchmark plan](ts-benchmark-improvements-plan.md), as written there. Minimal assembly
is an explicit build choice for applications; `compileTs` consumers keep the full runtime.

**Result.** _Pending._

## Phase 7 — Append to uniquely owned strings in C (complex) [item 12]

After phase 1, in `"${s}x"` and string concatenation the first operand can be the only reference. Give
`laminar_string` a capacity. When the first part of an interpolation is a string whose cell is unique,
append in that cell and grow it geometrically; otherwise copy as now. Keep the host-visible string layout
contract, or update every boundary that constructs one. Handle an operand that aliases the destination
(`"${s}${s}"`), the empty string (`NULL`), and an error between parts.

**Accept when** 16,000 to 64,000 appends grow time about 4×, not 11×.

**Result.** _Pending._

## Phase 8 — Append without copying in Go (complex) [item 12]

A Go string is an immutable view of bytes, so bytes past its end can be filled without anyone seeing. Add
a runtime `appendString` that keeps the most recent append buffer. If the left operand is exactly that
buffer's contents and capacity remains, extend in place; otherwise allocate with spare capacity. Take the
buffer with an atomic swap so that concurrent tasks cannot share it. Use plain `+` for short strings.
Run the tests under the race detector.

**Accept when** growth is linear, as for phase 7.

**Result.** _Pending._

## Phase 9 — Measure Wasm allocation, and separate scalars from addresses (complex) [item 9]

Phases 1 and 2 of the [Wasm boxing plan](wasm-boxing-and-allocation-plan.md). The representation change
must reproduce the baseline binaries byte for byte.

**Result.** _Pending._

## Phase 10 — Keep scalar work and loop state in Wasm locals (complex) [item 9]

Phase 3 of the [Wasm boxing plan](wasm-boxing-and-allocation-plan.md).

**Result.** _Pending._

## Phase 11 — Direct field and element reads in Wasm (complex) [item 9]

Phase 4 of the [Wasm boxing plan](wasm-boxing-and-allocation-plan.md). Its phases 5–7 are not part of the
review's item 9 and stay in that plan.

**Result.** _Pending._

## Phase 12 — Intern types in typed and optimized IR (complex) [item 11]

Add a hash-consing table for `SemanticType` and `SemanticFlow`, keyed by the ids of the children, so that
equal types are the same frozen object.

- Interned identity means equal in every property, including effects, modes and replaceability.
  `typeKey` deliberately ignores some of these, so memoize it per object instead of using the id.
- Bound the table's life: hold entries weakly, or own them by session. A long-lived language server must
  not accumulate every type it ever saw.
- Lowering interns what it puts in units. `clonePlain` and the specializer's clones stop at an interned
  type. `eraseEffects` edits types in place today; rebuild them instead.
- Compare by identity first and structurally second, since hand-built and decoded IR is not interned.
- Solver types (`Ty`) and their metavariables never enter the table.

Compare lowered programs, diagnostics and emitted output with the baseline; they must be identical.

**Result.** _Pending._

## Phase 13 — Intern types in the item codec, specialization and layouts (complex) [item 11]

Store cached items as a type table plus ids, with a codec version bump. Use interned types in
`rewrite`/`mapSemantic` memoization during specialization, and in the layout key cache. Keep each part
only if it measures faster.

**Result.** _Pending._

## Phase 14 — Keep it measured (simple)

- **Counters:** parses per distinct text, verifier calls per compile, and schemes imported, asserted with
  small ceilings.
- **Scaling tests:** lists, strings and vectors at n and 2n on each target, failing when an operation count or
  memory grows about 4×. Assert counts, never wall time.
- **Kernels:** a list and a string kernel in `bench/algorithms/`, with handwritten C, Go, TS and WAT
  versions like the others.
- Update the review's status and tables, and the architecture guide where the phases changed a contract.

**Result.** _Pending._
