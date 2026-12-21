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

- [ ] the 'retained values' work should be extended to C and Go (and maybe wasm)
- the repl is something I want to lean into more maybe
- I'm really interested in hot reloading ... maybe we maintain a deep hash of all definitions so we know what to rebuild / update? and given that we know types, we can be smart about when to throw away state. even cooler would be to have like a way to indicate that 'in order to hot reload, state will be blown away, and do you want to do that'
- lettttts see if we can get some games going y'all. Like give me a little reprocessing style goodness, and a Platform that can build to SDL or WebGL or Android/iOS native app pleeeeease
- the web editor platform needs an image out
- I want to investigate the wasm output to see how we're doing
- and basically do a 'optimize the compiled output for efficiency' pass

## Partially completed

- [ ] [Algorithms and data structures benchmarks](plans/algorithms-and-data-structures-benchmark-plan.md) (2/5) — The initial capability audit and end-to-end sort/queue experiment are complete. Phases 3–5 have useful initial deliveries, but resource instrumentation, additional scaling axes, workload variants and full compression remain. Per-family capability audits continue. **Depends on:** the shared measurement helpers from [optimization reports and costs](plans/optimization-reports-and-costs-plan.md), phase 3, for the remaining resource measurements; workload expansion also needs its recorded capability prerequisites.

- [ ] [Benchmark language and compiler suggestions](plans/benchmark-suggestions.md) (5/8) — Of the eight numbered language/compiler recommendations, unsigned words, packed bytes, scoped indexed assignment, container operations and eligible self-tail-call lowering are implemented. Last-use borrow lifetimes, earlier cleanup and projection-read investigation remain, alongside broader variants and measurements. **Depends on:** shared resource measurements from [optimization reports and costs](plans/optimization-reports-and-costs-plan.md) for cleanup cost assertions; further optimization choices need the [benchmark plan's](plans/algorithms-and-data-structures-benchmark-plan.md) remaining profiles and measurements.

- [ ] [C code generation](plans/c-codegen-plan.md) (8/9) — Phases 0–7 are locally complete; phase 8 has an implemented unit-only closure-environment slice, but the broader optimization and measurement work remains. Phase 7's remote CI validation is still unconfirmed in the plan.

- [ ] [Checked runtime errors](plans/checked-runtime-errors-plan.md) (6/8) — Finish phase 7's corpus migration/verification and rich compiled assertion diagnostics; phase 8 still needs invariant-guard classification, documentation updates and ledger reconciliation. The [latest log](plans/checked-runtime-errors-log.md#remaining-work) and [remaining-work handoff](plans/checked-runtime-errors-remaining-handoff.md) supersede the original allocation-budget proposal: host OOM is an external failure, not a checked language error.

- [ ] [Compiler output readability](plans/compiler-output-readability.md) (11/12) — Items 1–11 have implementation records. Item 12's formatting/presentation work is partly delivered, including precedence-aware printing recorded in the [shared backend core](done/shared-backend-core.md#follow-up-precedence-aware-expression-spelling); source-location comments and the full proposed output organization have no completion record. **Related unfinished work:** the shared backend core owns the remaining cross-backend unification.

- [ ] [Direct layout matching](plans/direct-layout-matching-plan.md) (6/6) — Stages 1–6 are implemented: `Node` includes source sequences, matching runs directly over them, and the projection machinery is deleted. One benchmark gate remains open: highlighting a very large file whose step budget runs out (`many-small-items/color`, 2.48x against a 1.25x budget) and a few worst-single-input readings. The [inventory](plans/direct-layout-matching-inventory.md) records baselines, intended node-shape changes and stage records.

- [ ] [TypeScript benchmark improvements](plans/ts-benchmark-improvements-plan.md) (4/6) — Phases 1–4 are implemented and verified: scalar vector reads without tuple rebuild/write-back, eligibility checks, redundant argument preparation and empty reborrows. Phase 5 (owned tuple copies) and phase 6 (standalone runtime size) remain. Evidence is in the [benchmark spike](spikes/ts-wasm-bench-results.md).

- [ ] [TypeScript code generation](plans/ts-codegen-plan.md) (9/10) — Active phases 0–6, 8 and 9 are complete; phase 10's profile-guided performance work remains. The count excludes phase 7, extracted into the separate deferred integer plan below. Later readability, shared optimization and shared-read plans have delivered individual candidates, but do not close the whole phase-10 comparison gate.

## Not started

- [ ] [A 2D game platform (C first)](plans/2d-game-platform.md) — Proposed phases 1–6: pkg-config libraries in the `c-native` assembler, a library-neutral contract with lens-based in-place state updates and hosted draw calls over a host-owned repeatable-entry frame loop, an SDL2 C adapter, a pong example, headless scripted tests, and documentation. Go, `ts-browser` and `wasm-direct-browser` adapters are follow-ups.

- [ ] [Function values across the platform boundary](plans/boundary-function-values-plan.md) — Draft stages 0–4: validate and describe callback contracts, ship scoped reusable/affine and must-call callbacks, then add explicitly retained callbacks once lifetimes are settled. Callbacks are currently rejected by the boundary.

- [ ] [Owned box reuse](plans/owned-box-reuse.md) — Proposed follow-up to [mutable heap boxes](done/mutable-boxes.md): a consuming match that rebuilds the same boxed variant writes into the consumed box instead of allocating another. Benchmark follow-ups are tracked separately in the [task](tasks/mutable-boxes-benchmark-followups.md).

- [ ] [Module-local generated files for platform hosts](plans/platform-module-local-generated.md) — Proposed phases 1–5: move generated files to `<module>/laminar_generated/` for TS, direct-Wasm, C and Go hosts, then add an example generation script and tests. Follow-up to the in-source generated files landed in [platform build in place](done/platform-build-in-place.md); C hosts and the module-local layout remain.

- [ ] [Platform unions 07: `Option(t)` across the boundary](plans/platform-unions-07-boundary-option.md) — Open follow-up to [03](done/platform-unions-03-boundary-lists.md) and [04](done/platform-unions-04-boundary-recursive-types.md): remove the TypeScript `Option` stop-gap and let `Option(t)` cross on all six profiles through the ordinary nominal-sum machinery, with conformance tests and guide updates. Task: [07](tasks/07-boundary-option.md).

- [ ] [Return borrow annotations](plans/return-borrow-annotations-plan.md) — Draft stages 0–3: syntax and inference for lens returns that state which inputs stay borrowed, checking reduced contracts and enforcing completion, then migrating SQLite. The syntax is not implemented.

- [ ] [Unify schema specification and codec generation](plans/schema-spec-unification.md) — Step 12 of the [tech-debt audit](spikes/tech-debt.md) (complex): one canonical schema spec and target-neutral rule planner driving both the generated Laminar and JavaScript codecs, with a shared conformance suite. Characterization tests are needed before the emitters move.

- [ ] [Direct Wasm boxing and allocation](plans/wasm-boxing-and-allocation-plan.md) — Proposed phases 1–7: keep scalars in Wasm locals, avoid short-lived place/lens/tuple allocations, reduce generated code size and bound arena growth. Follow-up to the [benchmark spike](spikes/ts-wasm-bench-results.md); [reborrow flattening](done/wasm-reborrow-flattening-plan.md) has landed.

## Plans that are old enough they probably need updating before they get implemented

These predate the December refactors (graph-first checking, platform split, inferencer
decomposition, shared backend core) or link to design documents now in `docs/done/`. Check their
assumptions and references against the current code before starting.

- [ ] [Borrowed iterators and mergesort](plans/borrowed-iterators-plan.md) — Written 2026-11-30; proposed phases 0–4. Its evidence uses an older benchmark revision and its links point at moved design docs (`compiler.md`, `concurrency.md` now live in `docs/done/`); refresh the measurements and references before implementing. **Dependency within the plan:** cursor work follows the earlier lowering/measurement phases; speed alone requires the stated measured-gain gate.

- [ ] [C green threads](plans/c-green-threads-plan.md) — Written 2026-11-29; proposed cooperative stackful runtime, typed channels/timers, fairness and host integration, followed by optional parallel execution. References the moved concurrency doc and predates the shared backend core and platform split; review before implementation. Effects-based runtime-mode inference is a follow-up in [effects tracking](done/effects-tracking-plan.md); the green-thread runtime can start without waiting for it.

- [ ] [Dependent predicates and disjoint vector borrows](plans/dependent-types.md) — Written 2026-11-29 against the pre-decomposition inferencer; proposed predicate syntax/model, flow facts, primitive safety proofs, disjoint index loans and independent IR verification. Links to moved design docs (numeric types, exhaustiveness) need updating, and the wider no-traps guarantee must also account for the unfinished [checked-runtime-error migration](plans/checked-runtime-errors-plan.md); that does not block starting predicate implementation.

- [ ] [Per-function async coloring in TypeScript](plans/effects-ts-coloring-plan.md) — Deferred; written 2026-12-03. Update the moved effects-tracking link and revisit the hand-edited mixed direct/generator measurement and generic callback question before implementing. **Dependency:** effects inference from [effects tracking](done/effects-tracking-plan.md), whose numbered stages are complete; that plan's other follow-ups need not finish first.

- [ ] [GLSL backend and shader dependency injection](plans/glsl-backend-proposal.md) — Written 2026-11-29 before the backend refactors; proposed procedural fragment shader, wider shader-compatible subset and graphics integration. References old TypeScript paths and the numeric-types proposal (now in `docs/done/`); revisit the target/backend architecture before implementation.

- [ ] [Language server for Zed and the web editor](plans/language-server-plan.md) — Written 2026-12-01. Its [graph-first checking](done/graph-first-checking.md) prerequisite (plus platform split and inferencer decomposition) has since landed, while its foundations section references old modules and moved docs (parser recovery, module-system investigation); update it to the current frontend before implementing. Tolerant source analysis still belongs to this plan; tree-sitter grammar upkeep is separate work.

- [ ] [Optimization reports and cost measurements](plans/optimization-reports-and-costs-plan.md) — Written 2026-11-29; describes the removed `retains`/`reuses` concrete-IR contract and links moved design docs (`compiler.md`, `owned-lenses.md`). Rewrite the decision family around the current box-reuse/in-place lowering and shared backend core before implementing. Supplies measurement helpers to the benchmark and regression plans.

- [ ] [Optimization resource regressions and guard checks](plans/optimization-resource-regressions-plan.md) — Written 2026-11-29; shares the stale box-reuse/verifier assumptions and moved references (backend contract, owned lenses). Update alongside the reports plan. **Depends on:** [optimization reports and costs](plans/optimization-reports-and-costs-plan.md), phase 3, for exact runtime resource assertions; fixture/verifier work can start independently.

- [ ] [Tree-sitter generation from `.cst` grammars](plans/tree-sitter-generation-plan.md) — Written 2026-12-01; proposed scanner feasibility spike, grammar lowering/emission, node/query metadata, editor integration and parity/recovery testing. Predates the grammar-owned layout work, direct layout matching and lexer changes; recheck the phase-0 scanner assumption against the current `parser-generator` before implementing.

- [ ] [Per-definition TypeScript integers](plans/ts-per-definition-integers-plan.md) — Written 2026-12-01, deferred until a real program demonstrates a need for mixed default/exact integer representations. Its phase numbering, module-system reference and whole-program integer state predate later TypeScript work; refresh if a motivating program appears. This is optional and does not block the remaining TypeScript backend work.

- [ ] [Explicit `where` clauses](plans/where-clauses-plan.md) — Written 2026-12-03; proposed syntax, constrained checking, IR evidence/specialization, modules/recovery and execution gates. Its [method-calls plan](done/method-calls-plan.md) prerequisite is complete, so update the plan's stale prerequisite wording (which still points at `plans/method-calls-plan.md`) and links before implementing.

## Open tasks

- [ ] [Hot reload: natural next steps](tasks/hot-reload-next-steps.md) — TypeScript hot reload in the CLI first, then a compiled-backend control channel and a native C (or Wasm instead of Go) target. Step 1 is not implemented; [docs/hot-reload.md](hot-reload.md) still lists compiled TypeScript as not hot-reloadable from the CLI.

- [ ] [A value-returning default platform](tasks/default-platform-value-main.md) — Investigate dropping the default platform's `Console` and printing `main`'s returned value. `src/default-platform.ts` still defines `Console.print`/`write` and the `IoError` driver.

- [ ] [Mutable box benchmark follow-ups](tasks/mutable-boxes-benchmark-followups.md) — Isolated compiler on/off comparisons, allocation/GC evidence and broader workloads following the [mutable box measurements](../bench/mutable-boxes/results.md); the compiler change itself is [owned box reuse](plans/owned-box-reuse.md).

- [ ] [Define `Number::toString` in Laminar](tasks/number-to-string-in-laminar.md) — Write ECMAScript number formatting once in Laminar so C, Go, direct Wasm and generic TS stop keeping per-target copies, within a measured size/speed budget. The shared backend core added only a TypeScript oracle.
