# Finish the performance architecture review

Status: complete, 2026-12-24, except new Wasm loops, which wait for a fix in the Wasm backend
(phase 2, "The Wasm bug"). Implements what is left of the
[performance architecture review](../spikes/performance-architecture-review.md): items 7, 8, 11 and 12, the TS half of item 9,
its remaining bugs, and "Keep these measured".

Already done, so not here: items 1–6; item 10, by
[shared published schemes](shared-published-schemes-plan.md) (`3ad1356c`, schemes are imported on
first lookup); the constants test timeout and the stale optimized-IR tests, by
[the test failure task](../tasks/existing-test-failures.md).

Each phase is reviewed and committed on its own. A phase records its measurements and anything it
declined under **Result**. Independent tracks can run at the same time: A (phases 1, 2, 7, 8),
B (3, 4), C (5, 6), D (12, 13). Phase 14 is last.

## Decisions

- **Last-use moves run on specialized units, not generic ones.** Types are concrete there, so the pass can
  tell a `String` from an `Int`, and every consumer (C, Go, Wasm) gets it. The generic TS emitter already
  aliases shared reads, so it would gain little and would need new cells for the moves. This also leaves
  the unit cache and `OPTIMIZER_VERSION` alone.
- **Only shared reads become moves.** A copy whose result is plain owned (`dup(~x)`) must be independent
  storage, and the place may hold a value that others share. A `copy-read` whose out mode is `shared`
  promises nothing of the kind, so giving away the place's own reference is sound.
- **A moved value stays shared.** The move keeps the read's `shared` mode. C then still tests
  `unique_context` before it empties a box, and the verifiers still refuse to write such a value, so
  the pass is sound even when callers hold the same storage.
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

## Phase 1 — Move at last use (complex) [item 7] — complete

Add `src/optimized-ir/last-use.ts`, called by `specializeOptimizedProgram` after
`canonicalizeCopyReads`/`canonicalizeNativeCalls`, when `passesEnabled`.

A place is a candidate when, in one root (function body or entry):

- it is bound exactly once, by a parameter pattern without `lensPlace`, a `bind`, or a case arm's
  pattern, and is not a capture of the function;
- no enclosing block or function up to the binder gives a lens, since such a block's cleanup is deferred
  until the lens ends;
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
- **`case` or `case-focus`:** recurse into every arm that reads the place; at least one must succeed.
  Every other arm that goes on gets one `drop-place` at the end of its block cleanup, and keeps its
  unwind drops, since a throw there still finds the place full. An arm that always throws needs nothing.
  Delete the drops that follow the match.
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

**Result.** Done, in `src/optimized-ir/last-use.ts`, with passes enabled. For the list program
(`build` then `sum`):

|                                                        |                    Before |                     After |
| ------------------------------------------------------ | ------------------------: | ------------------------: |
| Wasm memory at 250 / 500 / 1,000 / 2,000 elements, MiB | 3.0 / 11.8 / 46.3 / 184.2 | 0.13 / 0.25 / 0.50 / 1.00 |
| C, 200,000 elements                                    |                   SIGSEGV |    runs in constant stack |
| C at `-O2`, 2,000 rounds of 20,000 elements            |                     1.3 s |                    0.54 s |

Go emits the same text as before for this program: it never counted references, so its loop already fired.

What differs from the design above, or is still open:

- `setup` is for a `case` that gives a lens; the verifier refuses it otherwise. The edge drop goes in the
  arm's block cleanup.
- One arm that cannot move the place (an owned copy, a read inside `try`) no longer declines the others.
- **The CLI now runs the passes by default.** `laminar run`, `build` and `emit` used to skip them unless
  given `--optimize`. That flag now only sets the toolchain's own optimization (`-O2` for C), so both
  programs work without it.
  Nothing is canonicalized in that mode, so the pass has nothing to follow. Whether that should change is a
  separate decision.
- **Wasm still overflows its stack in `sum` at about 4,000 elements.** Its tail loop needs an empty block
  cleanup, and the arm ends with a drop of the `Int` `h`, which does nothing. This pass leaves machine
  scalars alone; see phase 2.
- Declined: places in `unit.loans` or `unit.shared`, captures, lens parameters, owned last reads, reads
  inside `try`, and places in a block or function whose result is a lens.

## Phase 2 — Free dead places before a tail call, and move after borrows end (complex) [item 7] — complete

Two common shapes still block loops: a place that is never read again but is dropped after the call, and
a place that is borrowed (`Vector.size(~xs)`) before its last read.

- Extend the pass to add the drop as soon as the place is dead when its value is not moved. Do this only
  where it uncovers a tail call; elsewhere keep the existing drop.
- Do the same for a machine scalar bound by an arm (`h` in `sum`). Its drop does nothing, but it keeps the
  Wasm self call out of tail position.
- Allow the last shared `copy-read` of a place in `unit.shared` to be a move when every loan and lens of it
  has ended in the same block sequence. The verifier must check this from its own loan state rather than
  accept the pass's word. Decline returned, captured and computed lenses.

Keep only what measurements on the list, string and algorithm benchmarks justify.

**Result.** Done in `src/optimized-ir/last-use.ts`, for C and Go. On Wasm the moves apply but **no new loop is
allowed yet**, because of a bug in that backend (below).

- **Dead places.** Where a place would be dropped after a self tail call, the last read moves it, or
  `move` and `bind _` empty it just before the call. This is done only if every cleanup between that call and the
  function's return can go; otherwise the drops stay where they were. It applies to copyable types only.
- **Machine scalars.** The same, for a scalar whose drop is beside the call.
- **Moves after lenses end.** Shared places are moved from once each lens of them was consumed by a call that gives
  data. The verifier now accepts a `move` of a whole place in `unit.shared` if no unconsumed lens value and no open
  loan in its own state can reach the place, and the result is `shared`. It also refuses a lens of a
  shared place that has been emptied.
- **Reads that come before the last lens.** In `sum(v, i + 1, acc + v[i])` the read of `v` comes first, so it
  cannot be the move. If its value is only used after the last lens has ended, the read is delayed until just
  before that use. Without this, Wasm still copied the vector at each step.

| Program                                                     |      Before |       After |
| ----------------------------------------------------------- | ----------: | ----------: |
| C, `sum(v, i + 1, acc + v[i])` over 100,000 elements        |     SIGSEGV |        loop |
| C `-O2`, the same, 5,000 rounds of 10,000                   |    1,373 ms |      878 ms |
| C, list walk with a dead `List` parameter, 100,000 elements |     SIGSEGV |        loop |
| C `-O2`, the same, 1,000 rounds of 10,000                   |      337 ms |      186 ms |
| Wasm memory, the vector loop at 500 / 1,000 elements, MiB   | 1.44 / 4.75 | 0.50 / 0.94 |
| Wasm memory, the vector loop at 2,000 / 4,000 elements, MiB |       traps | 1.81 / 3.56 |

Times are single samples on a shared machine. The emitted C and Wasm of the eight workloads tried in
`bench/algorithms/` did not change: they pass `mut ~` lenses, which this does not touch.

**The Wasm bug.** `condition` in `src/backends/wasm/lower/patterns.ts` sets the local `out` only when the tag of a
constructor pattern matches, and relies on it being 0 otherwise. In a loop it keeps the value of an earlier pass, so
a later pass can take the wrong arm. It was there before phase 1 (a `match` on a union with two arms that call
themselves hits it), and phase 1 exposed it in more programs, such as

```text
fn len(xs: List(Int), acc: Int) {match xs {[_, ...t] -> len(t, acc + 1)
[] -> acc}}
```

So `moveLastUses` takes `loops`, which is false for Wasm: a self call that had cleanup beside it keeps
one drop, of a place that is empty by then, and a call that was a loop without this pass stays one. (Phase 1 could
put a drop beside such a call, so `f(n, v)` with `v` returned in one arm overflowed.) That corrects the programs phase 1
exposed, but lists of about 4,000 elements still overflow the Wasm stack in `sum`. Programs whose arms already
looped are still wrong, even with passes off. To finish: add `b.emit(set(out, i32(0)))` after `out` is made, then
remove the `loops` option. In a scratch copy with both changes, every failing program gave the right result, and
`sum` ran at 30,000 elements in 14 MiB.

Declined: places with a loan, including one that a `match ~x` borrows; lenses that are returned, captured, computed
or packed into a tuple; and owned lenses and values that cannot be copied. Two gaps that no drop causes are also left:
C and Go do not loop a self call in an `else if` chain (the inner result is copied to the outer one after the call),
and Wasm loops only the first self call it finds in a function.

## Phase 3 — Verify each IR once (simple) [item 8]

`verifyTypedProgram`, `verifyOptimizedProgram`, `verifyRepresentations` and `verifyConcreteProgram` each
remember what they accepted, in a `WeakSet` (for representations, a `WeakMap` from program to analyses).

- Remember an object only if it is frozen at every level. Establish that with one walk; do not assume it
  from the top-level object.
- `verifyTypedProgram` with `observe` always runs, since its caller wants the observations.
- Remove a caller's second verification of an object that it just passed to a verifier.
- Test: a forged copy still fails; an unfrozen program is verified each time, and a mutation is caught; a
  counter shows fewer full verifications for `unions.lm` to Wasm than the 15 in the review.

**Result.** Complete. `src/verified-memo.ts` holds `deeplyFrozen` (one walk with a seen-set, checking every
object, not trusting a frozen parent; Maps, Sets, typed arrays, dates and accessors count as mutable) and
`VerifiedMemo`, which remembers a program only after it verifies and only if it is deeply frozen. Each of
the four verifiers consults its memo first and counts full runs in `verifierRuns`. `verifyTypedProgram`
skips the memo when `observe` or `verified` is given. Removed: the second `verifyTypedProgram` on the body
in `specializeOptimizedProgram` (the optimized verifier already checks it), and the concrete program is now
verified after `freezeTree`, so the backend's check is answered from memory.

Full verifications for `examples/unions.lm` to Wasm (`LAMINAR_VERIFY_IR=1`, second compile in a process):

| Verifier        | Before | After |
| --------------- | -----: | ----: |
| typed           |     14 |     8 |
| optimized       |      3 |     1 |
| representations |      4 |     2 |
| concrete        |      2 |     1 |
| total           |     23 |    12 |

Compile time was 256 ms before (one sample) and 227–343 ms after (three samples) on the shared machine. The
timing difference is within noise, so the count is the result. The review measured 15 typed calls; the same
warm compile measured 14 before this change, and the first compile in a fresh process measured 10 after it.

Test changes: `test/concrete-ir.test.ts` "hashes in proportion to the number of modules" now verifies a
`structuredClone` of the lowered program. The frozen output is answered from memory after lowering, so the
test would otherwise measure zero hashing for the verify stage, not the verifier's cost.

## Phase 4 — Remaining bugs (simple)

- `canonical` in `src/representations/verify-representations.ts` stringifies strings again at each level.
  Order the keys recursively, then stringify once, as `verify-concrete.ts` does. Test a deeply nested type.
- Go: a program that fills a vector and prints `"${sum}"` fails with `undefined: printString`. Record the
  dependency where the use is lowered, so `reachableGo` keeps it. Test the build.
- `bench:playground` prints 0 elaborations for a cached session, and its median includes JIT warm-up.
  Count with a fresh session, and discard warm-up runs or label the figures.

**Result.** Complete.

- **`canonical`:** now `canonicalText` in `verify-representations.ts`. Keys are sorted at every level by a
  replacer, and the text is stringified once. For a 179-byte name nested 8 deep, the old function gave
  8931 characters for 1795 of plain JSON (about 5×, growing 4× per level). The new text is linear, and
  equal for reordered keys. Test: "compares a deeply nested type in text linear in its size".
- **Go:** `printString` was not missing a dependency edge. Its mention was recorded by the union printer
  that uses it, and reachability kept it once it was defined. The definition was missing: the boundary path
  of `lowerGo` returned before it pushed `goStringRuntime()`. The test path already pushed it when the program
  had a String or Char layout. Both paths now push it under that condition, and reachability still prunes the
  rest. The plan's program was ill-typed (a shared value into `mut` storage, and a bare `v[i]` read), so the
  repro uses `dup(i)` and `dup(~v[i])`; it prints 4950 on `reference` and `go`. It failed on the base
  commit. Test: `test/go/string-runtime.test.ts` (runs in the Go lane, `bun run test:go`).
- **`bench:playground`:** the cached session reported 0 elaborations, and its median included warm-up. The
  script now reports two sessions, each with two discarded warm-up runs and the median of five. A fresh
  session per run gives the cost of a first check, with its elaborations. One shared session gives the cost
  of a repeat check, with its elaborations.

| `draw.lm` playground check | Before (cached, first run dropped) |                         After: fresh session | After: shared session |
| -------------------------- | ---------------------------------: | -------------------------------------------: | --------------------: |
| median ms                  |              258 (samples 209–289) | 2152 and 2914 in two runs (164 elaborations) |  261 (0 elaborations) |

The fresh-session figure varies a lot on the shared machine, so both runs are shown.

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
| Cons onto a list held in a vector, 3,000 writes | 1,130–1,220 | 10–12 | 351 | 4.2 |
| Write one field beside a 500-element list | 1,130 | 103 | 321 | 49 |
| Two field writes to a tuple | 101 | 64 | 185 | 195 |
| Four field writes to a matched payload | 89 | 59 | 85 | 86 |

So the tuple and payload writes gain on Bun only. A numeric fill did not change clearly on either.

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

## Phase 6 — Smaller standalone TS runtime (complex) [item 9] — complete

Phase 6 of the [TS benchmark plan](ts-benchmark-improvements-plan.md), as written there. Minimal assembly
is an explicit build choice for applications; `compileTs` consumers keep the full runtime.

**Result.** Done; 7 tests in `test/ts/runtime-groups.test.ts`. `compileTs(program, { runtime: 'minimal' })`
leaves out the parts of the runtime that lowering did not record as used. Bytes, with the same program text
in every column:

| | Before (`b7e645bd`) | Full, now | Minimal |
| --- | ---: | ---: | ---: |
| Common prefix | 54,691 | 54,804 | 36,840 |
| Mergesort, source | 83,413 | 83,526 | 65,595 |
| AVL, source | 107,711 | 107,824 | 89,893 |
| Mergesort, minified bundle | 24,750 | 24,785 | 19,403 |
| AVL, minified bundle | 29,617 | 29,653 | 24,239 |

So the prefix shrinks by 33% and the bundles by 22% and 18%. Speed does not change: a fresh Bun process on 16
values takes 26.1 ms before and 25.7 ms with the minimal bundle for mergesort (AVL 49.2 and 48.9), Node 37.0
and 36.7 (AVL 55.7 and 55.8), and runs at size 256 are also within noise. Assembling the runtime costs about
0.15 ms per compile in either mode.

- **Four groups.** `tasks` (13,150 bytes of source: generators, scheduler, channels), `words` (2,055: BigInt
  arithmetic for exact `Int` and the word types), `debug` (1,637) and `files` (1,122). They are marked by
  `//#region` in the runtime, which stays one file, and listed in `src/backends/ts/runtime-groups.ts`.
- **The surface is one option of `compileTs`.** No CLI command has a flag for it, and none changed its output.

The [TS benchmark plan](ts-benchmark-improvements-plan.md) has the decisions, and what was declined.

## Phase 7 — Append to uniquely owned strings in C (complex) [item 12] — complete

After phase 1, in `"${s}x"` and string concatenation the first operand can be the only reference. Give
`laminar_string` a capacity. When the first part of an interpolation is a string whose cell is unique,
append in that cell and grow it geometrically; otherwise copy as now. Keep the host-visible string layout
contract, or update every boundary that constructs one. Handle an operand that aliases the destination
(`"${s}${s}"`), the empty string (`NULL`), and an error between parts.

**Accept when** 16,000 to 64,000 appends grow time about 4×, not 11×.

**Result.** Done, in `src/backends/c/strings.ts`. `go(n, "")` with
`fn go(n, s) {if n == 0 then s else go(n - 1, "${s}x")}`, passes on, `clang -O2`, best of 5:

|   Appends |       Before |   After |
| --------: | -----------: | ------: |
|    16,000 |      2.76 ms | 0.07 ms |
|    32,000 |      14.7 ms | 0.13 ms |
|    64,000 |      98.8 ms | 0.29 ms |
| 1,000,000 | not measured |  5.0 ms |

- **The string struct does not change.** The heap header is two words, to keep the payload aligned, and only
  the first held anything. A string's capacity goes in the second, so no string grows by a byte. No host
  sees either: hosts get copies or the `laminar_string_*` accessors.
- **The check is at run time.** `builder_string` takes over the cell of the first text in an interpolation
  when its count is 1. A string given twice, or held by a list or closure, has a higher count, and a
  constant's count is never 1. An instance's strings stay with it, so no other thread counts them.
- **Strings under 64 bytes are still copied**, to their exact size, so they never hold spare room. A longer
  string that was appended to can hold up to as many spare bytes as it has text.
- Every part is evaluated before the first is appended, so a throw between parts never sees a builder.
- **It needs the optimizer passes**, which the CLI now runs by default. Without them the caller still holds a
  reference to the string, so the append copies it and stays quadratic (63 ms at 16,000, 933 ms at 64,000).

## Phase 8 — Append without copying in Go (complex) [item 12] — complete

A Go string is an immutable view of bytes, so bytes past its end can be filled without anyone seeing. Add
a runtime `appendString` that keeps the most recent append buffer. If the left operand is exactly that
buffer's contents and capacity remains, extend in place; otherwise allocate with spare capacity. Take the
buffer with an atomic swap so that concurrent tasks cannot share it. Use plain `+` for short strings.
Run the tests under the race detector.

**Accept when** growth is linear, as for phase 7.

**Result.** Done, in `src/backends/go/strings.ts`. The loop is phase 7's `go(n, "")`; the others append to two
or five strings in turn. Best of 5:

| Appends | One, before | One, after | Two, before | Two, after | Five, before | Five, after |
| ------: | ----------: | ---------: | ----------: | ---------: | -----------: | ----------: |
|  16,000 |     37.9 ms |    0.46 ms |     82.4 ms |    0.72 ms |       207 ms |      227 ms |
|  32,000 |      147 ms |    1.06 ms |      308 ms |    1.97 ms |       735 ms |      795 ms |
|  64,000 |      564 ms |    2.41 ms |    1,145 ms |    3.10 ms |     3,198 ms |    3,333 ms |

At 64,000, one string allocates 0.7 MB instead of 2.2 GB.

- **`"${s}x"` calls `appendString1(s, "x")`**, which Go inlines. Under 256 bytes it is a plain `+`: 2,000,000
  rounds of short interpolations take 96 ms, against 98 ms before. A longer string goes to `extendString`.
  An interpolation that does not start with a string is unchanged.
- **Four buffers, not one.** A single buffer would thrash on two loops in turn. The one used longest ago is
  replaced. Five or more strings in turn never find theirs, and cost what they did before (the last column).
- **A miss copies to the exact size.** A buffer doubles only when its text is appended to again. A long string
  that is appended to repeatedly can therefore hold up to about twice its text in spare room.
- **A `sync.Pool` holds the buffers, not one atomic pointer.** Taking them is just as exclusive, but tasks on
  different processors keep their own, and the garbage collector drops idle ones, so nothing is kept for good.
- Tests vet the program and run four tasks that append to one shared string under the race detector.

## Phases 9–11 — Wasm boxing (not in this plan) [item 9]

The Wasm half of item 9 is being done separately, in the
[Wasm boxing plan](../plans/wasm-boxing-and-allocation-plan.md). Nothing here changes `src/backends/wasm/`. Phase 1
reaches Wasm only through the specialized IR that it consumes.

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

**Result.** Complete, except for imports. `src/core/intern.ts` holds the table. A type's id, its `typeKey` and
its form without effects are kept beside it. The table has two generations of 32,768 types: when the young
one fills up it becomes the old one, and what the old one had that was not asked for since is let go. So the
same object always means the same type, but different objects may be equal.

- Types are interned where the checker finishes an elaboration, in one walk that replaces
  `structuredClone` and `freezeTree`. It converts each solver type once instead of at every place state.
  Lowered units get their types from there. The types that lowering builds itself are not interned.
- `clonePlain` stops at interned types, and constant folding uses it too. `detachWithoutEffects` replaces
  `eraseEffects` and four `structuredClone`s in the specializer. `canonicalElaboration` renames each type once.
- An object with a type's `tag` is taken for a type, except in literals and constant values, which have tags
  of their own.

Against the branch with phases 1–5, 7 and 8, verification off, interleaved runs. The machine was mostly quiet,
but a stage still varies by 10–20% between runs. Warm medians in ms:

| Stage | `flow.lm` before | after | tea-ui form before | after |
| --- | ---: | ---: | ---: | ---: |
| check | 271 | 235 | 1,385 | 1,269 |
| lower | 10.3 | 9.8 | 199 | 202 |
| optimize | 18.7 | 7.7 | 184 | 97 |
| emit TS | 13.1 | 11.5 | 140 | 149 |
| emit Wasm | 70.9 | 50.1 | 911 | 643 |

Optimize and Wasm are clear gains. Check is a small one. Lower and TS do not change beyond the noise.

| Type objects kept (elaborations, lowered and optimized units) | Before | After |
| --- | ---: | ---: |
| `flow.lm` | 14,702 | 777 |
| tea-ui form | 184,857 | 8,849 |

**Declined: imported schemes.** Interning them in `importScheme` and `lowerTypedProgram` made a warm recheck of
the form about 45 ms slower (232 to 278 ms), since every check imports them all again. Without it a recheck is
as fast as before (minimum 197 and 200 ms). **Left to phase 13:** decoded items, whose types were not interned.

Two tests changed. The optimizer's independence test now lets input and output share interned types, and
nothing else. The changing-recursion test copies a type before it edits it.

Diagnostics, elaborations, lowered and optimized IR, and emitted C, Go, TS and Wasm were identical to `ce2b728`
over every `.lm` and `.fl` program and the whole emit snapshot. That was before imports were declined and the
later phases merged. The final code was compared with the merged branch on a sample: one shard in twelve of the
snapshot, and 114 IR rows. Both were identical.

## Phase 13 — Intern types in the item codec, specialization and layouts (complex) [item 11] — complete

Store cached items as a type table plus ids, with a codec version bump. Use interned types in
`rewrite`/`mapSemantic` memoization during specialization, and in the layout key cache. Keep each part
only if it measures faster.

**Result.** Complete. All three parts measured faster, so all are kept. Nothing was reverted. Times are warm
medians in ms from interleaved runs with verification off. Runs vary by 10–20%.

**1. Item codec (version 5).** An entry has a table of the interned types it holds, and `[7, index]` where one
occurs. Each table entry is built from earlier ones and interned when it is read. Types that are not interned
are written in place. Older versions still read as a miss.

| Stage | `flow.lm` before | after | tea-ui form before | after |
| --- | ---: | ---: | ---: | ---: |
| encoded size, MB (gzip) | 1.77 (0.112) | 1.14 (0.100) | 16.96 (0.804) | 10.58 (0.711) |
| encode | 27 | 17 | 187 | 125 |
| decode | 26 | 15 | 150 | 100 |
| check from a filled store | 133 | 119 | 855 | 732 |
| optimize after that check | 15.0 | 6.6 | 185 | 69 |
| recheck in memory | 57 | 57 | 197 | 194 |
| cold check, no store | 260 | 260 | 1,413 | 1,403 |

**2. Specialization.** `oncePerType` does a rewrite once for each interned object, and interns what it makes.
Each memo lives as long as what its result depends on: one call, one instance's substitution, or one
`UnionEraser`. The gain is mostly from `eraseRecords`, which used to undo the interning of the generic program.
`rewrite` and the substitution alone gain little (60.8 to 57.9 on tic-tac-toe). Together with `lowerTypes` and
`UnionEraser.types`, which otherwise undo the interning again, they take a further 12% off specialization there
and 6% on mandelbrot. Substitution memoizes whole types; memoizing inside `mapSemantic` was not tried.

**3. Layouts.** `inferRepresentations` and `lowerConcreteProgram` copy their input with `detachInterned` instead of
`structuredClone`, so types keep their identity and their `typeKey`. Both layout tables remember the layout of
each interned type they were asked for. The copy gives the larger part (tic-tac-toe: 32 to 23 and 47 to 33); the
tables give the rest (24.5 to 19.8 and 35.4 to 24.4, in a separate run).

| Stage, before → part 2 → part 3 | tic-tac-toe | mandelbrot | tea-ui form |
| --- | ---: | ---: | ---: |
| specialize | 66 → 51 → 53 | 54 → 47 → 46 | 164 → 115 → 119 |
| infer representations | 54 → 33 → 20 | 42 → 36 → 22 | 205 → 105 → 38 |
| lower to concrete IR | 62 → 45 → 24 | 53 → 49 → 26 | 207 → 108 → 40 |
| emit Wasm, whole | — | — | 560 → 322 → 196 |

The columns come from several runs, so differences of a few ms between them mean nothing.

Emitted C, Go, TS and Wasm were identical to the branch without this phase over three shards in twelve of the
emit snapshot (1,085 files). The specialized program, representations and concrete program of every program in
the last table were identical too.

## Phase 14 — Keep it measured (simple) — complete

- **Counters:** parses per distinct text, verifier calls per compile, and schemes imported, asserted with
  small ceilings.
- **Scaling tests:** lists, strings and vectors at n and 2n on each target, failing when an operation count or
  memory grows about 4×. Assert counts, never wall time.
- **Kernels:** a list and a string kernel in `bench/algorithms/`, with handwritten C, Go, TS and WAT
  versions like the others.
- Update the review's status and tables, and the architecture guide where the phases changed a contract.

**Result.** Complete. Counts only, no wall time.

- **Counters.** `test/measured-counts.test.ts`. A check of `examples/unions.lm` in the playground parses 5
  texts the first time, none on an unchanged recheck, and 2 after a one-line edit (`ParseMemo.stats`, existing).
  A warm compile of `unions.lm` to Wasm runs the typed verifier 8 times, the optimized 1, representations 2 and
  concrete 1 (`verifierRuns`, existing), and imports 108 schemes. The last count is new: `importedSchemes` in
  `src/core/ir-scheme.ts`, one increment per `importScheme`.
- **Scaling.** `test/measured-scaling.test.ts` runs each program at 250 and 500 elements (n and 2n). The
  bound is 3, between linear (2) and quadratic (4), with 1,000 units of slack. Counts at 250 / 500, growth in
  brackets:

| Program, measure | 250 | 500 | Growth |
| --- | ---: | ---: | ---: |
| list: reference steps | 9,778 | 19,528 | 2.00 |
| list: TS runtime calls | 2,004 | 4,004 | 2.00 |
| list: Wasm memory, bytes | 131,072 | 262,144 | 2.00 |
| list: C allocated bytes | 10,000 | 20,000 | 2.00 |
| list: Go allocated bytes | 6,080 | 12,080 | 1.99 |
| string: reference steps | 4,767 | 9,517 | 2.00 |
| string: TS runtime calls | 752 | 1,502 | 2.00 |
| string: C allocated bytes | 6,912 | 7,448 | 1.08 |
| string: Go allocated bytes | 34,240 | 38,320 | 1.12 |
| vector: reference steps | 8,274 | 16,524 | 2.00 |
| vector: TS runtime calls | 1,752 | 3,502 | 2.00 |
| vector: Wasm memory, bytes | 196,608 | 327,680 | 1.67 |
| vector: C allocated bytes | 12,016 | 24,016 | 2.00 |
| vector: Go allocated bytes | 2,128 | 4,176 | 1.96 |

  The reference counts are the evaluator's steps, found by bisecting `maxSteps`. TS counts the calls its generated
  code makes into the runtime (borrow, element, scalar read, copy, swap, put), by the approach of
  `test/ts/measure-vector-reads.ts`. JavaScript string concatenation is not counted, so TS strings show only
  their runtime calls. C and Go count bytes requested from the allocator, in a test-only allocator and by
  `runtime.MemStats`. Wasm counts the bytes of its memory.
- **Quadratic, by hand, with `optimization: { optimize: false }`.** Wasm list: 3.19 MiB at 250 elements and
  12.06 MiB at 500, growth 3.78. With the passes on the same program is 0.125 and 0.25 MiB. C string append:
  79,855 bytes at 250 and 306,450 at 500, growth 3.84. With the passes on it is 6,912 and 7,448. Both fail the
  bound. Wasm `vector` with the passes off grows only 2.67 (0.56 and 1.50 MiB) at these sizes, so the bound
  does not catch that case here. The test keeps the Wasm list and C string cases as detector checks.
- **Wasm strings are not in the scaling test.** They grow faster than linearly with the passes on as well:
  0.44 MiB at 500 characters and 1.31 MiB at 1,000 (growth 3.0), a gap in phase 7's scope, since only C and Go
  append in place. `test.todo` marks it. Wasm sizes stay at or below 1,000 elements, for the stack bug above.
- **Kernels.** `bench/algorithms/` has `list-build` (cons the values onto a linked list and fold it from the
  head, once per batch) and `string-build` (append each value in decimal and a comma to a string, then fold
  its bytes). Each has a Laminar program and handwritten C, Go, TS and WAT, and the fixtures and `expected` cover
  them. The reference fixture test passes for both (`-t 'list-build'`, `-t 'string-build'`). Every implementation
  was also built with `bench/algorithms/build.ts` and run on fixtures of 0, 1, 16 and 256 values with
  `watr` 5.13.9 from a scratch install: `laminar-c`, `laminar-go`, `laminar-ts`, `laminar-wasm`, `c`, `go`, `ts`
  and `wasm`, all 16 matching `expected`. Timings were not measured, so the kernels are not in the review's tables.
- **Docs.** The review's status and its "Keep these measured" section, and `docs/architecture.md`, now say what
  changed. The review's three bugs that phase 4 fixed are marked fixed.
