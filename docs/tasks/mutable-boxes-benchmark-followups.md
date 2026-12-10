# Mutable box benchmark follow-ups

Status: proposed (2026-12-10).

## Goal

Turn the [step-four measurements](../../bench/mutable-boxes/results.md) into a
stronger resource and performance baseline, then test whether their conclusions
hold beyond repeated uniform updates. The compiler implementation belongs to the
[owned-box reuse plan](../plans/owned-box-reuse.md); this task tracks the other
next steps. It does not reopen implementation of direct field lenses, which
already exist in C and Go.

## Starting evidence

[`bench/mutable-boxes/`](../../bench/mutable-boxes/README.md) compares owned
reconstruction with borrowed in-place updates on lists and fixed leftmost tree
paths. Pure mode gives both styles exclusive ownership without heap `dup`.
The recorded run uses seven samples and 50 million visited-node updates per
fixture; the source-style gap is about 10–25 times on one Apple M5 Pro host.

That comparison does not isolate a compiler optimization. It includes allocation,
recursion and lens/control-flow differences. Current allocation evidence is a
generated-source audit, not executed allocator counters or Go GC statistics.
Checksums validate aggregate results, and repeated updates amortize construction.
These are limits to address, not evidence of another confirmed compiler defect.

## 1. Prepare an isolated compiler comparison

Extend the existing runner rather than creating another benchmark suite. Use the
compiler-level on/off control from the owned-reuse plan when it exists; before it
exists, retain the current owned source as the baseline. Capture exact compiler
revision, harness/source identity, effective reuse setting and build options.
If separate compiler checkouts are used, validate source and workload identities
and avoid importing two incompatible compiler module graphs into one run.

Build once and interleave matching owned-source reuse-off/on processes with common
sizes, rounds, flags and toolchain settings. Preserve warmups, raw samples,
outputs, failures and generated kernels. Keep the borrowed source comparison
separately labelled. Update the current owned-always-allocates audit to assert the
expected behavior of each profile. A missing or ineffective switch is a failed
experiment, not an optimization result.

Delivery: a documented invocation and retained comparison report. The actual
post-implementation rerun is the owned-reuse plan's rollout gate, not a second
implementation task. No historical 10–25 times claim becomes a predicted speedup.

## 2. Measure allocation volume and lifetime costs

Coordinate with [optimization reports and costs](../plans/optimization-reports-and-costs-plan.md)
and [resource regressions](../plans/optimization-resource-regressions-plan.md).
Those older plans contain references to the removed borrowed `retains`/`reuses`
contract; use current `case-focus` and the new owned-reuse plan as the implementation
context. Reuse their shared measurement helpers if available. If not, implement
the smallest calibrated shared helper there, rather than a benchmark-only allocator.

- In separate C resource runs, record successful allocations/frees, requested
  payload bytes and peak/current live payload bytes. Distinguish runtime/context
  headers from payloads, shell reuse from child ownership, and final live balance
  from allocation volume. Hand-auditable fixtures establish counter correctness.
- In separate Go resource runs, use an equivalent generated-program harness for
  `runtime.MemStats` deltas (allocation count/bytes, GC cycles and available pause
  data). State the measurement interval and runtime/harness contributions. Retain
  normal GC settings; label any forced collection as a separate diagnostic run.
- Capture separate CPU profiles for the owned and borrowed cases to distinguish
  allocator/GC work from recursive calls, payload movement and lens access. Use
  those profiles before proposing another compiler optimization; do not attribute
  the entire timing gap to allocation.
- Record process peak RSS separately, with platform/method/units or an explicit
  unavailable value. RSS, Go heap statistics and C tracked payload bytes are
  different metrics. Include the effect of retained shells/stale Go payload
  references across recursion when owned reuse is available.
- Run counters/profilers and sanitizers separately from uninstrumented timings.
  Keep the ordinary output protocol unchanged and publish measurement coverage.

Delivery: calibrated resource evidence for the existing owned and borrowed
programs, plus hooks usable by the future compiler on/off comparison. A live-context
leak check or count of emitted `new` sites cannot stand in for this delivery.

## 3. Broaden the workloads and semantic checks

Add a bounded matrix with recorded limits, deterministic inputs and observably
consumed results. Prioritize these dimensions over adding more repetitions of the
same fixed-path fixture:

- **Lifetime:** one update after construction versus many passes over one structure.
  Report end-to-end costs separately from any added kernel-only timer. Do not
  subtract noisy process durations to estimate update latency.
- **Tree paths:** alternate left/right and seeded mixed paths, with both skewed and
  balanced shapes. Use identical traces in compared profiles. Separate structural
  path changes from payload increments and account for visited nodes accurately.
- **Payloads and sizes:** wider tuples and nested owned payloads, plus geometric
  structure sizes within explicit stack/memory limits. Keep payload changes and
  compiler changes as separate experiments; label unsupported cases or failures.
- **Complete small results:** compare every list element and the complete small
  tree shape/payloads against an independent model and the reference evaluator.
  Exercise empty/singleton cases, untouched siblings and `dup` independence.
  Continue checking the large-run checksum on every process execution.

Delivery: reproducible fixtures, full small-result correctness checks and a report
showing which conclusions survive changed lifetimes, paths and payloads. Keep
sanitized C and ordinary C/Go correctness profiles alongside them.

## Reporting and completion

Record machine, OS, architecture, toolchain versions, power/runtime configuration
when available, batches and all samples. Use longer batches where process startup
is appreciable. Repeat on another host if accessible; otherwise explicitly retain
the one-host limitation. Report spread and uncertainty appropriate to the sample
count. Do not introduce timing thresholds in CI on an uncontrolled host.

Preserve the checked-in step-four report and samples as a dated baseline. Link new
reports from the benchmark README and distinguish source comparisons, compiler
on/off comparisons and instrumentation profiles. Document exact commands, counter
coverage, skipped/unavailable metrics and any failures.

Done when the runner can support a valid compiler on/off experiment, executed
resource measurements and full small-result checks are calibrated, and the bounded
workload expansion has a reproducible report. The future optimization rerun depends
on the owned-reuse plan; the other measurement work can proceed independently.
