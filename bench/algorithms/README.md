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
