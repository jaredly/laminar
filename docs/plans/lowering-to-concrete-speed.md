# Make optimizing, specializing and lowering to concrete IR faster

This is the 3.8s row of the [direct Wasm compile time task](../tasks/wasm-prep-and-compile-time.md):
everything in `lowerConcreteBoundary` (`src/backend/boundary-compile.ts`) for
`examples/platforms/game-2d/apps/asteroids.lm`. It is a focused part of phase 6 of the
[playground run speed plan](playground-run-speed.md).

Goal: **halve the stage**, from about 2.1s to about 1.1s in the measurement below, with
byte-identical output.

## What was measured

At `1c2c478d`, Bun 1.5.0, calling `emitPlatformWasm` on the bundled asteroids eight times in one
process, discarding the first run and taking the median. The machine is noisy, so treat the numbers
as relative sizes. The whole emit took about 5s warm and 7.4s cold, and this stage about 2.1s of it
(2.06s to 2.16s across four processes).

| Step | Time |
|---|---|
| Optimizing (`prepareProgram`) | 0.17s |
| Specializing (`specializeOptimizedProgram`) | 0.90s |
| Inferring representations (`inferRepresentations`) | 0.40s |
| The rest of lowering to concrete IR | 0.22s |
| The rest of the stage (not broken down) | 0.4s |

Much of it is not compiling. These were each tried on a scratch copy of the sources, and the Wasm
binary's hash did not change:

| Change | Stage time saved |
|---|---|
| No whole-program `structuredClone` in `inferRepresentations` and `lowerConcreteProgram` | 0.27s |
| No `freezeTree` in specialization, representations and concrete lowering | 0.24s |
| Memoize each type's layout schema key (`layoutSchemaKey`) | 0.14s |
| No map copy on every `LayoutTable.intern` and `ConcreteLayoutTable.data` | 0.13s |
| **All four together** | **0.7s (2.1s to 1.4s)** |

With all four, representation inference goes from 0.40s to 0.12s and the stage's remaining time is
mostly specialization, at about 0.85s:

| Inside specialization | Time |
|---|---|
| `eraseRecordForms`, mostly the `verifyTypedProgram` it calls for field positions | 0.31s |
| Building and freezing `generic`, an erased copy of the whole input program | 0.12s |
| Erasing unions | 0.09s |
| Instantiating (`request`) | 0.08s |
| Cloning the input program twice and erasing effects from it | 0.14s |
| Walkers, borrowing, moves, instances and the rest | 0.1s |

## Causes

- **The same program is copied again and again.** `lowerConcreteProgram` clones its input, which
  `specializeOptimizedProgram` has already frozen, and passes it to `inferRepresentations`, which
  clones it again. The analysis that comes back is frozen, and is cloned too.
- **Freezing is an assertion**, and runs whether or not `LAMINAR_VERIFY_IR` is set.
- **Layout interning is quadratic.** Both layout tables copy their whole map on every call, to roll
  back if the type turns out to have no layout. `layoutSchemaKey` walks and re-encodes every
  definition a type reaches, again on every call.
- **The verifier does compiler work.** `eraseRecordForms` runs it to find each field's position.
- **`generic` holds far more than anyone reads.** Backends and the representation passes use its
  imports, its nominal types, and each unit's id, function ids and global bindings.

## Design decisions

- **Delete the redundant copies instead of gating them.** A frozen input needs no detached copy.
- **Freeze only under `verifyIR`**, as the [`check` performance plan](check-performance.md) decides
  for the frontend (its phase 5 does not cover these files). Tests run with it on, so a pass that
  mutates a shared value still fails there.
- **Undo, don't snapshot.** A layout table records the ids it adds during a call and deletes them if
  the call throws. `RepresentationTable.scatterable` relies on that rollback.
- **Narrow `SpecializedProgram.generic` to a type with only what is read**, rather than making its
  construction faster.
- **Field positions come from the IR**, as designed in phase 7 of the `check` performance plan.
- **No caching between compiles here.** These changes make a first compile faster as well as a
  repeated one. Per-unit caching is a later decision (phase 6).

## Phases

### Phase 1: measure the stage (simple)

- [ ] Add `scripts/measure-lowering.ts`. It prepares asteroids' Wasm boundary once, then times
  `prepareProgram`, `specializeOptimizedProgram`, `inferRepresentations` and
  `lowerConcreteProgram` by calling them in order, several times, and prints each median. It also
  prints a hash of the emitted binary, to show that a change kept the output.
- [ ] Record the baseline here. If the playground plan's `measure-playground-run.ts` exists by then,
  share its setup.

### Phase 2: stop copying and freezing (simple)

- [ ] In `inferRepresentations` and `lowerConcreteProgram`, use the input and the analysis as they
  are. `freezeChecked` the input, which does nothing without `verifyIR`, for a caller that deserialized it.
- [x] Make the `freezeTree` calls in `src/specialize/`, `src/representations/` and
  `src/concrete-ir/` conditional on `verifyIR`, through one helper. Done in
  [phase 3 of the shared types plan](../done/shared-checked-types-plan.md#phase-3-freeze-only-under-verification-complex--done).
- [ ] `src/optimized-ir/facts.ts` keeps facts only for bodies that the optimizer made. Check that no pass after
  specialization asks for them; if one does, it must not depend on whether verification is on.
- [ ] Run the C, Go and direct Wasm tests that compile whole programs once with
  `LAMINAR_VERIFY_IR=0`, as well as normally.

### Phase 3: cheaper layout interning (simple)

- [ ] Replace the map copies in `LayoutTable.intern` and `ConcreteLayoutTable.data` with an undo
  list, restoring `active` as now. Add a test that a failed intern leaves the table as it was.
- [ ] Memoize `layoutSchemaKey` by type key, in the table that owns the definitions.
- [ ] Look at `concreteName` while there: it hashes the key before finding that the layout exists.
  Keep a memo only if it shows in the measurement.

### Phase 4: field positions without the verifier (complex)

- [ ] Do [phase 7 of the `check` performance plan](check-performance.md#phase-7-field-positions-without-the-verifier-complex).
  It is about 0.25 to 0.3s here, the largest single item left in the stage.
- [ ] While rewriting `eraseRecordForms`, erase record types in the same traversal that rewrites the
  paths. Today it copies every unit twice.

### Phase 5: copy less in specialization (complex)

- [ ] Give `SpecializedProgram.generic` its own narrow type and build only that. Its readers are
  `src/backend/names.ts`, the C and Go lowerings, `src/concrete-ir/print-concrete.ts`,
  `src/representations/` and `src/specialize/lens-specialization.ts`.
- [ ] Make `eraseEffects` return a new value that shares what it did not change, instead of
  mutating. Then the clones at the top of `specializeOptimizedProgram` can go. Removing the first
  one today fails, because the optimized body is frozen.
- [ ] The walker and borrowing passes mutate `program` in place, so it must stay unshared. Before
  sharing anything with it, check that they cannot reach the shared value.

### Phase 6: measure again and decide (simple)

- [ ] Record each step's time here, and the whole emit.
- [ ] Say what is left, and whether the playground's 2 second target needs per-unit caching of
  specialization, representation inference and concrete lowering.

## What this does not reach

The estimate for all phases is about 1.1s for the stage: 1.4s measured after phases 2 and 3, less
about 0.3s guessed for phases 4 and 5. In the task's slower profile that would be roughly 3.8s to
2s. That is not enough for a 2 second Run on its own, with checking, emission and fingerprints still
to pay for.

Getting well below this means not redoing unchanged work after an edit. Specialization makes a
unit's output depend on its callers, so that needs its own design.
