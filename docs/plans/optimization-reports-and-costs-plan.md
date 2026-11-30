# Optimization reports and cost measurements

Status: proposed. Implements the first adoption-table item in [Goose learnings](goose-learnings.md#sequence-adoption-around-measurable-decisions). This plan adds observability and measurements for existing optimizations; it does not introduce new optimization rules.

## Outcome

A developer can ask why a borrowed reconstruction reuses a box or why a closure environment remains allocated, locate the decision in Laminar source, and reproduce the associated storage cost. Compiler decisions, emitted allocation sites, executed allocations, and native-toolchain performance remain separately labeled.

The companion [resource regression plan](optimization-resource-regressions-plan.md) consumes the measurement helpers introduced here. Its verifier and adversarial-fixture phases can proceed independently.

## Current implementation

- [Concrete lowering](../../src/concrete-ir/lower-concrete.ts) marks `retains`, `reuses`, and `inPlace` in `markBoxReuse`. It requires matching constructor/layout and clears open reuse opportunities across `try`.
- [Concrete verification](../../src/concrete-ir/verify-concrete.ts) independently checks reconstruction identity, layout, matching swaps, and exactly-once reuse.
- [C lowering](../../src/backends/c/lower.ts) can omit a unit-only closure environment under `options.optimize`. It also emits allocation/RC helpers and a live-context count. A final live count detects leaks but cannot establish allocation volume.
- [Existing optimization tests](../../test/c/optimize.test.ts) compare allocation-site counts and baseline/optimized output, including owning and escaping closures.
- [Compiler API](../../src/compiler.ts) emits default C through `emitC(concrete)`; [build optimization](../../src/build.ts) selects native `-O0`/`-O2` separately. The CLI's `--optimize` must not be assumed to enable every emitter optimization without auditing that wiring.
- Instructions carry origins. [Frontend diagnostics](../../src/frontend.ts) already map backend origins to source positions. Reuse that provenance rather than derive locations from generated identifiers.

## Decisions and scope

Use TypeScript and Bun, existing IR/verifiers, and existing C/Go toolchains. Introduce no dependencies. Proposed new modules and flags below are implementation targets, not existing interfaces.

Reports are opt-in structured compiler output with text and JSON renderers. Keep them outside semantic IR and never let report generation authorize an optimization. Initial decision families are concrete box reuse/in-place restoration and C closure-environment allocation. Record direct/indirect invocation and explicit duplicate/share operations as observations where the lowering can identify them accurately; do not present them as complete dynamic cost estimates.

Start runtime instrumentation with native C, where Laminar owns allocation and RC helpers. Go participates in semantic comparison and separate timing; Go heap allocations are unavailable in the initial Laminar counter schema. Do not equate a Go allocation site with an executed heap allocation.

## Phase 1: Define decision records and preserve provenance

Files: new `src/optimization-report.ts`; existing concrete lowering, compiler API, and frontend origin mapping.

1. Define a versioned report containing target, effective emitter/build settings when known, and decision records. Each record has pass, decision kind, outcome (`applied`, `retained`, or `not-applicable`), stable reason code, source origin/location when available, and specialization/layout identity when relevant.
2. Limit negative reporting to real candidates: borrowed boxed reconstructions and callable construction sites. Avoid a warning for every ordinary allocation. Distinguish an eligible optimization disabled by configuration from an ineligible candidate.
3. Preserve the original origin through specialization. List distinct specializations without merging conflicting decisions at the same source expression. For synthetic code, provide an explicit generated origin and related source location if available; never invent a line number.
4. Add an optional collector at decision sites. Capture fallback reasons while the required information exists: constructor/layout mismatch, exception boundary, incomplete or replacement-bearing lens reconstruction, and non-unit environment fields. Emit final reuse decisions only after retained/reused reconciliation.
5. Leave the concrete verifier independent. The collector cannot supply proof facts consumed by verification or lowering.

Validation: small deterministic report fixtures cover positive and negative decisions, repeated specialization, missing source locations, and source line/column mapping. Enabling collection must leave concrete IR and emitted source byte-identical under the same emission options.

## Phase 2: Expose reports through the API and CLI

Files: compiler API, `cli/laminar.ts`, C emission/lowering options, new report tests, [compiler documentation](../compiler.md).

1. Add an opt-in report result to compilation and wire the same collector through concrete lowering and the actual emitter invocation. Audit `emit`, `run`, library exports, and compiled tests so reports describe the pipeline each command really executes.
2. Add proposed `--optimization-report <path>` and `--optimization-report-format text|json` for `emit` and compiled `run`, defaulting to text. Keep emitted source, program stdout, concrete-IR output, and report files separate. Document unsupported combinations and reject reference execution or unsupported commands with a usage diagnostic.
3. Make effective optimization settings explicit. If the existing CLI promises emitter optimization, wire that option through compilation as well as native building and test it; otherwise document the distinction. Native `-O2` does not prove a Laminar allocation was removed.
4. Sort records deterministically by source and stable specialization keys. Use existing compiler errors for invalid options and report write failures. A report cannot turn a failed compilation into a successful one; document whether failed compilations write any partial report.

Validation: CLI/API tests assert reason codes, locations, file separation, option errors, and deterministic JSON. Normal invocations produce no extra output or files. Tests compare report claims with targeted emitted-code structure; reports alone are not evidence of removed runtime work.

## Phase 3: Add reusable resource measurements

Files: C lowering/runtime helpers; proposed `test/backend/resource-metrics.ts` and focused native tests. Coordinate these interfaces with the companion plan before adding fixtures.

1. Extend the existing context accounting in an explicit instrumentation mode. Measure successful allocations/frees, requested payload bytes, current/peak live payload bytes, retains, and releases. State whether allocator headers are included; initially report payload bytes and context counts separately.
2. Count copied bytes only at identified generated copy/transfer loops or helpers. Publish coverage with the metric; do not claim to count arbitrary C assignments, toolchain copies, or all deep duplication from a partial counter.
3. Provide a private test/benchmark snapshot/reset interface or adapter. Reset only with no live instrumented contexts, or preserve current live state and define interval semantics. Keep metrics out of source-level builtins and the normal result protocol.
4. Account correctly for shared references: a retain does not allocate storage, and a nonfinal release does not free it. Observe final cleanup before checking balance. Test repeated invocation and exceptional paths.
5. Keep instrumentation off by default and isolate it from ordinary host-export ABI. Compare instrumented and uninstrumented semantic output. Record which counters are unsupported for each backend.

Validation: hand-auditable programs establish exact allocation/free and RC deltas, zero final live contexts, and a peak above the final live value. Run native ASan/UBSan at `-O0` and plain `-O2`. Confirm instrumentation is absent from default emitted artifacts. These helpers are the single counter implementation used by the companion plan.

## Phase 4: Establish a small reproducible benchmark suite

Files: proposed `bench/optimization-costs/` fixtures and runner, measurement helper, documentation beside the runner. Reuse existing build/target detection and failure-artifact conventions.

Cover boxed reconstruction, closure creation/invocation/drop with unit and owned captures, vector growth versus descriptor moves/duplication, and nested aggregate construction. Use a flat numeric case as a control. Each case has a deterministic checksum and fixed, recorded input sizes.

Separate Laminar emitter options from native optimization flags. Compare emitted baseline/optimized C from the same concrete program where supported. Existing box reuse is not controlled by the C emitter's optimize flag: initially measure it with structural/resource assertions rather than claim that flag disables reuse. Any future reuse-off benchmark control needs its own validity tests.

Record revisions and dirty-state marker, target/architecture, toolchain versions, exact flags, input sizes, warmups, repeat count, code size, and counter coverage. Measure compilation separately from execution. Record process-start-to-exit time including disposal, and any kernel-only time as an additional metric. Report median and spread; keep sanitizer, instrumented-resource, and uninstrumented-timing runs separate. Report peak process memory only when the platform runner can measure it, with units and method; distinguish it from peak tracked payload bytes.

Compare reference/C/Go checksums where supported, and label representation/ownership differences in external baselines. Retain failing artifacts and classify missing toolchains, timeouts, checksum errors, and unavailable metrics explicitly. Timing is informational initially; deterministic resource regressions belong in tests.

## Completion and validation

- Reports explain successful reuse/environment elimination and conservative cases at useful source locations, without changing generated behavior.
- Runtime counts are calibrated, coverage is documented, and the companion plan can reuse the helper.
- Each initial benchmark produces reproducible metadata, matching semantic results, resource measurements, and timing distributions without asserting an unsupported speedup.
- Run TypeScript checking, focused report/compiler/resource tests, and native execution with `LAMINAR_EXEC=1`. Run the existing reference/native/Go corpus after compiler option plumbing changes. Include Wasm only for touched paths with an existing executed profile.
- Update compiler usage and benchmark instructions with exact implemented commands and limitations.

Bounds-check proofs, `checkfree` syntax, destination-passing ABIs, new callable specialization, general arenas, complete Go heap profiling, and timing thresholds in CI are outside this plan.
