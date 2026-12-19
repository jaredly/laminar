# Roadmap

Unfinished work recorded in `docs/plans/`. Completed and superseded plans live in `docs/done/`
and are not listed here. Later implementation notes and companion logs take precedence over older
proposal text. Counts show completed numbered stages, phases or items; partially completed stages
do not count as complete. Phase 0 counts as a stage. A full count can still have open validation
gates or unnumbered follow-ups, as noted below. Dependencies describe specific prerequisites,
rather than requiring every part of the prerequisite plan to finish. Completed and superseded
plans, research notes, and duplicate logs/handoffs are not separate tasks.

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

- [ ] [Compiler output readability](plans/compiler-output-readability.md) (11/12) — Items 1–11 have implementation records. Item 12's formatting/presentation work is partly delivered, including precedence-aware printing recorded in the [shared backend core](plans/shared-backend-core.md#follow-up-precedence-aware-expression-spelling); source-location comments and the full proposed output organization have no completion record. **Related unfinished work:** the shared backend core owns the remaining cross-backend unification.

- [ ] [Direct layout matching](plans/direct-layout-matching-plan.md) (6/6) — Stages 1–6 are implemented: `Node` includes source sequences, matching runs directly over them, and the projection machinery is deleted. One benchmark gate remains open: highlighting a very large file whose step budget runs out (`many-small-items/color`, 2.48x against a 1.25x budget) and a few worst-single-input readings. The [inventory](plans/direct-layout-matching-inventory.md) records baselines, intended node-shape changes and stage records.

- [ ] [Mutable heap boxes](plans/mutable-boxes.md) (1/4) — Step 1 is complete. Original steps 2–3 were superseded by `case-focus` and should not be reimplemented; step 4's measurement/decision work and the optional [owned box reuse](plans/owned-box-reuse.md) extension remain. The count uses the original four-step sequence.

- [ ] [Shared imperative backend core](plans/shared-backend-core.md) (4/5) — Steps 1–4 and several follow-up slices are implemented. Step 5, unifying per-instruction lowering, remains; follow-ups include demand-driven C materialization/partial aggregates and refining declaration roots to follow retained code.

- [ ] [TypeScript benchmark improvements](plans/ts-benchmark-improvements-plan.md) (4/6) — Phases 1–4 are implemented and verified: scalar vector reads without tuple rebuild/write-back, eligibility checks, redundant argument preparation and empty reborrows. Phase 5 (owned tuple copies) and phase 6 (standalone runtime size) remain. Evidence is in the [benchmark spike](spikes/ts-wasm-bench-results.md).

- [ ] [TypeScript code generation](plans/ts-codegen-plan.md) (9/10) — Active phases 0–6, 8 and 9 are complete; phase 10's profile-guided performance work remains. The count excludes phase 7, extracted into the separate deferred integer plan below. Later readability, shared optimization and shared-read plans have delivered individual candidates, but do not close the whole phase-10 comparison gate.

## Not started

- [ ] [Function values across the platform boundary](plans/boundary-function-values-plan.md) — Draft stages 0–4: validate and describe callback contracts, ship scoped reusable/affine and must-call callbacks, then add explicitly retained callbacks once lifetimes are settled. Callbacks are currently rejected by the boundary.

- [ ] [Boundary assembly drivers](plans/boundary-assembly-drivers.md) — Proposed follow-up to [boundary target registry](done/boundary-target-registry.md) (tech-debt step 8): move assembly staging, tools and toolchain probing out of target-neutral `src/boundary/assemble` into backend-owned `AssemblyDriver`s.

- [ ] [Borrowed iterators and mergesort](plans/borrowed-iterators-plan.md) — Proposed phases 0–4: restore a reliable benchmark baseline, loop throwing self calls, lower direct element access, remeasure, then decide whether borrowed cursors justify implementation. Existing hand-edited ablations are evidence, not implementation of these phases. **Dependency within the plan:** cursor work follows the earlier lowering/measurement phases; speed alone requires the stated measured-gain gate.

- [ ] [C green threads](plans/c-green-threads-plan.md) — Proposed cooperative stackful runtime, typed channels/timers, fairness and host integration, followed by optional parallel execution. Effects-based runtime-mode inference is a follow-up in [effects tracking](done/effects-tracking-plan.md); the green-thread runtime can start without waiting for it.

- [ ] [Dependent predicates and disjoint vector borrows](plans/dependent-types.md) — Proposed predicate syntax/model, flow facts, primitive safety proofs, disjoint index loans and independent IR verification. Its wider no-traps guarantee must also account for the unfinished [checked-runtime-error migration](plans/checked-runtime-errors-plan.md); that does not block starting predicate implementation.

- [ ] [Per-function async coloring in TypeScript](plans/effects-ts-coloring-plan.md) — Deferred. First measure a hand-edited mixed direct/generator program, then settle generic callback conventions. **Dependency:** effects inference from [effects tracking](done/effects-tracking-plan.md), whose numbered stages are complete; that plan's other follow-ups need not finish first.

- [ ] [GLSL backend and shader dependency injection](plans/glsl-backend-proposal.md) — Proposed procedural fragment shader, wider shader-compatible subset and graphics integration. No unfinished-plan prerequisite is stated.

- [ ] [Graph-first checking](plans/graph-first-checking.md) — Proposed phases 1–6 (tech-debt step 6): one checking pipeline for single files and modules, with a characterization harness, unified test checking and deletion of dead branches. Prerequisite for [phase-owned caches](done/phase-owned-caches.md) and the checker/lowering split in the [language server plan](plans/language-server-plan.md).

- [ ] [Language server for Zed and the web editor](plans/language-server-plan.md) — Proposed source-analysis contracts, stdio server, tolerant indexing/queries, browser client, polish and distribution. The prerequisite [parser recovery release](done/parser-recovery-plan.md) is implemented; tolerant source analysis still belongs to this plan. **Depends on:** [graph-first checking](plans/graph-first-checking.md) for the checker/lowering split. Tree-sitter grammar upkeep is separate work, tracked by the generation plan below; it does not block the initial server.

- [ ] [Optimization reports and cost measurements](plans/optimization-reports-and-costs-plan.md) — Proposed decision records/provenance, API/CLI reporting, shared resource measurements and controlled benchmarks. Supplies measurement helpers to the benchmark and regression plans.

- [ ] [Optimization resource regressions and guard checks](plans/optimization-resource-regressions-plan.md) — Proposed adversarial fixtures, independent proof rejection, runtime resource assertions, bounded guard mutations and test integration. **Depends on:** [optimization reports and costs](plans/optimization-reports-and-costs-plan.md), phase 3, for exact runtime resource assertions. Fixture/verifier work can start independently; the report UI and benchmark suite are not prerequisites.

- [ ] [Owned box reuse](plans/owned-box-reuse.md) — Proposed follow-up to [mutable heap boxes](plans/mutable-boxes.md): a consuming match that rebuilds the same boxed variant writes into the consumed box instead of allocating another. Benchmark follow-ups are tracked separately in the [task](tasks/mutable-boxes-benchmark-followups.md).

- [ ] [Phase-owned caches](done/phase-owned-caches.md) — Proposed phases 1–7 (tech-debt step 7): replace the shared `ItemCache` with phase-owned cache stores, a memo and a compile session without changing keys or invalidation rules. **Depends on:** [graph-first checking](plans/graph-first-checking.md).

- [ ] [Return borrow annotations](plans/return-borrow-annotations-plan.md) — Draft stages 0–3: syntax and inference for lens returns that state which inputs stay borrowed, checking reduced contracts and enforcing completion, then migrating SQLite. The syntax is not implemented.

- [ ] [Tree-sitter generation from `.cst` grammars](plans/tree-sitter-generation-plan.md) — Proposed scanner feasibility spike, grammar lowering/emission, node/query metadata, editor integration and parity/recovery testing. Later phases depend on the phase-0 scanner experiment succeeding.

- [ ] [Per-definition TypeScript integers](plans/ts-per-definition-integers-plan.md) — Deferred until a real program demonstrates a need for mixed default/exact integer representations. This is optional and does not block the remaining TypeScript backend work.

- [ ] [Direct Wasm boxing and allocation](plans/wasm-boxing-and-allocation-plan.md) — Proposed phases 1–7: keep scalars in Wasm locals, avoid short-lived place/lens/tuple allocations, reduce generated code size and bound arena growth. Follow-up to the [benchmark spike](spikes/ts-wasm-bench-results.md); [reborrow flattening](done/wasm-reborrow-flattening-plan.md) has landed.

- [ ] [Explicit `where` clauses](plans/where-clauses-plan.md) — Proposed syntax, constrained checking, IR evidence/specialization, modules/recovery and execution gates. **Dependency satisfied:** the [method-calls plan](done/method-calls-plan.md) is now complete, including its execution/documentation gate; the `where` proposal's prerequisite status is stale.
