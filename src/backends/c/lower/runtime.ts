import type { CBoundaryOptions } from '@/src/backend/boundary-plan.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import { outOfMemoryExitStatus, outOfMemoryPrefix } from '@/src/resource-limits.ts';
import { intRuntime } from '../numbers.ts';
import type { StringRuntime } from '../strings.ts';
import type { TranslationUnit } from '../syntax.ts';
import type { CLowering } from './module.ts';

type Functions = TranslationUnit['functions'];

/** What the runtime functions are for: a platform's instances, and constants to leave alone. */
export type RuntimeOptions = { boundary: CBoundaryOptions | undefined; constants: boolean };

/** The runtime functions, with what each mentions and the prototypes that come last. */
export function addRuntime(
    low: CLowering,
    strings: StringRuntime | undefined,
    options: RuntimeOptions,
): Functions {
    const { refs, use } = low.names;
    const { declarations } = low.registry;
    const { boundary, constants } = options;
    // Runtime functions declare what they call; the allocator mentions the counter.
    strings?.functions.forEach((f) => refs.within(f.name, () => f.uses.forEach(use)));
    refs.within('allocate_context', () => {
        if (!boundary) use('live_contexts');
        if (constants) use('lm_permanent');
        use('laminar_out_of_memory');
    });
    refs.within('release_context', () => {
        if (!boundary) use('live_contexts');
        if (constants) use('lm_permanent');
    });
    refs.within('reuse_context', () => {
        use('allocate_context');
        use('release_context');
    });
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
        ...allocator(options),
        ...intRuntime,
        printNumber,
    ];
}

/** The functions that stop the program. */
const failures = (boundary: CBoundaryOptions | undefined): Functions => [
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

/** The reference-counted heap. */
const allocator = ({ boundary, constants }: RuntimeOptions): Functions => [
    {
        // Every allocation carries a reference count ahead of its payload. Owned data has
        // exactly one reference; a shared read adds one and each holder's drop removes one.
        // The count takes two words to keep the payload aligned. The second is a string's.
        name: 'allocate_context',
        signature: 'void *allocate_context(size_t size)',
        body: [
            // The header must not wrap the request around to a small allocation.
            {
                head: 'if (size > SIZE_MAX - 2 * sizeof(size_t))',
                body: ['laminar_out_of_memory("a heap allocation");'],
            },
            // What a constant holds is no one's to count or free: no instance owns it, and
            // no holder's count can reach zero.
            ...(constants
                ? [
                      {
                          head: 'if (lm_permanent)',
                          body: [
                              'size_t *kept = malloc(size + 2 * sizeof *kept);',
                              {
                                  head: 'if (!kept)',
                                  body: ['laminar_out_of_memory("a heap allocation");'],
                              },
                              '*kept = SIZE_MAX / 2;',
                              'return kept + 2;',
                          ],
                      },
                  ]
                : []),
            boundary
                ? 'size_t *context = lm_runtime_alloc(size + 2 * sizeof *context);'
                : 'size_t *context = malloc(size + 2 * sizeof *context);',
            { head: 'if (!context)', body: ['laminar_out_of_memory("a heap allocation");'] },
            ...(boundary ? [] : ['++live_contexts;']),
            '*context = 1;',
            'return context + 2;',
        ],
    },
    {
        name: 'retain_context',
        signature: 'void retain_context(void *context)',
        // A constant's count is never written, so holders on any thread only read it.
        body: constants
            ? [
                  'size_t *refs = (size_t *)context - 2;',
                  { head: 'if (*refs < SIZE_MAX / 4)', body: ['++*refs;'] },
              ]
            : ['++((size_t *)context)[-2];'],
    },
    {
        name: 'unique_context',
        signature: '_Bool unique_context(void *context)',
        body: ['return ((size_t *)context)[-2] == 1;'],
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
                              'size_t *outgrown = (size_t *)context - 2;',
                              {
                                  head: 'if (*outgrown == SIZE_MAX / 2)',
                                  body: ['free(outgrown);'],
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
            'size_t *refs = (size_t *)context - 2;',
            // A constant is never released: its count is far above any holder's.
            ...(constants ? [{ head: 'if (*refs >= SIZE_MAX / 4)', body: ['return;'] }] : []),
            ...(constants && !boundary
                ? [{ head: 'if (live_contexts == 0)', body: ['abort();'] }]
                : []),
            { head: 'if (--*refs)', body: ['return;'] },
            ...(boundary ? [] : ['--live_contexts;']),
            boundary ? 'lm_runtime_free(refs);' : 'free(refs);',
        ],
    },
];

const printNumber = {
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
        { head: 'else', body: ['printf("%.17g", x);'] },
    ],
};
