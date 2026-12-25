# Lenses as pointers on TypeScript

Status: complete, except for two limits left by phase 5. Written 2026-12-25 against `e9340574`. Very long list constants, and
long lists in debug builds, are still slow or fail, for reasons outside this plan. See the result of phase 5.

## Goal

A lens on TypeScript should be a pointer: an object and the slot in it that the lens is of. Reading looks at
the slot and writing assigns it. Laminar's checker already guarantees what makes this safe, so nothing should
be rebuilt when a lens ends.

Today a write through a path copies every object along it (`setPath` in `src/backends/ts/runtime.ts`), and a
match through a lens copies the case's fields out and builds a new cell when the arm ends. This was chosen in
the [TypeScript codegen plan](ts-codegen-plan.md) ("writes through a projection rebuild the immutable
values along the path"). The same plan makes vectors mutate in place, because "ownership makes mutation safe".
That argument holds for records, tuples and tagged values too.

## Evidence

Toggling the middle item of a 1,000-item list, 1,001 times. Whole-process time with startup, median of three,
`--optimize`, Node 22.24 on a 4-core cloud container. All rows but the first are hand edits to the generated
JavaScript, so they show what is possible, not what the compiler will reach. Every row printed the same result.

| Version                                           |    ms |
| ------------------------------------------------- | ----: |
| Generated today                                   | 2,886 |
| Lens details kept on the lens, not in a `WeakMap` |   750 |
| The same, without an unused borrow per item       |   574 |
| Lenses that are an object and a slot              |   100 |
| A plain loop that writes into the cells           |    80 |

Rebuilding the list from shared values takes 71 ms for 1,000 toggles.

Reading 1,000 items through a `~List(Item)`, 1,000 times:

| Version                                      |    ms |
| -------------------------------------------- | ----: |
| Generated today                              | 5,436 |
| No `WeakMap`, unused borrow or cleanup stack |   332 |
| Lenses that are an object and a slot         |    59 |
| The list passed as a plain value             |    51 |

In a profile of the first program, garbage collection was 55% and `borrow` 23%. `borrow` puts every reborrow in
a `WeakMap`, and a list walk does that twice per item.

## Why it is safe

- **One owner.** Shared data cannot become `mut` without a `dup` (`shared-into-mut`), and `dup` copies deeply.
  A shared value cannot be lent to a writable lens (`plain-lens`).
- **No other reader.** While a writable lens is live its source cannot be used (`alias-conflict`), so no other
  pointer can be left aimed at an object that was replaced. One case is not covered, as phase 3 found: a place
  lent as an argument, or assigned to, may have its root replaced by a _later_ argument or by the right side,
  as in `f(~p.a.b, { p := {...}; 3 })`. The backend therefore makes the pointer where it is used.
- **No rollback.** Writes made before a `throw` stay. The reference evaluator confirms it, so no old value has
  to survive.

`src/backends/ts/views.ts` says otherwise: "Owning a language place does not prove private ownership of its JS
object." That is a statement about what the _backend_ shares, not the language. Phase 1 checks it.

**A first check already ran.** On 2026-12-25, `setPath` was changed to assign in place, with nothing else
altered. The whole TypeScript corpus still matched the reference (`phase6-corpus`, ten batches of up to 100
programs), and so did `phase4` to `phase6`, `runtime-spec`, `record-defaults`, `vector-reads`,
`vector-access`, `shared-reads`, `retained-values` and `views`. One test failed, in ordinary and optimized
builds: "restores the lender of a shared view without disturbing aliases" in
`test/ts/retained-values-calls.test.ts`. There a _host_ lends an object, keeps a second reference to it, and
expects that one not to change. Decision 7 changes that rule. The check did not cover matches, which still
copied the cell's fields, or tasks.

## Design decisions

1. **A lens is an object and a key.** One small class, `Slot`, holds both, with `peek` and `replace`. Making a
   lens on `a.b.c` walks to `a.b` once and keeps it. The path is never walked again.
2. **A reborrow is the same pointer.** `~x` of a lens is passed on as it is. There is no table of references.
3. **A plain pointer has nothing to finish.** Only computed lenses (`~{ ... }`), slices and owned lenses run
   code when they end. The caller already finishes borrowed arguments and the callee owned ones, so that rule
   stays.
4. **Matching through a lens points into the matched object.** In `[item, ...rest]`, `item` is slot 0 of the
   cell and `rest` is slot 1. Nothing is copied out and nothing is put back.
5. **Reshaping still builds a value.** An arm may leave a different case or type than it matched. That writes
   one new value to the slot that held the old one. `FocusFact.identityShaped` already tells the two apart.
6. **A read-only lens is the same pointer.** `~A` and `mut ~A` look alike at run time, and the checker is what
   stops a write through `~A`. So a function that takes `~A` can stand where one taking `mut ~A` is wanted, with
   no conversion. Passing `~A` as a plain value would need one, and gains almost nothing (see the second table).
7. **Hosts follow Laminar's rules.** A host that lends a `mut` lens must expect the value to be mutated, and may
   lend only what it owns. This changes behavior for ABI 3 hosts, and there is no compatibility mode:
    - After `values.finish(place)`, the object that was lent has been changed. Today it is usually left as it was.
    - A host that keeps old models, for undo or to compare with the new one, has to copy them first.
    - A host cannot lend a _shared_ value, because parts of it may be held elsewhere, for example in a view. An
      entry whose result will be lent should return `mut Model`.
    - The declarations cannot enforce this, so debug builds freeze the shared values they hand to a host. A
      wrong write then fails at once.
8. **Debug builds use pointers too.** They keep their fullness and restoration checks, but not a second
   representation of lenses.

Out of scope: C, Go and Wasm, the `linear`/`js` backend, and flattening a lens into two arguments to avoid
allocating it. The 100 ms row still allocates one per step, so measure before considering that.

## Phases

### Phase 1: tests, counts and the sharing audit (simple)

Status: complete

- Add `test/ts/pointer-lenses.test.ts`, comparing with the reference evaluator, in ordinary, optimized and debug
  builds. Keep a value and change its source through each of: a `dup`, a frozen binding, a record spread, a
  closure capture, a list tail, a nested record, a constant, a swap, and a value caught from an error.
- Add the two programs above to a measurement helper like `test/ts/measure-vector-reads.ts`. Report time, and
  counts of `borrow`, `project`, `setPath` and cells built. Don't assert on time.
- List each place where the backend reuses an object without copying it: shared reads in
  `lower/lenses.ts`, constants in `lower/assemble.ts`, `src/optimized-ir/copy-read.ts`, and the boundary code.
  Record in this plan why each one is safe, or add a failing test.

**Done when** the tests pass on the current compiler and the audit is written here.

**Result.** `test/ts/pointer-lenses.test.ts` has one test per program, and each runs in ordinary, optimized and debug builds, in Bun and Node, against the reference evaluator. The programs are the listed cases, a constant read twice around a mutated copy, toggling items through a match (also inside a closure), and a throw midway through a match through a lens. Each case that writes a record field is written two ways: through a `mut ~` parameter (`setB(~src)`), and directly (`src.a.b := 9`). The list and toggling cases write through a match. All 23 tests pass on the unchanged compiler. Nothing in `src/` changed.

**Sabotage check.** `setPath` was made to assign in place, and `copy` was made to return its argument. Each change was reverted from `HEAD` after its run.

| Configuration                                       | Failing tests                                                                                                                                                                                         |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setPath` assigns in place, `copy` intact           | none                                                                                                                                                                                                  |
| `copy` returns its argument, `setPath` still copies | none                                                                                                                                                                                                  |
| both                                                | 12: each direct write of dup, frozen binding, record spread, closure capture, nested record, constant, constant used twice and caught error; list tail; toggling; toggling in a closure; throw midway |

Three things do not fail under both changes, and each has a reason:

- The lens-parameter variants (`setB(~src)`) pass because the call site first rebuilds the lent record (`materialize`, then `replace`, in `lower/calls.ts` and `lower/lenses.ts`). The callee's `setPath` then writes into a fresh copy. Phase 3 removes that step, so these variants should become alias-sensitive then.
- The swap case cannot form an alias: `:=` returns the old object, and the write goes to the new one. It still guards the returned value, which a wrong implementation would get wrong.
- Writes that replace a list cell (`item := ...` on a list element) do not mutate objects, so they are not alias-sensitive. The throw case therefore writes a record field.

**Measurements.** `bun test/ts/measure-pointer-lenses.ts` runs the two programs with the optimizer on. Each is run in three fresh processes, and the median is shown. Timings are observations only, and the counts are from the generated module.

| Program                                             | in-process ms | wall ms |  `borrow` | `project` | `setPath` |   cells |
| --------------------------------------------------- | ------------: | ------: | --------: | --------: | --------: | ------: |
| Toggle the middle of 1,000 items, 1,001 times       |         2,243 |   2,257 | 1,006,005 | 1,507,505 | 2,507,505 | 502,501 |
| Read 1,000 items through `~List(Item)`, 1,000 times |         2,970 |   2,991 | 2,003,000 | 3,003,000 |         0 |   1,000 |

Cells are `{tag:"cons", ...}` literals built by generated code, including the ones built when a match writes back. In the read program the 1,000 are the list built before the reads.

### Sharing audit

Method. Every place in the backend and optimizer that hands out or keeps a JS object without copying was read, and checked against the rule that matters once writes mutate in place: an object may be written only through the single owner that holds it, and no other live reference may see the write. The checker gives three facts the audit relies on:

- A shared value cannot initialize `mut` storage, and cannot sit inside an owned aggregate. Probes on 2026-12-25 were all rejected with "A plain (shared) value cannot initialize a `mut` binding": `let mut w = {inner: s}`, `let mut w = (s, 0)`, `Box(s)`, `{xs: s}`, and a constant in the first position.
- An owned value becomes shared only by a consuming move, which leaves its slot empty.
- A shared value becomes owned only by `dup`, which copies.

Entries. Each is safe, unless marked otherwise.

1. `lower/lenses.ts` `lowerRead`, a shared `copy-read` or `scalar-read`: `rt.scalarRead` returns the object. Safe: the value is shared, so by the facts above it shares no object with owned storage, and it is never written. Only a non-shared `copy-read` copies (`rt.copy`). Covered by `test/ts/shared-reads.test.ts` and the `dup` cases.
2. `src/optimized-ir/copy-read.ts` `rewriteRoot`: a `dup` is turned into `scalar-read` only when its type is a scalar (`src/scalars.ts`: Int, Float, Char, U8, U32, U64, Bool, String), and those are immutable. Other copies keep the `copy` instance. `retireReadLoans` removes loans and never a copy. Safe.
3. `lower/lenses.ts` `copyThroughLens`: `rt.copy(rt.read(adapter))`. Safe.
4. `lower/assemble.ts` `permanent` and `freezeConstant`: a constant is built once and deep-frozen in every build, and every read returns that object. Safe: a constant cannot enter owned storage (probe 3 above), and `dup(k)` copies. A missing copy shows up as a JavaScript TypeError on the frozen object, not as silent aliasing. Phase 2 must keep the freeze.
5. `lower/exports.ts:270`: a constant export is copied. A program result is returned as the built object, which nothing else holds. Safe.
6. `lower/places.ts` `materialize`, used at `lower/calls.ts:122` and `lower/lenses.ts:118`: rebuilds record and tuple shapes, and passes lists, vectors and tagged values through unchanged. Safe with in-place writes, since the lent object has one owner. This is the copy that protects lens-parameter writes today (see above). Phase 3 must account for it.
7. `lower/lenses.ts:45` (take-out): `rt.getPath` followed by `rt.setPath(root, at, EMPTY)`. Safe: the moved object has no other holder.
8. `runtime.ts` `project`, `borrow`, `setPath`: `project.replace` rebuilds the parent through `setPath`. In-place writes make the parent the owner's object, which is the intended change. Safe, given entries 1 to 3.
9. `runtime.ts` `swap`, `logical`, `recordRest`: `logical` and `recordRest` rebuild only the top level with `Object.fromEntries`, and share the nested objects with a value that was moved out or consumed. Safe. Not tested directly.
10. `runtime.ts` `Vector.array` copies the initializer for each element. `Vector.swapElements` moves elements between slots, so none is duplicated. Safe.
11. `runtime.ts` `markReported` with a descriptor uses `Object.assign`, and is called only on freshly built aggregates in `aggregate.peek`. Safe.
12. Closures (`runtime.ts` `closure`, and `copy` through `clone`). An owned capture is moved, and a shared capture is a shared value. Cloning a closure copies its captures. Safe. Covered by the closure cases.
13. Functional match views (`src/backends/ts/views.ts` `focusBacking`, `lower/branches.ts`, `lower/patterns.ts`). Arm bindings are sub-objects of the matched cell, which is replaced when the arm ends, so the old cell is unreferenced after it. Safe, and this is why the toggle and throw cases pass with `setPath` in place. Phase 4 replaces this.
14. `lower/function.ts` fast readers (`fastReaderBody`) return only scalar fields, as `vector-access.ts` checks with `scalarCopyType`. Safe.
15. Hosts (`src/backends/ts/boundary-bindings.ts`, about line 200, "a direct read, no copy", and about line 510, `values.borrow` "holds the very value (no copy)"). A host that is lent a place receives the object itself. A host that keeps the object before the call sees the program's writes. **Needs a fix in phase 2**, under decision 7 (a host lends only what it owns, and must copy anything it keeps). The failing test is `test/ts/retained-values-calls.test.ts`, "restores the lender of a shared view without disturbing aliases", in both `optimize: true` and `optimize: false`. Confirmed in phase 1: with `setPath` in place and `copy` intact, those two tests fail and the other 124 tests in that file pass.
16. Hosts, adopted arrays (`boundary-bindings.ts` about line 506): a `Vector` built over a host array adopts the array without a copy, and its documentation tells the host not to use the array afterwards. **Needs a decision in phase 2**, either to keep the documented transfer or to copy. No test was written in phase 1, because it needs host code that the existing fixtures do not provide. A host that keeps the array is misusing it as documented, but a test should be added before phase 2 changes anything here.
17. `copyFromUint8Array` and `copyToUint8Array` copy. Safe.

Not audited in phase 1: channel messages (`Channel` values are shared handles by design), and C, Go, Wasm and the `linear`/`js` backend, which are out of scope.

### Phase 2: write in place (simple)

Status: complete

- Make `setPath` assign instead of copying. Everything else stays, so this is a small change with the full
  meaning of the new rule.
- Fix whatever phase 1 found, by adding the missing copy where the sharing happens.
- Apply decision 7: freeze shared results in debug builds, return `mut` from the example entries whose
  results are lent, and change the one test named above to expect the update.

**Done when** the phase 1 tests and the TypeScript corpus match the reference.

**Result.**

- `setPath` assigns in place and returns the same root; an empty path returns the replacement; `getPath`
  keeps its missing-storage trap. `Vector.put` and `append` now write the array before the holes set, so a
  write to a frozen vector changes nothing.
- The lender test is now "updates the lent value in place, so a host alias sees the update", and it expects
  the update in both optimize settings. No other test was weakened.
- **Debug freezing.** `__lm_ref_freeze` (`src/backends/ts/reference.ts`) freezes a value by its declared
  shape, so opaque parts (resources, functions, channels) are never touched. It is iterative along a list:
  the tail is a loop. It is called only in debug builds, for two routes: an export result whose declared
  mode is `shared` (`lower/exports.ts`), and a shared argument of a hosted operation (`lower/hosted.ts`). The
  shapes come from `referenceFreezeShapes` in `src/backends/ts/boundary.ts`. A vector is frozen with its array.
  Ordinary builds never freeze.
- **Not frozen: a lent place** (`~T`, read-only included). It can point at owned storage that the program writes
  after the call, so freezing it would break correct programs.
- **Examples and hosts.** No example host lends a value it got from an entry, so no entry needed to return
  `mut`. `retained-values` keeps no earlier state and `image-draw` and `worker-queue` pass only plain values
  and handles. `tea-ui` keeps its model after a rejected step, but the model is a shared parameter throughout
  (`update :: (Model, Msg) -> Model`), so the program never writes it and no copy is needed.
- **Probes.** These routes are all rejected by the checker as shared-into-mut (`shared-into-mut`):
  `let mut w = {...s, d: 5}` with `s` shared; `let mut w = id(s)` with `fn id(x) { x }`; `let mut p = pair(s)` with
  `fn pair(x) { (x, x) }`; and `let mut m = t` where `t` is the tail of a match on a shared list.
- **Audit additions.** Channels: `chanSend` moves an owned value into the channel and `chanRecv` hands it on
  without a copy, so the sender has no alias after the send, and a shared value is sent as shared. The
  `need`/`supply` path: `need` copies unless it asks for a shared value, and `enterNeed` stores the owned value
  once. Both are covered by two new cases in `test/ts/pointer-lenses.test.ts` (a channel value written by the
  receiver, and a dup of an injected dependency written), which match the reference in ordinary, optimized
  and debug builds. Nothing was changed for them.
- **Item 16 (host arrays adopted by a `Vector`).** Kept as the documented transfer. A test in
  `test/ts/retained-values-calls.test.ts` checks that `values.vector` keeps the host's array as its storage.
- **`views.ts`.** The comment now says that owning a place proves private ownership of its JS object, and
  why.
- **A second call of a `once` function.** The first call now moves the captured value out in place, so in an
  ordinary build a second call finds it empty and usually fails with a JS `TypeError`. Before, it happened to
  return a value. The `LmOnce` rule forbids the call and only debug builds promise to trap it, so
  `test/boundary/retained-values-conformance.test.ts` no longer asserts an outcome for ordinary builds.
- `bun run examples.sh` is stale: it names `examples/1-plain-fns.lm`, which does not exist (the file is under
  `examples/pure/`). The checked-in `examples/*.lm.ts` import the runtime rather than embedding it, so nothing
  checked in needed regenerating.
- Not covered by a test: the freezer over a list longer than the stack allows. The loop is iterative by
  construction, but no fixture returns a shared list.

### Phase 3: pointer lenses (complex)

Status: complete

- Add `Slot` to the runtime. Vector elements get their own version that calls `Vector.put`, without writing
  the vector back to its parent on every change.
- Emit it from `slot` in `lower/places.ts` and `lowerAcquire` in `lower/lenses.ts`. Pass existing lenses
  through on a reborrow.
- Delete `project`, `borrow`, the `WeakMap` and `setPath`.
- Stop preparing borrowed arguments (`materialize` followed by `replace`) and stop finishing plain pointers.

**Done when** none of the deleted helpers appear in generated code and the corpus still matches.

**Result.**

- **Pointers.** `Slot` holds an object and a key. `rt.slot(rt.getPath(p,["a"]),"b")` walks to the object once.
  `rt.cell` is a `Slot` into a one-item array. `ElementSlot` holds a vector and an index and writes with
  `Vector.put`; the vector is not written back to its parent, and nor is a slice's.
- **A whole local** has no object to point into. It is an `rt.ref`, two closures over the JavaScript variable.
  The other choice, a cell for each local that is lent, would make every other use of the local slower and
  harder to read. A lens on a _part_ of a local is a `Slot`.
- **When a pointer is made.** At the instruction that uses the lens, not where the source writes it
  (`BlockState.waiting` and `makeLenses` in `lower/instructions.ts`), because of the case described under "Why
  it is safe". The checker refuses the same thing for a computed lens, so only plain paths wait.
- **What needs a finish** is decided before any code is printed, in `lower/endings.ts`. Each lens is `none` (a
  plain pointer), `lent` (someone else's lens, passed on) or `ends` (a computed or owned lens, a slice, or an
  aggregate with one inside). Only `ends` gets a finish. A `lent` lens is wrapped in `rt.lent`, which leaves
  out the finish, only where the receiver would finish it: the result of a block or function, and a part of an
  aggregate that ends. Elsewhere it is passed as it is, since the checker does not let a borrowed lens be
  given to an owned parameter or a closure.
- **Lenses made of lenses.** `~(a, b)` and `Box(~x)` have no object. `peek` builds a temporary one, and a `Slot`
  into that would lose writes. `rt.part(lens, path)` asks the lens for its parts first. **Phase 4 has to do the
  same:** a match through an unknown lens cannot always point into `peek()`.
- **Vector holes.** A vector counts only its own empty elements. The debug fullness check looks inside the
  elements, so it finds a hole in a nested value that was made without telling the vectors around it.
  Vectors of scalars still answer from the count alone.
- **Functional match views** still copy the fields out, which phase 4 replaces. A write into one uses a `Slot`.
- `project`, `borrow`, the `references` table, `setPath`, and `materialize` with the preparation of arguments are
  gone from the runtime, the lowering and the checked-in examples.

**Sabotage.** With `copy` returning everything but closures as it is, 24 of the 39 tests in
`test/ts/pointer-lenses.test.ts` fail. They include all nine "through a mut lens" (`setB(~src)`) variants that keep a
copy, none of which failed in phase 1. The channel and injected-dependency cases now fail too.

**Measurements.** `bun test/ts/measure-pointer-lenses.ts`, median of three processes, in-process ms. The middle
column was taken on the commit before this phase, minutes apart from the last one on the same machine.

| Program                                             | phase 1 | before phase 3 | after phase 3 | lens objects before (`borrow` + `project`) | after (`Slot` + `ref`) |              cells |
| --------------------------------------------------- | ------: | -------------: | ------------: | -----------------------------------------: | ---------------------: | -----------------: |
| Toggle the middle of 1,000 items, 1,001 times       |   2,243 |          2,066 |           500 |                                  2,513,510 |                502,503 | 502,501, as before |
| Read 1,000 items through `~List(Item)`, 1,000 times |   2,970 |          2,773 |           828 |                                  5,006,000 |              1,000,001 |   1,000, as before |

`setPath` went from 2,507,505 calls in the first program to none. Timings vary: the medians seen during this phase
ran from 412 to 535 ms and from 589 to 859 ms. The cells and the cleanup stack that remain are phase 4's.

**Tests.** `test/ts/pointer-lenses.test.ts` gained 12: roots replaced while a lens waits, computed lenses
reborrowed and returned, aggregate lenses, nested vectors with a slice, no deleted helper in any generated
module, and debug fullness inside nested vectors. Tests that pinned deleted helpers now pin what replaced them;
the commit message lists them.

### Phase 4: matching through a lens (complex)

Status: complete

- Replace the `functional` view in `views.ts` and `lower/branches.ts` with one that maps each pattern variable
  to a slot of the matched object. `focusPatternView` already gives the paths.
- Keep building a value only for arms that reshape (decision 5).
- An arm that only points has no work left when it ends. Drop its cleanup, so that a tail call in it no longer
  needs the `pending` stack.

**Done when** the toggle loop has no cleanup stack and builds no cells, and is no slower than rebuilding the
list from shared values. The counting loop creates lenses but has no cleanup stack either.

**Result.**

- **Names are slots.** An arm keeps the matched object in a `const` (`cell`), and `FocusField` in `views.ts` says
  where each name is: `item` is `cell.items[0]`, `rest` is `cell.items[1]`. The object cannot be replaced while the arm
  runs, since only the names can be written, so it is read once. The view's copied fields, the function that rebuilt
  the cell, and `restoreView` are gone.
- **The end of the arm** is now only the end of the lens that was matched, which `lower/endings.ts` decides. For a
  plain or lent lens there is none, so a tail call in the arm is a jump. A match through a computed lens still
  finishes it when the arm ends.
- **Lenses made of lenses.** Where the parts are known, a name that is a whole part is that lens. Otherwise
  `rt.target` returns a stand-in for the object (`PartItems`), whose items read and write the lenses, and `rt.slot`
  into it gives the lens itself. An ordinary lens pays one check for this.
- **Passing a lens on is never a chain.** `rt.lent` of a pointer, or of a lens that is already lent, is that lens.
  Without this, `loop(n - 1, ~Box(x))` inside `match ~box { Box(x) -> ... }` overflowed the stack.
- **Reshaping arms** copy the parts and write one new value when they end, as before. Only arms whose
  `identityShaped` is false do this, now in every build. A generic function that writes another type than it reads
  (`item := "s"` over a list of numbers) is one of these, so its loop keeps its cleanup stack. The object layout is the
  same, so it could be written in place too, but decision 5 does not ask for it.
- **All builds** now point, also those without the optimizer. Debug builds check at the end of an arm that the
  matched value is full, so their loops keep the cleanup stack.

**Measurements.** `bun test/ts/measure-pointer-lenses.ts`, median of three processes on Bun, in-process ms. The rebuild
program is new. It makes the same toggles on a shared list, copying the cells before the toggled item.

| Program                                             | after phase 3 | after phase 4 | lens objects | cells built | cleanup stacks |
| --------------------------------------------------- | ------------: | ------------: | -----------: | ----------: | -------------: |
| Toggle the middle of 1,000 items, 1,001 times       |           500 |            93 |      502,503 |       1,000 |              0 |
| The same toggles, rebuilding the list               |             - |           369 |            0 |     502,501 |              0 |
| Read 1,000 items through `~List(Item)`, 1,000 times |           828 |           157 |    1,000,001 |       1,000 |              0 |

The 1,000 cells are the list itself. Without the counters, on Node 22, the toggles take 44 ms and the rebuild 45 to 52
ms. On Bun they take 83 to 87 ms and 362 to 364 ms.

**Tests.** `test/ts/pointer-lenses.test.ts` gained the matches listed in this phase, each also as a suspending run, checks
on the generated loops, and a list of 50,000 items. `test/ts/views.test.ts` pinned the old view: a host that lends a
list now sees its own reference updated, the lens is finished but never replaced, and no work is left pending.

### Phase 5: copy long lists without recursion (simple)

Status: partly complete. The runtime no longer recurses, but the 100,000-item criterion is only met for copies.

This does not depend on the other phases and can be done first. `dup` of a 4,000-item list fails with
"Maximum call stack size exceeded", because `copy` recurses once per cell.

- Make `copy` loop along a list's tail. Do the same for `logical`, `dispose` and the constant freezer.

**Done when** a 100,000-item list can be copied, and can be a constant, in ordinary and debug builds.

**Result.** `copy`, `logical`, `dispose`, `resultProtocol` and the constant freezer all loop along a list. A compiled
ordinary build copies and swaps a 100,000-item list, and the runtime functions handle that length in debug mode too
(`test/ts/long-lists.test.ts`). Two parts of the criterion are not met, for reasons outside those functions:

- **Constants.** Evaluating a 100,000-item constant at compile time runs out of memory, and 20,000 items take about 12
  seconds to check. Separately, Bun's loader overflows on the emitted constant from about 5,000 cells, because each cell
  is a `const` that refers to the one before. The test covers 2,000 items.
- **Debug builds.** Fullness and disposal checks walk the whole value each time it is used, so building a list one item
  at a time takes quadratic time: about 7.5 seconds for 4,000 items. The compiled debug test covers 2,000 items.

### Phase 6: remove what is no longer needed (simple)

Status: complete. The transparent lens-passing proofs, the optimizer `materialization` fact and the `readElement`
read were measured, and deleted because removing each cost no more than 5%. The fast readers are kept.

**Result.** Each part was switched off with a temporary environment variable, which was removed before the commit.
Each variant was built from the same tree with `bench/algorithms/build.ts laminar-ts`, and every variant printed the
same digest. Runs were separate processes, timed on the wall clock, on Node 22.24 and Bun 1.4.5, with nothing else
running. A runner alternated the variants: one warm-up round and seven timed rounds, reporting medians. Workloads: the
AVL tree (`avl-tree`, 100 batches) and mergesort (`mergesort`, 500 batches), from `bench/algorithms/fixtures.ts`.
Identical-code builds differed by up to 2.2%, which is the noise floor. The rule was to delete a part only when
removing it costs no more than 5% on both runtimes.

| Part (switch)                                          | AVL, Node (median ms, change) | AVL, Bun                     | Mergesort, Node   | Mergesort, Bun    | Verdict                                  |
| ------------------------------------------------------ | ----------------------------- | ---------------------------- | ----------------- | ----------------- | ---------------------------------------- |
| Baseline (HEAD)                                        | 616                           | 3,085                        | 579               | 2,669             |                                          |
| Vector-field fast readers (`nofast-vector`)            | 670 (+8.8%)                   | 3,227 (+4.6%)                | 592 (+2.2%, control) | 2,676 (+0.3%, control) | Keep: AVL cost is over 4% on both runtimes |
| Tuple-field fast readers (`nofast-tuple`)              | 612 (-0.6%, control)          | 3,066 (-0.6%, control)       | 621 (+7.3%)       | 2,742 (+2.7%)     | Keep: mergesort cost is over 2.5% on both runtimes |
| All fast readers (`nofast`)                            | 680 (+10.4%)                  | 3,215 (+4.2%)                | 620 (+7.1%)       | 2,748 (+3.0%)     | Keep                                     |
| Direct `rt.readElement` (`noelement`, vs `element(...).peek()`) | 628 (+1.9%)          | 3,190 (+3.4%)                | 585 (+1.0%)       | 2,707 (+1.4%)     | Delete: within 5%                        |
| Transparent argument (`noargs`)                        | 611 (-0.8%)                   | 3,069 (-0.5%)                | 587 (+1.4%)       | 2,685 (+0.6%)     | Delete: within noise                     |
| Transparent acquire (`noacq`)                          | 621 (+0.8%)                   | 3,073 (-0.4%)                | 600 (+3.6%)       | 2,628 (-1.5%)     | Delete: within 5%                        |
| Both transparent parts (`nolens`)                      | 599 (-2.8%)                   | 3,097 (+0.4%)                | 590 (+1.9%)       | 2,645 (-0.9%)     | Delete                                   |

A pointer-lens helper, Bun, in-process, median of three processes: toggle program 92.2 ms with the transparent parts
and 92.7 ms without (+0.5%); read through a `~List` 160.4 ms and 162.3 ms (+1.2%); a rebuild program of identical code
367.7 ms and 365.4 ms (noise). The helper shows no cost from deleting the transparent parts.

After the deletions, the final code against `HEAD`, alternating with seven timed rounds: AVL Node 625 to 635 ms
(+1.6%), AVL Bun 3,084 to 3,183 ms (+3.2%); mergesort Node 600 to 604 ms (+0.7%), mergesort Bun 2,734 to 2,653 ms
(-3.0%). All four digests match `HEAD`.

Size of the generated `program.ts` for each benchmark: AVL 109,394 to 104,095 bytes (-4.8%); mergesort 86,701 to
88,242 bytes (+1.8%). Mergesort grows because calls that used to pass the caller's lens now make an adapter at each
call. The runtime text is 7 lines shorter (1,277 to 1,270 lines).

Deleted:

- In `src/backends/ts/vector-access.ts`, the transparent lens-passing proofs (`transparentArgument`,
  `transparentAcquire`, their safe-parameter and call-place checks, and the call graph they used), the unread
  `inertMaterialization` and `allBlocks`, and the `RootInfo.root` field nothing read. The file went from 1,087 to 771 lines.
- In `src/backends/ts/lower/calls.ts`, the transparent staging in `rebindParameters` and `argumentText`
  (316 to 278 lines). In `src/backends/ts/lower/lenses.ts`, the transparent branch of `lowerAcquire` (307 to 296 lines).
- In `src/backends/ts/runtime.ts`, the `readElement` export (the fast readers now call `element(...).peek()`).
- In `src/optimized-ir/optimized-ir.ts` and `provenance.ts`, the `materialization` fact and its assignments. No other
  reader exists in `src/`, including C, Go and Wasm.

Kept:

- The fast readers, and `sameCompletion` and `pending`. They are live whenever `symbolicViews` is on, which is the
  optimized, non-debug path.
- `rt.finishBorrowed` in the runtime. Only `test/ts/phase0.test.ts` calls it, to pin the order in which borrowed
  call lenses finish. It is the next candidate, once a compiled test pins that order.

Changed:

- `src/backends/ts/runtime.ts`: the `Slot` class comment no longer says a writable lens's source cannot be replaced.
  It now says that a lent place's root may be replaced by a later argument or the right side, so a pointer is made
  where it is used.
- Tests deleted, because their only subject was the deleted parts: the transparent-argument describe in
  `test/ts/vector-access.test.ts` (343 to 214 lines), and two `test/ts/vector-reads.test.ts` tests that asserted the
  caller's handle is passed with no adapter. The programs stay checked against the reference, including the
  throwing and permuted-loan cases.
- Tests retargeted to the element peek: the AVL reader assertions in `test/ts/vector-reads.test.ts` (`rt.element`
  with `.peek(),[`, no `rt.part`, `rt.slot`, `rt.copy` or `.replace(`), and the counted reads (one element peek per
  read, and `256 - 32` for the forwarding loop). The `materialization` assertions in `test/optimized-ir/permissions.test.ts`
  and `representation.test.ts` were removed; the higher-order check in `permissions.test.ts` was removed because the
  program is now specialized, both calls resolve to `empty`. The fixture `transparentSources` is renamed
  `forwardingSources` in `test/ts/vector-read-bench.ts` and `test/ts/vector-reads.test.ts`.
- `test/ts/views.test.ts`: the Stage 0 comparison is kept, and ceilings are added at the current sizes (`bump` 1,235
  bytes, `deep-update` `replace` 2,449 and `find` 2,435). These equal the sizes before this phase, so they guard against
  growth.
- Snapshots regenerated: `test/boundary/__snapshots__/emit-golden.test.ts.snap` and `assembly-golden.test.ts.snap`
  change only in hashes and byte counts, which move with the runtime text. `test/optimized-ir/__snapshots__/inspection.test.ts.snap`
  changes only by the removed `materialization` key. The six `examples/*.lm.ts` regenerate byte-identical.

Tests: `bun run typecheck` and `bun run format:check` pass. Ninety-two files were run with `ptest.sh`: `test/ts/*`,
`test/optimized-ir/*`, the boundary retained-values and golden tests, `test/platforms/phase6-tea-ui.test.ts`,
`test/hot-*`, `test/repl*`, `test/web-*`, the `test/go/*` tests, four C tests on optimizer and lens lowering, and
`test/wasm/reborrow.test.ts`. Three files fail, and each was checked against a clean `HEAD`, with the work stashed:

- `test/optimized-ir/aggregate-baseline.test.ts`: the Go golden for `examples/bump` expects
  `Func_List_Int_to_Unit_56dc7d61c2`; `HEAD` and this commit both emit `19d917a3e3`. The golden is stale in `HEAD` and this
  phase does not regenerate it. The cause was not investigated.
- `test/wasm/reborrow.test.ts`, "traps as arena exhaustion when a loop still retains per-iteration storage": the test's
  own Laminar source uses `then`, which the checker rejects.
- `test/web-hot-worker.test.ts`, "checks a hot load with the view's arguments": timed out at Bun's 5 s limit under
  four-way parallel load. It passes when run alone.

All other files pass, with no new failures against the baseline.

- `src/backends/ts/vector-access.ts` is about 1,100 lines, much of it proving that adapters can be skipped. Turn
  off each part, measure with the benchmarks in the [vector plan](../plans/ts-benchmark-improvements-plan.md), and delete
  the parts that no longer help. The optimizer's `materialization` fact (`src/optimized-ir/provenance.ts`) has no
  user on TypeScript after phase 3.
- Regenerate the snapshots and update the size checks in `test/ts/views.test.ts`.

### Phase 7: document it (simple)

Status: complete

- Update the ownership section of the [platform author guide](../platform-author-guide.md#ownership-and-borrows),
  which says that record updates rebuild the path.
- Re-measure the table in the [declarative UI note](../spikes/declarative-ui.md#what-in-place-updates-cost).

**Result.**

- **Guide.** The ownership section now says that a program writes into the lent object, and that `finish` returns
  the owner, which is a new value after a whole replacement. It states decision 7's host rules and the debug freeze.
  Checked against `src/backends/ts/runtime.ts`, `lower/hosted.ts`, `lower/exports.ts`, `boundary.ts` and the
  "Decision 7" tests in `test/ts/retained-values-calls.test.ts`. Other text outside `docs/done/` that mentions rebuilt
  paths or `WeakMap` is in dated research notes or plans, and was left as history. `docs/spikes/umkehr-state-library.md`
  (2026-12-24) advised comparing identities to skip unchanged subtrees. That no longer works for state updated in
  place, since a write keeps the object, so a correction was added there.
- **Note.** The declarative UI note's cost section was re-measured with rewritten programs, because the programs
  behind the earlier table were not kept. Old values are from `e9340574` and new ones from `199b57a`. The
  standalone programs, and the native binaries, were measured with the same harness on both trees. The
  `platformStep` variants were measured on a small test platform. The native C was byte-identical on both trees.
  The prose now follows the new numbers. The rollback copy is now the most expensive part of an in-place update
  on both backends.
- **Not measured.** The 100-item figure, which the note gave as 0.9 ms. The earlier `platformStep` programs were not
  kept, so those rows were written again and measured on both trees, and they are not comparable with the earlier
  figures.

## Test commands

```sh
bun test ./test/ts/pointer-lenses.test.ts
bun test ./test/ts/views.test.ts
bun test ./test/ts/vector-reads.test.ts
bun test ./test/ts/shared-reads.test.ts
bun test ./test/ts/phase6-corpus.test.ts
bun test ./test/ts/retained-values-calls.test.ts
bun test ./test/boundary/retained-values-conformance.test.ts
bun run typecheck
```
