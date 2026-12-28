# Roadmap

Unfinished work recorded in `docs/plans/`, `docs/tasks/`, and `docs/spikes/`. Completed and
superseded plans, tasks, and investigations live in `docs/done/` and are not listed here. Later
implementation notes and companion logs take precedence over older proposal text. Counts show
completed numbered stages, phases or items; partially completed stages do not count as complete.
Phase 0 counts as a stage. A full count can still have open validation gates or unnumbered
follow-ups, as noted below. Dependencies describe specific prerequisites, rather than requiring
every part of the prerequisite plan to finish. Completed and superseded plans, research notes, and
duplicate logs/handoffs are not separate tasks.

## General direction

- [x] the 'retained values' work should be extended to C and Go: [ABI 3 for C and Go](done/c-go-abi3-plan.md)
- [ ] and maybe to wasm, which first needs storage that outlives an entry
- the repl is something I want to lean into more maybe
- I'm really interested in hot reloading ... maybe we maintain a deep hash of all definitions so we know what to rebuild / update? and given that we know types, we can be smart about when to throw away state. even cooler would be to have like a way to indicate that 'in order to hot reload, state will be blown away, and do you want to do that'
- lettttts see if we can get some games going y'all. Like give me a little reprocessing style goodness, and a Platform that can build to SDL or WebGL or Android/iOS native app pleeeeease
- the web editor platform needs an image out
- I want to investigate the wasm output to see how we're doing
- and basically do a 'optimize the compiled output for efficiency' pass

## In progress

- [ ] [Read-only lenses](done/readonly-lenses-plan.md) (1/7) — Being implemented on `worktree-readonly-lenses`: phase 1 is committed there and phase 2, the new dual-mode lens syntax, is under way. `~A` becomes read-only, `mut ~A` writable and `own ~A` owned. Follow-up: [lens mode polymorphism](tasks/lens-mode-polymorphism.md).

- [ ] [Tree-sitter generation from `.cst` grammars](plans/tree-sitter-generation-plan.md) — Revised 2026-12-22 for grammar-owned layouts. The phase 0 spike is being worked on in `worktree-tree-sitter-generation`; nothing is in `main`. Phase 1 fixes a live parser bug (`untrue` reads as `false`) and can be done independently. A TextMate grammar is a documented next step that reuses phase 2's token table.

## Partially completed

- [ ] [Algorithms and data structures benchmarks](plans/algorithms-and-data-structures-benchmark-plan.md) (2/5) — The initial capability audit and end-to-end sort/queue experiment are complete. Phases 3–5 have useful initial deliveries, but resource instrumentation, additional scaling axes, workload variants and full compression remain. Per-family capability audits continue. **Depends on:** the shared measurement helpers from [allocation counters](plans/allocation-counters-plan.md), phase 1, for the remaining resource measurements; workload expansion also needs its recorded capability prerequisites.

- [ ] [Benchmark language and compiler suggestions](plans/benchmark-suggestions.md) (5/8) — Of the eight numbered language/compiler recommendations, unsigned words, packed bytes, scoped indexed assignment, container operations and eligible self-tail-call lowering are implemented. Last-use borrow lifetimes, earlier cleanup and projection-read investigation remain, alongside broader variants and measurements. **Depends on:** shared resource measurements from [allocation counters](plans/allocation-counters-plan.md) for cleanup cost assertions; further optimization choices need the [benchmark plan's](plans/algorithms-and-data-structures-benchmark-plan.md) remaining profiles and measurements.

- [ ] [Checked runtime errors](plans/checked-runtime-errors-plan.md) (6/8) — Finish phase 7's corpus migration/verification and rich compiled assertion diagnostics; phase 8 still needs invariant-guard classification, documentation updates and ledger reconciliation. The [latest log](plans/checked-runtime-errors-log.md#remaining-work) and [remaining-work handoff](plans/checked-runtime-errors-remaining-handoff.md) supersede the original allocation-budget proposal: host OOM is an external failure, not a checked language error.

- [ ] [Mergesort lowering](plans/mergesort-lowering-plan.md) — Formerly "Borrowed iterators". The benchmark tests pass again, and Go now loops a throwing self call with a unit result. C still recurses in `merge`, and both targets recurse when a value-returning self call is nested. Then: direct element access, new measurements, and a decision on cursors.

- [ ] [TypeScript benchmark improvements](plans/ts-benchmark-improvements-plan.md) (4/6) — Phases 1–4 are implemented and verified: scalar vector reads without tuple rebuild/write-back, eligibility checks, redundant argument preparation and empty reborrows. Phase 5 (owned tuple copies) and phase 6 (standalone runtime size) remain. Evidence is in the [benchmark spike](spikes/ts-wasm-bench-results.md).

- [ ] [Allocation counters and cost benchmarks](plans/allocation-counters-plan.md) (1/3) — Compiled C can count allocations, copies, retains and releases, and `test/backend/resource-metrics.ts` returns the numbers. Phases 2–3 remain: use the counts in tests, then add a small cost benchmark. Supplies the measurements that the benchmark and box-reuse plans need.

## Not started

- [ ] [`for` loops](plans/for-loops-plan.md) — Phases 1–9: loops over an integer range and over the elements of a vector, lowered to real loops on every compiled target. Replaces the recursion now needed to walk a vector.
- [ ] [Allocation counters and cost benchmarks](plans/allocation-counters-plan.md) — Phases 1–3: count allocations, copies and releases in compiled C, use the counts in tests, then add a small cost benchmark. Supplies the measurements that the benchmark and box-reuse plans need.
- [ ] [Compound platforms](spikes/compound-platforms.md) (2/5) — Let an app combine parts of several platforms, such as a web server that uses SQLite. Step 1, [splitting the `sqlite` host](done/sqlite-part-split-plan.md), and [step 2](done/platform-composition-plan.md), re-exporting modules from other platforms, have landed. [Step 3](plans/platform-parts-plan.md), reusing a dependency's host files on TypeScript, is planned in phases 1–5. Steps 4–5 need plans.

- [x] [ABI 3 for C and Go](done/c-go-abi3-plan.md) — Phases 1–10: a C or Go host works on the program's own values, lends its variables to `mut ~T` and passes functions both ways, by a [written contract](host-invariants.md) that nothing checks. `game-2d` uses it. Replaces the [function values plan](done/boundary-function-values-plan.md). It [hot-reloads](hot-reload.md#hosts-that-hold-the-programs-values) as long as the layouts that the host has stay the same. [Not done](done/c-go-abi3-plan.md#what-is-not-done): Wasm, and tasks on C. Go [runs tasks](host-invariants.md#tasks-on-go).

- [x] [Async calls and tasks](done/async-plan.md) — Phases 1–8: a builtin `!Async` effect, `async f()` as an owned lens on a task, and cancellation when it leaves scope, on the reference evaluator, TypeScript and Go. Replaces the platform `spawn` service.

- [ ] [C green threads](plans/c-green-threads-plan.md) — Revised 2026-12-22 for platforms: a `c-native` adapter with a scheduler, implementing the task, channel and clock runtime services. Network calls need a boundary contract that lets a hosted operation park its task.

- [ ] [Dependent predicates and disjoint vector borrows](plans/dependent-types.md) — Revised 2026-12-22: proofs remove checked errors from a throws row instead of adding a trap effect. Its references to inferencer files predate the decomposition; recheck them first. **Depends on:** read-only lenses for its syntax.

- [ ] [GLSL backend](plans/glsl-backend-proposal.md) — Revised 2026-12-22: a shader's interface is a platform contract and the target is a boundary profile. Stage 0 checks whether contracts can state shader inputs.

- [x] [Language server for Zed and Vim](done/language-server-plan.md) — Completed phases 1–4: shared stdio server with diagnostics, navigation, completion, rename, semantic tokens, inlay hints, quick fixes, and formatting. [Playground editor integration](tasks/playground-language-server.md) follows separately.

- [ ] [Owned box reuse](plans/owned-box-reuse.md) — Proposed follow-up to [mutable heap boxes](done/mutable-boxes.md): a consuming match that rebuilds the same boxed variant writes into the consumed box instead of allocating another. Benchmark follow-ups are tracked separately in the [task](tasks/mutable-boxes-benchmark-followups.md). **Depends on:** [allocation counters](plans/allocation-counters-plan.md), phase 1, for its resource assertions.

- [ ] [Module-local generated files for platform hosts](plans/platform-module-local-generated.md) — Proposed phases 1–5: move generated files to `<module>/laminar_generated/` for TS, direct-Wasm, C and Go hosts, then add an example generation script and tests. Follow-up to the in-source generated files landed in [platform build in place](done/platform-build-in-place.md); C hosts and the module-local layout remain.

- [ ] [Platform unions 07: `Option(t)` across the boundary](plans/platform-unions-07-boundary-option.md) — Open follow-up to [03](done/platform-unions-03-boundary-lists.md) and [04](done/platform-unions-04-boundary-recursive-types.md): remove the TypeScript `Option` stop-gap and let `Option(t)` cross on all six profiles through the ordinary nominal-sum machinery, with conformance tests and guide updates. Task: [07](tasks/07-boundary-option.md).

- [ ] [Return borrow annotations](plans/return-borrow-annotations-plan.md) — Draft stages 0–3: syntax and inference for lens returns that state which inputs stay borrowed, checking reduced contracts and enforcing completion, then migrating SQLite. The syntax is not implemented. **Depends on:** read-only lenses for its spellings.

- [x] [Direct Wasm boxing and allocation](done/wasm-boxing-and-allocation-plan.md) — Completed phases 1–7: scalars stay in Wasm locals, short-lived place/lens/tuple allocations are resolved directly, private vector storage is inline (Int pairs 16 B, AVL nodes 32 B), generated code shrank ~15%, and proven discard regions bound arena growth. Public ABI, bridge contract and loader lifecycle are unchanged; final measurements are in the [benchmark spike](spikes/ts-wasm-bench-results.md).

## Deferred

- [ ] [Per-definition TypeScript integers](plans/ts-per-definition-integers-plan.md) — Written 2026-12-01; wait for a real program that needs default and exact integers together. Refresh its references if one appears.

## Open tasks

- [x] [Free entry results and hosted-call arguments on C](tasks/c-boundary-leaks.md) — Fixed. Both stayed allocated until the instance is destroyed, so memory grew with every entry of a repeatable platform and with every hosted call that passes a new value.

- [ ] [Accept read-only `~T` parameters at the boundary](tasks/readonly-lens-parameters.md) — ABI 3 takes only `mut ~T`, on TypeScript, C and Go, so an entry that just reads the model must borrow it for writing.

- [ ] [Let functions cross in TypeScript programs that use tasks](tasks/functions-in-task-programs.md) — One task anywhere in a program stops every function from crossing, even handlers that cannot suspend.

- [ ] [Long lists on TypeScript](done/ts-pointer-lenses-plan.md#phase-5-copy-long-lists-without-recursion-simple) — Left over from making lenses pointers. A list constant of about 5,000 items overflows Bun's loader, and evaluating one of 100,000 at compile time runs out of memory. In debug builds, building a list takes quadratic time, about 7.5 seconds for 4,000 items.

- [ ] [Direct Wasm runs handlers with a stale error](done/wasm-stale-error-in-handlers.md) — A miscompile: a `try` reached from a `catch` or a cleanup can run its own handler when nothing threw. Fix this first.

- [x] [Fix the tests that already fail](tasks/existing-test-failures.md) — 25 failures with nine causes. The last gap, an edited tree naming an ambiguous type differently from a fresh parse, closed with the type grammar task below.

- [ ] [Random differential tests for Wasm and TypeScript](done/wasm-ts-random-differential-tests.md) — The generators that find the bug above run only on C and Go. Land it with the fix.

- [x] [Stop the type rules of the grammar from overlapping](tasks/non-overlapping-type-grammar.md) — `effectful_type` now requires its `!` through its own flat-type grammar, `TypePart` has one reading per part, the three tuned type priorities are gone, and over 45,000 edits no edited tree differs from a fresh parse.

- [ ] [Hot reload: natural next steps](tasks/hot-reload-next-steps.md) — TypeScript hot reload in the CLI first, then a compiled-backend control channel and a native C (or Wasm instead of Go) target. Step 1 is not implemented; [docs/hot-reload.md](hot-reload.md) still lists compiled TypeScript as not hot-reloadable from the CLI.

- [ ] [A value-returning default platform](tasks/default-platform-value-main.md) — Investigate dropping the default platform's `Console` and printing `main`'s returned value. `src/default-platform.ts` still defines `Console.print`/`write` and the `IoError` driver.

- [ ] [Mutable box benchmark follow-ups](tasks/mutable-boxes-benchmark-followups.md) — Isolated compiler on/off comparisons, allocation/GC evidence and broader workloads following the [mutable box measurements](../bench/mutable-boxes/results.md); the compiler change itself is [owned box reuse](plans/owned-box-reuse.md).

- [ ] [Define `Number::toString` in Laminar](tasks/number-to-string-in-laminar.md) — Write ECMAScript number formatting once in Laminar so C, Go, direct Wasm and generic TS stop keeping per-target copies, within a measured size/speed budget. The shared backend core added only a TypeScript oracle.

- [ ] [Code generation optimization candidates](tasks/codegen-optimization-candidates.md) — Left over from the closed C and TypeScript code generation plans. Each needs a measured reason first.

- [ ] [Comments in generated code](tasks/compiler-output-comments.md) — The rest of the closed output readability plan.

- [ ] [Highlighting very large files](tasks/highlight-large-files.md) — The one real missed budget from direct layout matching.

- [ ] [Measure async coloring in TypeScript](tasks/ts-async-coloring-measurement.md) — Find out whether mixing direct and generator code is worth a new plan.

- [ ] [Compose owned lenses into larger ones](tasks/composing-owned-lenses.md) — `~(a, b)` over owned lenses mostly works already. Close the gaps around moving, splitting, throws and recursive types, so tasks and connections can be held in groups.

- [ ] [Generators](tasks/generators.md) — Pull values from straight-line producer code, as an owned lens. Open questions to settle before a plan. **Depends on:** [async calls and tasks](done/async-plan.md), phases 1–5.

- [ ] [Compatibility fixes](tasks/compat-fixes.md) — Function kinds on Wasm, tasks on C and Wasm, wider hot reload and `Option` at the boundary.
