# Optimization costs

Phase 3 of [allocation counters](../../docs/done/allocation-counters-plan.md): what does the C
emitter's optimization (`emitC`'s `optimize`) save, in what a program asks of the heap, in code size
and in time?

Run from the repository root with Bun and clang:

```sh
bun bench/optimization-costs/run.ts --quick   # small sizes, one sample: checks that it works
bun bench/optimization-costs/run.ts           # the recorded profile, a few minutes
```

`--samples 7` sets the timed samples, and `--out <dir>` a directory that must not exist yet. It
keeps each program's source, C and binary there, with `results.json` and `results.md`.

| Workload | What it does |
| --- | --- |
| `boxed-rebuild` | every cell of a list is read and built again |
| `closure-unit` | a closure whose captures are all units, made and called in a loop |
| `closure-owned` | the same, with a closure that owns a string |
| `vector-grown` | a vector literal that outgrows its buffer |
| `vector-moved` | one vector moved from call to call and changed where it is |
| `nested-aggregates` | a vector of records that hold a string, built and deep-copied |
| `numeric` | word arithmetic alone, the control: it uses no heap |

Each workload is one program with one result, its checksum. It is built with the optimization off
and on. The counts come from builds with [counters](../../src/backends/c/lower/counters.ts), made at
`-O0` with the sanitizers and at `-O2`, which must agree. The times come from separate `-O2` builds
without counters. The run fails if any build's result differs from the reference evaluator's.

No time is a pass or fail threshold.

## Recorded run

[results.md](results.md), with every sample in [results.json](results.json). Counts, checksums and
sizes were the same in a second run. Medians were within 15% of each other, and within 6% for the
workloads over 3 ms.

- Only `closure-unit` changes: the optimization removes all 500,000 allocations and about a third of
  the C. Its time hardly moves, because clang at `-O2` already removes these blocks, which never
  leave the function that makes them.
- So a count is of what the emitted C asks of the allocator, which the C compiler may then not do.
  A claim about time needs a timed run.
- A vector that grows copies its items at each doubling (2,400,000 bytes here). The moved vector
  copies only while it is made (504 bytes).
