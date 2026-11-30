# Algorithms experiments

This suite keeps independent handwritten C11 and Go implementations alongside
Laminar sources. See [FRICTION.md](FRICTION.md) for capability evidence and blocked
families. Fixture scalar values stay within exact JS integer arithmetic.

Implementation is tracked phase by phase in the benchmark plan. Timings are
informational; a missing backend, wrong result or timeout is a failed experiment.

Run from the repository root (Bun, clang and Go required):

```sh
bun bench/algorithms/run.ts --quick --out /tmp/algorithm-check
bun bench/algorithms/run.ts --out /tmp/algorithm-timings
bun bench/algorithms/run.ts --sanitize --quick --out /tmp/algorithm-sanitizers
```

Use a fresh output directory. `--quick` validates complete results over small
cases; the default run adds independent process samples and repeated batches.
Sanitizers are a separate C-only correctness profile. Both generated targets and
independent baselines use identical runtime input files and stable record output.
The queue model checks every operation, including empty pop, wraparound and growth.

Artifacts retain inputs and SHA-256 identity, source/generated code, target details,
exact build commands, build diagnostics, full process output, samples, machine and
revision/dirty marker. Build failures are retained and make the command fail.
Native builds remove CPATH/C_INCLUDE_PATH/CPLUS_INCLUDE_PATH, as `buildCompiled`
does, to avoid treating SDK headers as project headers. Go keeps normal GC.

Execution controls: `--sizes 0,1,64,512 --batches 1000 --samples 5`. Input sizes
are bounded at one million; increase only after checking memory/stack behavior.
Tiny cases intentionally expose startup. Increase batches for steady workloads;
no startup subtraction is performed. The default runs are modest smoke experiments,
not evidence about cache/memory-sized inputs. p10/p90 and bootstrap ratio intervals
are descriptive, especially with few samples on an uncontrolled machine.

`--cold-go` uses a fresh per-build GOCACHE for **both** Go paths; no global cache
is removed. It is cold toolchain cache, not cold OS cache. Resource rebuilds use
that now-warm cache and are separately labelled. Peak RSS uses a separate system
`time` invocation. Generated frontend and combined lowering/emission are timed in
one worker; downstream build/link is separate. Fresh-process wall includes compiler
startup and target discovery. Missing instrumentation is explicit in summary.json.

`bun bench/algorithms/scale.ts /tmp/algorithm-scale` varies reachable generic tuple
shapes (1/4/16) separately from runtime input size. Independent C struct functions
and Go generic struct identity functions expose matching source growth. Total fields
grow quadratically; this is one scaling axis, not isolated specialization causality.
Comparator/capture/lens composition axes and warm in-process compilation remain
future extensions.
