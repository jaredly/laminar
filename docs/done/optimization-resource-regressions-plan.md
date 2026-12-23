# Optimization resource regressions and guard checks

> **Retired 2026-12-22, not implemented.** It tests the `retains`/`reuses` contract, which has been
> deleted. The parts still useful moved to [owned box reuse](../plans/owned-box-reuse.md) and
> [allocation counters](../plans/allocation-counters-plan.md).

Status: proposed. Implements the second adoption-table item in [Goose learnings](../spikes/goose-learnings.md#sequence-adoption-around-measurable-decisions): protect existing optimizations with resource assertions, adversarial fixtures, independent verification, and targeted guard mutation checks.

## Outcome and relationship to other work

An optimization regression fails for an observable reason: incorrect behavior, invalid proof metadata, extra allocations, lost reuse, incorrect disposal, or a safety guard whose removal is no longer detected. Correct final values alone are insufficient when the optimization changes storage ownership.

The [reports and costs plan](../plans/allocation-counters-plan.md) owns instrumentation, shared metric semantics, and benchmarks. This plan owns regression fixtures, negative verifier tests, the bounded mutation runner, and test integration. Phase 1 and verifier tests can start immediately; exact runtime assertions use that plan's phase 3 helper once available. No dependency on the user-facing report renderer or benchmark suite is required.

Use existing Bun/TypeScript tests, C/Go backends, and ASan/UBSan; no additional dependency or general mutation-testing framework is needed. All proposed filenames below are new work unless linked as existing sources.

## Current safety boundaries

The [unit-environment tests](../../test/c/optimize.test.ts) already compare baseline and optimized emitted C, assert one fewer allocation site for eligible cases, preserve concrete IR, and execute called, dropped, escaping, and owning closures when `LAMINAR_EXEC` is enabled. Extend this test family rather than duplicate its harness.

[Box reuse analysis](../../src/concrete-ir/lower-concrete.ts) pairs retained constructor arms with matching reconstructions. It checks constructor/layout identity and the swap target, excludes reuse crossing a `try`, and marks full-field compatible lens restoration `inPlace`. [Concrete verification](../../src/concrete-ir/verify-concrete.ts) independently checks the resulting annotations against the earlier representation program. Preserve that independence: tests must not compute expected safety facts by calling the optimizer's own predicate.

The [backend contract](backend-contract.md), [owned-lens behavior](owned-lenses.md), and [exception implementation](exceptions-plan.md) define evaluation, restoration, and cleanup behavior to preserve. Fixtures must use programs accepted by the current checker; changes to language acceptance are outside this work.

## Phase 1: Specify fixtures and independent assertions

Files: existing optimization tests; proposed `test/backend/optimization-resource-samples.ts`, `test/c/optimization-resources.test.ts`, and `test/optimization-proof.test.ts`.

Create a small named fixture registry. Each entry states the safety property, expected result/output or error, backend support, relevant proof annotations, expected emitted structure, and resource relation. Prefer small programs with hand-derived expectations over snapshots of whole generated files.

| Family | Positive fixture | Adversarial fixture and evidence |
| --- | --- | --- |
| Box reuse | Same-constructor/layout borrowed reconstruction | Layout- or constructor-changing reconstruction uses the conservative path; forged reuse is rejected |
| In-place payload | All fields restored with compatible layouts | Partial/replacement-bearing restoration does not receive invalid `inPlace`; full cleanup still occurs |
| Exception boundary | Reconstruction completes on the ordinary path | Throw during restoration or across a candidate boundary preserves cleanup and does not retain an unreconstructed box |
| Closure environment | Unit captures, called/dropped/escaping cases | Owned and mixed captures retain necessary storage and dispose owned values exactly once |
| Sharing and ownership | Exclusive reconstruction and ordinary closure consumption | Shared reads and subsequent disposal preserve live storage and correct RC balance, in supported ownership modes |
| Evaluation order | Capture/setup effects evaluated once | Later mutation or throwing argument exposes any skipped, duplicated, or reordered effects |

Some semantic cases may not exercise an existing optimization guard. Classify them as forward-looking regression coverage, rather than pretending a current pass can optimize them. Where source typing rules prevent constructing a negative case, use a deliberately malformed IR fixture and document why source execution is unavailable.

Validation: fixtures compile and match independently specified outcomes on the reference evaluator. Verify which cases actually reach the intended reuse/closure decision before asserting a cost. Ordinary test runs exercise compilation, structure, and verifier checks without requiring native tools.

## Phase 2: Test proof rejection independently

Files: proposed proof tests; concrete verifier only if a demonstrated missing invariant requires a fix.

1. Start from a valid lowered program and clone it per test. Locate a specific instruction by operation and source/fixture identity, not by unstable array position.
2. Corrupt one annotation at a time: nonexistent reconstruction identity, wrong constructor/layout association, mismatched swap target, duplicate reuse, retained box with no reconstruction, and `inPlace` without valid retained/reused storage. Include exceptional-boundary and compatible-field checks where represented by the current verifier contract.
3. Assert the verifier fails at the intended invariant. Pair negative cases with the unchanged valid fixture so a general setup failure cannot satisfy the test. Match a stable diagnostic category/message fragment rather than a full serialized object.
4. Add coverage for each independently enforced condition that mutation work will target. If a claimed safety condition has no independent verifier check, first establish the defect and add that check with a regression; do not make a cosmetic assertion that simply reads back the optimizer's annotation.

Acceptance: forged metadata cannot authorize invalid reuse, and valid conservative programs still verify. A missing optimization is allowed to compile safely; a contradictory reuse proof is an internal compiler error.

## Phase 3: Assert executed resource behavior and semantics

Files: existing closure tests, new native resource tests, shared measurement helper from the companion plan. Add fixtures to existing backend differential execution where appropriate.

1. Keep allocation-site assertions for code-generation decisions, preferably scoped to a relevant helper/operation. Avoid whole-file size or generated symbol spelling as the only cost oracle.
2. Use executed counters for allocation volume and ownership balance. A loop must distinguish one emitted site from many executions. Assert total allocations/frees, final live contexts, and RC deltas only where independently derivable. Use exact counts for isolated cases and explicit relative bounds for runtime scaffolding.
3. Run closure baseline/optimized emission against the same concrete program. Box reuse occurs during concrete lowering and is not disabled by the C emitter flag; validate its expected proof/structure and measured cost directly. Do not label two identical reuse paths as an A/B experiment.
4. Include successful and throwing executions, unused closures, escaped closures that are invoked later, owned captures, sharing, and nested lens restoration. Check outputs/effect order and exactly-once cleanup as well as counts.
5. Run native C at sanitized `-O0` and plain `-O2`; retain emitted C, settings, and metric output on failure. Use reference and Go as semantic oracles where supported, with their normal execution harnesses. C allocation/RC counts are not portable Go allocation assertions.
6. Ensure counters do not alter ordinary output, all owned results are disposed before final accounting, and shared storage is counted once even with multiple holders. Invalid accesses must be caught independently by sanitizers rather than inferred from a zero final live count.

Acceptance: eligible cases show the intended resource saving, conservative cases retain safe behavior, and all cases agree semantically across supported profiles. Timing thresholds are excluded from correctness tests.

## Phase 4: Check that safety fixtures detect removed guards

Files: proposed `test/mutations/optimization-guards.ts` and a focused mutation manifest, plus instructions beside the runner.

1. Enumerate a bounded initial set of named guards in box reuse/in-place marking, concrete verification, and unit-only closure environment elimination. Map every mutation to a named fixture and an expected detection layer.
2. Mutate one condition at a time in a temporary isolated source copy. Never edit the user's checkout, invoke `git reset`, or discard unrelated changes. Copy the current source snapshot needed by the tests; record revision and dirty state. Make dependency/tool access explicit and keep writes in the temporary tree.
3. Use exact, unique anchors and require exactly one replacement. A missing/ambiguous anchor is a stale mutation definition, not a killed mutant. Keep each mutation mechanically small and reviewable.
4. Run only the mapped focused tests with timeouts. A killed mutant must fail the intended assertion or verifier/sanitizer check. Parse/type/build failures, missing tools, unrelated preexisting failures, and timeouts are inconclusive infrastructure outcomes, not successful detection. First run the unmutated snapshot to establish a clean baseline.
5. Distinguish producer and verifier guards. Removing an optimizer guard may be caught by the intact verifier; that is useful producer protection. Mutate verifier checks separately using forged-IR tests to demonstrate the verifier's own protection. Do not require disabling multiple guards together to manufacture a failure.
6. Report `killed`, `survived`, `inconclusive`, and `stale` by guard and fixture. Investigate survivors: add a meaningful case, or document an equivalent/redundant mutation with independent evidence. Do not add tests that merely assert the guard's source text.
7. Preserve failure artifacts and always clean up isolated mutation trees on successful completion. Keep a documented option to retain a failed tree for debugging. No mutation hook or bypass flag ships in production compiler interfaces.

Acceptance: every nonredundant initial guard has an effective adversarial fixture; verifier-only catches and runtime catches are labeled separately. Expected equivalent mutations have an explicit rationale. The ordinary source tree and test artifacts are unchanged by running the tool.

## Phase 5: Integrate the smallest useful gates

Always run deterministic proof and emission checks in the normal suite. Add focused native resource tests to the existing executed-backend gate using `LAMINAR_EXEC=1`; missing required toolchains fail in CI rather than silently skipping. Go/reference semantic fixtures follow existing corpus selection.

Run guard mutation checks on demand first and record the command/results in changes touching a covered guard. Add a separate bounded CI job only after runtime and toolchain requirements are known; do not multiply every corpus/backend combination by every mutant. Keep source mutation outside the regular regression process.

Document how to add a fixture, derive a counter expectation, reproduce a seed/failure, and update a guard's mutation mapping. Extend existing seeded random lens/exception tests only when deterministic cases expose a coverage gap; store the seed and minimized case for any discovered defect.

## Completion and validation

- Positive and conservative cases cover current box reuse, in-place restoration, and unit-environment elimination.
- Negative proof tests independently reject malformed evidence and still accept unmodified programs.
- Executed tests check resource deltas, final ownership balance, semantic effects, and sanitizer safety.
- The bounded mutation runner establishes a clean baseline, classifies outcomes honestly, and leaves the working checkout untouched.
- Run TypeScript checking and focused Bun tests, then focused native profiles and affected reference/native/Go corpus cases. Record toolchain availability and unexecuted profiles explicitly.

New optimization algorithms, destination passing, bounds-check elimination, general mutation infrastructure, benchmark timing gates, public metric APIs, and changing accepted Laminar semantics are outside this plan.
