import { featureWorkloads } from './features.ts';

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
        ...featureWorkloads,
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
        'ring-queue':
            'Integer slots; capacity 2 doubling, copy live slots on growth. Nonnegative enqueue; -1 dequeue; output -2 on enqueue, -1 on empty pop. Full per-operation output.',
        'string-build':
            'Append each decimal value and a comma to one string, then hash its characters. Handwritten versions append to a growing buffer (C, Go, WAT) or use += (TS).',
        'word-count':
            'Format "item-" and value%32, then count it in an association list ordered by first appearance. Laminar rebuilds the immutable prefix; handwritten linked lists update in place.',
        'float-format':
            'Hash the shortest round-trip decimal text of value/7. C tries 15 to 17 digits; the WAT module imports its JavaScript host formatter.',
        particles:
            'Four Float fields; 16 quarter steps bouncing in [0,1000]; exact intermediates. Laminar and TS rebuild the record; C and Go update a struct copy; WAT keeps the axes in locals.',
        'list-pipeline':
            'Linked list build, map with a capturing closure, filter, reverse, and fold. Handwritten C and WAT pass function pointers with one captured integer.',
        'expr-tree':
            'Heap-allocated expression nodes: balanced build, simplifying rewrite that leaves its input alone, then modular evaluation and node count.',
        'checked-errors':
            'One in five values throws through three calls; one in seven of the rest recovers midway. Status codes in C and WAT, error values in Go, exceptions in TS.',
        dispatch:
            'Three stored closures, a generic method on two types, an injected closure and a constant table per value.',
        grid: 'Longest common subsequence against 16 symbols in separately allocated rows of 17 integers (contiguous in WAT).',
        snapshots:
            'Copy a record holding 16 integers per edit, with the previous version still read afterwards. WAT alternates two buffers.',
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
