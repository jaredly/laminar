/**
 * `Int` support. Signed overflow is undefined behavior in C, so wrapping arithmetic goes
 * through `uint64_t`, and the operations that can trap are checked first. Only what a program
 * reaches is emitted.
 */
import type { RuntimeFunction } from './strings.ts';
import { wordBits, wordStorages } from '@/src/backend/words.ts';
import type { WordStorage } from '@/src/scalars.ts';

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

/** The helpers of one word type. Arithmetic is done unsigned, at least 32 bits wide. */
const wordRuntime = (kind: WordStorage): RuntimeFunction[] => {
    const width = wordBits[kind],
        type = `uint${width}_t`,
        wide = width === 64 ? 'uint64_t' : 'uint32_t';
    const define = (
        op: string,
        parameters: string,
        body: RuntimeFunction['body'],
    ): RuntimeFunction => ({
        name: `${kind}_${op}`,
        uses: [],
        signature: `${type} ${kind}_${op}(${parameters})`,
        body,
    });
    const two = `${type} a, ${type} b`,
        counted = `${type} a, int64_t count`;
    const binary = (op: string, spelled: string) =>
        define(op, two, [`return (${type})((${wide})a ${spelled} (${wide})b);`]);
    const unary = (op: string, spelled: string) =>
        define(op, `${type} a`, [`return (${type})(${spelled});`]);
    const trapping = (op: string, spelled: string) =>
        define(op, two, [
            { head: 'if (b == 0)', body: ['fflush(stdout);', 'abort();'] },
            `return (${type})(a ${spelled} b);`,
        ]);
    const shifting = (op: string, spelled: string) =>
        define(op, counted, [
            { head: 'if (count < 0)', body: ['fflush(stdout);', 'abort();'] },
            `return count < ${width} ? (${type})((${wide})a ${spelled} count) : (${type})0;`,
        ]);
    // The width divides 2^64, so the low bits of a negative count are its floored modulus.
    const rotating = (op: string, there: string, back: string) =>
        define(op, counted, [
            `unsigned n = (unsigned)((uint64_t)count & ${width - 1}u);`,
            `return n == 0 ? a : (${type})(((${wide})a ${there} n) | ((${wide})a ${back} (${width}u - n)));`,
        ]);
    return [
        binary('add', '+'),
        binary('sub', '-'),
        binary('mul', '*'),
        trapping('div', '/'),
        trapping('rem', '%'),
        unary('neg', `(${wide})0 - (${wide})a`),
        binary('and', '&'),
        binary('or', '|'),
        binary('xor', '^'),
        unary('not', `~(${wide})a`),
        shifting('shl', '<<'),
        shifting('shr', '>>'),
        rotating('rotl', '<<', '>>'),
        rotating('rotr', '>>', '<<'),
        // Comparisons are calls too, so that comparing with 0 does not warn.
        ...Object.entries({ lt: '<', gt: '>', le: '<=', ge: '>=' }).map(
            ([op, spelled]): RuntimeFunction => ({
                name: `${kind}_${op}`,
                uses: [],
                signature: `_Bool ${kind}_${op}(${two})`,
                body: [`return a ${spelled} b;`],
            }),
        ),
    ];
};
export const wordRuntimeNames: readonly string[] = [
    ...wordStorages.flatMap((kind) => wordRuntime(kind).map((f) => f.name)),
    'print_uint',
    'builder_uint',
];

export const intRuntime: readonly RuntimeFunction[] = [
    ...wordStorages.flatMap(wordRuntime),
    {
        name: 'print_uint',
        uses: [],
        signature: 'void print_uint(uint64_t value)',
        body: ['printf("%llu", (unsigned long long)value);'],
    },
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
        // Every NaN gives the canonical quiet NaN. A union is how GCC and Clang document a
        // bit copy between the two types without a library call.
        name: 'float_to_bits',
        uses: [],
        signature: 'uint64_t float_to_bits(double value)',
        body: [
            { head: 'if (isnan(value))', body: ['return 0x7FF8000000000000ull;'] },
            'union { double d; uint64_t u; } bits;',
            'bits.d = value;',
            'return bits.u;',
        ],
    },
    {
        name: 'float_from_bits',
        uses: [],
        signature: 'double float_from_bits(uint64_t value)',
        body: ['union { double d; uint64_t u; } bits;', 'bits.u = value;', 'return bits.d;'],
    },
    {
        // The high half of the 128-bit product; GCC and Clang provide the type.
        name: 'u64_mul_high',
        uses: [],
        signature: 'uint64_t u64_mul_high(uint64_t a, uint64_t b)',
        body: ['return (uint64_t)(((unsigned __int128)a * b) >> 64);'],
    },
    {
        name: 'char_of_int',
        uses: [],
        signature: 'uint32_t char_of_int(int64_t code)',
        body: [
            {
                head: 'if (code < 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF))',
                body: ['fflush(stdout);', 'abort();'],
            },
            'return (uint32_t)code;',
        ],
    },
    {
        // Writes the bytes of one scalar value and says how many there are.
        name: 'utf8_encode',
        uses: [],
        signature: 'size_t utf8_encode(uint32_t c, char *out)',
        body: [
            { head: 'if (c < 0x80)', body: ['out[0] = (char)c;', 'return 1;'] },
            'size_t n = c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;',
            {
                head: 'for (size_t i = n - 1; i > 0; i--)',
                body: ['out[i] = (char)(0x80 | (c & 0x3F));', 'c >>= 6;'],
            },
            'out[0] = (char)((0xF00u >> n) | c);',
            'return n;',
        ],
    },
    {
        // Reads one scalar value and says how many bytes it took. A byte that begins no
        // well-formed sequence is U+FFFD on its own, as Go reads it: input may be any bytes.
        name: 'utf8_decode',
        uses: [],
        signature: 'size_t utf8_decode(const unsigned char *in, size_t length, uint32_t *out)',
        body: [
            'unsigned char lead = in[0];',
            { head: 'if (lead < 0x80)', body: ['*out = lead;', 'return 1;'] },
            'size_t n = lead >= 0xF0 && lead <= 0xF4 ? 4 : lead >= 0xE0 && lead <= 0xEF ? 3 : lead >= 0xC2 && lead <= 0xDF ? 2 : 0;',
            '*out = 0xFFFD;',
            { head: 'if (n == 0 || n > length)', body: ['return 1;'] },
            'uint32_t c = lead & (0x7Fu >> n);',
            {
                head: 'for (size_t i = 1; i < n; i++)',
                body: [
                    { head: 'if ((in[i] & 0xC0) != 0x80)', body: ['return 1;'] },
                    'c = (c << 6) | (in[i] & 0x3F);',
                ],
            },
            {
                head: 'if ((n == 3 && c < 0x800) || (n == 4 && (c < 0x10000 || c > 0x10FFFF)) || (c >= 0xD800 && c <= 0xDFFF))',
                body: ['return 1;'],
            },
            '*out = c;',
            'return n;',
        ],
    },
    {
        // The index of the first byte of the first ill-formed sequence, or `length` if there is
        // none. The platform bindings call it from their own file.
        name: 'lm_utf8_valid_length',
        uses: ['utf8_decode'],
        signature: 'size_t lm_utf8_valid_length(const unsigned char *in, size_t length)',
        body: [
            'size_t i = 0;',
            {
                head: 'while (i < length)',
                body: [
                    { head: 'if (in[i] < 0x80)', body: ['i++;', 'continue;'] },
                    'uint32_t c;',
                    'size_t n = utf8_decode(in + i, length - i, &c);',
                    // Only an ill-formed byte past ASCII is read on its own.
                    { head: 'if (n == 1)', body: ['return i;'] },
                    'i += n;',
                ],
            },
            'return length;',
        ],
    },
    {
        // Test protocol: a JSON string.
        name: 'print_char',
        uses: ['utf8_encode'],
        signature: 'void print_char(uint32_t c)',
        body: [
            "putchar('\"');",
            {
                head: "if (c == '\"' || c == '\\\\')",
                body: ["putchar('\\\\');", 'putchar((int)c);'],
            },
            { head: 'else if (c < 32)', body: ['printf("\\\\u%04x", (unsigned)c);'] },
            {
                head: 'else',
                body: ['char bytes[4];', 'fwrite(bytes, 1, utf8_encode(c, bytes), stdout);'],
            },
            "putchar('\"');",
        ],
    },
    {
        name: 'print_int',
        uses: [],
        signature: 'void print_int(int64_t value)',
        body: ['printf("%lld", (long long)value);'],
    },
];
