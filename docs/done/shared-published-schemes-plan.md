# Plan: share published schemes and import them on demand

Status: complete, 2026-12-23. Covers step 6 of the
[architecture review](../spikes/architecture-review.md#suggested-order), which is
[finding 5](../spikes/architecture-review.md#5-checking-is-quadratic-in-definitions-per-file).

## Goal

Checking a definition should cost what the definition uses, not what the file contains. Today each
recursion group, type declaration and test does work proportional to everything declared before it.

This changes no language behaviour: the same programs check, with the same types and diagnostics.

## What the time goes to

Cold check through `analyzeProgram`, no cache, verification off. These are single runs, which vary by up
to about 20%. Milliseconds per declaration:

| Declarations | One-line functions | Five-line functions | Two-case types | Function and test |
| ------------ | ------------------ | ------------------- | -------------- | ----------------- |
| 200          | 2.6                | 4.3                 | 1.1            | 15.6              |
| 400          | 3.3                | 4.7                 | 1.5            | not measured      |
| 800          | 5.3                | 6.9                 | 3.3            | not measured      |

Tests are the worst: with 50, 100 and 200 of them the cost is 6.0, 9.1 and 15.6 ms each.

The review names scheme renumbering, the import list and cloning. Profiling shows a larger cost that it
missed: **every elaboration carries a binding for every global in scope**, used or not. Those are
converted, cloned and frozen in `ElaborationBuilder.finish`, and `canonicalElaboration` later throws
them away. Inclusive time in one run at 800 one-line functions (5.1 s; rows can overlap):

| Cost                                                                       | ms    |
| -------------------------------------------------------------------------- | ----- |
| `ElaborationBuilder.finish`, mostly unused globals                          | 2,062 |
| Renumbering every scheme (`imports` in the `Inferencer` constructor)        | 773   |
| Import list per group (`valueImports`), read only by the test-only `lowerTyped` | 602 |
| `Solver.generalize`, partly scanning globals that can have no free variables | 480  |
| A binding per global (`PlaceEnvironment.env`)                               | 103   |

Types and tests have their own causes. For types, renumbering constructors is 50% and rerunning
`comparableUnions` over every constructor is 29%. For tests, each one forks the checker, and
`module-check.ts` recomputes the display names of every definition once per test (33%).

**Trial.** A scratch copy dropped unused globals from `finish`, passed no environment to `generalize`,
and left out the import list. Nothing else changed:

| 800 functions | Now    | Trial  |
| ------------- | ------ | ------ |
| One-line      | 4.7 s  | 1.3 s  |
| Five-line     | 6.5 s  | 2.5 s  |

About 1,460 tests in nine files passed on it with IR verification on. The two failures were expected: a
canonicalization test that asserts the waste, and the `lowerTyped` test, whose imports were stubbed.
Of what remained, renumbering was over half. So phase 1 gives most of the gain, and phases 2 to 4
remove the rest.

## Design decisions

1. **Published schemes are immutable and shared.** A scheme is detached and frozen once, when it enters
   a `Checker`. After that, forks, snapshots, deltas and interfaces share the object. Freezing makes a
   missed mutation throw instead of corrupting another definition.
2. **A group imports a scheme the first time it is looked up.** Renumbering stays, because a scheme's
   variable ids mean something only in the solver that made them. It moves from the constructor to the
   first use, is remembered on the `Group`, and is shared by the group's members, who already share a
   solver.
   - *Rejected: negative ids for published schemes, so that nothing is renumbered.* It is faster still,
     but any code that binds a scheme's variable without instantiating it would then leak between
     definitions, and ids such as `t-1` break the numbering `canonicalElaboration` relies on.
3. **Locals and globals are separate layers of `Env`.** Only locals are copied when a scope opens and
   saved around a branch. A global has a scheme, and every path that writes or moves a place already
   refuses or skips those.
4. **An elaboration lists only the globals it uses, plus itself.** `canonicalElaboration` stays, since
   it still orders and renumbers, but it has nothing to drop.
5. **Facts about types are extended, not recomputed.** A type can refer only to earlier types and its own
   group, so the capabilities of an earlier type are final once it is published.
6. **Malformed external signatures are refused when they enter a checker**, not when first used. Otherwise
   `open-signature` would depend on whether a body happens to mention the name.
7. **Maps may still be copied shallowly** when a checker forks or a type group is declared. That is still
   linear, but cheap. Persistent maps are not worth their complexity unless the benchmark says so.
8. **No compatibility layer.** The `environment` parameter of `generalize`, the stored `names` and
   `imports`, and the raw elaboration's unused globals are removed outright.

## Phases

Each phase lands alone, with the tests in [Verification](#verification) passing.

### Phase 1: Stop producing what nobody reads (simple) — complete

Deviations: `canonicalElaboration` no longer drops globals at all, since `finish` now leaves them out with
the same rule (`referenceCounts` and `isNumberedId` in `elaborated.ts` are shared). The test
`freshens only quantified variables` in `test/infer.test.ts` tested the removed environment argument, so
it now checks that `generalize` quantifies every free variable and that each instance is fresh. Tests that
called `generalize(t, [])` lost the empty argument. `lowerTyped` lists its imports when it is called, so
they can include definitions published after the check.

- Add `scripts/bench-check-scaling.ts` and a `bench:check-scaling` script. It prints ms per declaration
  for the four shapes above at 100, 200, 400 and 800 (tests stop at 200). Record the baseline here.
- In `src/frontend/elaborated.ts`, have `finish` emit a global binding only if something in the
  elaboration refers to it or it is the definition's own.
- Remove the `environment` parameter of `Solver.generalize` (`src/frontend/types.ts:1239`). Only
  `finishGroup` passes one that is not empty, and its schemes are closed.
- Remove `names` and `imports` from the `checked` record in `src/frontend/check.ts`. `lowerTyped`, which
  only tests call, builds its import list when called.
- Update the test in `test/canonical-elaboration.test.ts` that expects a raw elaboration to be larger.

Baseline, before any compiler change (`bun run bench:check-scaling`, 33 s, cold check through
`analyzeProgram` with no cache, `LAMINAR_VERIFY_IR` unset; ms per declaration, best of two runs; a
function-and-test pair is one declaration). The shapes differ slightly from the table above: the
two-case type here is `type T := [A, B(Int)]`, and the sizes are 100 to 800 for the first three shapes and 50 to 200
for tests:

| Shape       | 50   | 100  | 200   | 400  | 800  |
| ----------- | ---- | ---- | ----- | ---- | ---- |
| one-line    | -    | 1.66 | 2.11  | 3.01 | 4.94 |
| five-line   | -    | 2.01 | 2.53  | 3.61 | 5.72 |
| two-case    | -    | 0.54 | 0.87  | 1.47 | 2.72 |
| test        | 4.09 | 6.28 | 13.04 | -    | -    |

Every generated program checked without diagnostics.

After phase 1 (same command, same machine, 18 s wall time):

| Shape       | 50   | 100  | 200   | 400  | 800  |
| ----------- | ---- | ---- | ----- | ---- | ---- |
| one-line    | -    | 1.05 | 1.12  | 1.56 | 2.56 |
| five-line   | -    | 1.65 | 1.79  | 2.30 | 3.16 |
| two-case    | -    | 0.55 | 0.87  | 1.38 | 2.75 |
| test        | 2.45 | 3.10 | 4.63  | -    | -    |

At 800 the one-line shape went from 4.94 to 2.56 ms per declaration, and five-line from 5.72 to 3.16. Tests at
200 went from 13.04 to 4.63. The two-case shape did not change, as expected:
its costs are phase 5's.

### Phase 2: Publish schemes frozen, through one door (simple) — complete

Deviations: published objects are shared by one module-level `WeakSet`, not per checker, since a
frozen object is published whichever checker holds it. `elsewhere` returns a published copy, cached per
published scheme, so every importer of one scheme shares one relocated copy. `fork` builds its copy
through the constructor and then installs every table of its parent, rather than copying the maps. The
`open-signature` check also refuses a row or bound that names a parameter which is not quantified, since
instantiation would otherwise find that out only when a body used the name. `infer.ts` keeps its own
check of its environment, because tests build an `Inferencer` directly; the free-variable part of the two
checks is therefore written twice. `recoverSignature` is split into a check and an install, so that
`declareHosted` edits the scheme before publishing it. `addTypes` and `functionsDelta` return the published
objects, and the clone of the delta in `unit-check.ts` is gone. `checkGroup` still clones the scheme it keeps
in `checked`, which is bookkeeping and not a table.

Writes left outside the doors (`install`, `installType`, `installConstructor` and their `uninstall`
counterparts): none to the environment, constructor or type tables. The other `.set(` calls in `check.ts` are
on the declared names, the sightings, the `checked` record, and a local `bindings` map. The `Inferencer`'s
own maps are not checker tables.

Benchmark after this phase, one run on the same machine (`bun run bench:check-scaling`; ms per declaration,
best of two; compare with the phase 1 table). An earlier run of the same code, under other load, was up to
40% slower on some cells, so single runs here vary by about that much:

| Shape       | 50   | 100  | 200  | 400  | 800  |
| ----------- | ---- | ---- | ---- | ---- | ---- |
| one-line    | -    | 1.01 | 1.32 | 1.68 | 2.84 |
| five-line   | -    | 1.81 | 1.92 | 2.45 | 3.44 |
| two-case    | -    | 0.64 | 0.86 | 1.55 | 3.02 |
| test        | 2.58 | 2.98 | 4.17 | -    | -    |

The cold check is about what phase 1 left, since most of what remains is in phases 3 to 5. Forks and
groups are cheaper: a micro-benchmark of one run on the same machine, with 300 definitions in the checker,
measured `fork` falling from 2.2 ms to 0.28 ms, and `checkGroup` from 5.8 ms to 2.5 ms.

- Add one private `install(name, scheme, definition, loc?)` to `Checker`, used by the constructor,
  `importInterface`, `publishGroup`, `restore` and `installSignature`. It checks that the scheme is
  closed, then detaches and freezes it unless it is frozen already. Do the same for constructors and
  type definitions. Detach before freezing: an alias body is the source's own syntax.
- `install` also maintains the small indexes `checkGroup` now finds by scanning `definitionIds` for each
  body: the name of `native/not`, and the names of `native/dup` and `native/size`.
- `declareHosted` edits a scheme in place. Have it build the final scheme before installing it.
- Give `elsewhere` a `WeakMap` from a frozen scheme to its relocated copy, and return the scheme itself
  when it has no effect limits to relocate.
- Remove the `structuredClone` calls that protected schemes and types: `definitions`,
  `typeDefinitions`, `checkedInterface`, `fork`, `functionsDelta` and `restore`.

### Phase 3: Split `Env` into locals and globals (simple) — complete

Globals are still built eagerly here, so this is a mechanical change that the type checker drives.

- Replace `type Env = Map<string, Binding>` in `src/frontend/infer/context.ts` with a class: `get`, `has`
  and `set`, `child()` in place of `new Map(env)`, `locals()` in place of iterating, and `names()` for
  spelling suggestions.
- `get` looks in the locals, then the globals. Members of the group are bound in the locals layer, so
  they shadow globals as now. They have a scheme too, so what walks `locals()` must still skip bindings
  with one.
- Use `locals()` for the `roots` that `case.ts` (two places) and `try.ts` save, and for `states`.
- `put` already refuses a global with `immutable-definition`. Have the other ownership code that changes a
  root, such as adding a loan, throw an internal error for one, so that decision 3 is checked everywhere.

Deviations: `Env` is a class in `src/frontend/infer/context.ts` over the eager globals map, with a
name-to-position index of the globals built once per environment. `locals()` returns entries, not
values, since `case.ts` needs the name of a root. It keeps the order a single map gave: a local that
shadows a global comes first, in the global's place, then the other locals in the order they were bound.
Spelling suggestions use `names()`, which is the old key order exactly. A randomised comparison against
the old `Map` model (scopes, copies, shadowing, 3,000 trials) matched on `names`, `locals`, `get` and
`has`; it lived outside the repo.

Walks of the whole environment, and what replaced them:
- `PlaceEnvironment.states` used `values()` then skipped schemes: now `locals()` then the same filter.
  Every global has a scheme, so the output is the same.
- `case.ts` (both `roots`), `try.ts` (`roots`): now `locals()`, de-duplicated as before. The old
  roots also held each global's root. A global can never be a lens target (`alias` and `fieldPlace`
  refuse a scheme, and `aslens` drops them), so no borrow, emptying or move reaches one, its state never
  changes, and `external`, `joinArms`, `caughtState` and the snapshots treat it as nothing. Dropping
  it is therefore the same.
- `case.ts` name lookup for a root (`[...env].find`): now `locals()`. A global root never reaches it,
  since nothing can consume one.
- `lambda.ts` (`sub.values()` filtered by parameter ids): now `locals()`. Parameter ids are never
  global ids.
- `unbound` and the suggestion calls (`env.keys()`): now `names()`, same order.

Group members are locals with a scheme, as the plan says. Their roots stay in the `roots` lists, as
before, since the old code did not skip them there. `states` skips them, as before.

Internal guard: `PlaceEnvironment` records the root of each global, and `assertLocal` throws a plain
`Error` for one. It is called in `put` after the `immutable-definition` check, in `restorePaths`, `lend`,
`viewOf`, `markShared`, the two borrow registrations in `let.ts`, and the owner's borrow in `openFocus`.
No legitimate path reaches it (see above, and a focus owner is always a generated or lens-parameter name).
No user-facing diagnostic changed. Test expectations and snapshots did not change.

Benchmark after this phase (`bun run bench:check-scaling`, run alone, best of two; ms per declaration).
This is a different session from phase 2, so compare it with the trial, not with the phase 2 row:

| Shape       | 50   | 100  | 200  | 400  | 800  |
| ----------- | ---- | ---- | ---- | ---- | ---- |
| one-line    | -    | 0.73 | 0.85 | 1.12 | 1.86 |
| five-line   | -    | 1.07 | 1.33 | 1.58 | 2.28 |
| two-case    | -    | 0.41 | 0.60 | 1.07 | 2.03 |
| test        | 1.48 | 1.88 | 2.51 | -    | -    |

### Phase 4: Import schemes on first use (complex) — complete

- Move renumbering out of the `Inferencer` constructor into a small `SchemeImports` class owned by the
  `Group`. `value(name)` and `constructor(key)` return the renumbered scheme and its parameters, which
  replaces `globalParameters`. Phase 2 checked that schemes are closed, so there is no free-variable scan.
- The globals layer of `Env` declares a binding the first time a name is looked up, through each
  member's own `ElaborationBuilder`. The filter from phase 1 then goes away.
- `NominalResolver.constructors` becomes a lookup with `get`, `has` and `casesOf(type)`. The last uses
  an index by type, which `constructorCount` needs too.
- Make `declaredConstructors` and `nominalTypes` on the solver functions that are called only while
  writing a diagnostic.
- Pass the original tables, not renumbered ones, to the checker for field defaults.
- The scheme `methodMember` returns to `solveMethods` comes from the checker without being renumbered,
  so its ids could collide with the group's. Import it by name like any other. If a program can be
  written that shows the collision, add it as a regression test.
- Add a test that counts imports: a body using two globals imports two, however many are in scope.

This is the risky phase. Variables, places and bindings are now numbered in order of first use, so
anything that depends on their order will show. `lower-typed.ts:351` and `:1547` read the order of
`bindings`; both compare lens bindings, whose relative order does not change.

`SchemeImports` (`src/frontend/infer/imports.ts`) holds two `ImportTable`s, `values` and `constructors`.
Each has `get`, which renumbers once, and `has`, which imports nothing. The `Group` owns it, so the
`Group` is now given the checker's tables and an `Inferencer` reads them from there.

Deviations:
- A lookup imports a scheme, but the binding is declared by its first **use** (`PlaceEnvironment.use`),
  not its first lookup. A use is the only thing in an elaboration that refers to a global, so none can be
  listed without a reference, and the filter in `finish` is gone with its helper. Some lookups never
  become uses: the member that meets a `where` clause, a name inside a region that recovery traps, and a
  member of the group. The other members of a group, and the methods of a `where` clause, are declared
  the same way. Only the definition's own binding is declared at once.
- `casesOf(type)` reads the cases from the type's definition, which lists them in the same order, so there is no
  index by type to build.
- `ElaborationContext.definitions` is gone: the import table knows the definition of each name.
- The check for `open-signature` in `infer.ts` is gone. No test built an `Inferencer`, whatever the
  note on phase 2 says, and every scheme that reaches one was published by a `Checker` or made by
  `generalize`.

Nothing in the checker rolls back: a failed or recovered check starts again with a new `Group`, and a
branch restores the state of places, never the solver or the builder. So a remembered import cannot
refer to discarded variables.

The scheme from `methodMember` could not collide. `solveMethods` asked it only for a name that was not in
scope, and it looks in the same table under the same name, so it always threw. A build that logged any
scheme it returned logged none over the examples, every program in the tests, and nine programs written
to reach it. There is no regression test, since there is no failing program. The checker is now asked
only for the diagnostic, and no scheme from it is used.

What changed in what is checked: in two programs of the test corpus, both recursive groups with a trapped body
that no longer uses its sibling, the elaboration loses an empty effect entry (`e0`, no names and no
includes). The type of the unused sibling used to be converted before the filter dropped it, which kept
the entry. Everything else is identical to the code before phase 1, in diagnostics and canonical elaborations,
over 548 checks of the examples, 1,632 of mutated examples and the 14,266 of programs in the tests.
Snapshots changed only in place numbers, in `print-concrete` and `optimized-ir/inspection`.

The fingerprints in `boundary/emit-golden`, `boundary/assembly-golden` and `boundary/contracts` are hashes of the
checked program, ids and bindings included. They had failed since phase 1, which left unused globals
out of it, and are updated here. With the fingerprint held constant, every emitted file is the same as before
phase 1, and the 42 programs hashed are equal once unused globals are dropped and ids renumbered.

Still proportional to the environment for each group: `comparableUnions`, with the constructor list and
the lists of type definitions it reads (phase 5). Nothing walks the values, except to suggest a spelling, or to
order locals when a scope shadows two globals.

Benchmark (`bun run bench:check-scaling`, run alone, best of two; ms per declaration), with the code before this
phase in the same session:

| Shape              | 50   | 100  | 200  | 400  | 800  |
| ------------------ | ---- | ---- | ---- | ---- | ---- |
| one-line, before   | -    | 1.10 | 1.07 | 1.41 | 2.39 |
| one-line           | -    | 0.36 | 0.36 | 0.27 | 0.27 |
| five-line, before  | -    | 1.41 | 1.56 | 1.94 | 2.86 |
| five-line          | -    | 0.85 | 0.74 | 0.75 | 0.72 |
| two-case, before   | -    | 0.47 | 0.69 | 1.27 | 2.75 |
| two-case           | -    | 0.19 | 0.27 | 0.47 | 0.92 |
| test, before       | 2.02 | 2.31 | 3.21 | -    | -    |
| test               | 0.92 | 0.96 | 1.10 | -    | -    |

### Phase 5: Extend facts about types (complex) — complete

- Keep the capabilities of published types on the `Checker` and give them to each `Inferencer`. The
  callers in `finishGroup` and `recoverySignature` then read them and compute nothing.
- Split `structuralUnions` so that it can take finished summaries and solve only for new constructors.
  `typeDeclarations` and `refuseLinearResults` use this for the group being declared. Compute it once
  for both.
- Compute the summaries of all imported types together, on first use, because interfaces are imported
  one at a time.
- Keep `comparableUnions` for whole programs. Add a test that over the examples the extended summaries
  equal what it computes from scratch.
- Extend the constructor import list the same way. `dropRequirements` rebuilds it for every member.

`Capabilities` (`src/frontend/capabilities.ts`) holds what `comparableUnions` finds for a set of types. It never
changes: `extended` makes those of a larger set, solving only for the new group, so a checker shares its
own with its forks. The checker's doors forget them whenever a type or constructor changes, and declaring or
restoring a group puts back the extended ones. `comparableUnions` takes the finished facts as one more
argument, so there is one solver. `Group.capabilities` is what `finishGroup`, `recoverySignature`,
`typeDeclarations` and the checker for field defaults read.

**Is an earlier type final?** Yes for every type whose names are all in scope: functions, parameters, opaque and
abstract types, uninhabited types and recursive groups. Linearity is no part of these facts; it is read from
the definition. The exception is a type that names one not in scope, which counts as not
comparable. Declaring that name later changes the answer, and can close a cycle through the older type.
`Capabilities` remembers such names, and solves for everything again if a group declares one. No program
reaches this: `rejects` blocks also hide whatever refers to a hidden type, and an interface cannot leak a private one.
None did in the 16,446 checks below. A direct caller of `fork` or `importInterface` can, and the tests do.
Importing an interface after the first use, or one that replaces a type, also starts again.

Deviations:
- The constructor import list is not extended but remembered for each constructor, beside the definition
  that gives its flags, for every checker that holds the scheme. `dropRequirements` looks up only the wrappers it
  takes apart. The imports are frozen, since they are now shared.
- `acceptsAsArgument` reads `Group.capabilities` too. `isCompatible` gives it types without constructors, so
  they are worked out from those, as before.
- `test/infer-layout.test.ts` lists the new module as one that `nominal` and `imports` may import.

One order changed. If the parameters that a recursive group needs comparable are found in more than one pass, a later
type that holds the group may list its own in another order, and so may the `Comparable` bounds of a function that
compares it. Solving for all types together let the later type see the group half done. The bounds are the
same set, a restored check lists them as a cold one does, and nothing in the examples or tests shows it.

`test/type-capabilities.test.ts` compares the two after every declared, restored, forked and checked group of the
examples, cold and then from a cache, order included.

Diagnostics and canonical elaborations are the same as before phase 1 for all 548 checks of the examples, all 1,632 of
mutated examples, and 14,264 of the 14,266 programs in the tests; the other two are the ones phase 4 lists. No
snapshot changed.

Benchmark (`bun run bench:check-scaling`, best of two; ms per declaration), with the code before this phase in
the same session:

| Shape              | 50   | 100  | 200  | 400  | 800  |
| ------------------ | ---- | ---- | ---- | ---- | ---- |
| one-line, before   | -    | 0.30 | 0.33 | 0.24 | 0.24 |
| one-line           | -    | 0.29 | 0.29 | 0.23 | 0.22 |
| five-line, before  | -    | 0.79 | 0.73 | 0.70 | 0.72 |
| five-line          | -    | 0.70 | 0.70 | 0.68 | 0.65 |
| two-case, before   | -    | 0.18 | 0.25 | 0.43 | 0.85 |
| two-case           | -    | 0.08 | 0.08 | 0.08 | 0.08 |
| test, before       | 0.82 | 0.89 | 1.09 | -    | -    |
| test               | 0.85 | 0.85 | 1.06 | -    | -    |

The two-case shape meets its target. Fifteen runs of each size, after a longer warm-up, have medians of 73 µs at 200, 77 µs at
800 and 94 µs at 1,600. What still grows is copying maps when a group is declared (decision 7).

### Phase 6: Tests and display names (simple) — complete

- In `src/module-check.ts`, remember the result of `named` for each definition, so that a definition
  shared by every test is given display names once.
- In `src/frontend/unit-check.ts`, compute the imports and nominal types that tests share once. The path
  for cached tests already does this with `shared`.
- Measure what a fork costs after phase 2. If copying its maps is still over 5% of the time for a file of
  tests, let a fork read through to its parent and hold only its own additions.

Deviations:
- The memo for `named` is a `WeakMap` made inside `nameDefinitions`, so it lives for one unit's analysis. Its
  result depends on the unit's reporter, the program's sources and its keyer, all fixed for that call, so a
  definition is named the same way for every test in the unit, and a unit never shares with another.
- Naming alone could not share anything: `analyzeUnit` qualified every definition again for each test (new
  objects with the unit's source id and paths), so the tests never held the same object. `qualifyDefinition`
  in `analyzeUnit` now keeps one copy per definition for the unit, which the naming memo then shares. This
  was not in the plan.
- `checkTest` no longer returns `imports`. Every test, cached or checked, now takes the file's `imports` and
  `nominalTypes` from one `sharedByTests()`, made the first time a test needs them. A test's fork reads the
  same tables, and all definitions are checked before any test, so the file's checker does not change between
  tests. Checked with a temporary assertion, not kept: after each checked test body, the fork's `imports` and
  `nominalTypes` equal the file's, by JSON. That held in `module-integration`, `compiled-single-build`, `infer`,
  `mutual-recursion`, `method-calls` and `module-interfaces`, and in 50 tests of the benchmark's test shape.
- The test for the names is in `test/module-check-names.test.ts`. It checks that one definition is the same
  object in every test, and that its display names equal those of a one-test program.

Fork cost, measured after phase 2 (CPU profile, `bun --cpu-prof` on the test shape at 200 pairs, six runs of
one checked file, 1,440 ms in all, inclusive shares of that total):
- `fork` as a whole: 17.2%. Its parts: the `Checker` constructor 13.3%, which installs the prelude again (a
  fresh set of schemes, each published, cloned and frozen), and then `inherit` 3.5%, which replaces every table
  the constructor filled. Map copies and `structuredClone` of `declaredNames` are 0.4%.
- Copying the maps (`inherit`, the clone and the copied maps), which is what the threshold is about: about 4%,
  under 5%. So a fork does not read through to its parent, and nothing was made more complex.
- The constructor's prelude work is the bigger cost, and it is thrown away by `inherit`. This paragraph was
  wrong to say the work was left as a follow-up for all of it. The environment part was fixed in commit
  `a60afedf`: a fork now passes an empty table to the constructor, so the builtin bindings are neither built
  nor installed in a fork. What remains is installing the prelude types and constructors. Measured in
  Phase 7 (CPU profile of the test shape at 200 pairs, six checks, final code, with the profiler's
  overhead): the constructor, when a fork calls it, is 8.0% of all samples. Of that, the prelude's
  constructors and types are 7.9%: installing constructors 3.3%, building them 2.4%, installing types 1.8%,
  building types 0.4%. That is a constant cost per fork, not proportional to the environment. It stays a
  follow-up, since skipping it is a small change, but it was not one of the two profiles Phase 7 checked.

Benchmark (`bun run bench:check-scaling`, run alone; ms per declaration, best of two). The rows are from one
session, with the code before this phase, a `git archive` of HEAD, run alongside the current tree at the same load
(about 5 on 18 cores). Before:

| Shape            | 50   | 100  | 200  |
| ---------------- | ---- | ---- | ---- |
| test, before     | 1.15 | 1.14 | 1.39 |
| test, before     | 1.09 | 1.23 | 1.40 |

After, the final full run, alone (the one-line and five-line rows are the same within noise between the two sessions):

| Shape       | 50   | 100  | 200  | 400  | 800  |
| ----------- | ---- | ---- | ---- | ---- | ---- |
| one-line    | -    | 0.40 | 0.42 | 0.33 | 0.32 |
| five-line   | -    | 1.01 | 0.95 | 0.92 | 0.90 |
| two-case    | -    | 0.12 | 0.10 | 0.10 | 0.11 |
| test        | 0.98 | 0.94 | 0.96 | -    | -    |

The test shape's ratio of 200 to 50 is 0.98, against 1.2 to 1.3 before, so it meets the target of at most 1.25.
Before this, a run in the tree at higher load (load about 10) gave 1.4 to 1.5 at both sizes, so single runs vary.

Comparison (`tmp/p4`, rerun after this phase, against the code before phase 1): diagnostics and canonical
elaborations are the same for 548 of 548 checks of the examples, 1,632 of 1,632 mutated examples, and 14,264 of
14,266 programs from the test files. The two that differ are the ones phase 4 lists. Caveats: the comparison reads
only the program's own elaborations, not the test elaborations this phase changes, and only 156 of the 14,266
programs have a `test` block within their first 200 characters, which is how the script keys them. So it does not
exercise test elaborations; the focused test and the test files in the verification list do.

Verification: `verify.sh` passes, with one timeout. `codes/constant-budget.lm` in `diagnostics` took 5.5 s under
load 15 and failed its 5 s limit. Run alone it passes in 2.6 s. The other test files also pass: `deferred-type-errors`,
`module-check-outcomes`, `option-split`, `parser-recovery`, `computed-consts`, `module-scopes`.

### Phase 7: Measure and close (simple) — complete

- Record the final numbers beside the baseline, and run `bench:item-cache` and `bench:edits` to check
  that edits are no slower.
- Profile 1,600 functions once more. List anything still proportional to the environment here, and fix it
  only if it is over 5%.
- Update finding 5 of the review, and move this plan to `docs/done/`.

Deviations and findings:
- The profile found two costs in the checker that were over 5% and are small to fix. Both are in the
  two-case profile at 1,600, and both are fixed in `ad574c36`:
  - `addTypes` compared every declared name in the file with the checker's table, to find what the group
    changed. Only the group's own names can change (`reserveType` is the only writer), so the group now reads
    only those. The scan was 21% of the cold two-case check at 1,600 (the iteration over the table 15.3%, the
    filter callback 5.6%). Its growth is gone: the per-declaration time from 800 to 3,200 went from 1.18 times
    to 0.95 times under the profiler.
  - `resolveDecl` copied the whole type scope for every declared type. The scope is read and never written,
    so it is copied only when a parameter hides a name. That copy was 5.7% of the check at 1,600.
  - Parameterized types still copy the scope. The profiles have none, so the share of that case is not measured.
- Phase 7 changed two compiler files, so `verify.sh` and the `tmp/p4` comparisons were rerun (below). No test
  or expectation changed.

**Final numbers.** Original is `tmp/baseline`, the code before phase 1; HEAD is `ad574c36`. Each pair ran in
the same few minutes, one tree at a time, with `uptime` before and after. The machine is shared, and its
load moved during these runs (the 1-minute average was between 4 and 7 on 18 cores, and above 8 in one run);
the ratios below are more reliable than the absolute times.

`bun run bench:check-scaling`, ms per declaration, best of two runs in each invocation, two rounds
alternating the trees:

| Shape / round   | 50     | 100  | 200  | 400  | 800  | Load before, after |
| --------------- | ------ | ---- | ---- | ---- | ---- | ------------------ |
| one-line, HEAD  | -      | 0.29 | 0.27 | 0.24 | 0.23 | 5.54, 5.65         |
| one-line, orig  | -      | 1.16 | 1.48 | 2.23 | 3.64 | 5.65, 4.70         |
| five-line, HEAD | -      | 0.69 | 0.71 | 0.66 | 0.66 | 5.54, 5.65         |
| five-line, orig | -      | 1.54 | 1.94 | 2.67 | 4.34 | 5.65, 4.70         |
| two-case, HEAD  | -      | 0.08 | 0.08 | 0.07 | 0.07 | 5.54, 5.65         |
| two-case, orig  | -      | 0.30 | 0.44 | 0.82 | 1.65 | 5.65, 4.70         |
| test, HEAD      | 0.60   | 0.60 | 0.62 | -    | -    | 5.54, 5.65         |
| test, orig      | 2.77   | 4.22 | 9.47 | -    | -    | 5.65, 4.70         |
| one-line, HEAD  | -      | 0.29 | 0.27 | 0.24 | 0.24 | 4.70, 4.56         |
| one-line, orig  | -      | 1.22 | 1.47 | 2.12 | 3.69 | 4.56, 4.56         |
| five-line, HEAD | -      | 0.70 | 0.70 | 0.67 | 0.64 | 4.70, 4.56         |
| five-line, orig | -      | 1.41 | 1.83 | 2.63 | 4.25 | 4.56, 4.56         |
| two-case, HEAD  | -      | 0.08 | 0.07 | 0.07 | 0.06 | 4.70, 4.56         |
| two-case, orig  | -      | 0.33 | 0.51 | 0.92 | 1.76 | 4.56, 4.56         |
| test, HEAD      | 0.65   | 0.59 | 0.62 | -    | -    | 4.70, 4.56         |
| test, orig      | 2.93   | 4.50 | 9.75 | -    | -    | 4.56, 4.56         |

The two-digit figures cannot show the two-case ratio, so `tmp/precise/precise.ts` took medians of 15 checks per
cell, in ms per declaration, in four sessions for HEAD, three for `a60afedf` (the commit before the two fixes
above), and one for the original. Ratios are within a session, with the range over sessions:

| Ratio                  | HEAD, median (range)    | `a60afedf`, median (range) | Original  |
| ---------------------- | ----------------------- | -------------------------- | --------- |
| one-line, 800 / 200    | 0.86 (0.70 to 0.91)     | 0.89 (0.87 to 1.00)        | 2.58      |
| five-line, 800 / 200   | 0.93 (0.87 to 0.97)     | 0.90 (0.89 to 0.96)        | 2.28      |
| two-case, 800 / 200    | 1.02 (0.90 to 1.04)     | 1.04 (0.98 to 1.21)        | 3.82      |
| two-case, 1,600 / 200  | 1.02 (0.90 to 1.06)     | 1.20 (1.15 to 1.40)        | 8.33      |
| test, 200 / 50         | 0.90 (0.83 to 0.94)     | 0.85 (0.83 to 0.90)        | 3.31      |

The absolute medians for HEAD at 800 are 0.23 ms per declaration for one-line functions (range 0.21 to 0.28),
about 0.18 s for the whole file, against 3.82 ms and 3.05 s for the original on this machine in its one session.

**Targets**, checked one by one:
- Cost per declaration at 800 at most 1.25 times that at 200, for functions and types: met. One-line 0.86,
  five-line 0.93, two-case 1.02 (ratios of medians above). Before the two fixes, `a60afedf` was 1.04 at 800 and
  1.20 at 1,600, so the fixes are what keeps the two-case growth flat past 800.
- Tests, same ratio between 50 and 200: met. 0.90 (the original's ratio was 3.31). The bench script's two rounds
  give 1.03 and 0.95 at 200 against 50.
- 800 one-line functions under 0.8 s: met. 0.18 s median, worst session 0.22 s. The original takes 3.05 s on
  this machine, so the 4.7 s in the target's estimate was measured elsewhere and is not used here.
- No timing assertion in CI: met. Nothing added in phases 1 to 7 asserts a time: `git diff 88d0f1f9 HEAD -- test`
  adds no `performance.now` assertion. Three older tests have one (`tasks`, `parser-recovery`, `diagnostics`).
  The import-count test (`test/scheme-imports.test.ts`) guards the behaviour.

**Edits and item cache** (`bench:item-cache` and `bench:edits`, one tree at a time; the edits benchmark runs one
fresh process per example and reports medians):
- `bench:item-cache` on `examples/flow.lm`, ms, median of nine checks:

  | Check                              | Original | HEAD |
  | ---------------------------------- | -------- | ---- |
  | no cache                           | 200      | 75   |
  | cold cache                         | 211      | 91   |
  | warm, unchanged                    | 24       | 25   |
  | warm, one body edited              | 26       | 25   |
  | warm, a comment on top             | 28       | 28   |
  | warm, whitespace in one function   | 25       | 26   |
  | warm, one test added               | 26       | 25   |

  Load 5.00 to 5.24 for the original, 4.85 to 5.00 for HEAD. Nothing is slower beyond a millisecond.
- `bench:edits`, two pairs for the final HEAD, medians over the examples (ms: cold, body, signature, comment):
  pair 1, HEAD 165, 54, 61, 45 against original 184, 54, 63, 45; pair 2, HEAD 143, 48, 50, 39 against original
  179, 52, 70, 47. Summed over examples, HEAD's cold checks were 18% to 42% lower in both pairs.
- Pair 1 had the warm body and comment columns 6% to 7% higher on HEAD (the median of per-example ratios was 1.06
  and 1.07). Pair 2 had them 18% to 20% lower, while the original's run ended at a load of 8.4. The difference
  did not come back, so I did not find a cause. Before the two fixes, `a60afedf` was run twice against the
  original, and its warm sums were 15% to 20% lower in both runs, so there is no sign that the warm path is slower.

**Profiles.** CPU profiles (`--cpu-prof-interval 250`, three checks in one process after a warm-up of 50 other
declarations) are in `tmp/profile` in the job directory, not the repo. Profiling inflates the absolute times
(one-line functions take 0.26 to 0.29 ms per declaration under the profiler, and 0.21 to 0.40 ms without it across
the sessions above), so only the shares and the growth between sizes are used.

- One-line functions, final code: per-declaration time under the profiler is 294 µs at 800, 271 µs at 1,600 and
  255 µs at 3,200. From 800 to 3,200, the only items above 1% of the time that grow by more than 1.15 times are
  the per-body callback in `checkGroup` (`check.ts:1100`, 5% of the time, 1.16 times), `Object.entries` (2.8%,
  1.28 times, not identified) and a call in `call.ts:599` too small to measure at 800. None was investigated.
  The biggest items are per
  declaration, not per environment: `structuredClone` is 22% of the check at 1,600, mostly in `finish` (17
  points, through `publish`), and loading and parsing the file is about 9%.
- Two-case types, final code, at 1,600: `addTypes` is 56%, and within it the work is per type group.
  Three items copy a table of the file's declarations or types for each group, so they grow with the file:
  - a copy of the type definitions in `typeDeclarations`: 4.4%;
  - the copy of the capabilities in `Capabilities.extend`: 2.8%;
  - a copy of the declared names in the `Inferencer` constructor: 2.7%.
  Together 9.9%, each under 5%, so they stay as follow-ups. Decision 7 accepts the copies, and the per-declaration
  time is flat from 800 to 3,200 (113 µs to 107 µs under the profiler).
- Two-case types also grow faster than linearly in the file's dependency graph, outside the environment:
  `stronglyConnected` is 4.7% and `groups` 2.9%, and their per-declaration cost grows about 1.5 times from 800
  to 1,600 declarations. A follow-up, not a fix.
- Tests, 200 pairs, six checks: `fork` is 11.0% of all samples, and the `Checker` constructor, as a fork calls
  it, is 8.0% of all samples. The prelude's constructors and types are 7.9% of all samples, a constant per fork
  (see the phase 6 notes above).

**Verification.** `verify.sh` passed on `ad574c36`, all checks and test files. The comparisons in `tmp/p4` gave
548 of 548 diagnostics and canonical elaborations for the examples, 1,632 of 1,632 for the mutated examples, and
14,264 of 14,266 programs from the tests, the two known from Phase 4. `dump-tests.ts` gave 388 of 388 the same.
The files directly covering the changed code also pass: `module-check-names`, `module-check-outcomes`,
`computed-alias`, `nominal-union`, `nominal-data`, `type-capabilities`, `scheme-imports`, `published-schemes`.
No snapshot or expectation changed.

**Follow-ups, with their shares** (not fixed in this plan):
- Installing the prelude's types and constructors in every fork: 7.9% of the test shape (constant per fork).
  Skipping them would be a small change, but it was not one of the two profiles this phase checked.
- Copies of the type tables for each group: 9.9% of two-case at 1,600, in three places, each under 5%.
- Parameterized types copy the type scope in `resolveDecl`; not measured.
- The dependency graph of a file of types: `stronglyConnected` and `groups`, 7.6% together, growing about 1.5
  times per doubling.
- `structuredClone` of each elaboration in `finish`: 22% of the one-line check, constant per declaration and not
  proportional to the environment. It is the largest single cost left, and it is not a small change, since the
  copy detaches the result from the builder's objects.

## Targets

- Cost per declaration at 800 is at most 1.25 times that at 200, for functions and types. For tests, the
  same ratio between 50 and 200.
- 800 one-line functions check in under 0.8 s on the machine that takes 4.7 s now. This is an estimate:
  the trial's 1.3 s, less most of the renumbering.
- No timing assertion in CI. The import-count test guards the behaviour without being flaky.

## Verification

Run these for every phase, plus `bun run typecheck` and `bun run format:check`:

- Checker: `infer`, `elaborated`, `canonical-elaboration`, `mutual-recursion`, `method-calls`,
  `effects`, `typed-ir`, `print-typed`, `builtin-member-resolution`.
- Caches, which compare cold and restored checks: `checker-cache`, `item-cache`, `item-codec`,
  `cache-keys`.
- Phases 3 and 4: `case-focus`, `lens-branches`, `linear-corpus`, `owned-lenses`, `linear-throws`.
- Phases 2 and 5: `module-interfaces`, `opaque-interfaces`, `opaque-equality`, `nominal-data`,
  `constraints`, `diagnostics`.
- Phase 6: `compiled-single-build`, `module-integration`.

A changed snapshot is acceptable only if the difference is in numbering. Read each one before updating it.

## Out of scope

- Breaking up `analyzeProgram` (step 5). The review suggests doing it first for readability. This plan
  touches only `named` there, so neither has to wait for the other.
- Costs that grow with the number of modules, or in lowering and the backends.
- Sharing one solver between groups.
