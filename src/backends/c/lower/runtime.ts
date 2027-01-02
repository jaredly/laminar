import { Declaration } from '@/src/backend/reachable.ts';
import { outOfMemoryExitStatus, outOfMemoryPrefix } from '@/src/resource-limits.ts';
import { intRuntime } from '../numbers.ts';
import { stringType, type StringRuntime } from '../strings.ts';
import type { TranslationUnit } from '../syntax.ts';
import {
    count,
    countedConstants,
    countedHeap,
    counterFunctions,
    countersVariable,
    type Blocks,
} from './counters.ts';
import { floatText } from './float-text.ts';
import type { CLowering } from './module.ts';

type Functions = TranslationUnit['functions'];

/** What the runtime functions are for: a platform's instances, and constants to leave alone. */
export type RuntimeOptions = { boundary: boolean; constants: boolean };

/** The runtime functions, with what each mentions and the prototypes that come last. */
export function addRuntime(
    low: CLowering,
    strings: StringRuntime | undefined,
    options: RuntimeOptions,
): Functions {
    const { refs, use } = low.names;
    const { declarations } = low.registry;
    const { boundary, constants } = options;
    const own: Blocks = { create: 'malloc', free: 'free' };
    const pooled: Blocks = { create: 'lm_block_new', free: 'lm_block_free' };
    const heap = boundary ? pooled : own;
    const blocks = low.counters
        ? { heap: countedHeap, constants: countedConstants }
        : { heap, constants: own };
    // Runtime functions declare what they call; the allocator mentions the counter.
    strings?.functions.forEach((f) => refs.within(f.name, () => f.uses.forEach(use)));
    refs.within('allocate_context', () => {
        if (!boundary) use('live_contexts');
        if (constants) use('lm_permanent');
        use('laminar_out_of_memory');
        if (low.counters) {
            use(blocks.heap.create);
            if (constants) use(blocks.constants.create);
        }
    });
    refs.within('release_context', () => {
        if (!boundary) use('live_contexts');
        if (constants) use('lm_permanent');
        if (low.counters) {
            use(countersVariable);
            use(blocks.heap.free);
            if (constants) use(blocks.constants.free);
        }
    });
    if (low.counters) refs.within('retain_context', () => use(countersVariable));
    refs.within('reuse_context', () => {
        use('allocate_context');
        use('release_context');
    });
    // Only a program that shows a Float has the function that writes one (see `printNumber`).
    if (low.layouts.program.floatDisplay?.display)
        declarations.push(new Declaration('print_number', 'void print_number(double x);'));
    declarations.push(
        new Declaration(
            'laminar_trap',
            '_Noreturn void laminar_trap(const char *code, const char *message, const char *file, int64_t start, int64_t end);',
        ),
    );
    for (const f of intRuntime) {
        declarations.push(new Declaration(f.name, f.signature + ';'));
        refs.within(f.name, () => f.uses.forEach(use));
    }
    return [
        ...(strings?.functions ?? []),
        ...failures(boundary),
        ...(low.counters ? counterFunctions(low, heap, own) : []),
        ...allocator(options, blocks, low.counters),
        ...intRuntime,
        ...printNumber(low),
    ];
}

/** The functions that stop the program. */
const failures = (boundary: boolean): Functions => [
    {
        name: 'laminar_trap',
        signature:
            '_Noreturn void laminar_trap(const char *code, const char *message, const char *file, int64_t start, int64_t end)',
        body: [
            ...(boundary
                ? [
                      'lm_instance *trapInstance = lm_current();',
                      {
                          head: 'if (trapInstance)',
                          body: ['lm_boundary_fail("deferred-type-error", message);'],
                      },
                  ]
                : []),
            'fflush(stdout);',
            'fprintf(stderr, "laminar trap [%s]: %s\\n", code, message);',
            {
                head: 'if (file)',
                body: [
                    'fprintf(stderr, "%s:%lld-%lld\\n", file, (long long)start, (long long)end);',
                ],
            },
            'exit(1);',
        ],
    },
    {
        // Host memory exhaustion is not a language error: say what failed and stop.
        name: 'laminar_out_of_memory',
        signature: 'void laminar_out_of_memory(const char *operation)',
        body: [
            ...(boundary ? ['lm_boundary_fail("allocation", operation);'] : []),
            'fflush(stdout);',
            `fprintf(stderr, "${outOfMemoryPrefix}%s\\n", operation);`,
            `exit(${outOfMemoryExitStatus});`,
        ],
    },
];

/**
 * The reference-counted heap. One word ahead of each payload holds how many holders it has,
 * above a low byte for the allocator (`lm_block_new`), which is zero for a block of its own.
 * Owned data has exactly one holder; a shared read adds one and each holder's drop removes one.
 */
const holder = 256;
/** The header of what a constant holds: no holder's count can bring it to zero. */
const permanent = 'UINT64_MAX / 2';
/** Between any holder's count and a constant's. */
const permanentFrom = 'UINT64_MAX / 4';

const allocator = (
    { boundary, constants }: RuntimeOptions,
    blocks: { heap: Blocks; constants: Blocks },
    counters: boolean,
): Functions => [
    {
        name: 'allocate_context',
        signature: 'void *allocate_context(size_t size)',
        body: [
            // The header must not wrap the request around to a small allocation.
            {
                head: 'if (size > SIZE_MAX - sizeof(uint64_t))',
                body: ['laminar_out_of_memory("a heap allocation");'],
            },
            // What a constant holds is no one's to count or free, and no instance owns it.
            ...(constants
                ? [
                      {
                          head: 'if (lm_permanent)',
                          body: [
                              `uint64_t *kept = ${blocks.constants.create}(size + sizeof *kept);`,
                              {
                                  head: 'if (!kept)',
                                  body: ['laminar_out_of_memory("a heap allocation");'],
                              },
                              `*kept = ${permanent};`,
                              'return kept + 1;',
                          ],
                      },
                  ]
                : []),
            `uint64_t *context = ${blocks.heap.create}(size + sizeof *context);`,
            { head: 'if (!context)', body: ['laminar_out_of_memory("a heap allocation");'] },
            // A block from the pool arrives with its size class in the header.
            ...(boundary
                ? [`*context += ${holder};`]
                : ['++live_contexts;', `*context = ${holder};`]),
            'return context + 1;',
        ],
    },
    {
        name: 'retain_context',
        signature: 'void retain_context(void *context)',
        // A constant's count is never written, so holders on any thread only read it.
        body: constants
            ? [
                  'uint64_t *refs = (uint64_t *)context - 1;',
                  {
                      head: `if (*refs < ${permanentFrom})`,
                      body: [`*refs += ${holder};`, ...(counters ? [count('retains')] : [])],
                  },
                  ...(counters ? [{ head: 'else', body: [count('constant_retains')] }] : []),
              ]
            : [`((uint64_t *)context)[-1] += ${holder};`, ...(counters ? [count('retains')] : [])],
    },
    {
        name: 'unique_context',
        signature: '_Bool unique_context(void *context)',
        body: [`return ((uint64_t *)context)[-1] / ${holder} == 1;`],
    },
    {
        // An allocation with one owner, to hold a new value of `size` bytes.
        name: 'reuse_context',
        signature: 'void *reuse_context(void *context, size_t held, size_t size)',
        body: [
            { head: 'if (size <= held)', body: ['return context;'] },
            'release_context(context);',
            'return allocate_context(size);',
        ],
    },
    {
        name: 'release_context',
        signature: 'void release_context(void *context)',
        body: [
            // While the constants are built, a release is the builder giving up a buffer
            // that it outgrew, which nothing else holds.
            ...(constants
                ? [
                      {
                          head: 'if (lm_permanent)',
                          body: [
                              'uint64_t *outgrown = (uint64_t *)context - 1;',
                              {
                                  head: `if (*outgrown == ${permanent})`,
                                  body: [`${blocks.constants.free}(outgrown);`],
                              },
                              'return;',
                          ],
                      },
                  ]
                : []),
            {
                head:
                    boundary || constants ? 'if (!context)' : 'if (!context || live_contexts == 0)',
                body: ['abort();'],
            },
            'uint64_t *refs = (uint64_t *)context - 1;',
            // A constant is never released: its count is far above any holder's.
            ...(constants
                ? [
                      {
                          head: `if (*refs >= ${permanentFrom})`,
                          body: [...(counters ? [count('constant_releases')] : []), 'return;'],
                      },
                  ]
                : []),
            ...(constants && !boundary
                ? [{ head: 'if (live_contexts == 0)', body: ['abort();'] }]
                : []),
            `*refs -= ${holder};`,
            ...(counters ? [count('releases')] : []),
            { head: `if (*refs >= ${holder})`, body: ['return;'] },
            ...(boundary ? [] : ['--live_contexts;']),
            `${blocks.heap.free}(refs);`,
        ],
    },
];

/**
 * Test protocol: a finite Float is written as its display text, the String that the recorded
 * function gives, and dropped after. Non-finite numbers and -0 keep their object spellings. Nothing
 * is made when the program shows no Float, since nothing then prints one.
 */
function printNumber(low: CLowering): Functions {
    const display = low.layouts.program.floatDisplay?.display;
    if (!display) return [];
    const { refs, use } = low.names;
    const text = refs.within('print_number', () => {
        use('string_drop');
        return String(floatText(low, 'display', 'x'));
    });
    return [
        {
            name: 'print_number',
            signature: 'void print_number(double x)',
            body: [
                { head: 'if (isnan(x))', body: ['fputs("{\\"number\\":\\"NaN\\"}", stdout);'] },
                {
                    head: 'else if (isinf(x))',
                    body: [
                        'fputs(x < 0 ? "{\\"number\\":\\"-Infinity\\"}" : "{\\"number\\":\\"Infinity\\"}", stdout);',
                    ],
                },
                {
                    head: 'else if (x == 0 && signbit(x))',
                    body: ['fputs("{\\"number\\":\\"-0\\"}", stdout);'],
                },
                {
                    head: 'else',
                    body: [
                        `${stringType} *shown = ${text};`,
                        'fwrite(shown->bytes, 1, shown->length, stdout);',
                        'string_drop(shown);',
                    ],
                },
            ],
        },
    ];
}
