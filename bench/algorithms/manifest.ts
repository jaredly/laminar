export const manifest = {
    schema: 1,
    group: 'matched',
    implementations: ['laminar-c', 'laminar-go', 'c', 'go'],
    workloads: [
        'mergesort',
        'ring-queue',
        'heap',
        'avl-tree',
        'hash-map',
        'adler32',
        'zlib-stored',
    ],
    sizes: [0, 1, 31, 256],
    seed: 1729,
    batches: 1000,
    samples: 5,
    warmups: 1,
    timeoutMs: 120_000,
    timingBoundary:
        'process startup through input parsing, repeated construction/kernel/digest/cleanup, final full JSON output and exit',
    semantics: {
        mergesort:
            'Stable bottom-up merge, int64 key/position records, one reusable scratch per batch, copy back each run. Nonnegative exact integers <= 1000.',
        heap: 'int64 binary min heap with capacity reserved to operation count; swaps; same signed push/pop trace as queue.',
        'avl-tree':
            'Vector-indexed AVL set: (key,left,right,height) int64 fields; operation-count reserved slots, deleted slots not reused; insert/lookup/delete. Includes full ordered/balance/height audit after every operation on all paths.',
        'hash-map':
            'Linear probing, 8 slots doubling at half live occupancy before puts, tombstones, bounded probing, hash key*17 modulo capacity; 3-int64 slots. Code%3 put/get/delete, key=floor(code/3)%23, value=floor(code/69).',
        'zlib-stored':
            'Single final stored-block zlib encode/decode and full round-trip validation, <=65535 bytes; int64 byte vectors. Strict 0x7801 header. No Huffman/LZ77/streaming/dictionary support. Compressed size=n+11.',
        adler32:
            'Adler-32 byte values in int64 vectors on all four paths; modular reduction each byte; no packed-byte performance claim.',
        'ring-queue':
            'int64 slots; capacity 2 doubling, copy live slots on growth. Nonnegative enqueue; -1 dequeue; output -2 on enqueue, -1 on empty pop. Full per-operation output.',
    },
    differences: [
        'Laminar vector bounds checks and ownership cleanup',
        'Laminar C always-on live-context bookkeeping/leak guard remains intrinsic to the runtime; no optional resource instrumentation in timing binaries',
        'Go normal GC and bounds checks',
        'C baseline explicit allocation failure exit; runner bounds fixtures',
        'line parser versus buffered decimal scanning; parsing included',
        'Laminar dual source mode, explicit scalar copies; no lens specialization',
    ],
    build: {
        c: '-std=c11 -Wall -Wextra -Werror -pedantic -O2 -lm',
        go: 'go build; default GC/runtime; inherited warm toolchain cache',
    },
} as const;
