# Share equal types, and build the elaborated tree once

Status: done, all 7 phases. [Phase 7](#phase-7-measure-and-decide-what-is-next-simple--done) has the results.

Implements item 5 of the [type checker performance audit](../spikes/type-checker-performance-audit.md#5-share-equal-types-and-build-the-tree-once-complex-implemented).
It also covers the checker's part of item 11 of the
[architecture review](../spikes/performance-architecture-review.md).

**Base this work on a branch that has items 1 and 2 of the audit** (`0f02dc65`, on
`typechecker-perf-audit` when this was written). It builds on the changes to `finish`, `mapType` and
`freezeChecked` made there.

## Goal

A checked definition holds each of its types once, in its final form. Passes after `finish` stop copying,
renaming, freezing and encoding the same type over and over. What the checker accepts and reports does not
change.

## What was measured

At `0f02dc65`, Bun 1.5.0, Windows 10, one adapter, no item cache, in process. Times are medians of 5 or 7
runs, after warm-up.

| | asteroids | tea-ui `form` |
| --- | ---: | ---: |
| Whole check | 1,077 ms | 1,698 ms |
| `ElaborationBuilder.finish` | 61 ms | 177 ms |
| `lowerTypedUnit`, all definitions | 73 ms | 180 ms |
| `canonicalElaboration`, all definitions (runs only with an item cache) | 70 ms | 183 ms |
| `freezeTree` on an unfrozen copy of the final units | 65 ms | 146 ms |
| Type objects in the elaborations | 41,753 | 137,435 |
| Distinct types, counted per definition | 3,880 | 9,080 |
| Distinct types, counted over the program | 2,643 | 6,042 |
| The same, ignoring effects | 1,152 | 2,367 |

The `lowerTypedUnit` row mostly excludes freezing types, because the runs after the first found them already
frozen. A real check pays for that once. The `freezeTree` row covers whole units, not only their types.

What this says:

- **Every type object in an elaboration is a fresh copy.** Each distinct type appears 11 to 15 times within
  its own definition.
- **The gain is limited.** `finish` and lowering are 12% of an uncached check of asteroids and 21% of `form`.
  A check that fills a cache also pays for canonicalization and encoding. The audit's "about a third of a
  pass" also counts scheme imports and input cloning, which this plan leaves alone. Expect a useful
  improvement, not a second halving.
- **Freezing is pure overhead in a normal run.** The row above is a rough guide to what Phase 3
  removes from a check: some data is never frozen from scratch, and some is rewritten and frozen again.
- **Lowering scans lists to find things by id.** `lowerTypedUnit` uses `e.nodes.find`, `e.uses.find` and
  `e.bindings.find` for each node. That is 20,138 searches over 875,921 elements for asteroids, and 51,885
  over 3,992,269 for `form`. The cost is quadratic in the size of a definition.

## Design decisions

- **Share within one definition, not across the program.** A table that lives for one `finish` call reaches
  most of the sharing (3,880 objects against 2,643 for asteroids). It needs no global state, holds no memory
  in the editor, and keeps a definition self-contained, which is how the item cache stores it. Variable and
  effect ids contain the definition's name, so many types could not be shared across definitions anyway.
- **Sharing is never part of the meaning.** `a === b` proves that two types are equal; `a !== b` proves
  nothing. Code still compares with `structuralEqual` or `typeKey`; `structuralEqual` already returns early
  for the same object. This departs from the audit, which wanted `===` to be equality. That needs one
  program-wide table, and a type built anywhere outside it would silently compare as different. Dozens of
  files build type objects by hand.
- **Freezing happens only under `LAMINAR_VERIFY_IR`.** It is an assertion that nobody writes to shared data, and
  costs time in a normal run. Lowering and later stages still freeze in every run; Phase 3 stops that, and
  nothing in this plan adds a freeze to a normal run. Bun tests set the variable, so they still catch a write
  to a shared type. The audit says lowering's freeze has to stay because the evaluator and optimizer take a
  frozen program as safe to share. That only means they need another way to know it.
- **Effects stay on the types.** They more than double the distinct types, but the boundary, runtime
  services, editor and IR verifier read them there. Moving them to a side table would be a larger change
  with its own risks.
- **Solver types (`Ty`) are not shared.** Each arrow has its own effect variable, and function types with an
  open kind are changed in place (`stateKind`), so a shared one would be wrong.
- **No "contains unsolved variables" mark on `Ty`.** The audit suggested one. I measured what it could save in
  `resolve`: 13,620 of 29,299 outermost calls for asteroids get a type without variables, but those types
  average under two nodes (24,544 nodes in all; 64,457 for `form`). That is at most a few milliseconds, for a
  field that every place that builds a `Ty` would have to maintain. I did not measure `free` separately.
- **The elaboration stays a separate structure from typed IR.** The audit says to write "directly in the form
  lowering reads". I take that as: final ids, final types, and no pass that rewrites the tree afterwards. It
  does not mean merging `finish` with lowering. The elaboration is what the item cache stores and the editor
  reads, and lowering needs imports that are not known when a group finishes.
- **No compatibility with old cache entries or snapshots.** Bump the versions and regenerate.

## Phase 1: benchmark and output comparison (simple) — done

- Add `scripts/bench-checked-types.ts` and a `bench:checked-types` script. For asteroids
  (`wasm-direct-browser`) and tea-ui `form` (`ts`), print every row of the table above. Wrap
  `ElaborationBuilder.prototype.finish` to time it and to collect the elaborations, as
  `scripts/count-elaborations.ts` does. Refuse to run with `LAMINAR_VERIFY_IR=1`.
- Count both type objects (by identity) and distinct types (by JSON, per definition). Later phases are judged
  by how close the first gets to the second.
- Add `scripts/hash-checked-output.ts`: for every `.lm` and `.fl` file in `examples/` and `test/`, hash the
  elaborations, the lowered program and the diagnostics, and write one line per file, so that two versions can
  be compared with a diff. Files that fail to check are hashed by their diagnostics. Give it a `--canonical`
  flag that applies `canonicalElaboration` first, which Phase 4 needs. Split the files among a few processes.
- Record the baseline in this document.

Done when two runs on the same source give the same hashes.

Result: this is the baseline that later phases are compared with, from `bun run bench:checked-types` on
Linux (4 cores), Bun 1.4.5, at `5d016ccd`. Times are medians of 7 runs after 3 warm-up runs; the two runs of
the benchmark that were made differed by up to about 15% in the smaller rows.

| | asteroids | tea-ui `form` |
| --- | ---: | ---: |
| Whole check | 704 ms | 1,356 ms |
| `ElaborationBuilder.finish` | 48 ms | 136 ms |
| `lowerTypedUnit`, all definitions | 97 ms | 186 ms |
| `canonicalElaboration`, all definitions | 80 ms | 186 ms |
| `freezeTree` on an unfrozen copy of the final units | 60 ms | 136 ms |
| Type objects in the elaborations | 41,753 | 137,435 |
| Distinct types, counted per definition | 3,880 | 9,080 |
| Distinct types, counted over the program | 2,643 | 6,042 |
| The same, ignoring effects | 1,152 | 2,367 |
| Position objects in the elaborations | 18,256 | 46,245 |
| Distinct positions, counted per definition | 3,784 | 9,868 |

- The counts are the same as in [What was measured](#what-was-measured). They are of `SemanticType` objects in
  what `finish` returned, so the bundled libraries, which come from the snapshot, are not in them. The last
  two rows are new: `SemanticFlow` positions, which Phase 5 shares as well.
- `hash-checked-output.ts` covers 627 files in about 50 seconds with 4 processes (80 with
  `LAMINAR_VERIFY_IR=1`). The hashes do not depend on how the files are split among processes. Each line has
  separate hashes for the elaborations, lowered program, tests and diagnostics, and `--dump <file>` prints
  what is hashed. Platform package modules mostly fail on their own, so they are covered by the applications
  that import them.
- A run with `LAMINAR_VERIFY_IR=1` differs from one without it for three files in `test/diagnostics/codes/`, before
  any change: `inexact-borrowed-record`, `loop-state` and `union-borrow-retype`. The verifier refuses the
  elaboration that deferring their type error leaves ("Missing focus loan", "Missing loop metadata"), which
  is then reported as `internal`. In Phases 3 and 5, compare a verified run with the verified baseline, and
  expect only these three between the two kinds of run.

## Phase 2: look things up by id in lowering (simple) — done

- At the top of `lowerTypedUnit` (`src/typed-ir/lower-typed.ts`), build maps for nodes, bindings, uses,
  instantiations, functions and branches by the id they are searched by, and use them in place of each
  `.find` on a list of `e`, including `type`, `binding`, `declaration`, `instance`, `typeById`,
  `bindingById`, `instanceById` and `declared`. `declaration` also matches `alternatives`, so index those too.
- `find` returns the first match, so the first entry for an id must win. Keep the error for a missing id.
- `borrows.find` in `at` and `loanOf` gets the same treatment.
- Do the same for the two searches of `elaboration.nodes` in `src/frontend/check.ts`.
- Leave `src/frontend/verify-elaboration.ts` alone: it only runs under verification.

Done when the output hashes are unchanged and the benchmark shows the change in lowering time.

Result: the output hashes are unchanged, with and without `LAMINAR_VERIFY_IR=1`. Medians of 4 benchmark
runs before and 5 after, mostly alternating, on the machine of the Phase 1 baseline:

| | asteroids before | after | `form` before | after |
| --- | ---: | ---: | ---: | ---: |
| `lowerTypedUnit`, all definitions | 98 ms | 83 ms | 184 ms | 140 ms |
| Whole check | 709 ms | 700 ms | 1,336 ms | 1,344 ms |

- The whole check did not measurably change: what lowering saves is within the noise between runs.
- `firstBy` in `src/frontend/elaborated.ts` builds the maps. The lists searched by node that the plan did not
  name (`methodCalls`, `lensMoves`, `temporaryLenses`, `loops`, `traps`, `recordDefaults`, `cancellations`)
  have one too.
- Two searches of a list of `e` are still there, since neither is by one id: the binding of a local named
  function, by name and scope, and the lens move of a capture, by node and binding.

## Phase 3: freeze only under verification (complex) — done

- Replace `freezeTree` with `freezeChecked` (`src/frontend/elaborated.ts`) for compiler data everywhere in
  `src/`: lowering, `method-evidence`, `held-sends`, specialization, representations, layouts, concrete IR,
  constants, `unit-cache`, builtins, `check.ts`, targets, runtime services and the language service. Make
  `freezeFresh` (`src/optimized-ir/walk.ts`) conditional in the same way. Then keep `freezeTree` private to
  that one helper, so that an unconditional freeze cannot come back unnoticed.
- Three places read `Object.isFrozen` in normal runs, and must stop relying on it first:
  - `factsOf` (`src/optimized-ir/facts.ts`) keeps a program's facts only if its body is frozen. Otherwise it
    computes them again on every call, which would be much slower. Have `optimizeTypedProgram` record the
    bodies it makes in a `WeakSet`, and keep facts for those.
  - `runTypedProgram` (`src/eval-typed.ts`) copies a program that is not frozen. The evaluator never writes to
    a program, so drop that copy. Keep the one for `options.link`, which is there because `unitFingerprints`
    is keyed by unit. Document that a caller must not change a program while it runs.
  - `verifyOptimizedProgram` (`src/optimized-ir/verify.ts`) rejects a program that is not frozen. It is also
    exported, so make that one check conditional on `verifyIR`.
- Leave the `structuredClone` calls beside some of these freezes. They isolate a copy that is then changed or
  kept, which is a separate question.
- Correct the comments and docs that say units are always frozen: `lowerTypedProgram`, `emit-cache.ts`,
  `unit-cache.ts`, `src/platform/prepare.ts` and [optimized-ir.md](../optimized-ir.md).
- Include the evaluator's freeze of a constant's run-time value, which also only guards against a compiler bug.
- Out of scope: freezes that generated programs do (constants, and debug builds), and a few shallow
  `Object.freeze` calls on single small records.

Nothing can start writing to this data unnoticed: today such a write throws in every run, and after this it
still throws in tests.

Done when:

- the output hashes are unchanged, both with and without `LAMINAR_VERIFY_IR=1`;
- a test run in a child process without the variable shows that a lowered program is not frozen, that
  `factsOf` returns the same facts twice for an optimized program, and that evaluating a program leaves it
  unchanged;
- the benchmark shows the change in lowering and whole-check time.

Result: the output hashes are unchanged, with and without `LAMINAR_VERIFY_IR=1`. Medians of 3 benchmark
runs each of Phase 2 and this, alternating, on the machine of the Phase 1 baseline:

| | asteroids before | after | `form` before | after |
| --- | ---: | ---: | ---: | ---: |
| `lowerTypedUnit`, all definitions | 83 ms | 52 ms | 141 ms | 83 ms |
| Whole check | 684 ms | 611 ms | 1,321 ms | 1,169 ms |

- `freezeTree` is no longer exported. `freezeChecked` and `freezeFresh` are the only deep freezes of
  compiler data, and neither does anything in a normal run.
- `settleBody` in `src/optimized-ir/facts.ts` is how `optimizeTypedProgram` records its bodies. Facts are
  now kept for those alone: a body that a caller froze by hand has its facts computed for each call.
- `test/optimized-ir/unverified.test.ts` is the test in a child process.
- The code that `laminar emit` writes for the examples (C, Go, TypeScript, browser and linear) is the same
  as before in a normal run.

## Phase 4: number ids once, in `finish` (complex) — done

Today the builder numbers bindings, places and variables as the checker meets them. When there is an item
cache, `canonicalElaboration` then walks the finished elaboration twice, renumbering and copying all of it, so
that the result does not depend on the environment. Produce that form directly, always. This comes before
sharing because the renaming pass would undo sharing.

- In `finish`, emit global bindings first, sorted by name, then the others in order. Give each `b`, `p`, `t`
  and `r` id its final number when it is first written to the result. The builder's ids become internal.
- Every place that writes such an id must go through the same function: bindings, uses, loans and their
  owners, captures, temporary lenses, lens moves, loop places, place states, scopes, functions, `shared`,
  `held`, evidence and type variables. Node ids, loan ids, quantified variables (`q`) and effect ids (`e`) keep
  the names they have now.
- The numbers may differ from today's canonical ones, since `finish` meets things in another order. What
  matters is that they depend only on the definition.
- `Inferencer.publish` (`src/frontend/infer.ts`) finds binding records by the builder's id. Have `finish`
  return what it needs for that.
- Remove the calls to `canonicalElaboration` in `src/frontend/unit-check.ts` and
  `src/bundled-library-check.ts`, and `markCanonical` in `src/bundled-members.ts`. Move the function itself
  to `test/support/`, where the tests and `hash-checked-output.ts` use it as the reference.
- Bump `ITEM_CODEC_VERSION` and `LOWERING_VERSION`, run `bun run bundled-members`, and check in the result.

Done when:

- `hash-checked-output.ts --canonical` gives the same hashes as before the phase;
- `test/canonical-elaboration.test.ts` passes on the output of `finish` itself: a definition checked alone,
  and after unrelated definitions, gives the same elaboration;
- cached and uncached checks give identical elaborations (`test/cache-equivalence.ts`).

**Main risk:** an id written without going through the function. It would still look valid. The `--canonical`
comparison catches it if the id then refers to nothing or to something else, so run it over the whole corpus.

Result: the `--canonical` hashes are unchanged for all 627 files. The plain ones changed, as expected, except
those of the diagnostics. Without the cache, `finish` takes 5 to 10 ms longer. With one, the checker no longer
does the 80 ms (asteroids) and 170 ms (`form`) that `canonicalElaboration` takes over the whole program.
Medians of 2 runs each of Phase 3 and this, alternating, on the machine of the Phase 1 baseline:

| | asteroids before | after | `form` before | after |
| --- | ---: | ---: | ---: | ---: |
| `ElaborationBuilder.finish` | 43 ms | 50 ms | 135 ms | 142 ms |
| Whole check | 606 ms | 625 ms | 1,141 ms | 1,140 ms |

- `bench:check`, cold and then warm, for asteroids: 1.64 s and 0.83 s before, 1.59 s and 0.85 s after, which
  is within the noise.
- The builder's own ids are now `b0` and `p0`, without the definition's name. One that is written without
  going through `final` is then not an id of any definition, which the verifier and the comparison see.
  The verifier checks the places of `held` and the bindings of `lensMoves` too, which it did not.
- `finish` also returns the solver's variable behind each `t` id. `Inferencer.droppable` read that number out
  of the id, which this plan did not mention; it would have given a bound to the wrong parameter.
- Bindings are converted in the order they were met and then listed by name, since effect ids are named in the
  order that types are converted in.
- `src/item-cache.ts` also marked what it restored as canonical. The mark is gone, and so is `settled` in
  `test/cache-equivalence.ts`: a cached and an uncached check are compared as they are.
- No file of the corpus has a branch with `held` places or a loop with `local` ones, so
  `test/canonical-elaboration.test.ts` has a definition with each.

## Phase 5: share types in `finish` (complex) — done

- Add `src/core/type-table.ts`: a table that, given a tag and already shared parts, returns the one object for
  that type. Give each shared type a small number inside the table and build keys from the numbers of its
  parts, so that a key does not grow with the depth of the type. Keep the numbers out of the type objects,
  which are serialized and compared. `SemanticFlow` positions are shared in the same way.
- Key on everything the object holds, including what `typeKey` ignores: `capture`, `released`, `mode`,
  `lensMode`, `replaceable`, `replaceability` and the effect variable. The key is **not** `typeKey`.
- Build through the table in `type`, `convert`, `flow` and `position` of `finish`. Keep the normalization
  in `semanticRecord`, `semanticUnion` and `semanticNeeds`: normalize first, then share.
- Also remember the result for each solver type object already converted in this call. The solver does not
  change during `finish`, so this is safe, and it skips the walk as well as the allocation.
- **Effects are filled in after the types are built** (`effectSealer.seal` assigns `owner.effects`). Key each
  arrow and lens on its effect variable, so that two positions share an object only if they have the same
  variable. Under verification, seal before freezing. Use separate tables for the body and the published signature, since
  the same variable is named differently in each.
- Do not freeze the types here. `finish` already ends with `freezeChecked`, which covers them under
  verification and does nothing in a normal run.
- `unresolved` is collected by walking every node's type. Visit each shared type once, keeping the order in
  which variables are first met.

Two arrows whose different variables turn out to hold the same effects stay separate objects. If the
benchmark shows more than about 1.5 times as many objects as distinct types, first collect the variables and
call `generalize`, then build the types with their final effects. Do not start there: it needs another walk
over every type.

Done when the output hashes are unchanged (sharing is invisible in JSON), the object count is within about
1.5 times the distinct count, and tests pass with `LAMINAR_VERIFY_IR=1`, where a write to a shared type
throws.

**Main risk:** code that changes a type it was given, which would now change it everywhere it is shared. A
normal run would not notice. Tests freeze elaborations and lowered units, so they catch this wherever they
reach; run `hash-checked-output.ts` over the corpus with `LAMINAR_VERIFY_IR=1` as well, and compare those hashes
with a run without it.

Result: the output hashes are unchanged: plain, with `LAMINAR_VERIFY_IR=1`, and `--canonical`. So are the bundled
snapshot and the code that `laminar emit` writes for `examples/language` and `examples/pure` (C, Go,
TypeScript and linear). Medians of 5 benchmark runs each of Phase 4 and this, alternating, on the machine of
the Phase 1 baseline:

| | asteroids before | after | `form` before | after |
| --- | ---: | ---: | ---: | ---: |
| Type objects in the elaborations | 41,753 | 4,652 | 137,435 | 11,509 |
| Distinct types, counted per definition | 3,880 | 3,880 | 9,080 | 9,080 |
| Position objects in the elaborations | 18,256 | 4,215 | 46,245 | 10,765 |
| Distinct positions, counted per definition | 3,784 | 3,784 | 9,868 | 9,868 |
| `ElaborationBuilder.finish` | 52 ms | 58 ms | 147 ms | 135 ms |
| `lowerTypedUnit`, all definitions | 52 ms | 53 ms | 85 ms | 81 ms |
| `freezeTree` on an unfrozen copy of the final units | 58 ms | 43 ms | 136 ms | 73 ms |
| Whole check | 672 ms | 657 ms | 1,185 ms | 1,177 ms |

- There are 1.20 and 1.27 times as many type objects as distinct types, and 1.11 and 1.09 times as many
  positions, so types are not built a second time with their final effects.
- **This does not make an uncached check measurably faster.** Building the keys costs about what the skipped
  walks and allocations save. `freezeTree` shows what a pass that visits each object once gains.
- A type does not compile in `src/core/type-table.ts` until its key names every field it has, apart from
  `effects`, for which the effect variable stands.
- No code in `src/`, `cli/` or `web/` was found to change a type it was given. The passes that do write to types
  (`eraseEffects`, the service bindings' `ownership`, `lowerNeeds`) write to a copy of their own. No map keyed
  by a type object stands for one occurrence of it.
- The places of `records` need a shared unit type and a union's empty row a shared record, so `fieldsOnly` takes
  the unit to use and `unionRow` is apart from `semanticUnion`.

## Phase 6: keep sharing in the item codec (complex) — done

The codec writes an object again each time it is met, so a cache entry would expand every shared type, and
decoding would give back separate copies.

- In `src/cache/item-codec.ts`, add a table of shared objects to the envelope. An object or array met more
  than once by identity is written there once, after the shared objects it contains, and referred to by index.
  Decode each on first use and return the same object afterwards. This needs a first pass that counts
  identities; keep the existing refusal of cycles.
- Do this for any object, not only types. The codec then reproduces what it was given, and needs no knowledge
  of types.
- `rebaseValue` (`src/cache/item-layout.ts`) moves positions in restored items by copying what changed. Have
  it remember the result for each object, so that sharing survives.
- Decoding keeps using `freezeChecked`, so a restored definition is frozen only under verification.
- Bump `ITEM_CODEC_VERSION` and run `bun run bundled-members`.

Done when:

- a round trip keeps sharing, with tests for shared objects inside shared objects, in a `Map` and a `Set`, and
  for a cycle still being refused;
- `bun run bench:codec` and the size of `src/frontend/bundled-snapshot.ts` (3,059,264 bytes now) are
  recorded before and after;
- `bun run bench:check` shows cold and warm runs no slower than before.

If encoding gets slower by more than the smaller output saves, keep only what Phase 5 needs and say so here.

Result: encoding takes about half as long as before and decoding about two thirds, so all of it is kept, for any
object. The output hashes are unchanged: plain, with `LAMINAR_VERIFY_IR=1`, and `--canonical`. Medians of 2 runs
of `bench:codec` and 3 of `bench:check` (each itself a median of 5 checks) of Phase 5 and this, alternating, on
the machine of the Phase 1 baseline:

| | before | after |
| --- | ---: | ---: |
| `bench:codec`, all 114 examples | 168.47 MB | 110.02 MB |
| `form`: size, and gzipped | 13.33 MB, 1.20 MB | 9.20 MB, 1.16 MB |
| `form`: encode, decode | 319 ms, 122 ms | 187 ms, 76 ms |
| `laminar:schema`: size, and gzipped | 6.75 MB, 0.64 MB | 4.60 MB, 0.62 MB |
| `laminar:schema`: encode, decode | 225 ms, 61 ms | 95 ms, 41 ms |
| `src/frontend/bundled-snapshot.ts` | 4,918,334 bytes | 3,557,432 bytes |
| The same, gzipped | 454,514 bytes | 443,596 bytes |
| Precompiled playground cache, and gzipped | 72.50 MiB, 5.64 MiB | 49.10 MiB, 5.41 MiB |
| `bench:check` asteroids, cold and warm | 1.67 s, 0.86 s | 1.57 s, 0.85 s |
| `bench:check` empty, cold and warm | 0.60 s, 0.43 s | 0.56 s, 0.41 s |

- The snapshot was 4,918,334 bytes when this phase started, not the 3,059,264 above: libraries were added to it
  after the plan was written.
- The long strings that the codec already wrote once and the shared objects are in one table. Entries are decoded
  in order rather than on first use: each is used at least twice, and an entry that refers to itself or to
  a later one is then an error instead of endless recursion.
- **The text of a value now tells which parts are one object, so it must not be hashed to identify the value.**
  `CheckKeyer.publishSupplied` did that, which this plan did not mention. It uses `textOfValue`, which writes
  equal values the same however they share.
- Under verification `finish` copied what it made with `structuredClone`, which separated the parts that the
  elaboration shares with its own `source`. The encoded text then depended on `LAMINAR_VERIFY_IR`, and
  `test/bundled-snapshot.test.ts` failed. The copy now leaves the source's objects as they are; they are frozen
  already.
- The definitions of an item are encoded one by one, so sharing is kept within each and within the header, and
  not between them.

## Phase 7: measure and decide what is next (simple) — done

- Run `bench:checked-types`, `bench:check` and `bench:check-scaling` against the base, alternating the versions.
  Record the tables here, including anything that did not improve.
- Update item 5 in the audit, and the checker part of item 11 in the architecture review, with the results.
- Describe the two rules in [architecture.md](../architecture.md): types in an elaboration are shared, so
  nobody may change one (tests freeze them to enforce it), and identity proves equality but not inequality.

Result: a check is 13% faster in process, and 6 to 16% faster from the command line. This compares the base
(`5d016ccd`) with the end of Phase 6 (`e6c81545`), alternating, on the machine of the Phase 1 baseline with
nothing else running.

`bench:checked-types`, medians of 5 runs each:

| | asteroids before | after | `form` before | after |
| --- | ---: | ---: | ---: | ---: |
| Whole check | 707 ms | 615 ms | 1,345 ms | 1,169 ms |
| `ElaborationBuilder.finish` | 47 ms | 51 ms | 138 ms | 132 ms |
| `lowerTypedUnit`, all definitions | 97 ms | 51 ms | 182 ms | 79 ms |
| `canonicalElaboration`, all definitions (the checker no longer runs it) | 94 ms | 76 ms | 211 ms | 163 ms |
| `freezeTree` on an unfrozen copy of the final units (a normal run no longer does it) | 60 ms | 33 ms | 135 ms | 62 ms |
| Type objects in the elaborations | 41,753 | 4,652 | 137,435 | 11,509 |
| Distinct types, counted per definition | 3,880 | 3,880 | 9,080 | 9,080 |
| Position objects in the elaborations | 18,256 | 4,215 | 46,245 | 10,765 |
| Distinct positions, counted per definition | 3,784 | 3,784 | 9,868 | 9,868 |
| Type objects in the lowered units | 51,430 | 7,214 | 124,647 | 14,216 |
| Distinct types, counted per lowered unit | 5,917 | 5,917 | 11,108 | 11,108 |

The last two rows were counted with a script of their own, which is not kept.

`laminar check` in a new process. The first four rows are `bench:check`, medians of 5 runs of it. The others
are medians of 9 checks:

| | Cache | before | after | |
| --- | --- | ---: | ---: | ---: |
| asteroids, `bench:check` | empty | 1.79 s | 1.63 s | −9% |
| | warm | 0.95 s | 0.84 s | −12% |
| empty, `bench:check` | empty | 0.63 s | 0.60 s | −5% |
| | warm | 0.43 s | 0.43 s | 0% |
| asteroids | `--no-cache` | 1.62 s | 1.52 s | −6% |
| | empty | 1.86 s | 1.57 s | −16% |
| | warm | 0.95 s | 0.83 s | −13% |
| `form` | `--no-cache` | 2.48 s | 2.24 s | −10% |
| | empty | 2.85 s | 2.43 s | −15% |
| | warm | 1.27 s | 1.07 s | −16% |

The cache that one check fills takes 5.9 MB on disk instead of 6.9 for asteroids, and 9.7 instead of 13.6 for
`form`. Runs of one version differ by up to about 30% between the fastest and the slowest, so read a row's
percentage as approximate.

`bench:check-scaling`, in milliseconds per declaration at the largest size, medians of 5 runs:

| Shape | Size | before | after |
| --- | ---: | ---: | ---: |
| one-line | 800 | 0.63 | 0.69 |
| five-line | 800 | 1.49 | 1.43 |
| two-case | 800 | 0.18 | 0.19 |
| test | 200 | 2.35 | 2.42 |

The output of the whole plan is that of the base: the `--canonical` hashes of all 627 files are equal. Compare two
versions in the same directory. The names of specialized definitions contain a hash that depends on the path of the
repository, so 7 files differ if the directories do.

What did not improve, or got slower:

- **Very small functions are slightly slower to check.** Twelve more alternating runs of the one-line shape gave
  0.64 and 0.68 ms at 400 functions, and 0.62 and 0.66 ms at 800: about 0.04 ms, or 5 to 7%, for each function.
  The ranges overlap, but the same runs put the step at Phase 4, and it stays. Numbering and sharing have a
  cost for each definition that repeated types have to repay, and such a function has hardly any.
- **The other shapes did not change** by more than the noise between runs. What this work removes grows with the
  size and depth of types, which these files do not have.
- **`finish` is no faster**: about 4 ms slower for asteroids and 6 ms faster for `form`. It now also does what
  `canonicalElaboration` did, and sharing costs about what it saves.
- **A warm check of the empty game did not change.** It is mostly startup.
- **Most of the in-process gain is from Phase 3**, which stopped the freezing, and not from sharing. Sharing
  gains mostly where a cache is written or read.

What is next. This is from one CPU profile for each app, of 10 warmed-up checks without a cache, so the shares are
approximate:

| Share of a check | asteroids | `form` |
| --- | ---: | ---: |
| Parsing (overstated: the harness shares no parses) | 15% | 15% |
| `finish` | 11% | 14% |
| Lowering | 9% | 7% |
| `ElaborationBuilder.prepare`, which copies and numbers the input syntax | 6% | 9% |
| of which numbering the nodes | 4% | 6% |
| Building the `Checker`, which imports schemes | 6% | 2% |
| Effect reachability (`reaching`) | 1% | 3% |
| `joinArms`, without checking the arms | 1% | 4% |

1. **Number the input's nodes more cheaply**, in `prepare`. The copying that this plan left alone is about 1%;
   the walk after it, which sorts the keys of every syntax node, is the larger part. It is small and local, so
   do it first.
2. **Import schemes on first use** (item 6 of the audit): up to 6%, and more as modules grow.
3. **Record only changed places at branches** (item 3 of the audit) is worth little for these apps: 1 to 4%, and a
   part of `finish` that was not measured. It is still the one for long functions with many branches, whose
   cost grows faster than their size.

No part that is left is large. A program-wide table of types is not justified by `check`; see below.

## Testing

Run these for each phase from 2 to 6, in parallel where they do not depend on each other:

- `bun run typecheck` and `bun run format:check`;
- `elaborated`, `canonical-elaboration`, `typed-ir`, `print-typed`, `mutual-recursion`, `item-codec`,
  `item-cache`, `item-layout`, `item-tiers` and `bundled-snapshot` in `test/`;
- `hash-checked-output.ts` against the previous phase.

Some platform tests already fail on Windows. Compare with the base rather than expecting none.

## Not in this plan

- **One program-wide table**, with `typeKey` as a field read. That would help specialization and the concrete
  layouts, not `check`. It is the rest of item 11 in the architecture review. Consider it with a profile of
  `build`.
- **Recording only changed places at branches** (item 3 of the audit). Sharing makes the repeated place states
  cheaper (5,424 for asteroids, 16,494 for `form`) but does not reduce their number.
- **Importing schemes on first use** (item 6), and **copying the input syntax** in `prepare`.
