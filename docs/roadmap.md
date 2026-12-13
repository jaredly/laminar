# Roadmap

Unfinished work recorded in `docs/plans/`. Later implementation notes and companion logs take
precedence over older proposal text. Counts show completed numbered stages, phases or items;
partially completed stages do not count as complete. Phase 0 counts as a stage. A full count can
still have open validation gates or unnumbered follow-ups, as noted below. Dependencies describe
specific prerequisites, rather than requiring every part of the prerequisite plan to finish.
Completed and superseded plans, research notes, and duplicate logs/handoffs are not separate tasks.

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

- [ ] [Effects tracking follow-ups](plans/effects-tracking-plan.md) (7/7) — All numbered stages are implemented. Unnumbered work remains for native metadata, computed constants and backend use of effects. **Depends on:** [C green threads](plans/c-green-threads-plan.md) for C runtime-mode inference. Per-function TS coloring is tracked separately below; its effect-inference prerequisite is already implemented.

- [ ] [Mutable heap boxes](plans/mutable-boxes.md) (1/4) — Step 1 is complete. Original steps 2–3 were superseded by `case-focus` and should not be reimplemented; step 4's measurement/decision work and the optional owned-rebuild reuse extension remain. The count uses the original four-step sequence.

- [ ] [Platforms across compiler backends](plans/platforms-plan.md) (5/6) — Phases 1–5 are implemented; phase 6 has substantial delivery in its detailed plan below, but retains narrowed/open gates. Outstanding validation includes Emscripten Node support and the phase-5 `wasm-browser` CI run. Phase 5 was explicitly closed with that validation pending. **Depends on:** [platforms phase 6](plans/platforms-plan-phase6.md) for the remaining richer-domain/distribution work. The effects-tracking stages this architecture required are already implemented.

- [ ] [Platforms phase 6: richer domains and distribution](plans/platforms-plan-phase6.md) (9/9) — Stages 0–8 have implementation findings, but the [closure status](plans/platforms-plan-phase6.md#phase-6-status) retains CI/portability validation, missing Go SQLite/lending support, concurrency and browser execution gaps, and recorded compiler gaps. Some extensions are explicitly deferred or outside the delivered scope. The later schema list/union plan resolves that part of the older schema-gap report. **Depends on:** [schema lists and payload unions](plans/platform-unions-01-derive-schema-lists-and-unions.md) for those schema extensions; optional defaults remain there, while recursive schemas and boundary wire-type expansion remain separate work.

- [ ] [`derive schema` lists and payload unions](plans/platform-unions-01-derive-schema-lists-and-unions.md) (6/7) — Stages 1–5 and 7 are implemented according to the [companion log](plans/platform-unions-01-derive-schema-lists-and-unions.log.md). Optional stage 6, list/union defaults, was skipped and remains deferred. The log also records targeted suites not rerun together on the final commit.

- [ ] [Shared imperative backend core](plans/shared-backend-core.md) (4/5) — Steps 1–4 and several follow-up slices are implemented. Step 5, unifying per-instruction lowering, remains; follow-ups include demand-driven C materialization/partial aggregates and refining declaration roots to follow retained code.

- [ ] [TypeScript code generation](plans/ts-codegen-plan.md) (9/10) — Active phases 0–6, 8 and 9 are complete; phase 10's profile-guided performance work remains. The count excludes phase 7, extracted into the separate deferred integer plan below. Later readability, shared optimization and shared-read plans have delivered individual candidates, but do not close the whole phase-10 comparison gate.

## Not started

- [ ] [Boundary payload unions and constructors](plans/platform-unions-02-boundary-payload-unions.md) — Proposed stages 1–6: closed structural-union wire shapes and fingerprints, generated constructors and inspection, C/Go/TypeScript conversions with ownership validation, and conformance across all six profiles. Update the author walkthrough to exercise both `Found(String)` and `Missing`. Uses the canonical case order chosen by [schema lists and payload unions](plans/platform-unions-01-derive-schema-lists-and-unions.md); its deferred defaults are not a prerequisite. Lists, nominal sums and recursive boundary types remain separate work.

- [ ] [Borrowed iterators and mergesort](plans/borrowed-iterators-plan.md) — Proposed phases 0–4: restore a reliable benchmark baseline, loop throwing self calls, lower direct element access, remeasure, then decide whether borrowed cursors justify implementation. Existing hand-edited ablations are evidence, not implementation of these phases. **Dependency within the plan:** cursor work follows the earlier lowering/measurement phases; speed alone requires the stated measured-gain gate.

- [ ] [C green threads](plans/c-green-threads-plan.md) — Proposed cooperative stackful runtime, typed channels/timers, fairness and host integration, followed by optional parallel execution. Effects-based runtime-mode inference is a follow-up in [effects tracking](plans/effects-tracking-plan.md); the green-thread runtime can start without waiting for it.

- [ ] [Dependent predicates and disjoint vector borrows](plans/dependent-types.md) — Proposed predicate syntax/model, flow facts, primitive safety proofs, disjoint index loans and independent IR verification. Its wider no-traps guarantee must also account for the unfinished [checked-runtime-error migration](plans/checked-runtime-errors-plan.md); that does not block starting predicate implementation.

- [ ] [Per-function async coloring in TypeScript](plans/effects-ts-coloring-plan.md) — Deferred. First measure a hand-edited mixed direct/generator program, then settle generic callback conventions. **Dependency:** effects inference from [effects tracking](plans/effects-tracking-plan.md), whose numbered stages are complete; that plan's other follow-ups need not finish first.

- [ ] [GLSL backend and shader dependency injection](plans/glsl-backend-proposal.md) — Proposed procedural fragment shader, wider shader-compatible subset and graphics integration. No unfinished-plan prerequisite is stated.

- [ ] [Language server for Zed and the web editor](plans/language-server-plan.md) — Proposed source-analysis contracts, stdio server, tolerant indexing/queries, browser client, polish and distribution. The prerequisite [parser recovery release](done/parser-recovery-plan.md) is implemented; tolerant source analysis still belongs to this plan. Tree-sitter grammar upkeep is separate work, tracked by the generation plan below; it does not block the initial server.

- [ ] [Optimization reports and cost measurements](plans/optimization-reports-and-costs-plan.md) — Proposed decision records/provenance, API/CLI reporting, shared resource measurements and controlled benchmarks. Supplies measurement helpers to the benchmark and regression plans.

- [ ] [Optimization resource regressions and guard checks](plans/optimization-resource-regressions-plan.md) — Proposed adversarial fixtures, independent proof rejection, runtime resource assertions, bounded guard mutations and test integration. **Depends on:** [optimization reports and costs](plans/optimization-reports-and-costs-plan.md), phase 3, for exact runtime resource assertions. Fixture/verifier work can start independently; the report UI and benchmark suite are not prerequisites.

- [ ] [Tree-sitter generation from `.cst` grammars](plans/tree-sitter-generation-plan.md) — Proposed scanner feasibility spike, grammar lowering/emission, node/query metadata, editor integration and parity/recovery testing. Later phases depend on the phase-0 scanner experiment succeeding.

- [ ] [Per-definition TypeScript integers](plans/ts-per-definition-integers-plan.md) — Deferred until a real program demonstrates a need for mixed default/exact integer representations. This is optional and does not block the remaining TypeScript backend work.

- [ ] [Direct Wasm backend](plans/wasm-codegen-plan.md) — Draft phases 0–7, with a separate exploratory Wasm GC phase. Start with target/encoder/engine validation. **Related unfinished work:** the plan recommends considering target-neutral lowering extraction before phase 2, overlapping [shared backend core](plans/shared-backend-core.md), step 5; it does not make completing that entire plan a hard prerequisite.

- [ ] [Explicit `where` clauses](plans/where-clauses-plan.md) — Proposed syntax, constrained checking, IR evidence/specialization, modules/recovery and execution gates. **Dependency satisfied:** the [method-calls plan](done/method-calls-plan.md) is now complete, including its execution/documentation gate; the `where` proposal's prerequisite status is stale.
