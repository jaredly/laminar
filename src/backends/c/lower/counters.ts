/**
 * Counters for tests and benchmarks (`COptions.counters`): what a program allocates, frees,
 * retains, releases and copies. The program reports them on stderr when it exits.
 *
 * They count Laminar's own blocks, one for each `allocate_context`, whichever allocator they come
 * from. Bytes are the ones asked for, without the header. Each block gets one more word, ahead of
 * its header, to remember its size until it is freed. That word is in no count.
 *
 * Constants are permanent, so they are counted apart: the blocks that stay once they are loaded,
 * and the retains and releases of them after that, which change nothing. Copies made while they
 * are loaded are not counted. So for a program that frees everything,
 * `allocations + retains == releases`.
 *
 * Copied bytes are those of string construction, vector growth, `array`, and the vectors, string
 * builders and boxes of a deep copy, and what a string builder held when an append outgrew its
 * buffer. The buffer itself is in no other count: a block is counted for the builder's cell alone,
 * and the two are freed together. Not counted: values copied to and from locals, conversions at a
 * platform boundary, and scratch buffers that never become a Laminar value.
 *
 * The counters belong to the process and take no lock, so run counted code on one thread.
 */
import { Declaration } from '@/src/backend/reachable.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement, TranslationUnit } from '../syntax.ts';
import type { CLowering } from './module.ts';

/** What starts the line of the report. The rest is one JSON object. */
export const counterReportPrefix = 'laminar-counters ';

export const countersVariable = 'laminar_counters';

const counters = [
    'allocations',
    'frees',
    'payload_bytes',
    'live_bytes',
    'peak_live_bytes',
    'retains',
    'releases',
    'copied_bytes',
    'constant_blocks',
    'constant_bytes',
    'constant_retains',
    'constant_releases',
] as const;
type Counter = (typeof counters)[number];

/** The statement that adds to a counter. Its function must mention `countersVariable`. */
export const count = (counter: Counter, amount = '1'): string =>
    `${countersVariable}.${counter} += ${amount};`;

/** Forgets what loading the constants did, except for the blocks that it leaves. */
export const countersLoaded: Statement[] = [
    `${countersVariable}.constant_retains = 0;`,
    `${countersVariable}.copied_bytes = 0;`,
];

/** Counts a copy of `bytes`, if the unit is counted. */
export const countCopy = (low: CLowering, bytes: Expr): Statement[] =>
    low.counters ? [low.code.cc`${low.names.use(countersVariable)}.copied_bytes += ${bytes};`] : [];

export const counterDeclaration = (): Declaration =>
    new Declaration(
        countersVariable,
        `static struct { uint64_t ${counters.join(', ')}; } ${countersVariable};`,
    );

/** How the heap gets a block, given its size with the header, and gives it back. */
export type Blocks = { create: string; free: string };

/** The same blocks, counted. */
export const countedHeap: Blocks = { create: 'laminar_heap_new', free: 'laminar_heap_free' };
export const countedConstants: Blocks = {
    create: 'laminar_constant_new',
    free: 'laminar_constant_free',
};

/** The functions of `counted`, which take their blocks from `source`. */
function countedBlocks(
    counted: Blocks,
    source: Blocks,
    created: Statement[],
    freed: Statement[],
): TranslationUnit['functions'] {
    return [
        {
            name: counted.create,
            signature: `static uint64_t *${counted.create}(size_t size)`,
            body: [
                { head: 'if (size > SIZE_MAX - sizeof(uint64_t))', body: ['return NULL;'] },
                `uint64_t *block = ${source.create}(size + sizeof *block);`,
                { head: 'if (!block)', body: ['return NULL;'] },
                // The allocator's own word becomes the header, and its place holds the size.
                ...(source.create === 'malloc' ? [] : ['block[1] = block[0];']),
                'block[0] = size - sizeof *block;',
                ...created,
                'return block + 1;',
            ],
        },
        {
            name: counted.free,
            signature: `static void ${counted.free}(uint64_t *header)`,
            body: [
                'uint64_t *block = header - 1;',
                ...freed,
                ...(source.free === 'free' ? [] : ['block[0] = block[1];']),
                `${source.free}(block);`,
            ],
        },
    ];
}

const reportFunction = 'laminar_report_counters';

/** The counted blocks, and the report, which runs when the program exits. */
export function counterFunctions(
    low: CLowering,
    heap: Blocks,
    constants: Blocks,
): TranslationUnit['functions'] {
    const { refs, use } = low.names;
    for (const name of [
        ...Object.values(countedHeap),
        ...Object.values(countedConstants),
        reportFunction,
    ])
        refs.within(name, () => use(countersVariable));
    use(reportFunction); // nothing calls it
    const format = JSON.stringify(
        `${counterReportPrefix}{${counters.map((c) => `"${c}":%llu`).join(',')}}`,
    );
    return [
        ...countedBlocks(
            countedHeap,
            heap,
            [
                count('allocations'),
                count('payload_bytes', 'block[0]'),
                count('live_bytes', 'block[0]'),
                {
                    head: `if (${countersVariable}.live_bytes > ${countersVariable}.peak_live_bytes)`,
                    body: [`${countersVariable}.peak_live_bytes = ${countersVariable}.live_bytes;`],
                },
            ],
            [count('frees'), `${countersVariable}.live_bytes -= block[0];`],
        ),
        ...countedBlocks(
            countedConstants,
            constants,
            [count('constant_blocks'), count('constant_bytes', 'block[0]')],
            [
                `--${countersVariable}.constant_blocks;`,
                `${countersVariable}.constant_bytes -= block[0];`,
            ],
        ),
        {
            name: reportFunction,
            signature: `__attribute__((destructor)) static void ${reportFunction}(void)`,
            body: [
                `fprintf(stderr, ${format.slice(0, -1)}\\n", ${counters
                    .map((c) => `(unsigned long long)${countersVariable}.${c}`)
                    .join(', ')});`,
            ],
        },
    ];
}
