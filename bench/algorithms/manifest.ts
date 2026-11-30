export const manifest = {
    schema: 1,
    group: 'matched',
    implementations: ['laminar-c', 'laminar-go', 'c', 'go'],
    workloads: ['mergesort', 'ring-queue'],
    sizes: [0, 1, 31, 256],
    seed: 1729,
    batches: 1000,
    samples: 5,
    warmups: 1,
    timeoutMs: 120_000,
    timingBoundary: 'process startup through input parsing, repeated construction/kernel/digest/cleanup, final full JSON output and exit',
    semantics: {
        mergesort: 'Stable bottom-up merge, int64 key/position records, one reusable scratch per batch, copy back each run. Nonnegative exact integers <= 1000.',
        'ring-queue': 'int64 slots; capacity 2 doubling, copy live slots on growth. Nonnegative enqueue; -1 dequeue; output -2 on enqueue, -1 on empty pop. Full per-operation output.',
    },
    differences: ['Laminar vector bounds checks and ownership cleanup', 'Go normal GC and bounds checks', 'C baseline explicit allocation failure exit; runner bounds fixtures', 'line parser versus buffered decimal scanning; parsing included', 'Laminar dual source mode, explicit scalar copies; no lens specialization'],
    build: { c: '-std=c11 -Wall -Wextra -Werror -pedantic -O2 -lm', go: 'go build; default GC/runtime; inherited warm toolchain cache' },
} as const;
