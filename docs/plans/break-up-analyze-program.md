# Break up `analyzeProgram`

Status: in progress
Date: 2026-12-23
Source: [architecture review](../spikes/architecture-review.md#suggested-order), step 5 (finding 7)

`analyzeProgram` in `src/module-check.ts` is one 879-line function, most of it one loop body with dozens
of locals that closures share. This plan turns it into small top-level functions, in the style of
`call()` in `src/frontend/infer/visit/call.ts`. What it reports, publishes and caches stays the same.

It comes before step 6 (share published schemes), which changes how environments are built and passed.
After this plan, that code is in one place.

## Before starting

Land the `arch-review-steps-2-4` branch first. It edits `analyzeProgram`, `checkProgramTests` and
`backendError`, adds the import-rule test, and turns on `noUnusedLocals`. Line numbers below are for
`46546d70`.

## What makes it hard to split

These are the facts that a mechanical extraction would get wrong.

1. **Names arrive through a callback.** `transform` runs inside `analyzeUnit` and assigns the outer
   locals `originalNames` and `ownItems`. The `catch` needs those names too, to report a failed check.
2. **`rejectionScope` is filled in after it is passed.** `analyzeUnit` gets the object by reference, and
   `transform` later adds the file's own names to its maps, through casts.
3. **`transform` can run again after checking.** `elaborateSignature` calls `prepareFile` with it, for a
   platform contract's signature. Today that overwrites the recorded names and adds a made-up
   `signatureOf` to the rejection scope.
4. **Order matters.** A unit's display names use `metadata` as it was *before* the unit was added. Traps
   are reported during naming, also before that. Leaks must be settled before `inferred-export`,
   bindings and the interface, since they withdraw exports.
5. **An unavailable dependency hides import errors.** If any import has no interface, the unit is skipped
   and its own import errors are dropped. That is deliberate: it avoids cascades.
6. **Deferral keeps earlier diagnostics.** When the check then fails, import errors already found are
   still reported, followed by the ones thrown.

## Target

```ts
export function analyzeProgram(root: SourceUnit, split: SplitOptions): CheckedProgram {
    const program = startProgram(root, split);
    for (const unit of program.graph.order) {
        const supplied = split.graph.moduleInterfaces?.get(unit.source.id);
        if (supplied) addSupplied(program, unit, supplied);
        else addOutcome(program, unit, checkModule(program, unit));
    }
    return finishProgram(program);
}
```

`checkModule` reads `program` and returns an outcome. Only `addSupplied` and `addOutcome` write to it.

```ts
function checkModule(program: Readonly<ProgramState>, unit: ModuleUnit): ModuleOutcome {
    const imports = resolveImports(program, unit);
    if (!imports) return { kind: 'skipped' };
    if (imports.errors.length && !program.defer) return failed(imports.errors);
    const names = new UnitNames(program, unit, imports);
    // analyzeUnit, then:
    //   collectExports -> withdrawLeaks -> checkPublished -> nameDefinitions -> publishInterface
}
```

| File                                | Holds                                                                         |
| ----------------------------------- | ----------------------------------------------------------------------------- |
| `src/module-interface.ts`           | the types `ModuleInterface`, `ModuleExport` and `UnitBindings`                 |
| `src/module-check.ts`               | `analyzeProgram`, `checkModule`, program state, and the lowering entry points |
| `src/module-check/metadata.ts`      | the metadata of every module so far, and merging of IR imports                |
| `src/module-check/imports.ts`       | what a unit's imports bind, refuse and poison                                 |
| `src/module-check/names.ts`         | rewriting a unit's names to identities                                        |
| `src/module-check/report.ts`        | identities shown as source names, and import chains                           |
| `src/module-check/exports.ts`       | exports, private-type leaks and `inferred-export`                             |
| `src/module-check/publish.ts`       | the interface, bindings, schema members and schema shapes                     |

## Design decisions

- **Return results, and write them in one place.** The alternative is to pass a large mutable context to
  each step. That is what makes the C and Go lowerers hard to follow, and is what finding 7 criticises.
- **Functions take what they use.** Only `checkModule` and the functions that write take the whole
  program state. The rest take named inputs, so each can be called from a small test.
- **`UnitNames` is the one stateful helper.** A callback has to record something, so one class owns it. It
  records the *first* expansion of the file, and later ones do not change it. This settles facts 1 and 3.
- **`analyzeUnit` takes `rejection`, a function, in place of `rejectionScope` and `rejectionTransform`.**
  `rejection()` returns `{ scope, transform }`, and is called only after the file is prepared. Nothing is
  then filled in behind the checker's back. `analyzeProgram` is the only caller, so no old form is kept.
- **Metadata has mutable types where it is built.** `ProgramMetadata` uses `Map`, and is passed on as a
  read-only `CheckedInterface`. This removes the eight `as Map` casts for metadata; `rejection` removes
  the other three.
- **`ModuleInterface` moves to a file directly in `src/`.** `frontend/check-keyer.ts` and
  `check-options.ts` need the type but not the checker. In `src/module-check/` it would add an upward edge
  from `frontend`. `modules.ts` still exports it.
- **No speed work, except building display names once per unit.** They are now rebuilt for every
  reported trap. Other work that grows with the number of modules, such as `reachable` and `allTypes`,
  is left for step 6.

Not included: splitting `analyze` in `unit-check.ts`, moving other files out of `src/`, or changing
`checkProgramTests` beyond the import merge in phase 2.

## Rules for every phase

- One commit, with `bun run typecheck`, `bun run format:check` and the quick gate passing.
- No snapshot, golden file or expected message changes. If one does, the phase has a mistake.
- Move code with its comments. Leave no wrapper or re-export behind, other than those in `modules.ts`.
- Add each new file that raises a code to `files` in `test/diagnostics-coverage.test.ts`. That test finds
  codes by matching source text such as `fail('import-conflict'`, so keep that form. If a file is missing
  from the list, the test still passes but no longer checks its codes.
- Give `src/module-check/` a row in `test/import-rules.test.ts`. No other directory may import it.

**Quick gate**, under a minute when the files run in parallel:

```sh
bun test --parallel=4 ./test/modules.test.ts ./test/module-interfaces.test.ts \
  ./test/module-scopes.test.ts ./test/module-integration.test.ts ./test/module-check-outcomes.test.ts \
  ./test/opaque-interfaces.test.ts ./test/published.test.ts ./test/deferred-type-errors.test.ts \
  ./test/testing.test.ts ./test/diagnostics-coverage.test.ts ./test/frontend-compatibility.test.ts \
  ./test/checker-cache.test.ts ./test/cache-keys.test.ts ./test/boundary/stage1-gate.test.ts \
  ./test/platforms/effect-identities.test.ts ./test/platforms/phase5-resources.test.ts
```

**Slow gate**, for phases 4, 7 and 8 only: `item-cache` (about 95 s), `schema-shapes-lists` (35 s),
`schema-stage5` (125 s) and `platforms/phase6-stage0` (50 s).

One `module-integration` test starts the CLI several times and can exceed Bun's 5-second limit on a busy machine. Run
that file alone before treating a timeout there as a failure.

## Phase 1: pin down today's behavior (simple)

- Add `test/module-check-outcomes.test.ts`, which calls `analyzeProgram` on small in-memory graphs and
  checks what existing tests leave implicit:
    - facts 5 and 6 above, including the order of the diagnostics;
    - withdrawing one leaking type makes another export leak, and both are withdrawn when deferring;
    - `schemaMembers` through a public alias, and for an opaque type;
    - `rootScope` leaves out names from a compiler-only import;
    - a `rejects` block that uses the file's own names, an imported name, and a name that is also
      built in;
    - calling `root.elaborateSignature` changes no later result, such as settling a `rejects` block.
- Write a comparison script in the job's temporary directory; do not commit it. It runs `analyzeProgram`
  from a worktree at the starting commit and from the current tree, over the examples and the module
  tests' graphs, both strict and deferred, and compares interfaces, bindings, scopes, elaborations,
  imports and diagnostics. Use `canonical` and `difference` from `test/cache-equivalence.ts`. Key maps by
  source id, and leave out functions and checkers. Aim for under a minute.
- Later phases run this script as well. Put its path in this document while the work is in progress.

Script: `/Users/jared/.claude/jobs/87717c8e/tmp/compare-analyze.ts` (not committed). Usage:
`bun compare-analyze.ts <baseline-root> <current-root>`. It exits 1 on any difference or unloadable graph. It
runs 162 graphs, each strict and deferred: 38 in memory, and 124 examples. Applications go through
`prepareProject`, so they are checked with their real platform. 92 of the 324 runs throw at the starting
commit, on purpose. It takes about a minute. Set `COMPARE_VERBOSE=1` to list what threw.

The starting commit is `02e73168` merged with the finished `arch-review-steps-2-4` (`2440e480`). A copy is in
`/Users/jared/.claude/jobs/87717c8e/tmp/baseline2`, to pass as `<baseline-root>`. Do not run the script and
the slow gate at the same time: the gate's tests then time out.

Pinned behavior that looks wrong (kept, for phase 4 and phase 6 to decide):

- A `rejects` block that defines a built-in name, such as `fn fst(x)`, fails with `duplicate-definition`
  from the checker. The phase 4 text says a block "may redefine a built-in, which then keeps its plain name".
  The plain name is kept for uses (`{ fst(1) }` is refused with `mode-mismatch`), but the definition is refused.
- When a leak withdraws `Mod.Mid`, the other withdrawn export `get` is recorded with `Mid`'s diagnostic, whose
  primary span is at `Mid`'s declaration, not at `get`. `onTypeErrors` gets one `private-type-leak`.
- Calling `elaborateSignature` leaves no visible trace in `rejects` settlement. The made-up `signatureOf` name
  (fact 3) stays unbound in a `rejects` block that uses it. This is not a bug today, but phase 4 must keep it so.
- The phase 6 suspected leak mark bug was not probed in this phase.

Status: complete.

If a test shows behavior that looks wrong, record it here and keep it. Fixes are separate commits.

## Phase 2: types, metadata and import merging (simple)

- Create `src/module-interface.ts`, and point `check-options.ts`, `check-keyer.ts` and `schema-js.ts` at it.
- Create `metadata.ts` with `ProgramMetadata` and `addInterface(metadata, checked)`. The supplied and
  checked paths add the same four tables, so both use it.
- Add `mergeImports(into, entries, context)` for the "Inconsistent IR import" rule, and use it in
  `checkProgramTests`, which has a copy. Supplied interfaces overwrite instead of merging; keep that.
- Extract the supplied-interface branch as `addSupplied`.

Status: complete.

## Phase 3: imports (simple)

- Create `imports.ts` with `resolveImports`, which returns the unit's `ImportScope`, or `undefined` when a
  dependency is unavailable (fact 5). Split it into collecting declarations, binding one import edge, and
  binding its `exposing` list.
- `poisonRefused` is a second function, called only when deferring. It adds the poison for names whose
  import was refused.
- `fail`, `bind` and `poison` become functions over an `ImportScope` that is being built. The type that
  leaves the file is read-only.

Status: complete.

## Phase 4: names (complex)

- Create `names.ts` with `UnitNames`. `transform(expanded)` rewrites the file and records its first
  expansion. `rejection()` gives the scope and transform for `rejects` blocks. `written` is what was
  recorded, or `undefined` if expansion failed.
- Split the rewriting into `findCollisions`, `localScope`, `resolveTopItem` and `remapNames`, none of which
  needs the class. Make the difference between a file and a `rejects` block an explicit parameter: a
  block may redefine a built-in, which then keeps its plain name.
- Change `UnitCheckOptions` to `rejection`, and update its two uses in `unit-check.ts`.

This phase is complex because of facts 1 to 3. Run the slow gate.

Status: complete.

## Phase 5: reporting (simple)

- Create `report.ts` with `displayNames(...)`, which builds the table from identity to source name, and
  `showNames(table, diagnostics)`, which applies it.
- Build the table once per unit, on first use. This is safe because the first report comes after expansion,
  and `metadata` does not change until the unit is added (fact 4). Sort the names once as well.
- Move `display` and `named` out as `nameDefinition`. It must still call `keyer.derive` for each copy.
- Move the import-chain code here as `importChains(graph)`.

Status: complete.

## Phase 6: exports and leaks (simple)

- Create `exports.ts` with `collectExports`, `exposedPrivateTypes` (now `exposes`), `leakDiagnostic`,
  `withdrawLeaks` and `checkPublished`.
- `withdrawLeaks` returns the exports that remain and the paths that are unpublished. It does not change
  its arguments.
- **Check a suspected bug.** A leak's "declared here" mark pairs the *declaring* file with a position found
  by name in the *current* file. If a type from another module leaks and this file has a private type of
  the same name, the mark is wrong. Try to reproduce it when deferring. If it is real, fix it in a
  second commit with a test, by adding the mark only when the current file declares the type.

Outcome: real, and fixed. `Token` is `type Hidden := String` with `type opaque Token := Hidden` and
`impl Token { fn leak(token) { let Token.(Hidden.(text)) = token; Hidden.(text) } }`. `Use` declares its own
`type Hidden := Int` and `impl Use { fn go(t: T) { t.leak() } }`, with `import Token as T`. Withdrawn exports
are not bound by name, but `checked.values` still holds them (`publicValues` is taken before withdrawal), so
`t.leak()` type-checks in `Use` and `Use.go` exposes `Token`'s `Hidden`. When deferring, the leak's
"declared here" mark was taken from `Use`'s own `Hidden` at offset 18, so it named `Token.lm` at 18..24. The
fix (`leakDiagnostic`) marks only a type whose declaring sourceId is this unit. Output that changes: only the
`private-type-leak` on `Use.go`, whose related list drops the wrong `Token.lm` entry. Its message and primary
span stay the same. Test: `test/module-check-outcomes.test.ts`, "a leak marks only a type that the leaking
file declares". A case where the file declares the leaking type keeps its mark.

Status: complete.

## Phase 7: publishing (simple)

- Create `publish.ts` with one function for each part of the interface: `sourceTypes` (with
  `abstractType` for an opaque type), `schemaMembers`, `schemaShapes`, `resourceTypes`, `unitBindings` and
  `unitScope`. `publishInterface` puts them together.
- `memberOf` becomes a top-level function that takes the exports and types it searches.

Run the slow gate, since schemas and platform resources depend on this.

Status: complete.

## Phase 8: put it together (complex)

- Add `ProgramState`, `ModuleOutcome`, `checkModule`, `addOutcome` and `finishProgram` as in the target.
  An outcome is `skipped`, `failed` with diagnostics and an omitted count, or `checked`.
- The `try` covers only what can throw a `CompileError`. Any other exception still propagates.
- `leaks` and `inferred-export` return diagnostics in place of throwing to the `catch` a few lines below.
  Names are then shown once; today some are shown twice.
- `keyer.publishChecked` moves to `addOutcome`. A failed unit's hashes have no reader, since units that
  import it are skipped.
- `finishProgram` adds import chains, decides whether to throw, and calls `onTypeErrors` at most once.
- Update `docs/architecture.md` to describe the steps and the new directory.

Run both gates and the comparison script. Then compare `bun run bench:edits` with the starting commit. The
check should be no slower, beyond the noise between two runs of the same commit.

Status: complete.

## Done when

- `analyzeProgram` is under 40 lines, and no function in `module-check.ts` or `module-check/` is over 100.
- Those files have no `as Map` casts, and only `addSupplied` and `addOutcome` write to the program state.
- The comparison script finds no difference, other than a fix from phase 6 if there was one.
- Step 5 is marked done in the architecture review, and this plan is in `docs/done/`.
