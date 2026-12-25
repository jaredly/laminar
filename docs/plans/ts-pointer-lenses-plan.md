# Lenses as pointers on TypeScript

Status: not started. Written 2026-12-25 against `e9340574`.

## Goal

A lens on TypeScript should be a pointer: an object and the slot in it that the lens is of. Reading looks at
the slot and writing assigns it. Laminar's checker already guarantees what makes this safe, so nothing should
be rebuilt when a lens ends.

Today a write through a path copies every object along it (`setPath` in `src/backends/ts/runtime.ts`), and a
match through a lens copies the case's fields out and builds a new cell when the arm ends. This was chosen in
the [TypeScript codegen plan](../done/ts-codegen-plan.md) ("writes through a projection rebuild the immutable
values along the path"). The same plan makes vectors mutate in place, because "ownership makes mutation safe".
That argument holds for records, tuples and tagged values too.

## Evidence

Toggling the middle item of a 1,000-item list, 1,001 times. Whole-process time with startup, median of three,
`--optimize`, Node 22.24 on a 4-core cloud container. All rows but the first are hand edits to the generated
JavaScript, so they show what is possible, not what the compiler will reach. Every row printed the same result.

| Version | ms |
| --- | ---: |
| Generated today | 2,886 |
| Lens details kept on the lens, not in a `WeakMap` | 750 |
| The same, without an unused borrow per item | 574 |
| Lenses that are an object and a slot | 100 |
| A plain loop that writes into the cells | 80 |

Rebuilding the list from shared values takes 71 ms for 1,000 toggles.

Reading 1,000 items through a `~List(Item)`, 1,000 times:

| Version | ms |
| --- | ---: |
| Generated today | 5,436 |
| No `WeakMap`, unused borrow or cleanup stack | 332 |
| The list passed as a plain value | 63 |

In a profile of the first program, garbage collection was 55% and `borrow` 23%. `borrow` puts every reborrow in
a `WeakMap`, and a list walk does that twice per item.

## Why it is safe

- **One owner.** Shared data cannot become `mut` without a `dup` (`shared-into-mut`), and `dup` copies deeply.
  A shared value cannot be lent to a writable lens (`plain-lens`).
- **No other reader.** While a writable lens is live its source cannot be used (`alias-conflict`), so no other
  pointer can be left aimed at an object that was replaced.
- **No rollback.** Writes made before a `throw` stay. The reference evaluator confirms it, so no old value has
  to survive.

`src/backends/ts/views.ts` says otherwise: "Owning a language place does not prove private ownership of its JS
object." That is a statement about what the *backend* shares, not the language. Phase 1 checks it.

**A first check already ran.** On 2026-12-25, `setPath` was changed to assign in place, with nothing else
altered. The whole TypeScript corpus still matched the reference (`phase6-corpus`, ten batches of up to 100
programs), and so did `phase4` to `phase6`, `runtime-spec`, `record-defaults`, `vector-reads`,
`vector-access`, `shared-reads`, `retained-values` and `views`. One test failed, in ordinary and optimized
builds: "restores the lender of a shared view without disturbing aliases" in
`test/ts/retained-values-calls.test.ts`. There a *host* lends an object, keeps a second reference to it, and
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
6. **A read-only lens is the value itself.** `~A` can only be read, so it is passed as an `A`. The language also
   lets a function that takes `~A` stand where one taking `mut ~A` is wanted. That is implicit in the typed IR
   today (`ownershipFits` in `src/typed-ir/typed-ir.ts`), so it has to become an explicit conversion.
7. **Hosts lend only what they own.** This changes behavior for ABI 3 hosts, and there is no compatibility mode:
   - After `values.finish(place)`, the object that was lent has been changed. Today it is usually left as it was.
   - A host that keeps old models, for undo or to compare with the new one, has to copy them first.
   - A host cannot lend a *shared* value, because parts of it may be held elsewhere, for example in a view. An
     entry whose result will be lent should return `mut Model`.
   - The declarations cannot enforce this, so debug builds freeze the shared values they hand to a host. A
     wrong write then fails at once.
8. **Debug builds use pointers too.** They keep their fullness and restoration checks, but not a second
   representation of lenses.

Out of scope: C, Go and Wasm, the `linear`/`js` backend, and flattening a lens into two arguments to avoid
allocating it. The 100 ms row still allocates one per step, so measure before considering that.

## Phases

### Phase 1: tests, counts and the sharing audit (simple)

- Add `test/ts/pointer-lenses.test.ts`, comparing with the reference evaluator, in ordinary, optimized and debug
  builds. Keep a value and change its source through each of: a `dup`, a frozen binding, a record spread, a
  closure capture, a list tail, a nested record, a constant, a swap, and a value caught from an error.
- Add the two programs above to a measurement helper like `test/ts/measure-vector-reads.ts`. Report time, and
  counts of `borrow`, `project`, `setPath` and cells built. Don't assert on time.
- List each place where the backend reuses an object without copying it: shared reads in
  `lower/lenses.ts`, constants in `lower/assemble.ts`, `src/optimized-ir/copy-read.ts`, and the boundary code.
  Record in this plan why each one is safe, or add a failing test.

**Done when** the tests pass on the current compiler and the audit is written here.

### Phase 2: write in place (simple)

- Make `setPath` assign instead of copying. Everything else stays, so this is a small change with the full
  meaning of the new rule.
- Fix whatever phase 1 found, by adding the missing copy where the sharing happens.
- Apply decision 7: freeze shared results in debug builds, return `mut` from the example entries whose
  results are lent, and change the one test named above to expect the update.

**Done when** the phase 1 tests and the TypeScript corpus match the reference.

### Phase 3: pointer lenses (complex)

- Add `Slot` to the runtime. Vector elements get their own version that calls `Vector.put`, without writing
  the vector back to its parent on every change.
- Emit it from `slot` in `lower/places.ts` and `lowerAcquire` in `lower/lenses.ts`. Pass existing lenses
  through on a reborrow.
- Delete `project`, `borrow`, the `WeakMap` and `setPath`.
- Stop preparing borrowed arguments (`materialize` followed by `replace`) and stop finishing plain pointers.

**Done when** none of the deleted helpers appear in generated code and the corpus still matches.

### Phase 4: matching through a lens (complex)

- Replace the `functional` view in `views.ts` and `lower/branches.ts` with one that maps each pattern variable
  to a slot of the matched object. `focusPatternView` already gives the paths.
- Keep building a value only for arms that reshape (decision 5).
- An arm that only points has no work left when it ends. Drop its cleanup, so that a tail call in it no longer
  needs the `pending` stack.

**Done when** the toggle loop has no cleanup stack and builds no cells, and is no slower than rebuilding the
list from shared values.

### Phase 5: read-only lenses as values (complex)

- Add the conversion of decision 6 to the typed IR, its verifier and the evaluator. C, Go and Wasm lower it to
  nothing.
- Pass, return and store `~A` as an `A` on TypeScript, including through `v[i]`, which takes a writable lens
  but may be given a read-only one (`INDEX_DEFINITION` in `src/typed-ir/read-only.ts`).

**Done when** the counting loop creates no lenses and takes about as long as the same loop over a shared list.

### Phase 6: copy long lists without recursion (simple)

This does not depend on the other phases and can be done first. `dup` of a 4,000-item list fails with
"Maximum call stack size exceeded", because `copy` recurses once per cell.

- Make `copy` loop along a list's tail. Do the same for `logical`, `dispose` and the constant freezer.

**Done when** a 100,000-item list can be copied, and can be a constant, in ordinary and debug builds.

### Phase 7: remove what is no longer needed (simple)

- `src/backends/ts/vector-access.ts` is about 1,100 lines, much of it proving that adapters can be skipped. Turn
  off each part, measure with the benchmarks in the [vector plan](ts-benchmark-improvements-plan.md), and delete
  the parts that no longer help.
- Regenerate the snapshots and update the size checks in `test/ts/views.test.ts`.

### Phase 8: document it (simple)

- Update the ownership section of the [platform author guide](../platform-author-guide.md#ownership-and-borrows),
  which says that record updates rebuild the path.
- Re-measure the table in the [declarative UI note](../spikes/declarative-ui.md#what-in-place-updates-cost).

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
