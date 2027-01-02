import { sourceEscapes } from '@/src/frontend/display.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { printableAscii, spellBytes, utf8 } from '@/src/backend/text.ts';
import { count, countersVariable } from './lower/counters.ts';
import type { Statement, TranslationUnit } from './syntax.ts';

/**
 * Laminar strings are owned, immutable UTF-8 byte sequences. A string value is a
 * pointer to one heap cell holding its length and bytes; the empty string is NULL,
 * so a zeroed slot is a valid string and the empty literal never allocates.
 */
export const stringType = 'laminar_string';

/** A C string literal for arbitrary bytes, with its exact byte length (NUL bytes included). */
export function cBytes(text: string): { literal: string; length: number } {
    const bytes = utf8(text);
    const body = spellBytes(
        bytes,
        (b) => printableAscii(b) && b !== 0x22 && b !== 0x5c && b !== 0x3f,
        // Three octal digits never absorb a following digit.
        (b) => '\\' + b.toString(8).padStart(3, '0'),
    );
    return { literal: `"${body}"`, length: bytes.length };
}

/** A runtime function and the package symbols its body calls. */
export type RuntimeFunction = TranslationUnit['functions'][number] & {
    name: string;
    uses: readonly string[];
};

export type StringRuntime = {
    /** The type of a string's cell, unless a host's header has it. */
    string: string;
    /** The other type definitions the runtime is written against. */
    types: string[];
    functions: RuntimeFunction[];
};

/** What the struct of a `StringBuilder` holds: a counted `string_builder`, or NULL if it is empty. */
export const builderMember = 'void *cell;';

/** Writes the text of `value`, which may be NULL, as JSON. Valid UTF-8 passes through unescaped. */
const printJson = (value: string): Statement[] => [
    "putchar('\"');",
    `size_t n = ${value} ? ${value}->length : 0;`,
    {
        head: 'for (size_t i = 0; i < n; i++)',
        body: [
            `unsigned char c = ${value}->bytes[i];`,
            {
                head: "if (c == '\"' || c == '\\\\')",
                body: ["putchar('\\\\');", 'putchar(c);'],
            },
            { head: 'else if (c < 32)', body: ['printf("\\\\u%04x", c);'] },
            { head: 'else', body: ['putchar(c);'] },
        ],
    },
    "putchar('\"');",
];

/**
 * Runtime support emitted only when a program reaches a string or string builder layout.
 * `counters` counts the bytes copied into new strings. With `trackBuffers`, the buffers of builders
 * are allocations of the platform's instance, which frees them when it is destroyed.
 */
export function stringRuntime(
    counters: boolean,
    { trackBuffers = false }: { trackBuffers?: boolean } = {},
): StringRuntime {
    const freeBuffer = trackBuffers ? 'lm_runtime_free' : 'free';
    const functions: RuntimeFunction[] = [
        {
            name: 'string_new',
            uses: [
                'allocate_context',
                'laminar_out_of_memory',
                ...(counters ? [countersVariable] : []),
            ],
            signature: `${stringType} *string_new(const char *bytes, size_t length)`,
            body: [
                { head: 'if (!length)', body: ['return NULL;'] },
                {
                    head: `if (length > SIZE_MAX - sizeof(${stringType}))`,
                    body: ['laminar_out_of_memory("string construction");'],
                },
                `${stringType} *s = allocate_context(sizeof *s + length);`,
                's->length = length;',
                'memcpy(s->bytes, bytes, length);',
                ...(counters ? [count('copied_bytes', 'length')] : []),
                'return s;',
            ],
        },
        {
            name: 'string_drop',
            uses: ['release_context'],
            signature: `void string_drop(${stringType} *s)`,
            body: [{ head: 'if (s)', body: ['release_context(s);'] }],
        },
        {
            // A shared read of a string: one more reference to the same bytes.
            name: 'string_share',
            uses: ['retain_context'],
            signature: `${stringType} *string_share(${stringType} *s)`,
            body: [{ head: 'if (s)', body: ['retain_context(s);'] }, 'return s;'],
        },
        {
            name: 'string_dup',
            uses: ['string_new'],
            signature: `${stringType} *string_dup(${stringType} *s)`,
            body: ['return s ? string_new((const char *)s->bytes, s->length) : NULL;'],
        },
        {
            name: 'string_same',
            uses: [],
            signature: `_Bool string_same(${stringType} *a, ${stringType} *b)`,
            body: [
                'size_t n = a ? a->length : 0;',
                'return n == (b ? b->length : 0) && (!n || memcmp(a->bytes, b->bytes, n) == 0);',
            ],
        },
        {
            name: 'string_equals',
            uses: [],
            signature: `_Bool string_equals(${stringType} *s, const char *bytes, size_t length)`,
            body: [
                'size_t n = s ? s->length : 0;',
                'return n == length && (!length || memcmp(s->bytes, bytes, length) == 0);',
            ],
        },
        {
            name: 'string_byte_count',
            uses: ['string_drop'],
            signature: `int64_t string_byte_count(${stringType} *s)`,
            body: [
                'int64_t count = s ? (int64_t)s->length : 0;',
                'string_drop(s);',
                'return count;',
            ],
        },
        {
            // Code point order is byte order for valid UTF-8, and a proper prefix is less.
            name: 'string_compare',
            uses: ['string_drop'],
            signature: `int64_t string_compare(${stringType} *a, ${stringType} *b)`,
            body: [
                'size_t na = a ? a->length : 0;',
                'size_t nb = b ? b->length : 0;',
                'size_t n = na < nb ? na : nb;',
                'int differs = n ? memcmp(a->bytes, b->bytes, n) : 0;',
                'int64_t result = differs < 0 ? -1 : differs > 0 ? 1 : na < nb ? -1 : na > nb ? 1 : 0;',
                'string_drop(a);',
                'string_drop(b);',
                'return result;',
            ],
        },
        {
            name: 'string_char_count',
            uses: ['string_drop'],
            signature: `int64_t string_char_count(${stringType} *s)`,
            body: [
                'int64_t count = 0;',
                {
                    head: 'for (size_t i = 0; s && i < s->length; i++)',
                    body: [
                        {
                            head: 'if ((s->bytes[i] & 0xC0) != 0x80)',
                            body: ['count++;'],
                        },
                    ],
                },
                'string_drop(s);',
                'return count;',
            ],
        },
        {
            name: 'builder_bytes',
            uses: ['laminar_out_of_memory'],
            signature: 'void builder_bytes(string_builder *b, const char *bytes, size_t length)',
            body: [
                { head: 'if (!length)', body: ['return;'] },
                {
                    head: 'if (length > SIZE_MAX - b->length)',
                    body: ['laminar_out_of_memory("string building");'],
                },
                {
                    head: 'if (b->length + length > b->capacity)',
                    body: [
                        'size_t capacity = b->capacity ? b->capacity : 16;',
                        {
                            head: 'while (capacity < b->length + length)',
                            body: [
                                'capacity = capacity > SIZE_MAX / 2 ? b->length + length : capacity * 2;',
                            ],
                        },
                        `unsigned char *grown = ${trackBuffers ? 'lm_runtime_alloc(capacity)' : 'realloc(b->bytes, capacity)'};`,
                        {
                            head: 'if (!grown)',
                            body: ['laminar_out_of_memory("string building");'],
                        },
                        ...(trackBuffers
                            ? [
                                  {
                                      head: 'if (b->bytes)',
                                      body: [
                                          'memcpy(grown, b->bytes, b->length);',
                                          `${freeBuffer}(b->bytes);`,
                                      ],
                                  },
                              ]
                            : []),
                        'b->bytes = grown;',
                        'b->capacity = capacity;',
                    ],
                },
                'memcpy(b->bytes + b->length, bytes, length);',
                'b->length += length;',
            ],
        },
        {
            name: 'builder_escaped',
            uses: ['builder_bytes'],
            signature: `void builder_escaped(string_builder *b, ${stringType} *s)`,
            body: [
                `builder_bytes(b, ${cBytes('"').literal}, 1);`,
                {
                    head: 'for (size_t i = 0; s && i < s->length; i++)',
                    body: [
                        ...sourceEscapes.map(([key, escaped]) => ({
                            head:
                                key.length === 1
                                    ? `if (s->bytes[i] == ${key.charCodeAt(0)})`
                                    : `if (i + 1 < s->length && s->bytes[i] == 36 && s->bytes[i + 1] == 123)`,
                            body: [
                                `builder_bytes(b, ${cBytes(escaped).literal}, ${escaped.length});`,
                                ...(key.length > 1 ? ['i++;'] : []),
                                'continue;',
                            ],
                        })),
                        'builder_bytes(b, (const char *)&s->bytes[i], 1);',
                    ],
                },
                `builder_bytes(b, ${cBytes('"').literal}, 1);`,
            ],
        },
        {
            // Interpolation consumes its string operand.
            name: 'builder_quoted',
            uses: ['builder_escaped', 'string_drop'],
            signature: `void builder_quoted(string_builder *b, ${stringType} *s)`,
            body: ['builder_escaped(b, s);', 'string_drop(s);'],
        },
        {
            // A Char as source writes it.
            name: 'builder_char_literal',
            uses: ['builder_bytes', 'builder_char'],
            signature: 'void builder_char_literal(string_builder *b, uint32_t c)',
            body: [
                'builder_bytes(b, "\'", 1);',
                ...[
                    ["'", "\\'"] as const,
                    ...sourceEscapes.filter(([key]) => key.length === 1),
                ].map(([key, escaped], n) => ({
                    head: `${n ? 'else if' : 'if'} (c == ${key.charCodeAt(0)})`,
                    body: [`builder_bytes(b, ${cBytes(escaped).literal}, ${escaped.length});`],
                })),
                { head: 'else', body: ['builder_char(b, c);'] },
                'builder_bytes(b, "\'", 1);',
            ],
        },
        {
            // A Float as source writes it: an integral one keeps its point.
            name: 'builder_float_literal',
            uses: ['builder_bytes', 'builder_number'],
            signature: 'void builder_float_literal(string_builder *b, double x)',
            body: [
                {
                    head: 'if (x == 0 && signbit(x))',
                    body: ['builder_bytes(b, "-0.0", 4);', 'return;'],
                },
                'builder_number(b, x);',
                {
                    head: 'if (x == trunc(x) && fabs(x) < 1e21)',
                    body: ['builder_bytes(b, ".0", 2);'],
                },
            ],
        },
        {
            // Interpolation consumes its string operand.
            name: 'builder_string',
            uses: ['builder_bytes', 'string_drop'],
            signature: `void builder_string(string_builder *b, ${stringType} *s)`,
            body: [
                {
                    head: 'if (s)',
                    body: [
                        'builder_bytes(b, (const char *)s->bytes, s->length);',
                        'string_drop(s);',
                    ],
                },
            ],
        },
        {
            name: 'builder_bool',
            uses: ['builder_bytes'],
            signature: 'void builder_bool(string_builder *b, _Bool value)',
            body: [
                { head: 'if (value)', body: ['builder_bytes(b, "true", 4);'] },
                { head: 'else', body: ['builder_bytes(b, "false", 5);'] },
            ],
        },
        {
            name: 'builder_char',
            uses: ['builder_bytes', 'utf8_encode'],
            signature: 'void builder_char(string_builder *b, uint32_t c)',
            body: ['char bytes[4];', 'builder_bytes(b, bytes, utf8_encode(c, bytes));'],
        },
        {
            name: 'builder_uint',
            uses: ['builder_bytes'],
            signature: 'void builder_uint(string_builder *b, uint64_t x)',
            body: [
                'char text[24];',
                'int written = snprintf(text, sizeof text, "%llu", (unsigned long long)x);',
                'builder_bytes(b, text, (size_t)written);',
            ],
        },
        {
            name: 'builder_int',
            uses: ['builder_bytes'],
            signature: 'void builder_int(string_builder *b, int64_t x)',
            body: [
                'char text[24];',
                'int written = snprintf(text, sizeof text, "%lld", (long long)x);',
                'builder_bytes(b, text, (size_t)written);',
            ],
        },
        {
            // ECMAScript Number::toString: the shortest round-tripping digits, laid out
            // in positional form for decimal exponents in (-7, 21) and exponent form otherwise.
            name: 'builder_number',
            uses: ['builder_bytes'],
            signature: 'void builder_number(string_builder *b, double x)',
            body: [
                { head: 'if (isnan(x))', body: ['builder_bytes(b, "NaN", 3);', 'return;'] },
                { head: 'if (x == 0)', body: ['builder_bytes(b, "0", 1);', 'return;'] },
                { head: 'if (x < 0)', body: ['builder_bytes(b, "-", 1);', 'x = -x;'] },
                { head: 'if (isinf(x))', body: ['builder_bytes(b, "Infinity", 8);', 'return;'] },
                'char scientific[40];',
                'int precision = 1;',
                {
                    head: 'for (; precision <= 17; precision++)',
                    body: [
                        'snprintf(scientific, sizeof scientific, "%.*e", precision - 1, x);',
                        { head: 'if (strtod(scientific, NULL) == x)', body: ['break;'] },
                    ],
                },
                'char digits[20];',
                'int count = 0;',
                'const char *p = scientific;',
                {
                    head: "for (; *p && *p != 'e'; p++)",
                    body: [{ head: "if (*p != '.')", body: ['digits[count++] = *p;'] }],
                },
                'int point = atoi(p + 1) + 1;',
                { head: "while (count > 1 && digits[count - 1] == '0')", body: ['count--;'] },
                {
                    head: 'if (count <= point && point <= 21)',
                    body: [
                        'builder_bytes(b, digits, (size_t)count);',
                        {
                            head: 'for (int i = count; i < point; i++)',
                            body: ['builder_bytes(b, "0", 1);'],
                        },
                    ],
                },
                {
                    head: 'else if (0 < point && point <= 21)',
                    body: [
                        'builder_bytes(b, digits, (size_t)point);',
                        'builder_bytes(b, ".", 1);',
                        'builder_bytes(b, digits + point, (size_t)(count - point));',
                    ],
                },
                {
                    head: 'else if (-6 < point && point <= 0)',
                    body: [
                        'builder_bytes(b, "0.", 2);',
                        {
                            head: 'for (int i = point; i < 0; i++)',
                            body: ['builder_bytes(b, "0", 1);'],
                        },
                        'builder_bytes(b, digits, (size_t)count);',
                    ],
                },
                {
                    head: 'else',
                    body: [
                        'builder_bytes(b, digits, 1);',
                        {
                            head: 'if (count > 1)',
                            body: [
                                'builder_bytes(b, ".", 1);',
                                'builder_bytes(b, digits + 1, (size_t)(count - 1));',
                            ],
                        },
                        'char exponent[16];',
                        'int written = snprintf(exponent, sizeof exponent, "e%c%d", point > 0 ? 43 : 45, abs(point - 1));',
                        'builder_bytes(b, exponent, (size_t)written);',
                    ],
                },
            ],
        },
        {
            name: 'builder_finish',
            uses: ['string_new'],
            signature: `${stringType} *builder_finish(string_builder *b)`,
            body: [
                `${stringType} *s = string_new((const char *)b->bytes, b->length);`,
                trackBuffers
                    ? { head: 'if (b->bytes)', body: [`${freeBuffer}(b->bytes);`] }
                    : 'free(b->bytes);',
                'return s;',
            ],
        },
        {
            // The cell to append to: an empty builder may have none yet.
            name: 'builder_cell',
            uses: ['allocate_context'],
            signature: 'string_builder *builder_cell(string_builder *b)',
            body: [
                { head: 'if (b)', body: ['return b;'] },
                'b = allocate_context(sizeof *b);',
                '*b = (string_builder){0};',
                'return b;',
            ],
        },
        {
            // The cell stays, without a buffer.
            name: 'builder_take',
            uses: ['builder_finish'],
            signature: `${stringType} *builder_take(string_builder *b)`,
            body: [
                { head: 'if (!b)', body: ['return NULL;'] },
                `${stringType} *s = builder_finish(b);`,
                '*b = (string_builder){0};',
                'return s;',
            ],
        },
        {
            name: 'builder_byte_count',
            uses: [],
            signature: 'int64_t builder_byte_count(string_builder *b)',
            body: ['return b ? (int64_t)b->length : 0;'],
        },
        {
            name: 'builder_drop',
            uses: ['unique_context', 'release_context'],
            signature: 'void builder_drop(string_builder *b)',
            body: [
                { head: 'if (!b)', body: ['return;'] },
                {
                    head: 'if (b->bytes && unique_context(b))',
                    body: [`${freeBuffer}(b->bytes);`],
                },
                'release_context(b);',
            ],
        },
        {
            // A shared read of a builder: one more reference to a cell that nothing writes.
            name: 'builder_share',
            uses: ['retain_context'],
            signature: 'string_builder *builder_share(string_builder *b)',
            body: [{ head: 'if (b)', body: ['retain_context(b);'] }, 'return b;'],
        },
        {
            name: 'builder_dup',
            uses: ['builder_bytes', 'builder_cell', ...(counters ? [countersVariable] : [])],
            signature: 'string_builder *builder_dup(string_builder *b)',
            body: [
                { head: 'if (!b || !b->length)', body: ['return NULL;'] },
                'string_builder *copy = builder_cell(NULL);',
                'builder_bytes(copy, (const char *)b->bytes, b->length);',
                ...(counters ? [count('copied_bytes', 'b->length')] : []),
                'return copy;',
            ],
        },
        {
            // Test protocol: a builder is reported as its text.
            name: 'print_builder',
            uses: [],
            signature: 'void print_builder(string_builder *b)',
            body: printJson('b'),
        },
        {
            // Test protocol: a JSON string.
            name: 'print_string',
            uses: [],
            signature: `void print_string(${stringType} *s)`,
            body: printJson('s'),
        },
    ];
    return {
        string: `typedef struct ${stringType} { size_t length; unsigned char bytes[]; } ${stringType};`,
        types: [
            'typedef struct { unsigned char *bytes; size_t length; size_t capacity; } string_builder;',
        ],
        functions,
    };
}

/** The runtime function appending one interpolated part, by its physical storage kind. */
export function appendFunction(kind: string): string {
    switch (kind) {
        case 'string':
            return 'builder_string';
        case 'u8':
        case 'u32':
        case 'u64':
            return 'builder_uint';
        case 'i64':
            return 'builder_int';
        case 'char':
            return 'builder_char';
        case 'f64':
            return 'builder_number';
        case 'bool':
            return 'builder_bool';
        default:
            throw new BackendDiagnostic(
                'unsupported-c',
                'String interpolation supports String, Char, number and Bool parts',
            );
    }
}
