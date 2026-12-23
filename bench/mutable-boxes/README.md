# Mutable box measurements

Step four of [mutable-boxes](../../docs/done/mutable-boxes.md): measure the
remaining rebuild cost and decide whether owned reuse merits implementation.
Direct field lenses already exist in this compiler; these experiments compare
current source styles, rather than attributing a speedup to a historical commit.

Run from the repository root with Bun, clang and Go:

```sh
bun bench/mutable-boxes/run.ts --quick --out /tmp/boxes-check
bun bench/mutable-boxes/run.ts --quick --sanitize --out /tmp/boxes-asan
bun bench/mutable-boxes/run.ts --out /tmp/boxes-timing
```

Choose a fresh output directory. `--samples 7` and `--visits 50000000` control the
default timing run. Unknown flags, invalid counts, compilation failures, timeouts,
incorrect results and unexpected generated allocation behavior fail the command.
The output records completion only after every fixture succeeds.

Both source styles use owned `mut` bindings, with exclusively owned lists/trees and no
heap `dup`. This avoids introducing shared reads or an extra deep copy into either
control. Explicit `dup` only reads scalar loop counters and depths. Each executable
constructs one structure, updates it repeatedly, computes a consuming checksum,
and exits. Construction and cleanup are included identically; compilation is
excluded. No timing subtraction is performed.

- Lists contain `n` values, `n-1` through `0`. Every pass increments every cell.
  The expected sum is `n*(n-1)/2 + rounds*n`.
- Trees are full binary trees of depth `d`, with `2^d-1` initially zero nodes.
  Each update increments nodes along the leftmost root-to-leaf path. Unvisited
  sibling subtrees remain owned and are moved through the rebuilding control.
  The expected sum over the **whole** final tree is `rounds*d`.
- `owned` consumes the structure and explicitly reconstructs each visited node.
  `borrowed` performs the same update through a borrowed match and field lenses.
  The outer update loop is a tail call in both styles. Owned reconstruction has
  pending work after its recursive call, so its update also pays for recursion.

`--quick` checks empty, singleton and small structures (lists 0/1/8, tree depths
0/1/4) with three passes, using the reference evaluator and both generated targets.
`--quick --sanitize` runs the same reference checks plus optimized C with ASan and
UBSan. Quick-run times are correctness diagnostics, never performance evidence.

The timed profile uses lists of 1,000/10,000 cells and trees of depths 8/12/16.
Each fixture performs at least 50 million node updates. Four implementations
(two styles, two backends) are built once per fixture, then run in a reproducible
shuffled order for one discarded warmup and seven measured process rounds. Go
uses its normal GC configuration. Run the timing profile alone, without concurrent
build/test jobs. Retained artifacts include Laminar and generated source, extracted
update functions, exact build commands, outputs, raw samples, tool versions,
revision/dirty marker and machine details. C retains its runtime leak guard.

The runner checks that each generated owned update function allocates and each
borrowed update function does not. This is a source-code audit of the mechanism,
not an executed allocation counter or a GC measurement. Generated `incr` contains
one box allocation per visited nonempty node (plus a release in C); `bump` contains
neither. Building the structure allocates in both styles.

See [results](results.md), [portable samples](results.json) and
[environment](environment.json). The older `bench/owned-reuse/` results use a
different program and timing boundary; do not subtract them from these results.
