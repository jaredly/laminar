/**
 * `Int` support. Signed overflow is undefined behavior in C, so wrapping arithmetic goes
 * through `uint64_t`, and the operations that can trap are checked first. Only what a program
 * reaches is emitted.
 */
import type { RuntimeFunction } from './strings.ts';

/** The function spelling each wrapping operator, keyed as the shared passes name it. */
export const intOperators: Record<string, string> = {
    'int+': 'int_add',
    'int-': 'int_sub',
    'int*': 'int_mul',
};

const wrapping = (name: string, op: string): RuntimeFunction => ({
    name,
    uses: [],
    signature: `int64_t ${name}(int64_t a, int64_t b)`,
    body: [`return (int64_t)((uint64_t)a ${op} (uint64_t)b);`],
});

/** Dividing by -1 overflows for the least `int64_t`, so it is a case of its own. */
const dividing = (name: string, op: string, byMinusOne: string): RuntimeFunction => ({
    name,
    uses: [],
    signature: `int64_t ${name}(int64_t a, int64_t b)`,
    body: [
        { head: 'if (b == 0)', body: ['fflush(stdout);', 'abort();'] },
        { head: 'if (b == -1)', body: [`return ${byMinusOne};`] },
        `return a ${op} b;`,
    ],
});

/** A conversion from `double` that rounds first; the result must be an `int64_t`. */
const converting = (name: string, rounded: string): RuntimeFunction => ({
    name,
    uses: ['int_of_float'],
    signature: `int64_t ${name}(double value)`,
    body: [`return int_of_float(${rounded});`],
});

export const intRuntime: readonly RuntimeFunction[] = [
    wrapping('int_add', '+'),
    wrapping('int_sub', '-'),
    wrapping('int_mul', '*'),
    dividing('int_div', '/', '(int64_t)(0u - (uint64_t)a)'),
    dividing('int_rem', '%', '0'),
    {
        name: 'int_of_float',
        uses: [],
        signature: 'int64_t int_of_float(double value)',
        body: [
            // Written so that NaN fails too. Both bounds are exact doubles.
            {
                head: 'if (!(value >= -9223372036854775808.0 && value < 9223372036854775808.0))',
                body: ['fflush(stdout);', 'abort();'],
            },
            'return (int64_t)value;',
        ],
    },
    {
        name: 'float_round',
        uses: ['int_of_float'],
        signature: 'int64_t float_round(double value)',
        body: [
            // Halves go toward +Infinity.
            'double rounded = floor(value);',
            { head: 'if (value - rounded >= 0.5)', body: ['rounded += 1;'] },
            'return int_of_float(rounded);',
        ],
    },
    converting('float_floor', 'floor(value)'),
    converting('float_ceil', 'ceil(value)'),
    converting('float_trunc', 'trunc(value)'),
    {
        name: 'print_int',
        uses: [],
        signature: 'void print_int(int64_t value)',
        body: ['printf("%lld", (long long)value);'],
    },
];
