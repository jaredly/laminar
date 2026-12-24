export const manifest = {
    schema: 3,
    group: 'matched',
    implementations: [
        'laminar-c',
        'laminar-go',
        'laminar-ts',
        'laminar-wasm',
        'c',
        'go',
        'ts',
        'wasm',
    ],
    workloads: [
        'mergesort',
        'ring-queue',
        'heap',
        'avl-tree',
        'hash-map',
        'adler32',
        'zlib-stored',
        'adler32-packed',
        'adler32-view',
        'zlib-stored-packed',
        'heap-indexed',
        'heap-swap',
        'crc32',
        'fnv1a32',
        'list-build',
        'string-build',
    ],
    sizes: [0, 1, 31, 256],
    seed: 1729,
    batches: 1000,
    wasmBatches: 2,
    samples: 5,
    warmups: 1,
    timeoutMs: 120_000,
    timingBoundary:
        'process startup through input parsing, repeated construction/kernel/digest/cleanup, final full JSON output and exit',
    semantics: {
        mergesort:
            'Stable bottom-up merge, integer key/position records, one reusable scratch per batch, copy back each run. Nonnegative exact integers <= 1000.',
        heap: 'integer binary min heap with capacity reserved to operation count; swaps; same signed push/pop trace as queue.',
        'avl-tree':
            'Vector-indexed AVL set: (key,left,right,height) integer fields; operation-count reserved slots, deleted slots not reused; insert/lookup/delete. Includes full ordered/balance/height audit after every operation on all paths.',
        'hash-map':
            'Linear probing, 8 slots doubling at half live occupancy before puts, tombstones, bounded probing, hash key*17 modulo capacity; three integer fields per slot. Code%3 put/get/delete, key=floor(code/3)%23, value=floor(code/69).',
        'zlib-stored':
            'Single final stored-block zlib encode/decode and full round-trip validation, <=65535 bytes; unpacked byte vectors. Strict 0x7801 header. No Huffman/LZ77/streaming/dictionary support. Compressed size=n+11.',
        adler32:
            'Adler-32 byte values in unpacked vectors; modular reduction each byte; no packed-byte performance claim.',
        'list-build':
            'Integers consed onto a singly linked list of heap nodes (C malloc, Go pointers, TS objects, WAT 8-byte nodes in scratch), then folded from the head with h=(h*131+x+3) mod 1e9+7; the list is built and dropped once per batch. Values 0..1000.',
        'string-build':
            'Each integer appended in decimal with a comma to one string (C snprintf into a reused buffer, Go strconv.AppendInt, TS template concatenation, WAT decimal digits into scratch), then the bytes folded with the same recurrence. Values 0..1000.',
        'ring-queue':
            'Integer slots; capacity 2 doubling, copy live slots on growth. Nonnegative enqueue; -1 dequeue; output -2 on enqueue, -1 on empty pop. Full per-operation output.',
    },
    variants: {
        'adler32-packed':
            'Adler control with U8/uint8_t/byte storage and unchanged Int/int64 modular arithmetic.',
        'adler32-view':
            'Packed Adler through a full borrowed slice in Laminar; handwritten baselines reuse their packed buffer. Measures view overhead, not eliminated copying.',
        'zlib-stored-packed':
            'Stored zlib control with packed bytes; byte range is guaranteed by representation; explicit widening for arithmetic. Go converts final byte output to JSON numbers (not base64).',
        'heap-indexed':
            'Same heap, final element assignment reads its destination vector directly; handwritten baselines unchanged.',
        'heap-swap':
            'Same heap, exchange helper replaced by swapElements; handwritten baselines unchanged.',
        crc32: 'IEEE CRC-32, reflected polynomial 0xedb88320, init/final xor 0xffffffff; eight bit steps per byte on all paths; packed input. No table/hardware variant.',
        fnv1a32:
            'FNV-1a-32 offset 0x811c9dc5, prime 16777619, wrapping U32/uint32 arithmetic; packed input.',
    },
    differences: [
        'Laminar vector bounds checks and ownership cleanup',
        'Laminar C always-on live-context bookkeeping/leak guard remains intrinsic to the runtime; no optional resource instrumentation in timing binaries',
        'Handwritten TS uses JS numbers and packed Uint8Array. WAT uses i32 fixture slots, packed bytes and i64 digest arithmetic.',
        'Direct Wasm uses an execution-scoped arena with a 1 GiB limit.',
        'Go normal GC and bounds checks',
        'C baseline explicit allocation failure exit; runner bounds fixtures',
        'line parser versus buffered decimal scanning; parsing included',
        'Laminar dual source mode, explicit scalar copies; no lens specialization',
    ],
    build: {
        ts: 'Bun runs standalone TypeScript, including transpilation in process time',
        wasm: 'Direct binary emission or watr, WebAssembly compilation and execution in Bun',
        c: '-std=c11 -Wall -Wextra -Werror -pedantic -O2 -lm',
        go: 'go build; default GC/runtime; inherited warm toolchain cache',
    },
} as const;
