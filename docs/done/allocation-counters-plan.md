# Allocation counters and cost benchmarks

Status: complete. Rewritten 2026-12-22. This replaces the plan "Optimization reports and cost
measurements", which was built around the deleted `retains`/`reuses` contract. The parts about
checking a specific optimization moved to [owned box reuse](../plans/owned-box-reuse.md). The idea comes from
[Goose learnings](../spikes/goose-learnings.md).

## Goal

Tests and benchmarks can count what a compiled C program allocates, copies and releases. Then a
claim such as "this removes one allocation per node" is a test, not a reading of generated code.

These plans need the counters:

- [owned box reuse](../plans/owned-box-reuse.md), for its allocation and leak assertions;
- [algorithm benchmarks](../plans/algorithms-and-data-structures-benchmark-plan.md) and
  [benchmark suggestions](../plans/benchmark-suggestions.md), for earlier cleanup and peak live bytes;
- [mutable box follow-ups](../tasks/mutable-boxes-benchmark-followups.md).

## Today

`src/backends/c/lower/runtime.ts` emits `allocate_context` and its release helper, with a `live_contexts`
count that boundary builds omit. The count detects leaks at exit. It says nothing about how much was
allocated on the way.

## Design decisions

- **C first.** Laminar owns the allocator and reference counts there. Go is used for comparing
  results and timing, and its allocations are measured with Go's own tools.
- **Off by default.** Counters are an emitter option for tests and benchmarks. Ordinary output stays
  byte-identical, and nothing is visible from Laminar source or in the platform boundary.
- **One implementation.** Consumers share one helper and one set of names.
- **State what is not covered.** Copies are counted only at generated copy loops and helpers, and the
  report says so.
- **No optimization report.** Explaining each optimizer decision is worth revisiting when there are
  several decisions to explain. It is not part of this plan.

## Phases

### Phase 1: counters (complex)

Complete: the option is `counters` on `emitC` and `emitCBoundarySource`, implemented in
`src/backends/c/lower/counters.ts`, and the helper is `resourceMetrics` in `test/backend/resource-metrics.ts`.

- Add the option to C emission. Count allocations, frees, requested payload bytes, current and peak
  live bytes, retains and releases. Report header bytes separately.
- Count copied bytes at identified copy helpers.
- Add `test/backend/resource-metrics.ts`, which builds a program with counters, runs it and returns
  the numbers.

Exit: small programs with hand-computed counts match exactly, including one that shares a value and
one that throws. Sanitized `-O0` and plain `-O2` agree. Default output is unchanged.

### Phase 2: use them in tests (simple)

Complete: `test/c/optimize.test.ts` checks the executed allocations with the optimization off and
on, for closures made once and ten times at one site.

- Extend `test/c/optimize.test.ts` so closure-environment elimination asserts executed allocations
  as well as allocation sites. A loop must tell one site from many executions.
- Cover called, dropped, escaping and owning closures. Check that shared storage is counted once and
  that everything is freed.

Exit: turning the optimization off makes the count assertion fail.

### Phase 3: a small cost benchmark (simple)

Complete: [`bench/optimization-costs/`](../../bench/optimization-costs/README.md). At `-O2` clang
already removes the blocks of a closure that does not escape, so the optimization's saving shows in
the counts and the code size more than in the time.

- Add `bench/optimization-costs/` with boxed rebuilds, closures with unit and owned captures, vector
  growth against moves, nested aggregates, and a numeric control.
- Record revision, toolchain, flags, input sizes, checksum, counters and code size. Run counted and
  timed builds separately, and report median and spread.

Exit: results reproduce, checksums match the reference evaluator, and no timing threshold is a test.
