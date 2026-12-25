# Borrow shared parameters

Status: complete (2026-12-25); phases 1–5 are done, and the results are in phase 5. It covers item 7, "Move at last use", of the
[performance review](../spikes/performance-architecture-review.md) and the rest of blocker 3 in the
[self-hosting research](../spikes/self-hosting.md).

## Outcome

Passing, matching and returning immutable values stops costing a reference count per step in C, and a
deep copy per step in direct Wasm. No source changes are needed. Go and TypeScript output keeps its behavior.

Done when:

- `docs/spikes/self-hosting/hm.lm` takes at most 0.8× its time before this plan in C;
- `list.lm` builds and sums 200,000 elements in an 8 MB stack;
- building a list with an accumulator in direct Wasm uses memory in proportion to its length.

## Today

A plain parameter is shared: immutable, and readable any number of times. The caller nevertheless gives
the callee a reference of its own. For

```lm
fn look(xs: List(Int)) { match xs {
    [] -> 0
    [x, ...t] -> x + look(t)
} }
```

the optimized IR was, in outline, before phase 1:

```text
fn look($p0) {
    %1 = copy-read $p0            // add a reference in C, clone in Wasm
    %2 = case %1 { cons($p1, $p2) -> {
        %6 = copy-read $p2        // and again, for the call
        %7 = call look(%6)
        ... cleanup { drop $p1, drop $p2 }
    } }
    cleanup { drop $p0 }
}
```

So each step adds and drops several references, copies the matched cell's fields out of its box, and
leaves work after the call, which keeps it from becoming a loop.

`mut` parameters are moved and `~` parameters are pointers. Neither has this cost, and neither changes.

### What it is worth

Hand-edited C for `hm.lm`, giving the same digest and freeing everything it allocated:

| Per iteration | Before the block pool | With a prototype of the pool |
| --- | ---: | ---: |
| Generated code | 28 ms | 14 ms |
| Shared parameters borrowed, fields read in place, some last uses moved | 26 ms | 10 ms |

The gain is about a quarter now that allocation is cheaper. The parts were not measured separately.

Rewriting `hm.lm` with `~` parameters is not a substitute. The best version ran 26% fewer instructions, but took
about 12% longer. I did not find out why.

## Design decisions

- **The types decide.** Every parameter whose mode is `shared` is borrowed. No analysis is needed for
  correctness: a function that stores, returns or captures one adds a reference at that point. Nothing can
  write to the value, and the caller keeps it alive until the call returns or throws.
- **One convention for every Laminar function.** The mode is part of a function's type, so calls through
  function values, closures and evidence use the same rule as direct calls. Phase 4 lets a direct call differ, where
  the function it names says so.
- **The caller ends temporaries.** A fresh value passed to a shared parameter is dropped by the caller after
  the call, and by the call's `unwind` steps if it throws. `discard` already expresses that.
- **Say it in the IR.** Add `borrow-read` to the typed IR, for specialized programs: the value in a place, without a reference of its
  own. Backends lower it to the place itself. `copy-read` keeps its meaning. Hiding the rule in the C
  backend would be less work, but the verifier could not check it and Wasm could not share it.
- **Borrow after specialization.** The generic optimized IR never contains `borrow-read`. `linear` lowers from
  it and has to consume each value once, so it would need the removed drops back. TypeScript lowers from it
  too, and reading a shared value there is already an alias. Specialization also settles which types are
  scalars and erases structural unions and record patterns, so more matches qualify.
- **Handing over is an optimization, for direct calls only.** See phase 4. When unsure, borrow. The analysis only chooses
  who holds a reference, and is never needed for correctness: handing over a parameter that is not kept costs a
  reference, and the verifiers reject a call and a function that disagree.
- **Natives keep taking ownership** at first. Their wrappers are written that way, and few are hot.
- **Values may live longer.** Today a callee can free a list as it walks it, if it holds the only reference.
  When borrowed, the whole list lives until the call returns. Phase 4 restores this where it matters most.

### Effect on owned box reuse

[Owned box reuse](../plans/owned-box-reuse.md) rewrites a box in place when a consuming match holds its only
reference. Its example, `fn incr(xs)`, takes a shared parameter, so phase 2 alone would mean it is never
unique. Phase 4 therefore hands over parameters that a match takes apart to rebuild, if a call may pass the only
reference. Its tests have the `incr` example.

## Rules for `borrow-read`

The typed verifier enforces these on the specialized program. The concrete verifier compares the concrete IR
with that program, instruction by instruction:

1. The place must be a shared binding: a parameter, a local, a capture, or a binding made by a borrowed match.
2. The place may not be moved, dropped or assigned while the borrowed value can still be used.
3. The value may be a `case` subject, an argument at a shared position, or the operand of a read. It may not be
   constructed into a value, returned, thrown, captured or put in a `mut` place. Those need `copy-read`.
4. A `case` on a borrowed value binds borrowed places. Their blocks do not drop them.
5. A shared parameter's place is never dropped by its function.

## Phases

### Phase 1: read in place when matching (complex) — complete

- Add `borrow-read` to the typed IR's instruction set, its printers, walkers and verifier, and to
  `src/eval-typed.ts`, which must treat it as a plain read.
- After specialization, turn the `copy-read` that feeds a `case` into a `borrow-read`, and remove the arm's
  drops of what it binds. Leave it alone if an arm assigns or moves out of a binding.
- In C, bind the arm's places to the fields inside the box, in place of the `unique_context` copy in
  `bind` (`src/backends/c/lower/projections.ts`). In Wasm, load them without `clone`.
- Go and TypeScript lower `borrow-read` as they do `copy-read`.

Exit: `look` above has one `retain` per step in C, for its call. Results match the reference on the shared
corpus with the sanitizers on.

What later phases need to know:

- `borrowProgramMatches` (`src/optimized-ir/borrow.ts`) runs last in `specializeOptimizedProgram`.
  `printOptimizedProgram` therefore does not show its work: print the specialized or concrete program.
- It borrows when a `case` directly follows the `copy-read` that feeds it and nothing else uses the value. A
  match keeps its copy if it gives a lens, if a pattern converts or collects what it binds (`others`, a
  record's rest), or if an arm moves, writes, drops in part or lends for writing the matched place or a binding.
- In the verifier, `State.borrows` holds each live borrow and what was bound from it. `take` rejects a borrowed
  value anywhere but in a `case`: phase 2 widens that for arguments at shared positions. `unborrowed` rejects a
  move, write or drop of a borrowed place. While a throw unwinds, dropping the place ends the borrows made
  since the handler was entered, and with them the bindings.
- C and Wasm keep the ids of borrowed values in `FunctionState.borrowed`. C binds with `bindInPlace`, so an arm's
  place can be a field of a box: it is only valid while the matched place keeps that box.
- Matching a tuple made for the match, as in `match (a, b)`, still copies, since its parts are stored in the
  tuple. `unify` in `hm.lm` does this. Taking such a match apart would let each part be borrowed.

Measured: `look(build(3))` went from 7 retains and 10 releases to 2 and 5, and a match inside a match on four
elements from 8 and 12 to 1 and 5. `hm.lm` for input 45 took 0.58 s of CPU time, from 0.64 s (median of 25). For input
20 it ran 14% fewer instructions. In Wasm, `look(build(200))` allocated 0.69 MB in all, from 1.33 MB. It
still grows with the square of the length, because each call clones its argument until phase 2.

### Phase 2: borrow shared parameters (complex) — complete

- Remove `drop-place` for shared parameters from function cleanups and unwinds, and pass `borrow-read` values
  at shared positions.
- Drop temporaries in the caller, after the call and in its `unwind`. Cover an owned value given to a shared
  parameter, which is a temporary too.
- Mark the convention on `ConcreteABI` parameters, so that `verify-concrete.ts` can compare caller, callee and
  wrapper. Bump the ABI and cache versions.
- Adapt everything that calls a Laminar function or is called as one: native and host wrappers, closure
  entries, evidence, task spawns, platform entries (`boundary-marshal.ts`) and C library exports
  (`exports.ts`). An export still takes ownership from C, so its wrapper drops after the call.

All of this has to land together, since a mixed convention leaks or frees twice.

Exit: `look` has no retain or release in C and compiles without cleanup after the call. The boundary
conformance tests pass with the block pool both off and on.

What later phases need to know:

- `borrowSharedParameters` (`src/optimized-ir/borrow.ts`) runs at the end of every specialization, with the
  passes on or off, and sets `TypedProgram.borrowsShared`. The verifiers require it.
- `borrowedArguments` (`src/typed-ir/place-semantics.ts`) is the only place that decides which arguments a function
  type borrows: each one whose mode is `shared`. There are two exceptions, which also follow from the type. Values
  that copy freely (numbers, booleans and tuples of them) have nothing to borrow. A function that gives a
  lens owns its arguments, because what the lens does when it ends may still read them after the function returns.
- A caller lends a place it reads right before the call, if nothing changes the place in between and no lens
  given to the call can reach it. It binds any other argument to a place of its own, in a `scope` around the
  call, whose cleanup drops it. The call's `unwind` drops it if the call throws.
- An adapter that the compiler makes, for dependencies or errors, moves its parameters into one call.
  `borrowCallArguments` lends those on. A new kind that does anything else with one is an internal error.
- `ConcreteABI.borrowed` has the lent arguments and is part of the ABI's key, and so of a hot slot's key: a
  function whose parameter changes to `mut` gets another slot.
- Native functions, hosted operations and spawned tasks still own their arguments. An `adapt-borrows` wrapper
  adds the references that they consume. It also drops what a caller gives up when a function that borrows is
  used where the type passes ownership. Phase 4's wrapper for function values can be of this kind.
- A self tail call that lends only what its caller lent it, or parts of that, is a loop in C now. One that lends a
  temporary is not, because of the drop after it. It was not a loop before either, since the callee dropped the
  parameter. In direct Wasm a drop frees nothing, so every self tail call still jumps.
- In direct Wasm each temporary takes 48 bytes for its place, which the arena keeps. Keeping a place that is only
  borrowed in a local would avoid this, as `eligibleScalarPlaces` does for numbers.

Measured, against phase 1: `hm.lm` for input 45 took 0.46 s of CPU time, from 0.55 s (median of 25), with the same peak
memory. For input 5 it ran 30% fewer instructions, with 0.34 million retains and 0.95 million releases, from 1.73
and 2.34 million. `lex.lm` did not change. `look(build(3))` has no retain and 3 releases, from 2 and 5. In Wasm,
`look(build(400))` allocated 0.10 MB in all, from 2.66 MB, and grows with the length now. Building a list
of 400 elements with a shared accumulator took 2.67 MB, from 5.21 MB, and still grows with its square, because each
step clones the accumulator to store it: that waits for phase 4.

### Phase 3: move at last use (complex) — complete

- When a `copy-read` of a whole, owned, uncaptured local is its last use on every path, make it a `move` and
  remove the later drop. Start from the backward liveness in `src/optimized-ir/permissions.ts`.
- Do straight-line code and `case` arms first, then calls that may throw: the `unwind` of any call after the
  move must no longer drop the place.
- Leave places with an open loan alone.

Exit: in `hm.lm`, `Ty.Fn(tx, r)` takes `tx` without a retain. Disposal counts match the reference.

What later phases need to know:

- `moveLastUses` (`src/optimized-ir/last-use.ts`) runs after both borrowing passes. A match or a call that lends
  a value costs nothing where the value is. Moving it first would give the call a temporary to drop, and
  make the match add a reference to each part.
- It moves a place that the function binds and drops, and otherwise only reads. It leaves out captures, borrowed
  parameters, parts bound by a borrowed match, and any place that a lens is or was of, even if the lens has ended.
  It also leaves out blocks and functions that give a lens, since their cleanup runs when the lens ends.
- Only a read whose result is shared can become a move. An owned copy, from `dup`, may be written, and the place may
  hold a value that others hold too.
- A value stays where it is while a borrowed match looks into it, or a call borrows it. So `match xs {… -> xs}`
  still adds a reference. Phase 4 has to choose between borrowing and taking apart before this pass runs.
- When some arms of a `case` move a place, the others drop it at the end of their cleanup, newest place first. Those
  drops now come before the code after the `case`. No program can see that: a value that can be read twice
  holds no resource and no owned lens, so dropping it only frees memory.
- A throw before the move still drops the place, and a later one does not. The instruction that takes the value is
  after the move, so the value itself is then discarded or already given away, as for any other operand.
- Nothing outside a `try` is moved in its body or handler, because whether it was still there would depend on what threw.
  An arm that always throws still copies what is read after the `case`. Both could be improved.
- The typed verifier rejects a use after a move, a move of a borrowed place, and a missing drop. It allows a drop after a
  move, which does nothing: lowering leaves such drops after its own moves. This pass removes those of the places it
  moves. The concrete verifier rejects one that the typed program does not have.
- A known function that is moved out of its binding is still known, so calling it is a direct call now.

Measured, against phase 2: `infer` in `hm.lm` adds four references fewer, but `tx` and the others are nearly always type
variables, which have no box. So the 0.34 million retains and 0.95 million releases for input 5 did not change, and
it ran 0.5% fewer instructions. For input 45, CPU time was 0.40 s, from 0.43 s (median of 25), which is within the
noise, and peak memory was the same. `lex.lm` and `look(build(3))` did not change. A list of 400 built with
`let rest = build(n - 1)` and then `[n, ...rest]` has no retain and 400 releases in C, from 399 and 799. In
Wasm it allocated 0.12 MB in all, from 2.68 MB, and grows with the length now, because each step had cloned the rest.

### Phase 4: hand over parameters that are kept (complex) — complete

- For each function, mark a shared parameter `handed` if every path that returns stores or returns it, or if a match
  takes it apart to rebuild the same type. Passing it to a handed parameter keeps it too.
- Direct calls to it pass a reference. The callee drops or moves it, as `mut` parameters do now.
- Function values keep the borrowed convention, through a wrapper that adds the reference.

This is what turns `build(n - 1, [n, ...acc])` into a loop: with a borrowed `acc`, the caller would have to
drop the new list after the call.

Exit: `list.lm` runs in the default stack, and `build` compiles to a loop in C with no retain. Both need the optimization
passes, so `--optimize` in the CLI.

Decisions:

- `handParameters` (`src/optimized-ir/handed.ts`) runs before the borrowing passes. It sets `handed` on the function and on
  each direct call to it. Everything later reads the marks: `borrowedParameters` for a function, `borrowedArguments` and
  `lentArguments` for a call. The typed verifier compares each call with the function it names, and the concrete one
  compares the ABIs, whose `borrowed` leaves out what is handed over.
- A wrong mark is safe. With every candidate marked, and with a random half of them, the corpus and the random programs
  still agreed with the reference, under the sanitizers in C.
- It starts from everything handed over and takes back what turns out not to be kept, until nothing changes. Starting from
  borrowed, as first planned, never marks a function that passes its accumulator to itself. Each step only looks again at
  the callers of what was taken back.
- Rebuilding counts only if some call may pass the only reference: a value just made, perhaps by way of other handed
  parameters. Taking apart a list that others hold adds a reference to each part, and made `incr` and `append` on such
  lists 16% to 17% slower. A function that gets both kinds of list still pays this for the shared ones.
- Text built from a parameter keeps it only if the text goes to a handed parameter, as in `join(n - 1, "${acc}${n}")`.
  Otherwise it only looks at its parts.
- Paths that throw or never return do not count. There the function drops what it still holds. A parameter whose last use
  is in a `try` or its handler is lent, as in phase 3. So is one that a closure captures, because its capture takes an
  owned value.
- Only a function that a definition makes, and that some call names, is handed anything. Local closures, roots (entries and
  exports), hosted callbacks and tasks keep the borrowed convention.

What later phases need to know:

- Hot builds always lend (`lendsAlways`, set in `compileBoundary`). The convention is part of a slot's key, and an edit of a
  body must not change it. So a program run with `--hot-reload` keeps the stack use and copies of phase 3.
- Unoptimized builds hand over nothing either, so `list.lm` still overflows the stack without `--optimize`.
- A call that is only found to be direct after this pass lends, and its `adapt-borrows` wrapper adds the reference.
- For [owned box reuse](../plans/owned-box-reuse.md): a handed parameter still has mode `shared`, and others may hold the value. C has to
  test for the only reference at run time, as `unique_context` does. Go cannot, so handing over does not make reuse
  safe there. A match that takes its value apart is a `case` on a `move`, not on a `borrow-read`.
- `incr` itself is not a loop, since it builds the cell after its call. Long lists still use stack.

Measured, against phase 3, with CPU times as medians of 15 or 25 runs. `list.lm` crashed in an 8 MB stack and now runs in
it. With an unlimited stack it took 12 ms and 20 MB before, and takes 4 ms and 14 MB now. Small programs written for
this phase, in C:

| Program | Before | After |
| --- | ---: | ---: |
| `incr` 3,000 times over a list of 5,000 | 224 ms, 462 MB | 57 ms, 14 MB |
| 100 trees of 3,000 inserts each | 174 ms, 14 MB | 39 ms, 14 MB |
| Text that grows in an accumulator, 15,000 steps | 172 ms, 493 MB | 23 ms, 14 MB |
| `incr` or `append` on a list that is kept | 91 ms | 91 ms |

Building a list with an accumulator in direct Wasm, as MiB of its arena:

| List length | 250 | 500 | 1,000 | 2,000 | 200,000 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Before | 1.0 | 3.9 | 15.5 | 61.6 | traps |
| After | 0.05 | 0.09 | 0.18 | 0.37 | 36.6 |

The C for `hm.lm`, `lex.lm`, `map.lm` and every program in `bench/algorithms` is the same, byte for byte, since nothing in
them is handed over. (Compare output made in one folder: generated names depend on the path of the source.) So `hm.lm` still has 0.34 million retains and 0.95 million releases for input 5. The pass took 5 ms
for `hm.lm`, and about 70 ms for a chain of 1,000 functions.

### Phase 5: measure and document (simple) — complete

- Run `docs/spikes/self-hosting/measure.py` and the `avl-tree`, `hash-map` and `mergesort` benchmarks in C before
  and after. Measure peak memory too, because values may live longer.
- Run the Wasm list-building sizes from the performance review (250 to 2,000 elements).
- Update the self-tail-call section of [compiler.md](compiler.md), the self-hosting research and the
  performance review.

Measured on a 4-core Intel Xeon at 2.30 GHz with 15 GB of RAM, Linux, Bun 1.4.5, clang 18.1.3 and Go 1.27.5. "Before"
is `b0785b6`, the commit before phase 1, and "after" is `632d112`. Every C program is built with `--optimize`. CPU
time is the process's user plus system time. Each comparison alternates the two builds run by run, so host drift
affects both, and the figures are medians of the runs given. Peak memory is the largest resident set of a run.

| Program and measure | Input | Before | After | After / before |
| --- | --- | ---: | ---: | ---: |
| `hm.lm` in C, CPU seconds (25 runs) | 45 | 0.559 | 0.394 | 0.70 |
| `hm.lm` in C, peak MB | 45 | 335.7 | 335.7 | same |
| `hm.lm` in C, ms per iteration (`measure.py`) | 5 and 45 | 11.3 | 8.0 | 0.71 |
| `lex.lm` in C, CPU seconds (25 runs) | 20, one shared file | 0.209 | 0.215 | 1.03 |
| `lex.lm` in C, peak MB | 20, one shared file | 34.5 | 34.5 | same |
| `lex.lm` in Go, CPU seconds (15 runs) | 20, one shared file | 3.35 | 3.25 | 0.97 |
| `list.lm` in C, default 8 MB stack | 1 | segfault (139) | exits 0 | |
| `list.lm` in C, CPU ms (11 runs) | 1 | not run | 5.4 | |
| `list.lm` in C, peak MB | 1 | not run | 10.5 | |
| `avl-tree` in C, CPU seconds (21 runs) | 2,000 ops, 100 batches | 0.0908 | 0.0905 | 1.00 |
| `hash-map` in C, CPU seconds (21 runs) | 2,000 ops, 1,000 batches | 0.0586 | 0.0602 | 1.03 |
| `mergesort` in C, CPU seconds (21 runs) | 2,000 values, 500 batches | 0.0777 | 0.0785 | 1.01 |
| `avl-tree`, `hash-map`, `mergesort` in C, peak MB | as above | 10.4 | 10.4 | same |

Each program prints the same output before and after: the benchmarks by digest, and `hm.lm` and `lex.lm` by the
digests the timing runs compared.

`measure.py` gives these figures, one run in each tree. Its inputs differ, since the set of `.lm` files differs
between the trees, so its `lex` figures compare only within a run. Native `lex` went from 9.6 to 10.4 ms per
iteration, and Go `lex` from 110.5 to 154.8 ms. With one input file, the Go figure did not repeat (the table's
`lex.lm` Go row), so it is probably noise: `measure.py` takes the median of seven runs per point. Its C emission went from 1.1 to 1.2 s, 2.5 to 2.7 s and
7.9 to 8.3 s for 90, 348 and 1,380 lines. That is 5 to 9% slower, from one run each, and I did not look into it.

The Wasm list-building figures are the phase 4 table, reused and not measured again. Its "before" column is the
phase 3 tree, not `b0785b6`.

Against the three goals in "Outcome":

- `hm.lm` takes 0.70 of its time before the plan in C (CPU, 25 runs), and 0.71 in `measure.py`. Met.
- `list.lm` builds and sums 200,000 elements in an 8 MB stack and prints 20000100000, which is right, and exits 0.
  Met with `--optimize`.
- Building a list with an accumulator in direct Wasm uses memory in proportion to its length: 0.05, 0.09, 0.18 and
  0.37 MiB at 250, 500, 1,000 and 2,000 elements, and 36.6 MiB at 200,000. Met.

Two facts to keep in mind:

- These gains need `--optimize`. Without it, `list.lm` still overflows the 8 MB stack (segfault, measured), because
  no parameter is handed over.
- Builds with `--hot-reload` never hand parameters over, so they keep the stack use and copies of phase 3. A
  `run --hot-reload --target native --optimize` of `list.lm` exits with status 139.

## Tests

- **Counts, not timings.** Assert retains, releases and live blocks for small programs. The
  [allocation counters plan](../plans/allocation-counters-plan.md), phase 1, provides these and should land first.
- **Under the sanitizers,** in `test/`, for C, with the reference as the expected result:
  - a parameter returned, stored in two values, or captured by a closure that outlives the call;
  - a temporary argument, and an owned one, to a call that returns and to one that throws;
  - a throw between a value's last use and the end of its scope;
  - the same value passed twice to one call;
  - calls through a closure, a method, evidence and a hosted operation.
- **Forged IR.** The verifier rejects a borrowed value that is returned, stored, or used after its place is
  dropped, and a caller and callee that disagree about a parameter.
- **Random programs.** Run the differential tests in `test/extended` for C and Wasm.

## Risks

- **Phase 2 is large.** Every wrapper must agree at once. Count the affected call sites before starting, and split off
  any wrapper kind that can switch to an adapter first.
- **Memory use can rise** where a value is borrowed that its callee could have freed, as described above.
- **Code that observes disposal.** The reference evaluator checks disposal counts. Where an order change is
  visible only in debug facts, update the expected facts. If a program's own output could change, stop and
  reconsider.
