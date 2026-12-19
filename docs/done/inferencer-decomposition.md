# Inferencer decomposition: concern modules behind narrow contexts

Status: complete. Implements step 10 of [tech-debt spike §10.4](../spikes/tech-debt.md)
(findings in §3.1). Builds on [graph-first-checking.md](../done/graph-first-checking.md),
[option-bag-consolidation.md](../done/option-bag-consolidation.md) and
[phase-owned-caches.md](../done/phase-owned-caches.md) (all done), which already removed the
option/cache/lowering entanglement from `check.ts`. What remains is `infer.ts` itself.

## Problem

`src/frontend/infer.ts` is 8,628 lines. `Inferencer` (`:525` to `:8602`) has roughly 450
methods and ~60 instance fields. The spike's concerns are all interleaved in it:

- ownership/borrow state: `Root`, `Borrow`, `Binding`, `PathState` (`:200`–`:270`) and
  `accessible`/`get`/`put`/`consume`/`vacate`/`movable`/`forget`/`inScope`/`hold`
  (`:1374`–`:1525`), `pathState`/`restorePaths`/`joinStates`/`joinArms` (`:8392`–`:8536`);
- effects and throws: `under`/`performsEnd`/`includeEnd`/`endLens`/`watch`/`throwPoint`/
  `newHandler`/`resolveHazards`/`forbidThrow`/`describe` (`:1526`–`:1745`), `requireNoThrows`,
  `closeOwnThrows`, `settleGroupThrows`, `coercedThrows`, `tryBody` and friends;
- annotation conversion: `annotation`, `annotationInner`, `constr`, `unionAnnotation`,
  `parameterAnnotation`, `arrowEffects`, `effectSet`, `effectsAnnotation`, `valueAnnotation`,
  `resultType` (`:3319`–`:3830`, ~500 lines, mostly `this.solver`/`this.error`/`this.options`);
- nominal/record/union resolution: `typeDeclarations`, `nominalDefinition`, `constructorFor`,
  `constructorType`, `closeShape`/`closeNominal`/`closeUnion`, `hintPatterns`, `patternHints`
  (`:1767`–`:2392`, `:4079`–`:4616`);
- diagnostic wording: `meant`, `callReason`, `armReason`, `explainBranchStates`, `describe`,
  `typedBy`, `shownType` (`:690`–`:865`, plus scattered `this.error(...)` message building);
- the expression visitor: `linearInner` (`:4816`, ~240 lines), `call` (`:7287`, ~420 lines),
  `lambda` (`:5916`, ~360 lines), `lensCase` (`:8118`, ~260 lines), `update`, `letBody`.

Group-level logic (`Group`, `inferGroup`, `finishGroup`, `settleGroup*`, `retainArguments`,
`publish`) is already static or member-addressed and stays where it is, in the coordinator.

Most "concerns" share only a few members: `solver`, `error`, `labelled`, and one or two tables.
Counting `this.` uses per region shows annotation code touches mainly `solver`, `error`,
`options`, `typeDefinitions`; ownership code touches `solver`, `error`, `places`, `temporaries`,
`state`. That is why a context-interface split is feasible without a rewrite.

## Target

```
src/frontend/infer/
  context.ts        InferContext: the narrow base every concern receives (solver, error,
                    labelled, options). Plus shared state types moved out of infer.ts
                    (Root, Borrow, Binding, Env, PathState, View, ...).
  explain.ts        DiagnosticExplainer: plain failure object -> message/related spots
  annotations.ts    AnnotationResolver: Type/Decl syntax -> solver types, effect sets
  nominal.ts        NominalResolver: type declarations, aliases, constructors, defaults,
                    case closure and pattern hints
  effects.ts        EffectAndThrowChecker: performs, hazards, handlers, throw points
  places.ts         PlaceEnvironment / OwnershipState: bindings, read/put/consume/vacate,
                    branch joins, borrow restoration
  visit/            expression visitors grouped by AST kind (call, lambda, lens, case,
                    try, update, let), each a function over an `InferVisitContext`
src/frontend/infer.ts   Inferencer: coordinator + Group + public API (unchanged exports)
```

Dependency direction: `context` <- `explain` <- everything; `annotations` and `nominal` depend
on `context` only; `effects` and `places` depend on `context` (and `explain`); `visit/*` depend
on all of them; `Inferencer` composes them. No concern imports `Inferencer`. The existing
public surface (`Inferencer`, `Group`, `InferOptions`, `TypeDefinition`, `constructorKey`,
`tagOf`, `typeOf`, ...) keeps its names and signatures, re-exported from `infer.ts`; callers in
`check.ts`, `module-check.ts`, `compatibility.ts`, `lowering/type-aliases.ts` and tests do not
change.

## Design decisions

- **Composition over inheritance or mixins.** Each concern is a class (or function set) that
  receives an `InferContext` and exposes public methods. `Inferencer` holds instances and the
  old private methods become thin delegations only while a phase is in flight; the final state
  of each phase deletes the delegation and rewrites call sites to `this.places.consume(...)`
  etc. No `Object.assign`/mixin tricks: they hide the dependency edges this work is meant to
  make explicit.
- **Contexts, not back-pointers.** A concern never holds the `Inferencer`. It gets an
  `InferContext` (solver, `error`, `labelled`, `options`, the type-definition tables it reads)
  and, when it needs another concern, that concern's interface in its constructor. Cycles
  between concerns (effects needs places to end a lens; places need effects to record an end)
  are broken with a small callback in the context, not by importing each other.
- **State moves with its concern.** Fields like `places`, `temporaries`, `handlers`,
  `hazards`, `pending`, `typeDefinitions`, `constructors`, `resolved`, `patternHints` move into
  the owning concern; `Inferencer` no longer reads them directly. A field two concerns
  genuinely share is a sign of a missing interface: name it in `context.ts`.
- **Diagnostics take plain data.** `DiagnosticExplainer` consumes `Mismatch`-like failure
  objects plus a `Spot` lookup; it does not read `this.types`/`this.valueTypes`. The lookups it
  needs (`shownType`, `typedBy`) are passed as a small `NodeTypes` interface.
- **Clean design over compatibility.** Private helpers that were only reachable through
  `Inferencer` may change signature freely. Exported names and error codes/messages do not
  change: this is a behavior-preserving refactor, verified by the diagnostics suites.
- **Visitor split is by file, not by new abstraction.** `linearInner`'s `switch` stays the
  dispatch; each large arm moves to a function in `visit/` taking `(ctx, node, env, expected)`.
  We do not introduce a visitor class hierarchy.
- **Order: lowest coupling first.** Explainer, annotations and nominal touch the least shared
  state; ownership and effects are the most entangled with the visitor and go last, once the
  context shape has been proven on easier concerns.
- **Performance.** Method calls through a held collaborator cost nothing measurable; verify
  with `scripts/bench-playground-check.ts` and `scripts/count-elaborations.ts` before and
  after (phase 0 records the baseline). No caching or key changes.

## Verification (every phase)

Run targeted tests only, never the full suite. Per phase:

```sh
bun run typecheck
bun run format:check
bun test ./test/infer.test.ts ./test/infer-representations.test.ts
bun test ./test/diagnostics.test.ts ./test/diagnostics-coverage.test.ts ./test/diagnostics-mutations.test.ts
bun test ./test/effects.test.ts ./test/linear-throws.test.ts ./test/function-ownership.test.ts
bun test ./test/nominal-data.test.ts ./test/borrowed-patterns.test.ts ./test/lens-branches.test.ts
```

Add the files for the touched concern (for example `aslens.test.ts` for lens work,
`effect-provenance.test.ts` for effects). Preview `bun run test:changed --dry-run` before
anything broader and pick named tests if it selects `test:full`. The `.errors.fl` fixtures
(`test/basic.errors.fl`, `test/flow.errors.fl`) pin diagnostic text and are the main guard for
the explainer phase.

## Phases

### Phase 0: baseline and guards (simple) (done)

- Record in the plan's log: line count of `infer.ts`, `scripts/bench-playground-check.ts` and
  `scripts/count-elaborations.ts` output on `examples/` for later comparison.
- Run the verification set above on a clean tree and note any pre-existing failures so later
  phases are not blamed for them.
- Add a lightweight size/shape test (`test/infer-layout.test.ts`) that asserts the
  `src/frontend/infer/` modules import only what the Target dependency direction allows
  (initially empty allow-lists; each phase adds its module). Keep it a plain import scan.

### Phase 1: `InferContext` and shared state types (simple) (done)

- Create `infer/context.ts`. Move the pure type declarations (`Borrow`, `OnceParameters`,
  `Root`, `PathState`, `BranchArm`, `Binding`, `Env`, `SpreadValue`, `View`, `LensArgument`,
  `TypeHeader`) out of `infer.ts` unchanged, and export them.
- Define `InferContext` with `solver`, `options`, `error`, `labelled`, `meant`; `Inferencer`
  implements it by passing itself or a small object. Move the pure free functions that no one
  but a single concern uses (`tyKey`, `flowTyKey`, `effectTerms`, `statesNeeds`, ...) next to
  that concern in later phases; here move only the ones several concerns need.
- No behavior change; compile-only. Single commit.

### Phase 2: `DiagnosticExplainer` (simple) (done)

- Move `callReason`, `armReason`, `branchKind`, `patternReason`, `explainBranchStates`,
  `typedBy`, `shownType`, `describe(hazard)` and the helpers they use into `explain.ts`,
  alongside the existing `mismatch.ts`/`hints.ts`/`similar-name.ts` (consider co-locating
  those under `infer/` only if import churn is small; otherwise leave them).
- The explainer takes a `NodeTypes` lookup, not the inferencer. Call sites become
  `this.explain.callReason(...)`.
- Verify with the diagnostics suites and both `.errors.fl` fixtures; message text must be
  byte-identical.

### Phase 3: `AnnotationResolver` (complex) (done)

- Move `annotation`, `annotationInner`, `constr`, `unionAnnotation`, `unionRow`,
  `parameterAnnotation`, `parameterType`, `resultType`, `valueAnnotation`, `arrowEffects`,
  `effectSet`, `namedEffects`, `effectsAnnotation`, `freshThrows`, `mergedThrows`,
  `requireLensEffects`, `uniqueFields`, `components` into `annotations.ts`.
- Its dependencies are `solver`, `error`, `options`, `typeDefinitions`/`declared`, and the
  `effectVariables`/`parameterEffects`/`statedLensEffects` tables, which move with it.
  `expandAlias`/`aliasBody` stay for phase 4 (nominal), so the resolver takes an
  `AliasLookup` callback. Call sites in `lambda`, `checkContract`, `publish` change to the
  collaborator.
- Complex because the effect tables are also read when ending lenses (phase 5); expose them
  through a read-only interface rather than moving them twice.

### Phase 4: `NominalResolver` (complex) (done)

- Move `typeDeclarations`, `aliasBody`, `expandAlias`, `reserveType`,
  `refuseRecursiveAliases`, `requireClosed`, `checkedDefault`, `canonicalLiteral`,
  `nominalDefinition`, `requireUniform`, `declaredOrder`, `nominalRecord`, `nominalUnion`,
  `casesOf`, `constructorFor`, `constructorType`, `fitPayload`, `payloadHints`, `qualified`,
  `writtenAs`, `recordType`, `refuseSpreadDefaults`, `closeMatch`/`closeShape`/`closeNominal`/
  `closeUnion`, `hintPatterns`, `restoreCase` into `nominal.ts`. It owns `typeDefinitions`,
  `declared`, `constructors`, `resolved`, `recordNominal`, `patternHints`. `frontend/nominal.ts`
  (56 lines, the definition types) stays as the data module it is.
- Split in two commits if `closeShape` and the pattern hints drag `Pat` handling in: first the
  declaration/alias half, then the constructor/case-closure half.
- `numberLiteral`/`checkLiterals` (numeric literal typing) go with this phase into a small
  `literals.ts`; they only need `solver`, `integerLiterals`, and scalar tables.

### Phase 5: `EffectAndThrowChecker` (complex) (done)

- Move `performs`, `under`, `performsEnd`, `includeEnd`, `endLens`, `endPending`, `watch`,
  `neverThrows`, `throwPoint`, `newHandler`, `unwound`, `resolveHazards`, `forbidThrow`,
  `requireNoThrows`, `requireNoConstantEffects`, `closeOwnThrows`, `requireSilentTask`,
  `requireNoCleanupThrows`, `coercedThrows`, `includeNamed`, `settleTry`, `requireCatchable`,
  `rethrow` into `effects.ts`, together with `throws: Throws`, `handlers`, `hazards`,
  `pending`, `trace`, `ownPerforms`, `closurePerforms`, `injectedEffects`, sightings tables.
- It needs `places` (a lens end names roots). Define a `RootEnds` interface in `context.ts`
  so this phase does not import phase 6; phase 6 then implements it.
- The group-static functions (`settleGroupThrows`, `settleGroupCallbacks`) stay static on
  `Inferencer` but call the checker through member instances.
- Verify with `effects.test.ts`, `effect-provenance.test.ts`, `linear-throws.test.ts`,
  `exception-provenance` and `checked-*` suites.

### Phase 6: `PlaceEnvironment` / ownership (complex) (done)

- Move `env`, `declare`, `lookup`, `unbound`, `state`, `states`, `transition`, `accessible`,
  `available`, `get`, `at`, `put`, `consume`, `vacate`, `restored`, `movable`, `forget`,
  `inScope`, `hold`, `overlaps`, `revision`, `joinRevisions`, `movedAt`, `pathState`,
  `restorePaths`, `joinStates`, `joinArms`, `seedOwnership`, `resultOwnership`, `freshBinding`
  into `places.ts`, with `places`, `temporaries`, `bindings`, `modes`, `resultModes`,
  `consumingUses`, `callsOnce`. This is the hardest phase: nearly every visitor arm reads
  these. Mitigate by landing it as two commits: (a) state and the pure path algebra
  (`overlaps`, `revision`, `joinRevisions`, `Root`/`Binding` helpers) with delegations,
  (b) the consuming methods and call-site rewrite.
- Run the full ownership/lens set: `function-ownership`, `lens-*`, `linear-owned-lens`,
  `aslens*`, `borrowed-patterns`, `legacy-lens-cleanup`.

### Phase 7: split the expression visitor (complex, then simple tail) (done)

- Introduce `InferVisitContext` (concern collaborators + `linear`/`lens`/`pattern` recursion
  entry points + `within`/`locate`). Move, one commit per group in this order: `letBody`/
  `computedAlias`/`alias` -> `visit/let.ts`; `tryBody`/`throwValue` -> `visit/try.ts`;
  `update`/`takeSpread` -> `visit/update.ts`; `lensCase`/`caseBody`/`focus*`/`rebuilt*` ->
  `visit/case.ts`; `lambda`/`acceptingParameters` -> `visit/lambda.ts`; `call` and its
  argument helpers (`argumentType`, `withParts`, `recheckArgument`, `forwardTo`, `sent`) ->
  `visit/call.ts`. `call` and `lambda` are the complex ones; the others are mechanical.
- Break `call` (~420 lines) and `lambda` (~360 lines) into named sub-steps while moving
  (callee resolution, lens arguments, result handling), without changing order of effects on
  the solver; ordering changes can alter inference results.
- `Inferencer` keeps `linear`, `linearInner` dispatch, `lens` dispatch and `pattern`.

### Phase 8: close out (simple) (done)

- Delete leftover delegations and dead helpers; confirm `infer.ts` is the coordinator plus
  `Group` and public API only (target: under ~2,500 lines).
- Turn the phase 0 layout test into the enforced dependency rules for `infer/` (and, if
  cheap, the §10.2 rule 2 check that `check/` does not import IR or backends).
- Update [tech-debt.md](../spikes/tech-debt.md): mark step 10 done with a link, and refresh
  the §3.1 line counts. Update `docs/architecture.md` if it names `infer.ts` internals.
- Re-run the phase 0 benchmarks; record the comparison in this plan.
- Mark this plan complete and move it to `docs/done/`.

## Risks

- **Solver-order sensitivity.** Moving code that creates fresh type variables or unifies in a
  particular order can change inferred types and diagnostic spans. Move code verbatim first;
  do not "tidy" in the same commit.
- **Hidden shared state.** `WeakMap`s keyed by node (`valueTypes`, `callsOnce`, `resolved`) are
  read from several regions. Grep every use before moving a field; if two concerns read it,
  put it behind a context interface.
- **Group members.** `memberAt`, `forwards`, `proven`, and `Group.restricted` reach into other
  `Inferencer` instances. Those stay on the coordinator until phase 7; do not try to push
  them into a concern.
- **Merge conflicts.** `infer.ts` is a hot file. Land each phase quickly on main and rebase
  before starting the next; avoid parallel feature work in the moved regions.

## Out of scope

- Rewriting the solver (`types.ts`) or changing inference rules.
- The language-server tolerant-analysis API (see
  [language-server-plan.md](language-server-plan.md)); this plan only makes the checker easier
  to extend for it.
- `check.ts`/`unit-check.ts` structure (already handled by steps 5–7).

## Log

### Phase 0 baseline

Recorded on the clean tree at HEAD `e1cde3c1` (worktree
`worktree-inferencer-decomposition`), before any phase 1 change.

- `src/frontend/infer.ts`: 8,628 lines.
- `bun scripts/bench-playground-check.ts` (exit 0, about 50 s):
  - draw.lm playground check: median 188 ms over 5 measured runs (samples 189, 188, 197, 170,
    164 ms). The script reports `elaborations per check: 0` for this path, which looks
    suspicious (the playground check may reuse cached elaborations); treat the count as not
    meaningful until checked.
  - Per-stage table, reference/ts/wasm for examples/*.lm (cold / warm ms). Representative
    totals (total cold / warm): flow.lm ts 416 / 386, wasm 545 / 487; tic-tac-toe.lm ts 212 /
    181; unions.lm reference 61 / 28. Full output kept in the run, not checked in.
  - Platform examples (server*.lm, errors.lm, flow.lm, guess-my-number.lm, mandelbrot*.lm,
    snake.lm, tic-tac-toe*.lm) error for the reference target or for the ts/wasm platform
    adapters; this is pre-existing and not a regression signal.
- `scripts/count-elaborations.ts`: a helper module, not a CLI. Run ad hoc over examples/*.lm
  with `checkSource(..., { platform: defaultPlatformSelection() })` wrapped in
  `countElaborations`. Totals: 33 elaborations across the 21 files; 1-plain-fns.lm 12,
  unions.lm 7, deep-update.lm 3, dual-share.lm 3, bump.lm 2, 2-little-lens.lm 2, generic.lm 2,
  records.lm 2, and 2 for the rest of the standalone files. Eleven platform-dependent files
  fail to check without a platform host ("Platform headers require package resolution",
  method-calls.lm "no type `Console`") and are not counted.

### Phase 0 verification (clean tree)

- `bun run typecheck`: pass.
- `bun run format:check`: pass.
- `test/infer.test.ts` + `test/infer-representations.test.ts`: 99 pass, 0 fail.
- `test/diagnostics.test.ts` + `test/diagnostics-coverage.test.ts` +
  `test/diagnostics-mutations.test.ts`: 200 pass, 1 fail. Pre-existing failure in
  `diagnostics-coverage.test.ts` "has a program for every code, or says why none reaches it":
  `invalid-elaboration` and `invalid-signature` are not covered by a `diagnostics/codes`
  fixture and are not listed as unreachable. Not caused by this plan; later phases should not
  be blamed for it.
- `test/effects.test.ts` + `test/linear-throws.test.ts` + `test/function-ownership.test.ts`:
  262 pass, 0 fail.
- `test/nominal-data.test.ts` + `test/borrowed-patterns.test.ts` + `test/lens-branches.test.ts`:
  103 pass, 0 fail.

### Phase 0 guard

- `test/infer-layout.test.ts` added: import scan of `src/frontend/infer/**/*.ts` against an
  empty allow-list map (`allowedImports`), plus a check that every allow-list key names an
  existing module. Passes with the directory absent. Sanity-checked by a temporary probe file
  importing `../infer.ts`, which the test rejects; probe removed.

### Phase 2 verification

- `explain.ts` holds `DiagnosticExplainer` (`shownType`, `typedBy`, `callReason`, `branchKind`,
  `armReason`, `explainBranchStates`, `patternReason`, `describe`) and the free function
  `constantUnder`, which `infer.ts` still uses for two call sites. Lookups go through `NodeTypes`.
- `bun run typecheck` and `bun run format:check`: pass.
- `test/infer-layout.test.ts`, `infer.test.ts`, `infer-representations.test.ts`,
  `diagnostics.test.ts`, `diagnostics-mutations.test.ts`: 301 pass, 0 fail.
- `test/basic.errors.fl.test.ts` (the only test that names a `.errors.fl` fixture): 6 pass.
  `flow.errors.fl` is named by no test; its CLI `check` output was diffed against the
  pre-change tree and matches, as does `basic.errors.fl`.

### Phase 3 verification

- `infer/annotations.ts` holds `AnnotationResolver` with the listed methods, plus `isRowName`,
  `isClosedNeed` and `sharedResult` (all read the same tables or are called by moved code) and
  `isKinded`. It owns `effectVariables`, `signatureTerms`/`signatureEffects`, `parameterEffects`,
  `statedLensEffects`, `inferOmitted`, `omitted` and `resolvingAlias`. Nothing outside the
  annotation code reads the effect tables, so no read-only view was needed yet; revisit in phase 5.
- It takes `InferContext`, a `typeDefinitions` accessor (until phase 4 moves the table) and an
  `AliasLookup` callback; `expandAlias`/`aliasBody` stay in `Inferencer`. Call sites use
  `this.annotations.*`; the old methods are deleted.
- `bun run typecheck` and `bun run format:check`: pass. `infer.ts` is now 7,820 lines.
- Targeted suites (infer, infer-representations, infer-layout, basic.errors.fl, diagnostics,
  diagnostics-mutations, effects, linear-throws, function-ownership, effect-provenance,
  nominal-data, borrowed-patterns, lens-branches, aslens*): all pass except the known
  pre-existing `diagnostics-coverage` failure. `laminar check` output on `basic.errors.fl` and
  `flow.errors.fl` matches the pre-change tree apart from the absolute file path.

### Phase 4 verification

- Three commits: `literals.ts` (`IntegerLiterals`: `numberLiteral`, `defaultLiterals`,
  `checkLiterals` and the literal list), then the declaration/alias half of `nominal.ts`, then
  the constructor/case-closure half.
- `infer/nominal.ts` holds `NominalResolver` with the listed methods plus `coveredCases`,
  `bare`, `missingCase`, `requireRepresentation`, `wrappedPattern`, `nominalIdentities`,
  `abstractCapabilities`, `refuseLinearResults` and `declaredLinear`, and `preludeDefaults`. It
  owns `typeDefinitions` (a public mutable field, since a group swaps it while it resolves and
  readers must see it live), `declared`, `constructors`, `resolved`, `recordNominal` and
  `patternHints`. `listed` moved to `context.ts` because `infer.ts` and `nominal.ts` both use it.
- It implements `TypeScope` (declared in `annotations.ts`), which replaces the `AliasLookup`
  callback and the `typeDefinitions` accessor of phase 3. The construction cycle (nominal needs
  annotations, annotations need nominal's tables) is broken by a `() => AnnotationResolver`
  callback. The rest of what it needs is a `NominalHost`: node types, `defer`, `instantiate`,
  `fitKind`, `matching` and a `defaultChecker` factory (a field default is checked by a fresh
  `Inferencer`, which the resolver cannot import). `typeDeclarations` and `aliasBody` are now
  reached as `inferencer.nominal.*` from `check.ts`, `module-check.ts` and `lowering/type-aliases.ts`.
- Stayed in `Inferencer`: `armPattern`, `unwrappedCases` and `otherCases` (they bind and
  type `...rest` arms, so they need `pattern`/`env`), and `declarations` (public, read by
  `check.ts`; the resolver gets the same map).
- `bun run typecheck`, `bun run format:check`: pass. Targeted suites (verification set plus
  aslens*, effect-provenance, basic.errors.fl, nominal-union, opaque-*, record*, union*, numeric-*,
  checked-scalars, pattern-coverage, module-*): all pass except the known `diagnostics-coverage`
  failure and two failures that are identical on the pre-change tree
  (`deferred-type-errors-defaults` "runs with --target ts", `method-calls-integration` "supports
  imported opaque and builtin receiver calls"). `laminar check` output on `basic.errors.fl` and
  `flow.errors.fl` matches the pre-change tree.

### Phase 5 verification

- `infer/effects.ts` holds `EffectAndThrowChecker` with the listed methods plus `silence` and
  `openedByWiden` (private, only moved code calls them) and `tyKey`/`flowTyKey` (only
  `coercedThrows` used them). It owns `throws`, `performs`, `handlers`, `hazards`, `pending`,
  `trace`, `ownPerforms`, `closurePerforms`, `injectedEffects`, `ownSightings`,
  `closureSightings`, and also `widenedThrows` and `liveAtThrow`, which only the moved code and
  its direct callers (`widen`, `leaveByThrowing`'s caller) touch. Inferencer reaches all of them
  as `this.effects.*`; the old members are deleted.
- `RootEnds` (in `context.ts`) is what a lens end or a throw needs of the places: `places`,
  `temporaries`, `at`, `replaceAt`, `closeWrappers`, `erase`. `Inferencer` provides it as an
  object built in its constructor, so those methods stay private; phase 6 replaces it with the
  place environment. The rest of what the checker asks of the body is an `EffectsHost`:
  `declaredLinear`, `ast`, `type`, `memberTypes`, `externalVariables`, `later`, `coveredCases`,
  `throwsCoercion`. The group's `silenced` set is passed in.
- Stayed in `Inferencer`: `lensParts` (it sets up lenses through `lens`), `erase` (it uses
  `put`, a place operation), `externalVariables`/`later`/`isUnfinished`/`nameCaught`
  (group state), `caughtState` and `leaveByThrowing` (they join place states and `Pat`
  handling), `throwValue` and `tryBody` (visitor arms, phase 7). `settleGroupThrows` and
  `settleGroupCallbacks` stay static and use `first.effects.throws`.
- `bun run typecheck`, `bun run format:check`: pass. `infer.ts` is now 6,220 lines. Targeted
  suites (verification set, infer-layout, basic.errors.fl, aslens*, effect-provenance,
  checked-*, effects-ir, entry, linear-try, throw*, typed-ir-throws): all pass except the known
  `diagnostics-coverage` failure and `throws-execution` "an uncaught top-level error in the
  TypeScript target" (5 tests), which fails identically on the pre-change tree. `laminar check`
  output on `basic.errors.fl` and `flow.errors.fl` matches the pre-change tree.

### Phase 6 verification

- Two commits: (a) the state tables (`places`, `temporaries`, `modes`, `resultModes`,
  `bindings`, `consumingUses`, `callsOnce`) and the path algebra (`overlaps`, `revision`,
  `joinRevisions`, `pathState`, `restorePaths`, `movedAt`, `isOwnedLens`, `freshBinding`,
  `modeOf`); (b) the consuming methods and the call-site rewrite. No delegations remain:
  `Inferencer` reaches it all as `this.ownership.*`.
- `infer/places.ts` holds `PlaceEnvironment`, which implements `RootEnds` (the ad hoc object in
  the constructor is gone; `effects` receives `this.ownership`). Besides the listed methods it
  owns the wrapper-opening helpers that `at`, `replaceAt` and `closeWrappers` need
  (`isWrappedRecord`, `unwrap`, `backingOf`, `hasOpened`), `partAt`, `erase`, `ending`,
  `isOwnedLens` and `commonOnceParameters`. What it needs of the body is a `PlaceHost`:
  `current`, `sharedPattern`, `nominalRecord`, `requireFlag`; plus the `DiagnosticExplainer`
  for `joinStates`. `env` takes the globals as an argument; `seedOwnership` takes the open
  row of the definition's type and its own throws row as arguments instead of reading
  `limit` and `selfThrows`.
- Stayed in `Inferencer`: `lookup`/`unbound` (name-resolution diagnostics: they read the
  nominal tables, call `fieldTarget` and use `movedHostServiceNames`, which this file exports),
  `joinArms` (it runs the arms and owns `diverged`/`trapped`/`divergent`, 32 uses in the
  visitor; it calls `ownership.pathState`/`restorePaths`/`joinStates`), `operands`, `use`,
  `bindingScope`, `declaredPart` and `lensParts` (they recurse through `lens`/`linear`).
- `bun run typecheck`, `bun run format:check`: pass. `infer.ts` is now 5,785 lines. Targeted
  suites (verification set, infer-layout, basic.errors.fl, aslens*, effect-provenance,
  checked-*, linear-try, throw*, function-ownership*, lens-*, linear-owned-lens,
  legacy-lens-cleanup): all pass except the known `diagnostics-coverage` failure and the five
  `throws-execution` TypeScript-target tests. `linear-throws` "random programs that throw
  through computed lenses" takes about 70 s alone and times out when batched with many files;
  it passes on its own. `laminar check` output on `basic.errors.fl` and `flow.errors.fl`
  matches the pre-change tree.

### Phase 7a (let, try, update)

- Three commits. `infer/visit/context.ts` holds `InferVisitContext extends InferContext`, which
  `Inferencer` implements directly: the collaborators it has (`builder`, `explain`, `nominal`,
  `effects`, `ownership`), the recursion entry points (`linear`, `lens`, `pattern`), `within`,
  `expect`, and the few members of the body a visitor reads or sets (`trapped`, `diverged`,
  `sink`, `selfName`, `recursiveUses`, `group.caught`, plus `lookup`, `fieldPlace`, `use`,
  `record`, `requireOwned`, `requireFlag`, `requireField`, `dropped`, `armPattern`,
  `bindingScope`, `joinArms`). Those members lost `private` rather than being re-wrapped in an
  object; the interface names exactly what visitors may touch. `locate` is not in it yet
  (nothing moved needs it). Later groups extend it.
- `visit/let.ts`: `letBody`, `computedAlias`, `alias` (exported; the lens visitor still calls
  it). `visit/try.ts`: `tryBody`, `throwValue`, `caughtState` (only `tryBody` used it).
  `visit/update.ts`: `update`, `takeSpread`, and `isPlace` (only `update` used it). Each is a
  function of `(ctx, node, env, ...)`; `linearInner` and `lensInner` call them, and the old
  methods are gone. Bodies moved verbatim apart from `this` -> `ctx`; one local `alias` in
  `letBody` became `aliased`, since it shadowed the function.
- `leaveByThrowing` stays in `Inferencer`: only `lambda` calls it, so it moves with `visit/lambda.ts`.
- `test/infer-layout.test.ts` now also scans `infer/visit/`, with an allow-list per visitor
  module; none may import `../infer`.
- `infer.ts` is now 5,166 lines. Verification: `typecheck`, `format:check`, the Phase 6 targeted
  set plus records/row-records/record-defaults/throws*/typed-ir-throws/lens-*/aslens*/
  linear-try/spread-using suites (1,219 + 829 tests): all pass. `linear-throws` alone: 62 pass.
  `laminar check` output on `basic.errors.fl` and `flow.errors.fl` matches the pre-change tree.

### Phase 7b (case, lambda)

- Two commits. `visit/case.ts`: `lensCase`, `caseBody` (exported) and the focus helpers
  `focusOwner`, `matchFocus`, `viewType`, `bindView`, `rebuilt`, `rebuiltInner`, `openFocus`,
  `focusLens`, moved verbatim apart from `this` -> `ctx`. `InferVisitContext` gained
  `annotations`, `literals`, `types` and `matchingFocus` (the last two lost `private`).
- `visit/lambda.ts`: `lambda` (exported), `acceptingParameters`, and what only they used:
  `leaveByThrowing`, `found`, `isData`, `mayChange`, `hasBranch`, `writesFunction`,
  `statesNeeds`. `nodeId` and `resultOf` moved to `infer/context.ts`, since `infer.ts` still
  uses them too. The context gained the closure state `lambda` reads and sets (`ambient`,
  `rootFunction`, `rootDeclaration`, `signature`, `limit`, `injected`, `selfThrows`,
  `external`, `parameterTypes`, `ownErrors`, `rootAccepting`, `forwards`, `sharedPattern`,
  `group.mutual`, writable `trapped`) and the methods `seed`, `sharedParameter`, `matching`,
  `expectTails`, `later`, `externalVariables`, `locate`; they lost `private` rather than being
  wrapped.
- The verbatim move was checked against the targeted set before `lambda` was split. The
  ~360-line body is now a short driver over named steps, in the original order of operations:
  `captureLenses`, `captureValues`, `enterClosure` (sets aside the surrounding state in a
  `Frame`), `checkParameters` (`seedParameter`, `lensParameter`, `plainParameter`,
  `restateParameter`), `checkLensBody` / `checkValueBody`, `returnExits`, `endOwnedLenses`,
  `returnCaptures`, `checkResultAnnotation`, `closureCapture`, `leaveClosure`.
- `infer.ts` is now 4,059 lines. Verification: `typecheck`, `format:check`, the Phase 7 set
  plus throws*/effects*/linear-try/mutual-recursion/captured-cleanup/record-defaults suites
  (2,084 + 372 tests): all pass except the five known `throws-execution` failures.
  `linear-throws` alone: 62 pass. `laminar check` output on `basic.errors.fl` and
  `flow.errors.fl` matches the pre-change tree.

### Phase 7c (call)

- Two commits. `visit/call.ts` holds `call` (exported), `forwardTo`, `moveLens`, `sent`,
  `withParts`, `miscounted`, and `fitKind`, `recheckArgument`, `argumentType`, `unaccepted`
  (exported: the nominal resolver's callback, `acceptsAsArgument`, and the end-of-group
  check use them). It also took what only `call` used: `placeReceiverType`, `nominalOwner`,
  `methodCallee`, `methodReceiver`, `parametersThatThrow`, `parametersThatPerform`.
  `dependencyRoot` moved to `infer/context.ts`, since `passedValues`/`effectValues` use it too.
- `InferVisitContext` gained `ast`, `deferred`, `callee`, `calleeDefinitions`, `group.byName`/
  `silentTasks`/`restricted`, the `GroupMember` type (a context with `proven`), and the methods
  `fieldSteps`, `disjoint`, `fitting`, `bindNeeds`, `calleeNeeds`, `listedCases`,
  `thrownWithin`, `neededNames`, `passedValues`, `effectsWithin`, `effectValues`. They lost
  `private` rather than being wrapped. `Group` and its `memberAt`/`forwards`/`proven`/
  `restricted` stay in `infer.ts`; `call` reaches other members only through `GroupMember`.
  `passedValues`, `effectValues`, `calleeNeeds` and `bindNeeds` stay too: `inject` and the
  end of a group also use them.
- The verbatim move was checked against the targeted set before `call` was split. The ~420-line
  body is now a short driver over named steps in the original order of operations on the
  solver: `selectMethod`, `setUpLenses`, `chooseCallee`, `readCallee`, `markMovableLenses`,
  `resolveTarget`, `checkArguments` (`fitArgument`, `deferNeeds`), `checkLensConflicts`,
  `callType`, `unifyCallee`, `recordEffects`, `recordThrows`, `settleLenses`,
  `constrainModes`, `lensView`. What the steps share is carried in `Site`, `Callee`,
  `Resolved` and `Outcome` records.
- Phase 7 is complete. `infer.ts` is now 3,266 lines. Verification: `typecheck`,
  `format:check`, the Phase 7 set plus callable-*/di/tasks/tail-calls/throw-provenance/
  linear*/union*/modules/compiler/function-conversion suites (2,664 + 1,629 tests): all pass
  except the known failures (`method-calls-integration` imported opaque receivers, five
  `throws-execution`). `linear-throws` alone: 62 pass. `laminar check` output on
  `basic.errors.fl` and `flow.errors.fl` matches the pre-change tree.

### Phase 8 close out

- Dead code: `tsc --noUnusedLocals --noUnusedParameters` reported 13 items in the concern
  files. Removed the unused imports (`PlatformAuthority`, `DeclaredNames`, `ExpressionRecovery`,
  `TypeDefinition`, `fn as fnType`, `reads`, `EffectEntry`, `MethodTarget`,
  `AbstractNominalDefinition`, `mapType` in `annotations.ts`, `union` in `nominal.ts`). Removed
  the unused `loc` parameter of `NominalResolver.nominalDefinition` and the `declaration`
  parameter of `hintRecursion`; `inferGroup` no longer tracks which member is current (only the
  hint used it). `isKinded` is no longer exported. The re-exports of `DeclaredNames`,
  `ExpressionRecovery` and `TypeDefinition` from `infer.ts` are kept: `check.ts` imports them
  from there. No private method is unused, and no one-line delegation is left without a
  caller; the single-call delegations that remain (`expect`, `requireReplaceable`) are used.
- `infer.ts` is now 3,257 lines (8,628 at baseline; 3,266 after phase 7c). Not under the ~2,500
  target. What is left, by approximate size: `linearInner` (~250 lines), `patternInner`
  (~155), `lensInner` (~90), `checkContract` (~85), `unbound` (~80), `aslens` (~75),
  `publish` (~55), `prepare` (~55), the `constructor` and `Group` (~130 and ~40), and the
  `Inferencer` helpers that visitors call through `InferVisitContext`. Moving `linearInner` and
  `patternInner` into `visit/` is the next candidate; it was left out because it is a verbatim
  move of the whole expression dispatch, which the plan rules out of a close-out phase.
- Layout test (`test/infer-layout.test.ts`) documents the rules in its header and asserts them:
  the import allow-list per module (now with the rule summary and the reason `nominal` may
  import the `AnnotationResolver` and `TypeScope` types from `annotations.ts`: type-only, so no
  runtime edge), plus an explicit check that no module under `infer/` imports the coordinator
  `src/frontend/infer.ts` (including `visit/*` through `../../infer.ts`). A probe importing it
  from `visit/` fails both checks; probe removed. The §10.2 check that `check/` does not import
  IR or backends was skipped: `check/` is not a directory in this tree.
- Docs: `docs/spikes/tech-debt.md` marks step 10 done with a link to
  `../done/inferencer-decomposition.md`, §3.1 gives the new line counts and the `infer/` module
  table, and the executive-summary row 3 points at §3.1. `docs/architecture.md` does not name
  `infer.ts` or its internals (it only says "checking, inference and elaboration" under
  `src/frontend/`), so it was not changed. The only relative link in this plan
  (`../spikes/tech-debt.md`) resolves the same from `docs/done/`. Nothing else links to the old
  path.
- Benchmarks, `bun scripts/bench-playground-check.ts` (exit 0, about 19 s wall; the baseline run
  took about 50 s, so the machine was in a different state). Playground draw.lm check, median:
  188 ms at baseline (samples 189, 188, 197, 170, 164) and 122 ms now (133, 122, 128, 120,
  110). Per-stage cold / warm totals, baseline to now: flow.lm ts 416 / 386 to 271 / 245;
  flow.lm wasm 545 / 487 to 366 / 314; tic-tac-toe.lm ts 212 / 181 to 141 / 118; unions.lm
  reference 61 / 28 to 40 / 18. These are lower across the board, including stages this work
  does not touch (parse, graph, emit), so most of the difference is the machine, not the
  decomposition. Baseline was not re-measured on this machine (it would need a second
  checkout), so treat the timings as no regression, not as a speedup.
- Elaboration count (`countElaborations` over `examples/*.lm` with `checkSource` and
  `defaultPlatformSelection()`, the Phase 0 method): 33 total, with the same per-file counts as
  the baseline (1-plain-fns 12, unions 7, deep-update 3, dual-share 3, bump 2, 2-little-lens 2,
  generic 2, records 2) and the same eleven platform-dependent files failing. The elaboration
  count is unchanged, which is the stronger signal that the moves did not change the work done.
- Verification: `bun run typecheck` (exit 0); `bun run format` then `bun run format:check`
  (pass); targeted set `infer-layout`, `infer`, `infer-representations`, `diagnostics`,
  `diagnostics-mutations`, `effects`, `function-ownership`, `nominal-data`,
  `borrowed-patterns`, `lens-branches`, `basic.errors.fl`: 611 pass, 0 fail.
- Plan complete; moved to `docs/done/inferencer-decomposition.md`.
