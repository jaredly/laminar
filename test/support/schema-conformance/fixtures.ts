// Schema conformance fixture corpus (docs/plans/schema-spec-unification.md, Phase 1).
//
// Every runtime fixture names a small Laminar module map and a root type, plus:
// - accept cases: a canonical external value (the JSON-ish shape the generated `TInput`
//   declaration describes) and the exact canonical binary Input bytes produced by the
//   transport writer (schemaTransportVersion 3). A `decoded` value is present when decoding
//   normalizes the input (defaults filled, a nullary case's empty items dropped, absent options
//   becoming None). Laminar `Schema.Input` expressions for these values are derived from the
//   generated descriptor by `externalToLaminarInput` in harness.ts; an accept case may name a
//   `laminarInput`/`laminarCanonical` helper when the literal tree is too deep for parser limits.
// - reject cases: a rejected external value, an explicit `Schema.Input` expression, or a
//   validator-only builder, with the expected error codes and paths (dot-joined paths). The
//   optional `expected` text is pinned where the JS validator and existing tests are specific.
//   `codecs` narrows a case to the codec(s) that can express it: explicit Input cases are
//   Laminar-only, wire conversion errors are Laminar-only, and hostile JS values are JS-only
//   (kept in `validatorOnly`). `operation: 'encodeInput'` marks transport-writer limits.
// - validatorOnly: JS values that Schema.Input cannot express (holes, accessors, proxies,
//   cycles, extra keys on unions/options, non-finite floats) or a validator-only DAG acceptance.
// - compilationCases: derivation-time accept/reject corpus from the existing schema stage tests.
//
// Rule coverage and deliberate gaps are listed in ./inventory.ts.

import {
    CHAIN_MODULE,
    CROSS_INNER_MODULE,
    CROSS_OUTER_MODULE,
    DEFAULTS_MODULE,
    DOC_MODULE,
    EMPTY_MODULE,
    EXACT_INTS_MODULE,
    FOREST_MODULE,
    IMPORTED_DEFAULT_E_MODULE,
    IMPORTED_DEFAULT_X_MODULE,
    LIST_MODEL_MODULE,
    MODE_ENUM_MODULE,
    NAMES_MODULE,
    NUMS_DEFAULTS_MODULE,
    OPTIONS_MODULE,
    PAIR_MODULE,
    PROTO_MODULE,
    PUBLIC_WIRE_MODULE,
    RECORD_POLICY_MODULE,
    SCALARS_MODULE,
    SHAPE_MODEL_MODULE,
    TOKEN_WIRE_MODULE,
    TREE_MODULE,
    UNION_SHAPE_MODULE,
    UNION_SHAPE_MODULE_WITH_NEST,
    USER_ID_MODULE,
} from './modules.ts';

export type ExpectedError = {
    code: string;
    path: readonly string[];
    /** JS validator expected text, pinned where a test or validator-only case specifies it. */
    expected?: string;
};

export type AcceptCase = {
    name: string;
    /** Canonical external value in the generated artifact's JSON-ish encoding. */
    value: unknown;
    /** Canonical decoded value when it differs from the input value. */
    decoded?: unknown;
    /** Canonical binary Input bytes (transport version 3). */
    bytes: readonly number[];
    /** Optional Laminar expression for the raw Schema.Input when the literal tree is too deep. */
    laminarInput?: string;
    /** Optional Laminar expression for the canonical Input text (defaults to laminarInput). */
    laminarCanonical?: string;
    note?: string;
};

export type RejectInput = { kind: 'value'; value: unknown } | { kind: 'input'; source: string };

export type CodecName = 'js' | 'laminar';

export type RejectCase = {
    name: string;
    input: RejectInput;
    /**
     * Codec implementations that express this case. Defaults: a `value` case runs on both
     * codecs; an explicit `input` source runs on the Laminar codec only.
     */
    codecs?: readonly CodecName[];
    /** Default `decode`; transport-written limits use `encodeInput`. */
    operation?: 'decode' | 'encodeInput';
    errors: readonly ExpectedError[];
    note?: string;
};

export type ValidatorOnlyCase = {
    name: string;
    /** Builds a JavaScript value not expressible through Schema.Input. */
    build: () => unknown;
    /** True when the JS validator must accept the value. */
    accept?: true;
    errors?: readonly ExpectedError[];
    note?: string;
};

export type SchemaFixture = {
    name: string;
    description: string;
    /** Laminar module sources keyed by the module path the checker sees. */
    modules: Readonly<Record<string, string>>;
    /** Root type, its declaring module path, and an optional import alias for the root program. */
    root: { path: string; type: string; alias?: string };
    /** Optional Laminar helper definitions for Laminar-side fixture checks of deep values. */
    laminarHelpers?: string;
    /** Integer policy; defaults to the shared safe Int domain. */
    ints?: 'default' | 'exact';
    accept: readonly AcceptCase[];
    reject: readonly RejectCase[];
    validatorOnly?: readonly ValidatorOnlyCase[];
};

export type CompilationCase = {
    name: string;
    source: string;
    modules?: Readonly<Record<string, string>>;
    pure?: boolean;
    ints?: 'default' | 'exact';
    /** Diagnostic codes that must all be present; empty means derivation must compile. */
    requiredCodes: readonly string[];
    messageContains?: readonly string[];
};

const chainValue = (links: number): unknown => {
    let value: unknown = { tag: 'End' };
    for (let index = 0; index < links; index++) value = { tag: 'Link', items: ['1', value] };
    return value;
};

// A 64-link Chain is 64 copies of the Link tag/name/arity/Int("1") prefix, then End.
const CHAIN_LINK_BYTES = [
    10, 4, 0, 0, 0, 76, 105, 110, 107, 2, 0, 0, 0, 3, 1, 0, 0, 0, 49,
] as const;
const CHAIN_END_BYTES = [10, 3, 0, 0, 0, 69, 110, 100, 0, 0, 0, 0] as const;
const chain64Bytes = (): readonly number[] => [
    ...Array.from({ length: 64 }, () => CHAIN_LINK_BYTES).flat(),
    ...CHAIN_END_BYTES,
];

export const fixtures: readonly SchemaFixture[] = [
    {
        name: 'scalars',
        description: 'Every scalar, its canonical text and numeric domain.',
        modules: {
            '/app/Scalars.lm': SCALARS_MODULE,
        },
        root: { path: '/app/Scalars.lm', type: 'Scalars' },
        accept: [
            {
                name: 'all-boundaries',
                value: {
                    b: true,
                    s: 'héllo 🐈',
                    u8: 255,
                    u32: 4294967295,
                    i: '9007199254740991',
                    u64: '18446744073709551615',
                    f: 1.5,
                },
                bytes: [
                    5, 7, 0, 0, 0, 1, 0, 0, 0, 98, 1, 1, 1, 0, 0, 0, 115, 2, 11, 0, 0, 0, 104, 195,
                    169, 108, 108, 111, 32, 240, 159, 144, 136, 2, 0, 0, 0, 117, 56, 3, 3, 0, 0, 0,
                    50, 53, 53, 3, 0, 0, 0, 117, 51, 50, 3, 10, 0, 0, 0, 52, 50, 57, 52, 57, 54, 55,
                    50, 57, 53, 1, 0, 0, 0, 105, 3, 16, 0, 0, 0, 57, 48, 48, 55, 49, 57, 57, 50, 53,
                    52, 55, 52, 48, 57, 57, 49, 3, 0, 0, 0, 117, 54, 52, 3, 20, 0, 0, 0, 49, 56, 52,
                    52, 54, 55, 52, 52, 48, 55, 51, 55, 48, 57, 53, 53, 49, 54, 49, 53, 1, 0, 0, 0,
                    102, 4, 0, 0, 0, 0, 0, 0, 248, 63,
                ],
            },
            {
                name: 'zero-and-signed-zero',
                value: {
                    b: false,
                    s: '',
                    u8: 0,
                    u32: 0,
                    i: '0',
                    u64: '0',
                    f: -0,
                },
                bytes: [
                    5, 7, 0, 0, 0, 1, 0, 0, 0, 98, 1, 0, 1, 0, 0, 0, 115, 2, 0, 0, 0, 0, 2, 0, 0, 0,
                    117, 56, 3, 1, 0, 0, 0, 48, 3, 0, 0, 0, 117, 51, 50, 3, 1, 0, 0, 0, 48, 1, 0, 0,
                    0, 105, 3, 1, 0, 0, 0, 48, 3, 0, 0, 0, 117, 54, 52, 3, 1, 0, 0, 0, 48, 1, 0, 0,
                    0, 102, 4, 0, 0, 0, 0, 0, 0, 0, 128,
                ],
            },
            {
                name: 'negative-int-and-min',
                value: {
                    b: true,
                    s: 'x',
                    u8: 1,
                    u32: 1,
                    i: '-9007199254740991',
                    u64: '1',
                    f: 2.5,
                },
                bytes: [
                    5, 7, 0, 0, 0, 1, 0, 0, 0, 98, 1, 1, 1, 0, 0, 0, 115, 2, 1, 0, 0, 0, 120, 2, 0,
                    0, 0, 117, 56, 3, 1, 0, 0, 0, 49, 3, 0, 0, 0, 117, 51, 50, 3, 1, 0, 0, 0, 49, 1,
                    0, 0, 0, 105, 3, 17, 0, 0, 0, 45, 57, 48, 48, 55, 49, 57, 57, 50, 53, 52, 55,
                    52, 48, 57, 57, 49, 3, 0, 0, 0, 117, 54, 52, 3, 1, 0, 0, 0, 49, 1, 0, 0, 0, 102,
                    4, 0, 0, 0, 0, 0, 0, 4, 64,
                ],
            },
        ],
        reject: [
            {
                name: 'u8-overflow',
                input: {
                    kind: 'value',
                    value: {
                        b: true,
                        s: '',
                        u8: 256,
                        u32: 0,
                        i: '0',
                        u64: '0',
                        f: 1.5,
                    },
                },
                errors: [{ code: 'integer-range', path: ['u8'] }],
            },
            {
                name: 'u32-overflow',
                input: {
                    kind: 'value',
                    value: {
                        b: true,
                        s: '',
                        u8: 0,
                        u32: 4294967296,
                        i: '0',
                        u64: '0',
                        f: 1.5,
                    },
                },
                errors: [{ code: 'integer-range', path: ['u32'] }],
            },
            {
                name: 'u64-overflow',
                input: {
                    kind: 'value',
                    value: {
                        b: true,
                        s: '',
                        u8: 0,
                        u32: 0,
                        i: '0',
                        u64: '18446744073709551616',
                        f: 1.5,
                    },
                },
                errors: [{ code: 'integer-range', path: ['u64'] }],
            },
            {
                name: 'int-overflow',
                input: {
                    kind: 'value',
                    value: {
                        b: true,
                        s: '',
                        u8: 0,
                        u32: 0,
                        i: '9007199254740993',
                        u64: '0',
                        f: 1.5,
                    },
                },
                errors: [{ code: 'integer-range', path: ['i'] }],
            },
            {
                name: 'int-underflow-default-domain',
                input: {
                    kind: 'value',
                    value: {
                        b: true,
                        s: '',
                        u8: 0,
                        u32: 0,
                        i: '-9007199254740992',
                        u64: '0',
                        f: 1.5,
                    },
                },
                errors: [{ code: 'integer-range', path: ['i'] }],
            },
            {
                name: 'int-non-canonical-leading-zero',
                input: {
                    kind: 'value',
                    value: {
                        b: true,
                        s: '',
                        u8: 0,
                        u32: 0,
                        i: '01',
                        u64: '0',
                        f: 1.5,
                    },
                },
                errors: [{ code: 'canonical-integer', path: ['i'] }],
            },
            {
                name: 'u64-non-canonical-negative-zero',
                input: {
                    kind: 'value',
                    value: {
                        b: true,
                        s: '',
                        u8: 0,
                        u32: 0,
                        i: '0',
                        u64: '-0',
                        f: 1.5,
                    },
                },
                errors: [{ code: 'canonical-integer', path: ['u64'] }],
            },
            {
                name: 'string-type',
                input: {
                    kind: 'value',
                    value: {
                        b: true,
                        s: false,
                        u8: 0,
                        u32: 0,
                        i: '0',
                        u64: '0',
                        f: 1.5,
                    },
                },
                errors: [{ code: 'type', path: ['s'] }],
            },
            {
                name: 'u32-non-integer-number',
                input: {
                    kind: 'value',
                    value: {
                        b: true,
                        s: '',
                        u8: 0,
                        u32: 1.5,
                        i: '0',
                        u64: '0',
                        f: 1.5,
                    },
                },
                errors: [{ code: 'type', path: ['u32'] }],
            },
            {
                name: 'u32-input-canonical-text',
                input: {
                    kind: 'input',
                    source: 'Schema.Input.IRecord([Schema.InputField.{key: "b", value: Schema.Input.IBool(true)}, Schema.InputField.{key: "s", value: Schema.Input.IString("")}, Schema.InputField.{key: "u8", value: Schema.Input.IInteger("0")}, Schema.InputField.{key: "u32", value: Schema.Input.IInteger("01")}, Schema.InputField.{key: "i", value: Schema.Input.IInteger("0")}, Schema.InputField.{key: "u64", value: Schema.Input.IInteger("0")}, Schema.InputField.{key: "f", value: Schema.Input.IFloat(1.5)}])',
                },
                codecs: ['laminar'],
                errors: [{ code: 'canonical-integer', path: ['u32'] }],
            },
            {
                name: 'float-input-type',
                input: {
                    kind: 'value',
                    value: {
                        b: true,
                        s: '',
                        u8: 0,
                        u32: 0,
                        i: '0',
                        u64: '0',
                        f: '1.5',
                    },
                },
                errors: [{ code: 'type', path: ['f'] }],
            },
        ],
        validatorOnly: [
            {
                name: 'float-non-finite',
                build: () => ({
                    b: true,
                    s: '',
                    u8: 0,
                    u32: 0,
                    i: '0',
                    u64: '0',
                    f: Number.POSITIVE_INFINITY,
                }),
                errors: [{ code: 'non-finite', path: ['f'], expected: 'a finite value' }],
            },
        ],
    },
    {
        name: 'exactInts',
        description: 'The exact-integer policy admits the 64-bit Int domain and its edges.',
        modules: {
            '/app/Exacts.lm': EXACT_INTS_MODULE,
        },
        root: { path: '/app/Exacts.lm', type: 'Exacts' },
        ints: 'exact',
        accept: [
            {
                name: 'int64-max',
                value: {
                    i: '9223372036854775807',
                    u64: '18446744073709551615',
                },
                bytes: [
                    5, 2, 0, 0, 0, 1, 0, 0, 0, 105, 3, 19, 0, 0, 0, 57, 50, 50, 51, 51, 55, 50, 48,
                    51, 54, 56, 53, 52, 55, 55, 53, 56, 48, 55, 3, 0, 0, 0, 117, 54, 52, 3, 20, 0,
                    0, 0, 49, 56, 52, 52, 54, 55, 52, 52, 48, 55, 51, 55, 48, 57, 53, 53, 49, 54,
                    49, 53,
                ],
            },
            {
                name: 'int64-min',
                value: {
                    i: '-9223372036854775808',
                    u64: '0',
                },
                bytes: [
                    5, 2, 0, 0, 0, 1, 0, 0, 0, 105, 3, 20, 0, 0, 0, 45, 57, 50, 50, 51, 51, 55, 50,
                    48, 51, 54, 56, 53, 52, 55, 55, 53, 56, 48, 56, 3, 0, 0, 0, 117, 54, 52, 3, 1,
                    0, 0, 0, 48,
                ],
            },
        ],
        reject: [
            {
                name: 'int64-max-overflow',
                input: {
                    kind: 'value',
                    value: {
                        i: '9223372036854775808',
                        u64: '0',
                    },
                },
                errors: [{ code: 'integer-range', path: ['i'] }],
            },
            {
                name: 'int64-min-underflow',
                input: {
                    kind: 'value',
                    value: {
                        i: '-9223372036854775809',
                        u64: '0',
                    },
                },
                errors: [{ code: 'integer-range', path: ['i'] }],
            },
        ],
    },
    {
        name: 'emptyRecord',
        description: 'An empty record admits only the empty record.',
        modules: {
            '/app/Empty.lm': EMPTY_MODULE,
        },
        root: { path: '/app/Empty.lm', type: 'Empty' },
        accept: [
            {
                name: 'empty',
                value: {},
                bytes: [5, 0, 0, 0, 0],
            },
        ],
        reject: [
            {
                name: 'unknown-field',
                input: {
                    kind: 'value',
                    value: {
                        extra: true,
                    },
                },
                errors: [{ code: 'unknown', path: ['extra'] }],
            },
        ],
    },
    {
        name: 'options',
        description: 'Options, nested options, absent option fields and malformed option objects.',
        modules: {
            '/app/Opts.lm': OPTIONS_MODULE,
        },
        root: { path: '/app/Opts.lm', type: 'Opts' },
        accept: [
            {
                name: 'some-and-nested-u64',
                value: {
                    note: {
                        tag: 'Some',
                        value: 'hi',
                    },
                    deep: {
                        tag: 'Some',
                        value: {
                            tag: 'Some',
                            value: '18446744073709551615',
                        },
                    },
                },
                bytes: [
                    5, 2, 0, 0, 0, 4, 0, 0, 0, 110, 111, 116, 101, 8, 2, 2, 0, 0, 0, 104, 105, 4, 0,
                    0, 0, 100, 101, 101, 112, 8, 8, 3, 20, 0, 0, 0, 49, 56, 52, 52, 54, 55, 52, 52,
                    48, 55, 51, 55, 48, 57, 53, 53, 49, 54, 49, 53,
                ],
            },
            {
                name: 'nested-none',
                value: {
                    note: {
                        tag: 'None',
                    },
                    deep: {
                        tag: 'Some',
                        value: {
                            tag: 'None',
                        },
                    },
                },
                bytes: [
                    5, 2, 0, 0, 0, 4, 0, 0, 0, 110, 111, 116, 101, 7, 4, 0, 0, 0, 100, 101, 101,
                    112, 8, 7,
                ],
            },
            {
                name: 'omitted-option-is-none',
                value: {
                    deep: {
                        tag: 'None',
                    },
                },
                decoded: {
                    note: {
                        tag: 'None',
                    },
                    deep: {
                        tag: 'None',
                    },
                },
                bytes: [
                    5, 2, 0, 0, 0, 4, 0, 0, 0, 110, 111, 116, 101, 7, 4, 0, 0, 0, 100, 101, 101,
                    112, 7,
                ],
                note: 'An absent option field decodes as None.',
            },
        ],
        reject: [
            {
                name: 'wrong-inner-type',
                input: {
                    kind: 'value',
                    value: {
                        note: {
                            tag: 'Some',
                            value: 5,
                        },
                        deep: {
                            tag: 'None',
                        },
                    },
                },
                errors: [{ code: 'type', path: ['note'] }],
            },
            {
                name: 'nested-non-canonical-u64',
                input: {
                    kind: 'value',
                    value: {
                        note: {
                            tag: 'None',
                        },
                        deep: {
                            tag: 'Some',
                            value: {
                                tag: 'Some',
                                value: '01',
                            },
                        },
                    },
                },
                errors: [{ code: 'canonical-integer', path: ['deep'] }],
            },
            {
                name: 'wrong-inner-bool',
                input: {
                    kind: 'value',
                    value: {
                        note: {
                            tag: 'Some',
                            value: false,
                        },
                        deep: {
                            tag: 'None',
                        },
                    },
                },
                errors: [{ code: 'type', path: ['note'] }],
            },
        ],
        validatorOnly: [
            {
                name: 'missing-some-value',
                build: () => ({ note: { tag: 'Some' }, deep: { tag: 'None' } }),
                errors: [{ code: 'missing', path: ['note'], expected: 'String' }],
            },
            {
                name: 'bad-option-tag',
                build: () => ({ note: { tag: 'Nope' }, deep: { tag: 'None' } }),
                errors: [{ code: 'option-tag', path: ['note'], expected: 'None or Some' }],
            },
            {
                name: 'unknown-key-on-none',
                build: () => ({ note: { tag: 'None', extra: 1 }, deep: { tag: 'None' } }),
                errors: [{ code: 'unknown', path: ['note', 'extra'], expected: 'no such field' }],
            },
            {
                name: 'accessor-on-option-value',
                build: () => {
                    const value: Record<string, unknown> = {
                        note: { tag: 'Some' },
                        deep: { tag: 'None' },
                    };
                    Object.defineProperty(value.note, 'value', {
                        get: () => 'x',
                        enumerable: true,
                    });
                    return value;
                },
                errors: [{ code: 'shape', path: ['note'], expected: 'a data property' }],
            },
        ],
    },
    {
        name: 'recordDefaults',
        description:
            'Omitted record fields use canonical defaults, including signed zero; explicit values win.',
        modules: {
            '/app/Settings.lm': DEFAULTS_MODULE,
        },
        root: { path: '/app/Settings.lm', type: 'Settings' },
        accept: [
            {
                name: 'omitted-defaults',
                value: {
                    title: 'Hi',
                },
                decoded: {
                    title: 'Hi',
                    width: 800,
                    ratio: -0,
                    mode: 'Compact',
                    note: {
                        tag: 'Some',
                        value: 'auto',
                    },
                    id: '7',
                    inner: {
                        level: 3,
                        enabled: true,
                    },
                    coord: {
                        level: 4,
                        enabled: true,
                    },
                },
                bytes: [
                    5, 8, 0, 0, 0, 5, 0, 0, 0, 116, 105, 116, 108, 101, 2, 2, 0, 0, 0, 72, 105, 5,
                    0, 0, 0, 119, 105, 100, 116, 104, 3, 3, 0, 0, 0, 56, 48, 48, 5, 0, 0, 0, 114,
                    97, 116, 105, 111, 4, 0, 0, 0, 0, 0, 0, 0, 128, 4, 0, 0, 0, 109, 111, 100, 101,
                    6, 7, 0, 0, 0, 67, 111, 109, 112, 97, 99, 116, 4, 0, 0, 0, 110, 111, 116, 101,
                    8, 2, 4, 0, 0, 0, 97, 117, 116, 111, 2, 0, 0, 0, 105, 100, 3, 1, 0, 0, 0, 55, 5,
                    0, 0, 0, 105, 110, 110, 101, 114, 5, 2, 0, 0, 0, 5, 0, 0, 0, 108, 101, 118, 101,
                    108, 3, 1, 0, 0, 0, 51, 7, 0, 0, 0, 101, 110, 97, 98, 108, 101, 100, 1, 1, 5, 0,
                    0, 0, 99, 111, 111, 114, 100, 5, 2, 0, 0, 0, 5, 0, 0, 0, 108, 101, 118, 101,
                    108, 3, 1, 0, 0, 0, 52, 7, 0, 0, 0, 101, 110, 97, 98, 108, 101, 100, 1, 1,
                ],
                note: 'Every omitted field is filled from its declared default; ratio is -0.',
            },
            {
                name: 'all-explicit',
                value: {
                    title: 'Hi',
                    width: 1,
                    ratio: 2.5,
                    mode: 'Full',
                    note: {
                        tag: 'None',
                    },
                    id: '9',
                    inner: {
                        level: 5,
                        enabled: false,
                    },
                    coord: {
                        level: 6,
                        enabled: false,
                    },
                },
                bytes: [
                    5, 8, 0, 0, 0, 5, 0, 0, 0, 116, 105, 116, 108, 101, 2, 2, 0, 0, 0, 72, 105, 5,
                    0, 0, 0, 119, 105, 100, 116, 104, 3, 1, 0, 0, 0, 49, 5, 0, 0, 0, 114, 97, 116,
                    105, 111, 4, 0, 0, 0, 0, 0, 0, 4, 64, 4, 0, 0, 0, 109, 111, 100, 101, 6, 4, 0,
                    0, 0, 70, 117, 108, 108, 4, 0, 0, 0, 110, 111, 116, 101, 7, 2, 0, 0, 0, 105,
                    100, 3, 1, 0, 0, 0, 57, 5, 0, 0, 0, 105, 110, 110, 101, 114, 5, 2, 0, 0, 0, 5,
                    0, 0, 0, 108, 101, 118, 101, 108, 3, 1, 0, 0, 0, 53, 7, 0, 0, 0, 101, 110, 97,
                    98, 108, 101, 100, 1, 0, 5, 0, 0, 0, 99, 111, 111, 114, 100, 5, 2, 0, 0, 0, 5,
                    0, 0, 0, 108, 101, 118, 101, 108, 3, 1, 0, 0, 0, 54, 7, 0, 0, 0, 101, 110, 97,
                    98, 108, 101, 100, 1, 0,
                ],
            },
            {
                name: 'inner-partial-default',
                value: {
                    title: 'Hi',
                    inner: {
                        level: 5,
                    },
                },
                decoded: {
                    title: 'Hi',
                    width: 800,
                    ratio: -0,
                    mode: 'Compact',
                    note: {
                        tag: 'Some',
                        value: 'auto',
                    },
                    id: '7',
                    inner: {
                        level: 5,
                        enabled: true,
                    },
                    coord: {
                        level: 4,
                        enabled: true,
                    },
                },
                bytes: [
                    5, 8, 0, 0, 0, 5, 0, 0, 0, 116, 105, 116, 108, 101, 2, 2, 0, 0, 0, 72, 105, 5,
                    0, 0, 0, 119, 105, 100, 116, 104, 3, 3, 0, 0, 0, 56, 48, 48, 5, 0, 0, 0, 114,
                    97, 116, 105, 111, 4, 0, 0, 0, 0, 0, 0, 0, 128, 4, 0, 0, 0, 109, 111, 100, 101,
                    6, 7, 0, 0, 0, 67, 111, 109, 112, 97, 99, 116, 4, 0, 0, 0, 110, 111, 116, 101,
                    8, 2, 4, 0, 0, 0, 97, 117, 116, 111, 2, 0, 0, 0, 105, 100, 3, 1, 0, 0, 0, 55, 5,
                    0, 0, 0, 105, 110, 110, 101, 114, 5, 2, 0, 0, 0, 5, 0, 0, 0, 108, 101, 118, 101,
                    108, 3, 1, 0, 0, 0, 53, 7, 0, 0, 0, 101, 110, 97, 98, 108, 101, 100, 1, 1, 5, 0,
                    0, 0, 99, 111, 111, 114, 100, 5, 2, 0, 0, 0, 5, 0, 0, 0, 108, 101, 118, 101,
                    108, 3, 1, 0, 0, 0, 52, 7, 0, 0, 0, 101, 110, 97, 98, 108, 101, 100, 1, 1,
                ],
                note: 'A nested record field default fills the inner record member too.',
            },
        ],
        reject: [
            {
                name: 'explicit-bad-title',
                input: {
                    kind: 'value',
                    value: {
                        title: true,
                    },
                },
                errors: [{ code: 'type', path: ['title'] }],
            },
            {
                name: 'explicit-bad-mode',
                input: {
                    kind: 'value',
                    value: {
                        title: 'Hi',
                        mode: 'Wide',
                    },
                },
                errors: [{ code: 'enum-case', path: ['mode'] }],
            },
            {
                name: 'explicit-bad-inner',
                input: {
                    kind: 'value',
                    value: {
                        title: 'Hi',
                        inner: {
                            level: 256,
                        },
                    },
                },
                errors: [{ code: 'integer-range', path: ['inner', 'level'] }],
            },
            {
                name: 'explicit-bad-id',
                input: {
                    kind: 'value',
                    value: {
                        title: 'Hi',
                        id: 'x',
                    },
                },
                errors: [{ code: 'canonical-integer', path: ['id'] }],
            },
        ],
    },
    {
        name: 'integerDefaults',
        description: 'Integer extrema as record defaults.',
        modules: {
            '/app/Nums.lm': NUMS_DEFAULTS_MODULE,
        },
        root: { path: '/app/Nums.lm', type: 'Nums' },
        accept: [
            {
                name: 'integer-extrema-defaults',
                value: {},
                decoded: {
                    u8max: 255,
                    u32max: 4294967295,
                    u64max: '18446744073709551615',
                    intEdge: '-9007199254740991',
                },
                bytes: [
                    5, 4, 0, 0, 0, 5, 0, 0, 0, 117, 56, 109, 97, 120, 3, 3, 0, 0, 0, 50, 53, 53, 6,
                    0, 0, 0, 117, 51, 50, 109, 97, 120, 3, 10, 0, 0, 0, 52, 50, 57, 52, 57, 54, 55,
                    50, 57, 53, 6, 0, 0, 0, 117, 54, 52, 109, 97, 120, 3, 20, 0, 0, 0, 49, 56, 52,
                    52, 54, 55, 52, 52, 48, 55, 51, 55, 48, 57, 53, 53, 49, 54, 49, 53, 7, 0, 0, 0,
                    105, 110, 116, 69, 100, 103, 101, 3, 17, 0, 0, 0, 45, 57, 48, 48, 55, 49, 57,
                    57, 50, 53, 52, 55, 52, 48, 57, 57, 49,
                ],
            },
        ],
        reject: [],
    },
    {
        name: 'importedDefault',
        description: 'An omitted Option of an imported nominal defaults to None across modules.',
        modules: {
            '/app/E.lm': IMPORTED_DEFAULT_E_MODULE,
            '/app/X.lm': IMPORTED_DEFAULT_X_MODULE,
        },
        root: { path: '/app/X.lm', type: 'X' },
        accept: [
            {
                name: 'option-imported-none',
                value: {},
                decoded: {
                    e: {
                        tag: 'None',
                    },
                },
                bytes: [5, 1, 0, 0, 0, 1, 0, 0, 0, 101, 7],
            },
        ],
        reject: [],
    },
    {
        name: 'recordPolicy',
        description:
            'Record missing, unknown, duplicate, mistyped, canonical and enum-case errors.',
        modules: {
            '/app/Small.lm': RECORD_POLICY_MODULE,
        },
        root: { path: '/app/Small.lm', type: 'Small' },
        accept: [
            {
                name: 'valid',
                value: {
                    title: 'a',
                    width: 1,
                    mode: 'Compact',
                },
                bytes: [
                    5, 3, 0, 0, 0, 5, 0, 0, 0, 116, 105, 116, 108, 101, 2, 1, 0, 0, 0, 97, 5, 0, 0,
                    0, 119, 105, 100, 116, 104, 3, 1, 0, 0, 0, 49, 4, 0, 0, 0, 109, 111, 100, 101,
                    6, 7, 0, 0, 0, 67, 111, 109, 112, 97, 99, 116,
                ],
            },
        ],
        reject: [
            {
                name: 'missing-width-and-mode',
                input: {
                    kind: 'value',
                    value: {
                        title: 'a',
                    },
                },
                errors: [
                    { code: 'missing', path: ['width'] },
                    { code: 'missing', path: ['mode'] },
                ],
            },
            {
                name: 'unknown-extra',
                input: {
                    kind: 'value',
                    value: {
                        title: 'a',
                        width: 1,
                        mode: 'Compact',
                        extra: true,
                    },
                },
                errors: [{ code: 'unknown', path: ['extra'] }],
            },
            {
                name: 'duplicate-title',
                input: {
                    kind: 'input',
                    source: 'Schema.Input.IRecord([Schema.InputField.{key: "title", value: Schema.Input.IString("a")}, Schema.InputField.{key: "title", value: Schema.Input.IString("b")}, Schema.InputField.{key: "width", value: Schema.Input.IInteger("1")}, Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Compact")}])',
                },
                codecs: ['laminar'],
                errors: [{ code: 'duplicate', path: ['title'] }],
            },
            {
                name: 'type-title',
                input: {
                    kind: 'value',
                    value: {
                        title: true,
                        width: 1,
                        mode: 'Compact',
                    },
                },
                errors: [{ code: 'type', path: ['title'] }],
            },
            {
                name: 'canonical-width',
                input: {
                    kind: 'input',
                    source: 'Schema.Input.IRecord([Schema.InputField.{key: "title", value: Schema.Input.IString("a")}, Schema.InputField.{key: "width", value: Schema.Input.IInteger("01")}, Schema.InputField.{key: "mode", value: Schema.Input.IEnum("Compact")}])',
                },
                codecs: ['laminar'],
                errors: [{ code: 'canonical-integer', path: ['width'] }],
            },
            {
                name: 'enum-case-mode',
                input: {
                    kind: 'value',
                    value: {
                        title: 'a',
                        width: 1,
                        mode: 'Wide',
                    },
                },
                errors: [{ code: 'enum-case', path: ['mode'] }],
            },
            {
                name: 'unknown-keys-sorted-with-missing',
                input: {
                    kind: 'value',
                    value: {
                        zeta: true,
                        alpha: false,
                        mid: true,
                    },
                },
                errors: [
                    { code: 'missing', path: ['title'] },
                    { code: 'missing', path: ['width'] },
                    { code: 'missing', path: ['mode'] },
                    { code: 'unknown', path: ['alpha'] },
                    { code: 'unknown', path: ['mid'] },
                    { code: 'unknown', path: ['zeta'] },
                ],
            },
        ],
    },
    {
        name: 'prototypeKeys',
        description:
            'A record key named __proto__ stays data and is never inherited from the prototype.',
        modules: {
            '/app/Proto.lm': PROTO_MODULE,
        },
        root: { path: '/app/Proto.lm', type: 'Proto' },
        accept: [
            {
                name: 'own-proto-key',
                value: JSON.parse('{"a":true,"__proto__":false}'),
                bytes: [
                    5, 2, 0, 0, 0, 1, 0, 0, 0, 97, 1, 1, 9, 0, 0, 0, 95, 95, 112, 114, 111, 116,
                    111, 95, 95, 1, 0,
                ],
            },
        ],
        reject: [
            {
                name: 'missing-proto-key',
                input: {
                    kind: 'value',
                    value: {
                        a: true,
                    },
                },
                errors: [{ code: 'missing', path: ['__proto__'] }],
            },
        ],
    },
    {
        name: 'enums',
        description: 'Enum cases and unknown-case rejection.',
        modules: {
            '/app/Mode.lm': MODE_ENUM_MODULE,
        },
        root: { path: '/app/Mode.lm', type: 'Mode' },
        accept: [
            {
                name: 'compact',
                value: 'Compact',
                bytes: [6, 7, 0, 0, 0, 67, 111, 109, 112, 97, 99, 116],
            },
            {
                name: 'full',
                value: 'Full',
                bytes: [6, 4, 0, 0, 0, 70, 117, 108, 108],
            },
        ],
        reject: [
            {
                name: 'unknown-case',
                input: { kind: 'value', value: 'Wide' },
                errors: [{ code: 'enum-case', path: [] }],
            },
        ],
        validatorOnly: [
            {
                name: 'wrong-type',
                build: () => 3,
                errors: [{ code: 'type', path: [], expected: 'enum' }],
            },
        ],
    },
    {
        name: 'nominalWrappers',
        description: 'A transparent nominal wrapper of a scalar keeps the scalar domain.',
        modules: {
            '/app/UserId.lm': USER_ID_MODULE,
        },
        root: { path: '/app/UserId.lm', type: 'UserId' },
        accept: [
            {
                name: 'u32-value',
                value: 7,
                bytes: [3, 1, 0, 0, 0, 55],
            },
            {
                name: 'u32-max',
                value: 4294967295,
                bytes: [3, 10, 0, 0, 0, 52, 50, 57, 52, 57, 54, 55, 50, 57, 53],
            },
        ],
        reject: [
            {
                name: 'u32-overflow',
                input: { kind: 'value', value: 4294967296 },
                errors: [{ code: 'integer-range', path: [] }],
            },
        ],
    },
    {
        name: 'nominalList',
        description: 'A nominal wrapper around a list preserves list admission and errors.',
        modules: {
            '/app/Names.lm': NAMES_MODULE,
        },
        root: { path: '/app/Names.lm', type: 'Names' },
        accept: [
            {
                name: 'two-names',
                value: ['a', 'b'],
                bytes: [9, 2, 0, 0, 0, 2, 1, 0, 0, 0, 97, 2, 1, 0, 0, 0, 98],
            },
            {
                name: 'empty-list',
                value: [],
                bytes: [9, 0, 0, 0, 0],
            },
        ],
        reject: [
            {
                name: 'element-type',
                input: { kind: 'value', value: ['a', false] },
                errors: [{ code: 'type', path: ['1'] }],
            },
            {
                name: 'not-a-list',
                input: { kind: 'value', value: 'no' },
                errors: [{ code: 'shape', path: [] }],
            },
        ],
    },
    {
        name: 'lists',
        description:
            'List fields: element type errors, ranges, canonical integer text, nesting and missing fields.',
        modules: {
            '/app/Model.lm': LIST_MODEL_MODULE,
        },
        root: { path: '/app/Model.lm', type: 'Model' },
        accept: [
            {
                name: 'all-kinds',
                value: {
                    counts: ['1', '2', '3'],
                    items: [
                        {
                            name: 'a',
                            tag: 'Red',
                        },
                        {
                            name: 'b',
                            tag: 'Blue',
                        },
                    ],
                    notes: {
                        tag: 'Some',
                        value: ['x', 'y'],
                    },
                    grid: [[1], [], [2, 3]],
                    rows: [
                        {
                            id: 7,
                            label: 'seven',
                        },
                    ],
                },
                bytes: [
                    5, 5, 0, 0, 0, 6, 0, 0, 0, 99, 111, 117, 110, 116, 115, 9, 3, 0, 0, 0, 3, 1, 0,
                    0, 0, 49, 3, 1, 0, 0, 0, 50, 3, 1, 0, 0, 0, 51, 5, 0, 0, 0, 105, 116, 101, 109,
                    115, 9, 2, 0, 0, 0, 5, 2, 0, 0, 0, 4, 0, 0, 0, 110, 97, 109, 101, 2, 1, 0, 0, 0,
                    97, 3, 0, 0, 0, 116, 97, 103, 6, 3, 0, 0, 0, 82, 101, 100, 5, 2, 0, 0, 0, 4, 0,
                    0, 0, 110, 97, 109, 101, 2, 1, 0, 0, 0, 98, 3, 0, 0, 0, 116, 97, 103, 6, 4, 0,
                    0, 0, 66, 108, 117, 101, 5, 0, 0, 0, 110, 111, 116, 101, 115, 8, 9, 2, 0, 0, 0,
                    2, 1, 0, 0, 0, 120, 2, 1, 0, 0, 0, 121, 4, 0, 0, 0, 103, 114, 105, 100, 9, 3, 0,
                    0, 0, 9, 1, 0, 0, 0, 3, 1, 0, 0, 0, 49, 9, 0, 0, 0, 0, 9, 2, 0, 0, 0, 3, 1, 0,
                    0, 0, 50, 3, 1, 0, 0, 0, 51, 4, 0, 0, 0, 114, 111, 119, 115, 9, 1, 0, 0, 0, 5,
                    2, 0, 0, 0, 2, 0, 0, 0, 105, 100, 3, 1, 0, 0, 0, 55, 5, 0, 0, 0, 108, 97, 98,
                    101, 108, 2, 5, 0, 0, 0, 115, 101, 118, 101, 110,
                ],
            },
            {
                name: 'empty-lists-and-none',
                value: {
                    counts: [],
                    items: [],
                    notes: {
                        tag: 'None',
                    },
                    grid: [],
                    rows: [],
                },
                bytes: [
                    5, 5, 0, 0, 0, 6, 0, 0, 0, 99, 111, 117, 110, 116, 115, 9, 0, 0, 0, 0, 5, 0, 0,
                    0, 105, 116, 101, 109, 115, 9, 0, 0, 0, 0, 5, 0, 0, 0, 110, 111, 116, 101, 115,
                    7, 4, 0, 0, 0, 103, 114, 105, 100, 9, 0, 0, 0, 0, 4, 0, 0, 0, 114, 111, 119,
                    115, 9, 0, 0, 0, 0,
                ],
            },
            {
                name: 'option-list-empty',
                value: {
                    counts: [],
                    items: [],
                    notes: {
                        tag: 'Some',
                        value: [],
                    },
                    grid: [],
                    rows: [],
                },
                bytes: [
                    5, 5, 0, 0, 0, 6, 0, 0, 0, 99, 111, 117, 110, 116, 115, 9, 0, 0, 0, 0, 5, 0, 0,
                    0, 105, 116, 101, 109, 115, 9, 0, 0, 0, 0, 5, 0, 0, 0, 110, 111, 116, 101, 115,
                    8, 9, 0, 0, 0, 0, 4, 0, 0, 0, 103, 114, 105, 100, 9, 0, 0, 0, 0, 4, 0, 0, 0,
                    114, 111, 119, 115, 9, 0, 0, 0, 0,
                ],
            },
            {
                name: 'omitted-option-list',
                value: {
                    counts: [],
                    items: [],
                    grid: [],
                    rows: [],
                },
                decoded: {
                    counts: [],
                    items: [],
                    notes: {
                        tag: 'None',
                    },
                    grid: [],
                    rows: [],
                },
                bytes: [
                    5, 5, 0, 0, 0, 6, 0, 0, 0, 99, 111, 117, 110, 116, 115, 9, 0, 0, 0, 0, 5, 0, 0,
                    0, 105, 116, 101, 109, 115, 9, 0, 0, 0, 0, 5, 0, 0, 0, 110, 111, 116, 101, 115,
                    7, 4, 0, 0, 0, 103, 114, 105, 100, 9, 0, 0, 0, 0, 4, 0, 0, 0, 114, 111, 119,
                    115, 9, 0, 0, 0, 0,
                ],
                note: 'An absent Option(List) field decodes as None.',
            },
        ],
        reject: [
            {
                name: 'element-types',
                input: {
                    kind: 'value',
                    value: {
                        counts: [
                            '1',
                            true,
                            {
                                x: 1,
                            },
                        ],
                        items: [],
                        grid: [],
                        rows: [],
                    },
                },
                errors: [
                    { code: 'type', path: ['counts', '1'] },
                    { code: 'type', path: ['counts', '2'] },
                ],
            },
            {
                name: 'non-canonical-elements',
                input: {
                    kind: 'value',
                    value: {
                        counts: ['1', '01', '-0'],
                        items: [],
                        grid: [],
                        rows: [],
                    },
                },
                errors: [
                    { code: 'canonical-integer', path: ['counts', '1'] },
                    { code: 'canonical-integer', path: ['counts', '2'] },
                ],
            },
            {
                name: 'nested-list-errors',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                        items: [],
                        grid: [[1], [true], [2, 'x']],
                        rows: [],
                    },
                },
                errors: [
                    { code: 'type', path: ['grid', '1', '0'] },
                    { code: 'type', path: ['grid', '2', '1'] },
                ],
            },
            {
                name: 'nested-list-given-scalar',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                        items: [],
                        grid: [[1], 2],
                        rows: [],
                    },
                },
                errors: [{ code: 'shape', path: ['grid', '1'] }],
            },
            {
                name: 'u8-range-in-list',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                        items: [],
                        grid: [[256, true]],
                        rows: [],
                    },
                },
                errors: [
                    { code: 'integer-range', path: ['grid', '0', '0'] },
                    { code: 'type', path: ['grid', '0', '1'] },
                ],
            },
            {
                name: 'item-enum-and-unknown',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                        items: [
                            {
                                name: 'a',
                                tag: 'Green',
                            },
                            {
                                name: 'a',
                                tag: 'Red',
                                extra: true,
                            },
                        ],
                        grid: [],
                        rows: [],
                    },
                },
                errors: [
                    { code: 'enum-case', path: ['items', '0', 'tag'] },
                    { code: 'unknown', path: ['items', '1', 'extra'] },
                ],
            },
            {
                name: 'option-list-element',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                        items: [],
                        notes: {
                            tag: 'Some',
                            value: ['x', 3],
                        },
                        grid: [],
                        rows: [],
                    },
                },
                errors: [{ code: 'type', path: ['notes', '1'] }],
            },
            {
                name: 'unknown-record-key',
                input: {
                    kind: 'value',
                    value: {
                        counts: ['1', true],
                        items: [],
                        grid: [],
                        rows: [],
                        extra: true,
                    },
                },
                errors: [
                    { code: 'type', path: ['counts', '1'] },
                    { code: 'unknown', path: ['extra'] },
                ],
            },
            {
                name: 'missing-lists',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                    },
                },
                errors: [
                    { code: 'missing', path: ['items'] },
                    { code: 'missing', path: ['grid'] },
                    { code: 'missing', path: ['rows'] },
                ],
            },
            {
                name: 'list-given-string',
                input: {
                    kind: 'value',
                    value: {
                        counts: 'no',
                        items: [],
                        grid: [],
                        rows: [],
                    },
                },
                errors: [{ code: 'shape', path: ['counts'] }],
            },
            {
                name: 'list-given-record',
                input: {
                    kind: 'value',
                    value: {
                        counts: {
                            '0': '1',
                        },
                        items: [],
                        grid: [],
                        rows: [],
                    },
                },
                errors: [{ code: 'shape', path: ['counts'] }],
            },
        ],
        validatorOnly: [
            {
                name: 'array-hole',
                build: () => ({ counts: ['1', , '3'], items: [], grid: [], rows: [] }),
                errors: [{ code: 'missing', path: ['counts', '1'], expected: 'Int' }],
            },
            {
                name: 'array-extra-key',
                build: () => {
                    const counts = Object.assign(['1'], { zzz: 1, aaa: 2 });
                    return { counts, items: [], grid: [], rows: [] };
                },
                errors: [
                    { code: 'unknown', path: ['counts', 'aaa'], expected: 'no such field' },
                    { code: 'unknown', path: ['counts', 'zzz'], expected: 'no such field' },
                ],
            },
            {
                name: 'array-accessor',
                build: () => {
                    const counts: unknown[] = ['1', '2'];
                    Object.defineProperty(counts, 1, { get: () => '2', enumerable: true });
                    return { counts, items: [], grid: [], rows: [] };
                },
                errors: [{ code: 'shape', path: ['counts', '1'], expected: 'a data property' }],
            },
            {
                name: 'cyclic-grid',
                build: () => {
                    const loop: unknown[] = [];
                    loop.push(loop);
                    return { counts: [], items: [], grid: loop, rows: [] };
                },
                errors: [{ code: 'shape', path: ['grid', '0'], expected: 'a non-cyclic value' }],
            },
            {
                name: 'huge-sparse-array',
                build: () => {
                    const huge: unknown[] = new Array(2 ** 31);
                    huge[0] = '1';
                    return { counts: huge, items: [], grid: [], rows: [] };
                },
                errors: [{ code: 'shape', path: ['counts'], expected: 'a list without holes' }],
            },
            {
                name: 'hostile-proxy',
                build: () => {
                    const proxy = new Proxy([], {
                        getOwnPropertyDescriptor() {
                            throw new Error('trap');
                        },
                        ownKeys() {
                            throw new Error('trap');
                        },
                    });
                    return { counts: proxy, items: [], grid: [], rows: [] };
                },
                errors: [{ code: 'shape', path: [], expected: 'record' }],
            },
        ],
    },
    {
        name: 'unions',
        description:
            'Payload unions: nullary cases, payload arity, payload types, nested lists and options.',
        modules: {
            '/app/Shape.lm': UNION_SHAPE_MODULE,
        },
        root: { path: '/app/Shape.lm', type: 'Shape' },
        accept: [
            {
                name: 'nullary-zed',
                value: {
                    tag: 'Zed',
                },
                bytes: [10, 3, 0, 0, 0, 90, 101, 100, 0, 0, 0, 0],
            },
            {
                name: 'nullary-alpha',
                value: {
                    tag: 'Alpha',
                },
                bytes: [10, 5, 0, 0, 0, 65, 108, 112, 104, 97, 0, 0, 0, 0],
            },
            {
                name: 'nullary-empty-items',
                value: {
                    tag: 'Zed',
                    items: [],
                },
                decoded: {
                    tag: 'Zed',
                },
                bytes: [10, 3, 0, 0, 0, 90, 101, 100, 0, 0, 0, 0],
                note: 'An empty items array on a nullary case normalizes to no items.',
            },
            {
                name: 'circle',
                value: {
                    tag: 'Circle',
                    items: ['5'],
                },
                bytes: [10, 6, 0, 0, 0, 67, 105, 114, 99, 108, 101, 1, 0, 0, 0, 3, 1, 0, 0, 0, 53],
            },
            {
                name: 'rect',
                value: {
                    tag: 'Rect',
                    items: ['2', '3'],
                },
                bytes: [
                    10, 4, 0, 0, 0, 82, 101, 99, 116, 2, 0, 0, 0, 3, 1, 0, 0, 0, 50, 3, 1, 0, 0, 0,
                    51,
                ],
            },
            {
                name: 'labeled',
                value: {
                    tag: 'Labeled',
                    items: [
                        'q',
                        ['1', '2'],
                        {
                            tag: 'Some',
                            value: 'Blue',
                        },
                    ],
                },
                bytes: [
                    10, 7, 0, 0, 0, 76, 97, 98, 101, 108, 101, 100, 3, 0, 0, 0, 2, 1, 0, 0, 0, 113,
                    9, 2, 0, 0, 0, 3, 1, 0, 0, 0, 49, 3, 1, 0, 0, 0, 50, 8, 6, 4, 0, 0, 0, 66, 108,
                    117, 101,
                ],
            },
            {
                name: 'labeled-empty-none',
                value: {
                    tag: 'Labeled',
                    items: [
                        'q',
                        [],
                        {
                            tag: 'None',
                        },
                    ],
                },
                bytes: [
                    10, 7, 0, 0, 0, 76, 97, 98, 101, 108, 101, 100, 3, 0, 0, 0, 2, 1, 0, 0, 0, 113,
                    9, 0, 0, 0, 0, 7,
                ],
            },
        ],
        reject: [
            {
                name: 'unknown-tag',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Nope',
                    },
                },
                errors: [{ code: 'union-tag', path: [] }],
            },
            {
                name: 'nullary-with-payload',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Zed',
                        items: ['1'],
                    },
                },
                errors: [{ code: 'case-arity', path: [] }],
            },
            {
                name: 'payload-without-items',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Circle',
                    },
                },
                errors: [{ code: 'case-arity', path: [] }],
            },
            {
                name: 'too-few-payload-items',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Rect',
                        items: ['1'],
                    },
                },
                errors: [{ code: 'case-arity', path: [] }],
            },
            {
                name: 'too-many-payload-items',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Rect',
                        items: ['1', '2', '3'],
                    },
                },
                errors: [{ code: 'case-arity', path: [] }],
            },
            {
                name: 'given-enum-string',
                input: { kind: 'value', value: 'Zed' },
                errors: [{ code: 'shape', path: [] }],
            },
            {
                name: 'given-list',
                input: { kind: 'value', value: ['Zed'] },
                errors: [{ code: 'shape', path: [] }],
            },
            {
                name: 'payload-types',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Rect',
                        items: [true, 'x'],
                    },
                },
                errors: [
                    { code: 'type', path: ['0'] },
                    { code: 'canonical-integer', path: ['1'] },
                ],
            },
            {
                name: 'labeled-payload-errors',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Labeled',
                        items: [
                            'q',
                            [true],
                            {
                                tag: 'Some',
                                value: 'Green',
                            },
                        ],
                    },
                },
                errors: [
                    { code: 'type', path: ['1', '0'] },
                    { code: 'enum-case', path: ['2'] },
                ],
            },
        ],
        validatorOnly: [
            {
                name: 'unknown-key-on-union',
                build: () => ({ tag: 'Rect', items: ['1', '2'], zzz: 1, aaa: 2 }),
                errors: [
                    { code: 'unknown', path: ['aaa'], expected: 'no such field' },
                    { code: 'unknown', path: ['zzz'], expected: 'no such field' },
                ],
            },
            {
                name: 'union-items-not-list',
                build: () => ({ tag: 'Rect', items: '12' }),
                errors: [{ code: 'shape', path: ['items'], expected: 'list' }],
            },
            {
                name: 'union-accessor-tag',
                build: () => {
                    const value: Record<string, unknown> = { items: [] };
                    Object.defineProperty(value, 'tag', { get: () => 'Zed', enumerable: true });
                    return value;
                },
                errors: [
                    { code: 'union-tag', path: [], expected: 'Alpha|Circle|Labeled|Rect|Zed' },
                ],
            },
        ],
    },
    {
        name: 'crossModuleUnions',
        description: 'Cross-module nominal union and list composition.',
        modules: {
            '/app/Shape.lm': UNION_SHAPE_MODULE_WITH_NEST,
            '/app/Model.lm': SHAPE_MODEL_MODULE,
        },
        root: { path: '/app/Model.lm', type: 'Model' },
        accept: [
            {
                name: 'model-all-kinds',
                value: {
                    counts: ['1', '-2', '3'],
                    notes: {
                        tag: 'Some',
                        value: ['x', 'y'],
                    },
                    shapes: [
                        {
                            tag: 'Zed',
                        },
                        {
                            tag: 'Circle',
                            items: ['5'],
                        },
                        {
                            tag: 'Rect',
                            items: ['2', '3'],
                        },
                        {
                            tag: 'Labeled',
                            items: [
                                'q',
                                ['1', '2'],
                                {
                                    tag: 'Some',
                                    value: 'Blue',
                                },
                            ],
                        },
                        {
                            tag: 'Nest',
                            items: [
                                [
                                    {
                                        tag: 'Dot',
                                    },
                                    {
                                        tag: 'Pair',
                                        items: ['7', '8'],
                                    },
                                ],
                            ],
                        },
                    ],
                    grid: [[1], [], [2, 3]],
                    main: {
                        tag: 'Some',
                        value: {
                            tag: 'Rect',
                            items: ['1', '1'],
                        },
                    },
                },
                bytes: [
                    5, 5, 0, 0, 0, 6, 0, 0, 0, 99, 111, 117, 110, 116, 115, 9, 3, 0, 0, 0, 3, 1, 0,
                    0, 0, 49, 3, 2, 0, 0, 0, 45, 50, 3, 1, 0, 0, 0, 51, 5, 0, 0, 0, 110, 111, 116,
                    101, 115, 8, 9, 2, 0, 0, 0, 2, 1, 0, 0, 0, 120, 2, 1, 0, 0, 0, 121, 6, 0, 0, 0,
                    115, 104, 97, 112, 101, 115, 9, 5, 0, 0, 0, 10, 3, 0, 0, 0, 90, 101, 100, 0, 0,
                    0, 0, 10, 6, 0, 0, 0, 67, 105, 114, 99, 108, 101, 1, 0, 0, 0, 3, 1, 0, 0, 0, 53,
                    10, 4, 0, 0, 0, 82, 101, 99, 116, 2, 0, 0, 0, 3, 1, 0, 0, 0, 50, 3, 1, 0, 0, 0,
                    51, 10, 7, 0, 0, 0, 76, 97, 98, 101, 108, 101, 100, 3, 0, 0, 0, 2, 1, 0, 0, 0,
                    113, 9, 2, 0, 0, 0, 3, 1, 0, 0, 0, 49, 3, 1, 0, 0, 0, 50, 8, 6, 4, 0, 0, 0, 66,
                    108, 117, 101, 10, 4, 0, 0, 0, 78, 101, 115, 116, 1, 0, 0, 0, 9, 2, 0, 0, 0, 10,
                    3, 0, 0, 0, 68, 111, 116, 0, 0, 0, 0, 10, 4, 0, 0, 0, 80, 97, 105, 114, 2, 0, 0,
                    0, 3, 1, 0, 0, 0, 55, 3, 1, 0, 0, 0, 56, 4, 0, 0, 0, 103, 114, 105, 100, 9, 3,
                    0, 0, 0, 9, 1, 0, 0, 0, 3, 1, 0, 0, 0, 49, 9, 0, 0, 0, 0, 9, 2, 0, 0, 0, 3, 1,
                    0, 0, 0, 50, 3, 1, 0, 0, 0, 51, 4, 0, 0, 0, 109, 97, 105, 110, 8, 10, 4, 0, 0,
                    0, 82, 101, 99, 116, 2, 0, 0, 0, 3, 1, 0, 0, 0, 49, 3, 1, 0, 0, 0, 49,
                ],
            },
            {
                name: 'model-empty-lists',
                value: {
                    counts: [],
                    shapes: [],
                    grid: [],
                    main: {
                        tag: 'None',
                    },
                },
                decoded: {
                    counts: [],
                    notes: {
                        tag: 'None',
                    },
                    shapes: [],
                    grid: [],
                    main: {
                        tag: 'None',
                    },
                },
                bytes: [
                    5, 5, 0, 0, 0, 6, 0, 0, 0, 99, 111, 117, 110, 116, 115, 9, 0, 0, 0, 0, 5, 0, 0,
                    0, 110, 111, 116, 101, 115, 7, 6, 0, 0, 0, 115, 104, 97, 112, 101, 115, 9, 0, 0,
                    0, 0, 4, 0, 0, 0, 103, 114, 105, 100, 9, 0, 0, 0, 0, 4, 0, 0, 0, 109, 97, 105,
                    110, 7,
                ],
                note: 'The absent Option(List) notes field becomes None.',
            },
        ],
        reject: [
            {
                name: 'union-tag-in-list',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                        shapes: [
                            {
                                tag: 'Nope',
                            },
                        ],
                        grid: [],
                        main: {
                            tag: 'None',
                        },
                    },
                },
                errors: [{ code: 'union-tag', path: ['shapes', '0'] }],
            },
            {
                name: 'union-arity-and-list',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                        shapes: [
                            {
                                tag: 'Rect',
                                items: ['1'],
                            },
                        ],
                        grid: [],
                        main: {
                            tag: 'None',
                        },
                    },
                },
                errors: [{ code: 'case-arity', path: ['shapes', '0'] }],
            },
            {
                name: 'deep-union-payload',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                        shapes: [
                            {
                                tag: 'Zed',
                            },
                            {
                                tag: 'Zed',
                            },
                            {
                                tag: 'Circle',
                                items: [false],
                            },
                        ],
                        grid: [],
                        main: {
                            tag: 'Some',
                            value: {
                                tag: 'Rect',
                                items: ['1'],
                            },
                        },
                    },
                },
                errors: [
                    { code: 'type', path: ['shapes', '2', '0'] },
                    { code: 'case-arity', path: ['main'] },
                ],
            },
            {
                name: 'nested-union-list',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                        shapes: [
                            {
                                tag: 'Nest',
                                items: [
                                    [
                                        {
                                            tag: 'Dot',
                                        },
                                        {
                                            tag: 'Pair',
                                            items: ['1', true],
                                        },
                                        {
                                            tag: 'Bad',
                                        },
                                    ],
                                ],
                            },
                        ],
                        grid: [],
                        main: {
                            tag: 'None',
                        },
                    },
                },
                errors: [
                    { code: 'type', path: ['shapes', '0', '0', '1', '1'] },
                    { code: 'union-tag', path: ['shapes', '0', '0', '2'] },
                ],
            },
            {
                name: 'unknown-record-key-beside-list',
                input: {
                    kind: 'value',
                    value: {
                        counts: [true],
                        shapes: [],
                        grid: [],
                        main: {
                            tag: 'None',
                        },
                        extra: true,
                    },
                },
                errors: [
                    { code: 'type', path: ['counts', '0'] },
                    { code: 'unknown', path: ['extra'] },
                ],
            },
            {
                name: 'missing-list-field',
                input: {
                    kind: 'value',
                    value: {
                        shapes: [],
                        grid: [],
                        main: {
                            tag: 'None',
                        },
                    },
                },
                errors: [{ code: 'missing', path: ['counts'] }],
            },
            {
                name: 'missing-option-omitted-ok-other-missing',
                input: {
                    kind: 'value',
                    value: {
                        counts: [],
                    },
                },
                errors: [
                    { code: 'missing', path: ['shapes'] },
                    { code: 'missing', path: ['grid'] },
                ],
            },
        ],
        validatorOnly: [
            {
                name: 'cyclic-union',
                build: () => {
                    const union: Record<string, unknown> = { tag: 'Nest' };
                    union.items = [[union]];
                    return { counts: [], shapes: [union], grid: [], main: { tag: 'None' } };
                },
                errors: [
                    {
                        code: 'shape',
                        path: ['shapes', '0', '0', '0'],
                        expected: 'a non-cyclic value',
                    },
                ],
            },
        ],
    },
    {
        name: 'recursiveTree',
        description: 'Recursive union Tree through a list, with deep error paths.',
        modules: {
            '/app/Tree.lm': TREE_MODULE,
        },
        root: { path: '/app/Tree.lm', type: 'Tree' },
        accept: [
            {
                name: 'leaf',
                value: {
                    tag: 'Leaf',
                    items: ['9'],
                },
                bytes: [10, 4, 0, 0, 0, 76, 101, 97, 102, 1, 0, 0, 0, 3, 1, 0, 0, 0, 57],
            },
            {
                name: 'branch',
                value: {
                    tag: 'Branch',
                    items: [
                        [
                            {
                                tag: 'Leaf',
                                items: ['1'],
                            },
                            {
                                tag: 'Branch',
                                items: [[]],
                            },
                            {
                                tag: 'Branch',
                                items: [
                                    [
                                        {
                                            tag: 'Leaf',
                                            items: ['2'],
                                        },
                                        {
                                            tag: 'Branch',
                                            items: [
                                                [
                                                    {
                                                        tag: 'Leaf',
                                                        items: ['3'],
                                                    },
                                                ],
                                            ],
                                        },
                                    ],
                                ],
                            },
                        ],
                    ],
                },
                bytes: [
                    10, 6, 0, 0, 0, 66, 114, 97, 110, 99, 104, 1, 0, 0, 0, 9, 3, 0, 0, 0, 10, 4, 0,
                    0, 0, 76, 101, 97, 102, 1, 0, 0, 0, 3, 1, 0, 0, 0, 49, 10, 6, 0, 0, 0, 66, 114,
                    97, 110, 99, 104, 1, 0, 0, 0, 9, 0, 0, 0, 0, 10, 6, 0, 0, 0, 66, 114, 97, 110,
                    99, 104, 1, 0, 0, 0, 9, 2, 0, 0, 0, 10, 4, 0, 0, 0, 76, 101, 97, 102, 1, 0, 0,
                    0, 3, 1, 0, 0, 0, 50, 10, 6, 0, 0, 0, 66, 114, 97, 110, 99, 104, 1, 0, 0, 0, 9,
                    1, 0, 0, 0, 10, 4, 0, 0, 0, 76, 101, 97, 102, 1, 0, 0, 0, 3, 1, 0, 0, 0, 51,
                ],
            },
        ],
        reject: [
            {
                name: 'deep-leaf-type',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Branch',
                        items: [
                            [
                                {
                                    tag: 'Leaf',
                                    items: ['1'],
                                },
                                {
                                    tag: 'Branch',
                                    items: [
                                        [
                                            {
                                                tag: 'Leaf',
                                                items: [true],
                                            },
                                        ],
                                    ],
                                },
                            ],
                        ],
                    },
                },
                errors: [{ code: 'type', path: ['0', '1', '0', '0', '0'] }],
            },
            {
                name: 'unknown-tag',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Nope',
                    },
                },
                errors: [{ code: 'union-tag', path: [] }],
            },
            {
                name: 'unknown-tag-below-branch',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Branch',
                        items: [
                            [
                                {
                                    tag: 'Branch',
                                    items: [
                                        [
                                            {
                                                tag: 'Nope',
                                            },
                                        ],
                                    ],
                                },
                            ],
                        ],
                    },
                },
                errors: [{ code: 'union-tag', path: ['0', '0', '0', '0'] }],
            },
        ],
        validatorOnly: [
            {
                name: 'cyclic-tree',
                build: () => {
                    const tree: Record<string, unknown> = { tag: 'Branch', items: [[]] };
                    (tree.items as unknown[][] & { 0: unknown[] })[0].push(tree);
                    return tree;
                },
                errors: [{ code: 'shape', path: ['0', '0'], expected: 'a non-cyclic value' }],
            },
            {
                name: 'shared-substructure-is-a-dag',
                build: () => {
                    const leaf = { tag: 'Leaf', items: ['7'] };
                    return { tag: 'Branch', items: [[leaf, { tag: 'Branch', items: [[leaf]] }]] };
                },
                accept: true,
            },
        ],
    },
    {
        name: 'recursiveChain',
        description:
            'Direct recursive union through a payload, including the transport depth limit.',
        modules: {
            '/app/Chain.lm': CHAIN_MODULE,
        },
        root: { path: '/app/Chain.lm', type: 'Chain' },
        laminarHelpers: `fn chainInput(n: Int): Schema.Input {
    if n == 0 { Schema.Input.ICase("End", []) } else {
        Schema.Input.ICase("Link", [Schema.Input.IInteger("1"), chainInput(n - 1)])
    }
}`,
        accept: [
            {
                name: 'two-links',
                value: {
                    tag: 'Link',
                    items: [
                        '1',
                        {
                            tag: 'Link',
                            items: [
                                '2',
                                {
                                    tag: 'End',
                                },
                            ],
                        },
                    ],
                },
                bytes: [
                    10, 4, 0, 0, 0, 76, 105, 110, 107, 2, 0, 0, 0, 3, 1, 0, 0, 0, 49, 10, 4, 0, 0,
                    0, 76, 105, 110, 107, 2, 0, 0, 0, 3, 1, 0, 0, 0, 50, 10, 3, 0, 0, 0, 69, 110,
                    100, 0, 0, 0, 0,
                ],
            },
            {
                name: 'transport-depth-64',
                value: chainValue(64),
                bytes: chain64Bytes(),
                laminarInput: 'chainInput(64)',
                laminarCanonical: 'chainInput(64)',
                note: 'A 64-link chain is the deepest value the transport writer admits.',
            },
        ],
        reject: [
            {
                name: 'deep-arity',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'Link',
                        items: [
                            '1',
                            {
                                tag: 'Link',
                                items: ['2'],
                            },
                        ],
                    },
                },
                errors: [{ code: 'case-arity', path: ['1'] }],
            },
            {
                name: 'transport-depth-65',
                input: { kind: 'value', value: chainValue(65) },
                codecs: ['js'],
                operation: 'encodeInput',
                errors: [{ code: 'transport-depth', path: [], expected: 'nested at most 64 deep' }],
            },
        ],
    },
    {
        name: 'mutualRecursion',
        description: 'Mutually recursive nominal types A and B in one module.',
        modules: {
            '/app/A.lm': PAIR_MODULE,
        },
        root: { path: '/app/A.lm', type: 'A' },
        accept: [
            {
                name: 'mutual',
                value: {
                    tag: 'AMore',
                    items: [
                        {
                            items: [
                                {
                                    tag: 'AEnd',
                                },
                                {
                                    tag: 'AMore',
                                    items: [
                                        {
                                            items: [],
                                            n: '2',
                                        },
                                    ],
                                },
                            ],
                            n: '1',
                        },
                    ],
                },
                bytes: [
                    10, 5, 0, 0, 0, 65, 77, 111, 114, 101, 1, 0, 0, 0, 5, 2, 0, 0, 0, 5, 0, 0, 0,
                    105, 116, 101, 109, 115, 9, 2, 0, 0, 0, 10, 4, 0, 0, 0, 65, 69, 110, 100, 0, 0,
                    0, 0, 10, 5, 0, 0, 0, 65, 77, 111, 114, 101, 1, 0, 0, 0, 5, 2, 0, 0, 0, 5, 0, 0,
                    0, 105, 116, 101, 109, 115, 9, 0, 0, 0, 0, 1, 0, 0, 0, 110, 3, 1, 0, 0, 0, 50,
                    1, 0, 0, 0, 110, 3, 1, 0, 0, 0, 49,
                ],
            },
        ],
        reject: [
            {
                name: 'deep-record-canonical',
                input: {
                    kind: 'value',
                    value: {
                        tag: 'AMore',
                        items: [
                            {
                                items: [],
                                n: '01',
                            },
                        ],
                    },
                },
                errors: [{ code: 'canonical-integer', path: ['0', 'n'] }],
            },
        ],
    },
    {
        name: 'recursiveDoc',
        description:
            'A recursive record holding itself through Option and List, and a cross-module Tree.',
        modules: {
            '/app/Tree.lm': TREE_MODULE,
            '/app/Doc.lm': DOC_MODULE,
        },
        root: { path: '/app/Doc.lm', type: 'Doc' },
        accept: [
            {
                name: 'nested-doc',
                value: {
                    title: 'outer',
                    body: {
                        tag: 'Some',
                        value: {
                            title: 'inner',
                            body: {
                                tag: 'None',
                            },
                            kids: [],
                            tree: {
                                tag: 'Leaf',
                                items: ['0'],
                            },
                        },
                    },
                    kids: [
                        {
                            title: 'b',
                            body: {
                                tag: 'None',
                            },
                            kids: [],
                            tree: {
                                tag: 'Branch',
                                items: [
                                    [
                                        {
                                            tag: 'Leaf',
                                            items: ['5'],
                                        },
                                    ],
                                ],
                            },
                        },
                    ],
                    tree: {
                        tag: 'Branch',
                        items: [
                            [
                                {
                                    tag: 'Leaf',
                                    items: ['1'],
                                },
                            ],
                        ],
                    },
                },
                bytes: [
                    5, 4, 0, 0, 0, 5, 0, 0, 0, 116, 105, 116, 108, 101, 2, 5, 0, 0, 0, 111, 117,
                    116, 101, 114, 4, 0, 0, 0, 98, 111, 100, 121, 8, 5, 4, 0, 0, 0, 5, 0, 0, 0, 116,
                    105, 116, 108, 101, 2, 5, 0, 0, 0, 105, 110, 110, 101, 114, 4, 0, 0, 0, 98, 111,
                    100, 121, 7, 4, 0, 0, 0, 107, 105, 100, 115, 9, 0, 0, 0, 0, 4, 0, 0, 0, 116,
                    114, 101, 101, 10, 4, 0, 0, 0, 76, 101, 97, 102, 1, 0, 0, 0, 3, 1, 0, 0, 0, 48,
                    4, 0, 0, 0, 107, 105, 100, 115, 9, 1, 0, 0, 0, 5, 4, 0, 0, 0, 5, 0, 0, 0, 116,
                    105, 116, 108, 101, 2, 1, 0, 0, 0, 98, 4, 0, 0, 0, 98, 111, 100, 121, 7, 4, 0,
                    0, 0, 107, 105, 100, 115, 9, 0, 0, 0, 0, 4, 0, 0, 0, 116, 114, 101, 101, 10, 6,
                    0, 0, 0, 66, 114, 97, 110, 99, 104, 1, 0, 0, 0, 9, 1, 0, 0, 0, 10, 4, 0, 0, 0,
                    76, 101, 97, 102, 1, 0, 0, 0, 3, 1, 0, 0, 0, 53, 4, 0, 0, 0, 116, 114, 101, 101,
                    10, 6, 0, 0, 0, 66, 114, 97, 110, 99, 104, 1, 0, 0, 0, 9, 1, 0, 0, 0, 10, 4, 0,
                    0, 0, 76, 101, 97, 102, 1, 0, 0, 0, 3, 1, 0, 0, 0, 49,
                ],
            },
        ],
        reject: [
            {
                name: 'body-field-type',
                input: {
                    kind: 'value',
                    value: {
                        title: 'outer',
                        body: {
                            tag: 'Some',
                            value: {
                                title: true,
                                body: {
                                    tag: 'None',
                                },
                                kids: [],
                                tree: {
                                    tag: 'Leaf',
                                    items: ['0'],
                                },
                            },
                        },
                        kids: [],
                        tree: {
                            tag: 'Leaf',
                            items: ['0'],
                        },
                    },
                },
                errors: [{ code: 'type', path: ['body', 'title'] }],
            },
        ],
    },
    {
        name: 'recursiveForest',
        description: 'A nominal wrapper around List(Tree) across modules.',
        modules: {
            '/app/Tree.lm': TREE_MODULE,
            '/app/Forest.lm': FOREST_MODULE,
        },
        root: { path: '/app/Forest.lm', type: 'Forest' },
        accept: [
            {
                name: 'forest',
                value: [
                    {
                        tag: 'Leaf',
                        items: ['1'],
                    },
                    {
                        tag: 'Branch',
                        items: [
                            [
                                {
                                    tag: 'Leaf',
                                    items: ['2'],
                                },
                            ],
                        ],
                    },
                ],
                bytes: [
                    9, 2, 0, 0, 0, 10, 4, 0, 0, 0, 76, 101, 97, 102, 1, 0, 0, 0, 3, 1, 0, 0, 0, 49,
                    10, 6, 0, 0, 0, 66, 114, 97, 110, 99, 104, 1, 0, 0, 0, 9, 1, 0, 0, 0, 10, 4, 0,
                    0, 0, 76, 101, 97, 102, 1, 0, 0, 0, 3, 1, 0, 0, 0, 50,
                ],
            },
        ],
        reject: [
            {
                name: 'tree-element-error',
                input: {
                    kind: 'value',
                    value: [
                        {
                            tag: 'Leaf',
                            items: [false],
                        },
                    ],
                },
                errors: [{ code: 'type', path: ['0', '0'] }],
            },
        ],
    },
    {
        name: 'wireConversion',
        description:
            'A wire conversion names PublicWire; conversion errors belong to the Laminar codec.',
        modules: {
            '/app/PublicWire.lm': PUBLIC_WIRE_MODULE,
            '/app/Token.lm': TOKEN_WIRE_MODULE,
        },
        root: { path: '/app/Token.lm', type: 'Token' },
        accept: [
            {
                name: 'positive-token',
                value: {
                    n: 6,
                },
                bytes: [5, 1, 0, 0, 0, 1, 0, 0, 0, 110, 3, 1, 0, 0, 0, 54],
            },
        ],
        reject: [
            {
                name: 'zero-token-laminar-conversion',
                input: {
                    kind: 'value',
                    value: {
                        n: 0,
                    },
                },
                codecs: ['laminar'],
                errors: [{ code: 'zero-token', path: [], expected: 'a positive token' }],
            },
            {
                name: 'u8-overflow',
                input: {
                    kind: 'value',
                    value: {
                        n: 256,
                    },
                },
                errors: [{ code: 'integer-range', path: ['n'] }],
            },
        ],
    },
    {
        name: 'crossModuleNominal',
        description:
            'Cross-module nominal references and a same-file alias, imported under a module alias.',
        modules: {
            '/app/Inner.lm': CROSS_INNER_MODULE,
            '/app/Settings.lm': CROSS_OUTER_MODULE,
        },
        root: { path: '/app/Settings.lm', type: 'Settings', alias: 'Config' },
        accept: [
            {
                name: 'nested-nominals',
                value: {
                    inner: {
                        n: 9,
                    },
                    other: {
                        n: 4,
                    },
                    local: {
                        inner: {
                            n: 7,
                        },
                    },
                    title: 'Aliased',
                },
                bytes: [
                    5, 4, 0, 0, 0, 5, 0, 0, 0, 105, 110, 110, 101, 114, 5, 1, 0, 0, 0, 1, 0, 0, 0,
                    110, 3, 1, 0, 0, 0, 57, 5, 0, 0, 0, 111, 116, 104, 101, 114, 5, 1, 0, 0, 0, 1,
                    0, 0, 0, 110, 3, 1, 0, 0, 0, 52, 5, 0, 0, 0, 108, 111, 99, 97, 108, 5, 1, 0, 0,
                    0, 5, 0, 0, 0, 105, 110, 110, 101, 114, 5, 1, 0, 0, 0, 1, 0, 0, 0, 110, 3, 1, 0,
                    0, 0, 55, 5, 0, 0, 0, 116, 105, 116, 108, 101, 2, 7, 0, 0, 0, 65, 108, 105, 97,
                    115, 101, 100,
                ],
            },
        ],
        reject: [
            {
                name: 'alias-range',
                input: {
                    kind: 'value',
                    value: {
                        inner: {
                            n: 9,
                        },
                        other: {
                            n: 256,
                        },
                        local: {
                            inner: {
                                n: 7,
                            },
                        },
                        title: 'x',
                    },
                },
                errors: [{ code: 'integer-range', path: ['other', 'n'] }],
            },
            {
                name: 'local-nested-error',
                input: {
                    kind: 'value',
                    value: {
                        inner: {
                            n: 9,
                        },
                        other: {
                            n: 4,
                        },
                        local: {
                            inner: {
                                n: true,
                            },
                        },
                        title: 'x',
                    },
                },
                errors: [{ code: 'type', path: ['local', 'inner', 'n'] }],
            },
            {
                name: 'missing-title',
                input: {
                    kind: 'value',
                    value: {
                        inner: {
                            n: 9,
                        },
                        other: {
                            n: 4,
                        },
                        local: {
                            inner: {
                                n: 7,
                            },
                        },
                    },
                },
                errors: [{ code: 'missing', path: ['title'] }],
            },
        ],
    },
];

export const compilationCases: readonly CompilationCase[] = [
    {
        name: 'reject-record-self-cycle',
        source: 'type T = {next: T}\nimpl T { derive schema }\n1',
        requiredCodes: ['schema-cycle'],
        messageContains: ['ends the recursion'],
    },
    {
        name: 'reject-union-self-cycle',
        source: 'type T = [Node(T)]\nimpl T { derive schema }\n1',
        requiredCodes: ['schema-cycle'],
    },
    {
        name: 'reject-union-two-payload-self-cycle',
        source: 'type T = [Node(T, T)]\nimpl T { derive schema }\n1',
        requiredCodes: ['schema-cycle'],
    },
    {
        name: 'reject-mutual-union-record-cycle',
        source: 'type A = [Wrap(B)]\ntype B = {a: A}\nimpl A { derive schema }\nimpl B { derive schema }\n1',
        requiredCodes: ['schema-cycle'],
    },
    {
        name: 'reject-mutual-record-cycle',
        source: 'type A = {b: B}\ntype B = {a: A}\nimpl A { derive schema }\nimpl B { derive schema }\n1',
        requiredCodes: ['schema-cycle'],
    },
    {
        name: 'reject-function-field',
        source: 'type S = {callback: () ={![]}> Int}\nimpl S { derive schema }\n1',
        requiredCodes: ['schema-unsupported'],
        messageContains: ['function or lens'],
    },
    {
        name: 'reject-structural-union-field',
        source: 'type S = {x: [A, B(Int)]}\nimpl S { derive schema }\n1',
        requiredCodes: ['schema-unsupported'],
        messageContains: ['a structural union', 'declare a nominal type'],
    },
    {
        name: 'reject-structural-union-list',
        source: 'type S = {x: List([A, B])}\nimpl S { derive schema }\n1',
        requiredCodes: ['schema-unsupported'],
        messageContains: ['a structural union'],
    },
    {
        name: 'reject-structural-union-payload',
        source: 'type S = [P([A, B])]\nimpl S { derive schema }\n1',
        requiredCodes: ['schema-unsupported'],
        messageContains: ['`P.0`'],
    },
    {
        name: 'reject-vector',
        source: 'type S = {x: Vector(U8)}\nimpl S { derive schema }\n1',
        requiredCodes: ['schema-unsupported'],
        messageContains: ['Vector'],
    },
    {
        name: 'reject-list-wrong-arity',
        source: 'type S = {x: List(Int, Int)}\nimpl S { derive schema }\n1',
        requiredCodes: ['schema-unsupported'],
    },
    {
        name: 'reject-missing-permission-payload',
        source: 'type Inner = {n: Int}\ntype S = [P(Inner)]\nimpl S { derive schema }\n1',
        requiredCodes: ['schema-missing-permission'],
    },
    {
        name: 'reject-missing-permission-list',
        source: 'type Inner = {n: Int}\ntype S = {xs: List(Inner)}\nimpl S { derive schema }\n1',
        requiredCodes: ['schema-missing-permission'],
    },
    {
        name: 'reject-list-default',
        source: 'type S = {xs: List(Int) = []}\nimpl S { derive schema }\n1',
        requiredCodes: ['schema-default-unsupported'],
    },
    {
        name: 'reject-union-default',
        source: 'type U = [A, B(Int)]\nimpl U { derive schema }\ntype S = {u: U = U.A}\nimpl S { derive schema }\n1',
        requiredCodes: ['schema-default-unsupported'],
    },
    {
        name: 'reject-imported-nominal-default',
        source: 'import X\n1',
        modules: {
            '/app/E.lm': 'type E = [A, B]\nimpl E { derive schema }\n',
            '/app/X.lm': 'import E\ntype opaque X = {e: E = E.A}\nimpl X { derive schema }\n',
        },
        requiredCodes: ['schema-default-unsupported'],
    },
    {
        name: 'reject-wrong-default-literal',
        source: 'type Settings = {enabled: Bool = 5}\nimpl Settings { derive schema }\n1',
        requiredCodes: ['schema-default-unsupported'],
    },
    {
        name: 'reject-wire-non-nominal',
        source: 'type opaque Token = Int\nimpl Token { derive schema { wire Int } }\n1',
        requiredCodes: ['schema-wire'],
    },
    {
        name: 'reject-linear-type',
        source: 'type linear S = Int\nimpl S { derive schema }\n1',
        requiredCodes: ['invalid-derive'],
    },
    {
        name: 'reject-pure-mode',
        source: 'type S = Int\nimpl S { derive schema }\n1',
        pure: true,
        requiredCodes: ['pure-syntax'],
    },
    {
        name: 'reject-opaque-representation',
        source: 'import Settings\nSettings.{title: "x"}',
        modules: {
            '/app/Settings.lm':
                'type opaque Settings = {title: String}\nimpl Settings { derive schema }\n',
        },
        requiredCodes: ['opaque-representation'],
    },
    {
        name: 'reject-missing-permission-module',
        source: 'import Settings\n1',
        modules: {
            '/app/Other.lm':
                'type opaque Other = Int\nimpl Other { fn valueOf(value: Other): Int { let Other.(x) = value\n x } }\n',
            '/app/Settings.lm':
                'import Other\ntype opaque Settings = {other: Other}\nimpl Settings { derive schema }\n',
        },
        requiredCodes: ['schema-missing-permission'],
    },
    {
        name: 'reject-schema-member-collision',
        source: 'type Settings = Int\nimpl Settings {\n    derive schema\n    fn schema(): Int { 1 }\n}',
        requiredCodes: ['schema-member-collision'],
    },
    {
        name: 'accept-productive-list-cycle',
        source: 'type T = {children: List(T)}\nimpl T { derive schema }\n1',
        requiredCodes: [],
    },
    {
        name: 'accept-productive-union-cycle',
        source: 'type T = [Leaf, Node(T, T)]\nimpl T { derive schema }\n1',
        requiredCodes: [],
    },
    {
        name: 'accept-productive-option-cycle',
        source: 'type T = {next: Option(T)}\nimpl T { derive schema }\n1',
        requiredCodes: [],
    },
    {
        name: 'accept-productive-mutual-cycle',
        source: 'type A = [Leaf, Many(List(B))]\ntype B = {a: A}\nimpl A { derive schema }\nimpl B { derive schema }\n1',
        requiredCodes: [],
    },
];
