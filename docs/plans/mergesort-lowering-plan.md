# Mergesort lowering: tail calls, element access, then iterators

Status: partly landed; rechecked 2026-12-22. Formerly "Borrowed iterators and the mergesort
benchmark".

- **Phase 0:** `test/algorithm-benchmarks.test.ts` passes again (22 of 22). The longer
  mergesort-only run was not checked.
- **Phase 1:** partly done. In a small program with the same shape as `merge` and `recordDigest`:

  | Function | C | Go |
  | --- | --- | --- |
  | `merge`-style (unit result, call under nested `let` and `if`) | recursive | loops |
  | digest-style (value result, call under nested `let` and `if`) | recursive | recursive |

  The Go unit-result gap is closed (`passedOnUnit` in the shared pass). The nested-result gap is
  open on both targets.
- **Phases 2 to 4:** not started.

The timings below are from `9ab2f48` and predate that work and the shared backend core.

## Summary

Borrowed iterators would not make mergesort much faster by themselves. When hand-written
cursors replaced indexed access in already-direct generated code, they gained about 3–5%.
Most of the time goes to two things that are fixable without changing the language:

1. `merge` is no longer compiled to a loop, in either C or Go.
2. In Go, each element access goes through a call that returns a lens and an error, followed
   by lens restore tests.

So the order is: fix tail calls, then lower element access directly, then measure again and
decide on iterators. Iterators remain worth considering as a way to *write* merges, and the
design is in phase 4.

## Evidence

Measured at `9ab2f48`, exported to a clean directory, so uncommitted work is not included.
Apple M5 Pro, one random input of 512 records, 5,000 batches, median of 9 process runs.
Every binary's output matched. Repeated runs of one binary differed by up to about 10 ms,
so differences of a few percent are not settled by this data.

The "ablations" are hand edits to the generated C or Go. They show what a change could be
worth, not what a compiler change will deliver.

### C (`clang -O2`)

| Variant | ms |
| --- | ---: |
| Generated at `9ab2f48` | 134–142 |
| Checked index helper forced inline | 139 |
| Key read by `dup` instead of through `key` (source change) | 138 |
| Direct element access, `merge` still recursive | 127 |
| **Only `merge`'s self calls turned into jumps**; lenses and error paths kept | **67–72** |
| `merge` and `copyRange` as loops with direct, checked access | 70–78 |
| Same, `merge` using pointer cursors | 73 |
| Cursors plus `memcpy` for the copy back | 70–72 |
| Loop `merge` (first jump edit) and loop `recordDigest` | 55 |
| Cursors, `memcpy`, direct `fill` and `recordDigest` | 58–63 |
| Handwritten C | 43–47 |

Once `merge` is a loop, direct access and cursors add nothing measurable. This suggests
clang already removes most of the lens and outcome code inside a loop. The optimized
assembly was not inspected.

### Go

| Variant | ms |
| --- | ---: |
| Generated at `9ab2f48` | 278–297 |
| Only `merge` as a loop | 206–220 |
| `merge` and `copyRange` as loops; lenses and error paths kept | 146 |
| Both as loops with direct slice indexing | 89–92 |
| Both using subslice cursors, `copy` for the copy back | 85–87 |
| Handwritten Go | 50–57 |

The direct and cursor variants replace a failed bounds check with a panic or `abort`, not a
Laminar error. A real lowering keeps the error on a cold path.

### Why `merge` stays recursive

The loop pass is `src/backend/imperative/tail-calls.ts`, with a dialect for each target.
Checked runtime errors made these functions throwing, which exposes two gaps:

- **C, nested result.** Each arm of `merge`'s inner `if` ends with
  `v52 = raised.as.ok`, and the enclosing block then does `v6 = v52`. The pass sees that
  final copy, which is not a call, and does not look at the `if` before it. `recordDigest`
  has the same problem. `copyRange` and `runs` do loop.
- **Go, unit result.** A throwing call whose unit result is unused ends with
  `if raised_failed { return ... }`. The pass takes this for an ordinary `if`. In this
  program `readValues`, `fill`, `copyRange`, `merge`, `runs` and `passes` all stay
  recursive in Go. `recordDigest` and `batch` loop.

[compiler.md](../done/compiler.md#self-tail-calls) says both targets loop a self call whose
error is passed straight on, so these are gaps against documented behaviour. Deep inputs
are exposed to stack growth as well as slowness; this was not tested.

### The published numbers are out of date

[extended-results.md](../../bench/algorithms/extended-results.md) measured `4864440`.
For this input that revision takes 216 ms in C and 121–125 ms in Go. C has since improved
and Go has become about 2.3 times slower.

`bench/algorithms/laminar/mergesort.lm` also no longer builds. The checker reports
uncaught `DivisionByZero`, `IndexOutOfBounds`, `InvalidArrayLength` and `IoError`. The
measurements above wrapped the main block:

```lm
fn run() { /* the old main block */ }
try { run() } catch { _ -> ([: (0, 0) :], -1) }
```

`test/algorithm-benchmarks.test.ts`, run alone at `9ab2f48`, has 4 passes and 9 failures.
The failures inspected were this same checker error. Only mergesort's native builds were
tried.

## Phase 0: a working baseline (simple, mostly done)

- Handle errors at the entry of each benchmark source. A failed run must still fail
  validation, as the `-1` digest above does.
- Get `test/algorithm-benchmarks.test.ts` passing again. Include it in the checks run for
  changes to the checker or error contracts.
- Add a mergesort-only run with enough batches that startup is a small share of the time.

Exit: all four mergesort builds run and validate from a clean checkout.

## Phase 1: loop throwing self calls (complex, partly done)

This is the largest gain for the least design work.

- In the shared pass, follow a final `result = t` back into the preceding `if` or `switch`,
  treating `t` as the result in each arm. Only do this when the copy is the sole use of `t`.
- Done in Go: recognise a self call followed by the pass-on test when the result is unit and
  unused. C still needs it for `merge`.
- Keep every current reason to leave a call alone: drops after the call, lens restoration,
  caught or converted errors, and in C, lenses on frame locals.

Tests, in `test/tail-calls.test.ts`: for C and Go, a throwing unit function and a throwing
function whose call sits under a nested `let` and `if`. Run each deeply enough to overflow
if it recursed. Assert the generated shape, that an error raised on a late iteration
arrives unchanged, and that ineligible calls stay calls.

Expected from the ablations: C near 55 ms once `merge` and `recordDigest` loop. Go near
146 ms or better; only `merge` and `copyRange` were hand-looped.

## Phase 2: direct element access (complex)

This is mainly for Go.

Today `v[i]` becomes: build a vector lens, call a helper that returns
`(lens, error, failed)`, test `restore`, and often copy the element and write it back
unchanged. `key(~a[i])` also copies both tuple fields into backing storage and rebuilds the
tuple after the call.

- When the focus is a vector element or field with no producer, restoration or escaping
  use, lower it to a bounds check and an address. Build the error value only on the cold
  path.
- Lower a read (`dup(~v[i])`) to a load, with no write-back.
- Decide this in a shared lowering step if the IR still has the information there, so C
  and Go agree.
- Treat the scattered lens passed to `key` as a separate, later step. It crosses a call,
  so it involves the function's lens ABI.

Tests: the error payload and evaluation order are unchanged; failure on the second of two
live element lenses still restores the first; producer lenses, which do have cleanup, are
lowered as before.

Expected: Go from about 146 ms toward 90 ms. That ablation also removed the `key` lens, so
it includes the later step. Expect little change in C.

## Phase 3: measure again (simple)

- Rerun the extended mergesort rows and replace the stale figures.
- Profile what remains. In C, the best ablation was still 12–15 ms behind handwritten C,
  and **this gap is unexplained**. Candidates are the cost of calling `merge` once for each
  of the many short runs, outcome returns at that boundary, and array setup. Cursors in
  `merge` did not close it.
- Check sorted, reversed and duplicate-heavy inputs, and a size well above 512.

**Gate for phase 4:** build iterators for speed only if a hand-written prototype on top of
phases 1 and 2 gains at least 10% on a mergesort kernel in C or Go. Present evidence is
below that. Building them for readability is a separate decision.

## Phase 4: borrowed cursors (complex)

### What the language prevents today

- A lens is exclusive. [Read-only lenses](../done/readonly-lenses-plan.md) will allow overlapping views of a
  shared value, but borrows of mutable storage stay exclusive.
- Two views of one vector cannot be live together, even if their ranges are disjoint. So a
  merge cannot hold a view of each run in `a`.
- A view cannot be stored in a value, so a library cannot define an iterator record that
  holds one.
- A view cannot be replaced, so it cannot be narrowed from the front to advance it.
- Each view allocates a small header in C. That is too costly to do for every short run.

### Proposed shape

A cursor is a built-in, second-class borrow: a position and an end over one vector's
storage. It follows the lens rules for lifetime, capture and return. Names here are
provisional.

| Operation | Meaning |
| --- | --- |
| `cursor(start, end, ~v)` | a lens on a cursor over `[start, end)`; bounds are checked here |
| `splitCursors(start, mid, end, ~v)` | two cursors, over `[start, mid)` and `[mid, end)`, from one borrow of `v` |
| `atEnd(~c)` | whether no elements remain |
| `peek(~c)` | a lens on the current element; `IndexOutOfBounds` at the end |
| `advance(~c)` | moves forward one element; `IndexOutOfBounds` at the end |

```lm
fn merge(~left, ~right, ~out) {
    if atEnd(~out) then () else {
        if atEnd(~right) || (!atEnd(~left) && key(~peek(~left)) <= key(~peek(~right))) then {
            peek(~out) := dup(~peek(~left))
            advance(~left)
            ()
        } else {
            peek(~out) := dup(~peek(~right))
            advance(~right)
            ()
        }
        advance(~out)
        merge(~left, ~right, ~out)
    }
}
```

The example has not been parsed or checked.

- **Disjointness comes from construction.** `splitCursors` creates both halves in one
  operation, so the checker needs no proof that two index ranges are disjoint. `v` stays
  borrowed while either cursor lives.
- **No copying and no allocation.** A cursor is a pointer and an end, or a Go slice.
- **Safety.** `peek` and `advance` stay checked. The backend or target compiler may remove
  a check that an `atEnd` test already covers; do not rely on that without measuring.
- **Element lenses.** While a lens from `peek` is live, its cursor cannot advance.
- **Loops.** Forwarding `~` cursor parameters in a self call must still become a loop.

Alternatives:

| Option | For | Against |
| --- | --- | --- |
| Disjoint views only (`splitAt` returns two views) | smaller addition; helps in-place quicksort and fork/join too | keeps index arithmetic; is not an iterator |
| A `mergeInto` primitive | fast and simple | covers one algorithm, and the benchmark would stop measuring Laminar code |
| User-defined iterators with borrows in records | general | needs borrows stored in types, a much larger change to the ownership rules |

If the gate is not met but disjoint runs would still be useful, do the first option alone.
It is the part [concurrency.md](../done/concurrency.md) option D would also need.

### Steps, if chosen

1. Settle the names and rules above, including how `splitCursors` returns two lenses.
2. Checker, with rejection tests: using `v` while a cursor lives, escape, capture, and
   advancing under a live `peek`.
3. Reference evaluator and typed IR, with verifier rules.
4. C and Go lowering with no header allocation.
5. A cursor mergesort as a **second** benchmark source. Keep the indexed one, so the
   comparison stays visible.

## Open questions

- Is the goal only benchmark speed? If so, stop after phase 3. If it is also nicer merge
  and scan code, phase 4 can be judged on that.
- Should `Vector` copies get a bulk operation? Replacing the copy loop with `memcpy` gained
  very little here.
