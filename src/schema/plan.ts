// Target-neutral schema rule planner (docs/plans/schema-spec-unification.md, phase 4).
//
// Rules are data, not strings: this module holds the one definition of Input tags and the
// binary transport layout, error codes and expected text, scalar integer/float rules, defaults,
// option/record/list/union conventions and limits, and computes a `SchemaPlan` for one published
// root type. A plan is a finite expanded node tree (with the shared nominal-closure/back-edge
// labels) whose nodes carry their validation and encoding operations and normalized defaults.
// Emitters render plans; they do not decide rules. Nothing here imports an emitter or produces
// source text.
import {
    expandSchemaSpecWith,
    portableDefault,
    schemaTransportVersion,
    type CheckedSchema,
    type ExpandedCaseInput,
    type ExpandedFieldInput,
    type PortableSchemaDefault,
    type SchemaEnumCase,
    type SchemaEnumSpec,
    type SchemaListSpec,
    type SchemaNominalSpec,
    type SchemaOptionSpec,
    type SchemaRecordSpec,
    type SchemaScalarSpec,
    type SchemaUnionSpec,
    type Scalar,
} from './spec.ts';

export { portableDefault, schemaTransportVersion };
export type { PortableSchemaDefault };

// ---- Input tags and binary transport layout ------------------------------------------------

/**
 * One portable `Schema.Input` node. The constructor name is the Laminar algebra's constructor,
 * and `tag` is both its position in that algebra and its canonical binary transport tag.
 */
export type InputTagSpec = {
    /** Laminar `Schema.Input` constructor name. */
    readonly constructor: string;
    /** Canonical binary transport tag. */
    readonly tag: number;
};

export const schemaInputTags = {
    bool: { constructor: 'IBool', tag: 1 },
    string: { constructor: 'IString', tag: 2 },
    integer: { constructor: 'IInteger', tag: 3 },
    float: { constructor: 'IFloat', tag: 4 },
    record: { constructor: 'IRecord', tag: 5 },
    enum: { constructor: 'IEnum', tag: 6 },
    none: { constructor: 'INone', tag: 7 },
    some: { constructor: 'ISome', tag: 8 },
    list: { constructor: 'IList', tag: 9 },
    case: { constructor: 'ICase', tag: 10 },
} as const satisfies Record<string, InputTagSpec>;

export type InputTagName = keyof typeof schemaInputTags;
export type InputTagKind = InputTagName;

/** Tags in wire order (1 through 10), for a reader or table-driven interpreter. */
export const schemaInputTagsInOrder: readonly (InputTagSpec & {
    readonly kind: InputTagKind;
})[] = [
    { kind: 'bool', ...schemaInputTags.bool },
    { kind: 'string', ...schemaInputTags.string },
    { kind: 'integer', ...schemaInputTags.integer },
    { kind: 'float', ...schemaInputTags.float },
    { kind: 'record', ...schemaInputTags.record },
    { kind: 'enum', ...schemaInputTags.enum },
    { kind: 'none', ...schemaInputTags.none },
    { kind: 'some', ...schemaInputTags.some },
    { kind: 'list', ...schemaInputTags.list },
    { kind: 'case', ...schemaInputTags.case },
];

/** Shared limits: list/entry bounds and the canonical transport's byte and nesting bounds. */
export const schemaLimits = {
    /** Longest array accepted by the external validator. */
    maxListLength: 1048576,
    /** Largest record/list/payload count accepted by the transport reader. */
    maxTransportEntries: 1048576,
    /** Largest canonical binary Input byte string accepted or written. */
    maxTransportBytes: 1048576,
    /** Deepest value nesting accepted or written by the transport. */
    maxTransportDepth: 64,
} as const;

export const schemaTransportEncodings = {
    byteOrder: 'little-endian',
    text: 'utf-8',
    textLength: 'u32-little-endian',
    integerText: 'canonical-base-10',
    float: 'ieee754-binary64',
    floatByteOrder: 'little-endian',
    floatBytes: 8,
    recordFields: 'declaration-order',
    unionCaseIdentity: 'case-name',
} as const;

/** One step of a tag's canonical binary payload. */
export type TransportStep =
    | { readonly step: 'tag' }
    | {
          readonly step: 'bool-byte';
          readonly falseValue: 0;
          readonly trueValue: 1;
      }
    | {
          readonly step: 'text';
          readonly encoding: 'utf-8';
          readonly length: 'u32-little-endian';
          readonly meaning: 'string' | 'canonical-integer' | 'case-name' | 'record-key';
      }
    | {
          readonly step: 'binary64';
          readonly byteOrder: 'little-endian';
          readonly bytes: 8;
          readonly finiteOnly: true;
      }
    | {
          readonly step: 'u32-count';
          readonly meaning: 'entry-count' | 'element-count' | 'payload-count';
      }
    | {
          readonly step: 'value';
          readonly meaning: 'some-inner' | 'record-value' | 'list-item' | 'payload-item';
      }
    | {
          readonly step: 'repeat';
          readonly count: 'entry-count' | 'element-count' | 'payload-count';
          readonly body: readonly TransportStep[];
      };

const textStep = (
    meaning: 'string' | 'canonical-integer' | 'case-name' | 'record-key',
): TransportStep => ({
    step: 'text',
    encoding: schemaTransportEncodings.text,
    length: schemaTransportEncodings.textLength,
    meaning,
});

/**
 * The canonical binary layout of each Input tag: a tag byte, then its payload. Records are a
 * u32 count of (key text, value) pairs in schema order; lists a u32 count of values; a case its
 * name text, a u32 payload count, then the payload values.
 */
export const schemaTransportLayout: Readonly<Record<InputTagName, readonly TransportStep[]>> = {
    bool: [{ step: 'tag' }, { step: 'bool-byte', falseValue: 0, trueValue: 1 }],
    string: [{ step: 'tag' }, textStep('string')],
    integer: [{ step: 'tag' }, textStep('canonical-integer')],
    float: [
        { step: 'tag' },
        {
            step: 'binary64',
            byteOrder: schemaTransportEncodings.floatByteOrder,
            bytes: schemaTransportEncodings.floatBytes,
            finiteOnly: true,
        },
    ],
    record: [
        { step: 'tag' },
        { step: 'u32-count', meaning: 'entry-count' },
        {
            step: 'repeat',
            count: 'entry-count',
            body: [textStep('record-key'), { step: 'value', meaning: 'record-value' }],
        },
    ],
    enum: [{ step: 'tag' }, textStep('case-name')],
    none: [{ step: 'tag' }],
    some: [{ step: 'tag' }, { step: 'value', meaning: 'some-inner' }],
    list: [
        { step: 'tag' },
        { step: 'u32-count', meaning: 'element-count' },
        {
            step: 'repeat',
            count: 'element-count',
            body: [{ step: 'value', meaning: 'list-item' }],
        },
    ],
    case: [
        { step: 'tag' },
        textStep('case-name'),
        { step: 'u32-count', meaning: 'payload-count' },
        {
            step: 'repeat',
            count: 'payload-count',
            body: [{ step: 'value', meaning: 'payload-item' }],
        },
    ],
};

// ---- Error codes and expected text ---------------------------------------------------------

export const schemaErrorCodes = {
    shape: 'shape',
    type: 'type',
    missing: 'missing',
    duplicate: 'duplicate',
    unknown: 'unknown',
    canonicalInteger: 'canonical-integer',
    enumCase: 'enum-case',
    optionTag: 'option-tag',
    integerRange: 'integer-range',
    nonFinite: 'non-finite',
    unionTag: 'union-tag',
    caseArity: 'case-arity',
    transportTruncated: 'transport-truncated',
    transportTrailing: 'transport-trailing',
    transportTag: 'transport-tag',
    transportDepth: 'transport-depth',
    transportMalformed: 'transport-malformed',
    transportTooLarge: 'transport-too-large',
} as const;

export type SchemaErrorCode = (typeof schemaErrorCodes)[keyof typeof schemaErrorCodes];

/** One validation error's stable code and presentation text. */
export type SchemaErrorSpec = {
    readonly code: SchemaErrorCode;
    readonly expected: string;
};

/**
 * Expected shape text shared by both codecs. Scalars use their own name, nominal slots use the
 * canonical type name (see `PlanNode.expected`), and enum/union cases are joined by `|`.
 */
export const schemaExpectedText = {
    nonFinite: 'a finite value',
    canonicalInteger: 'canonical base-10 text',
    integerRange: 'value out of range',
    optionTag: 'None or Some',
    unknownField: 'no such field',
    dataProperty: 'a data property',
    nonCyclic: 'a non-cyclic value',
    listWithoutHoles: 'a list without holes',
    transport: {
        moreBytes: 'more bytes',
        u32Length: 'a 4-byte length',
        floatBytes: '8 float bytes',
        validUtf8: 'valid UTF-8',
        completeString: 'a complete string',
        boolByte: '0 or 1',
        finiteFloat: 'a finite binary64 value',
        boundedRecord: 'a bounded record',
        boundedList: 'a bounded list',
        boundedPayload: 'a bounded payload',
        depth: `nested at most ${schemaLimits.maxTransportDepth} deep`,
        tag: `an Input tag 1 through ${schemaInputTags.case.tag}`,
        bytes: `at most ${schemaLimits.maxTransportBytes} bytes`,
        noTrailing: 'no trailing bytes',
        wellFormedBytes: 'well-formed transport bytes',
        canonicalValue: 'a canonical value',
    },
} as const;

/** The structural kind text used for a node's own shape/type failures (never a nominal name). */
export const schemaKindExpected = {
    bool: 'Bool',
    string: 'String',
    float: 'Float',
    integer: 'integer',
    record: 'record',
    enum: 'enum',
    option: 'option',
    list: 'list',
    union: 'union',
} as const;

/** Scalar expected text is the scalar's source name. */
export const schemaScalarExpected: Readonly<Record<Scalar, string>> = {
    Bool: 'Bool',
    String: 'String',
    U8: 'U8',
    U32: 'U32',
    Int: 'Int',
    U64: 'U64',
    Float: 'Float',
};

// ---- Scalar rules --------------------------------------------------------------------------

export type IntegerScalar = 'U8' | 'U32' | 'Int' | 'U64';
export type IntegerPolicy = 'default' | 'exact';
export type IntegerRange = { readonly min: string; readonly max: string };

export type CanonicalIntegerRule = {
    /** Canonical base-10 text pattern; rejects leading `+`, leading zeros and negative zero. */
    readonly pattern: string;
    readonly signed: boolean;
    readonly allowLeadingZeros: false;
    readonly allowNegativeZero: false;
};

export type IntegerScalarRule = {
    readonly scalar: IntegerScalar;
    readonly signed: boolean;
    readonly canonical: CanonicalIntegerRule;
    /** External JavaScript representation: a number for U8/U32, canonical decimal text otherwise. */
    readonly external: 'number' | 'text';
    /** Transport representation: always canonical decimal text. */
    readonly transport: 'canonical-base-10';
    /** Inherent bounds; for `Int` this is the exact 64-bit range (see `policies`). */
    readonly bounds: IntegerRange;
    /** `Int`'s admitted domain depends on the program integer policy. */
    readonly policies?: Readonly<Record<IntegerPolicy, IntegerRange>>;
};

const signedCanonical = '^(?:0|-?[1-9][0-9]*)$';
const unsignedCanonical = '^(?:0|[1-9][0-9]*)$';

export const schemaIntegerRules: Readonly<Record<IntegerScalar, IntegerScalarRule>> = {
    Int: {
        scalar: 'Int',
        signed: true,
        canonical: {
            pattern: signedCanonical,
            signed: true,
            allowLeadingZeros: false,
            allowNegativeZero: false,
        },
        external: 'text',
        transport: 'canonical-base-10',
        bounds: { min: '-9223372036854775808', max: '9223372036854775807' },
        policies: {
            default: { min: '-9007199254740991', max: '9007199254740991' },
            exact: { min: '-9223372036854775808', max: '9223372036854775807' },
        },
    },
    U8: {
        scalar: 'U8',
        signed: false,
        canonical: {
            pattern: unsignedCanonical,
            signed: false,
            allowLeadingZeros: false,
            allowNegativeZero: false,
        },
        external: 'number',
        transport: 'canonical-base-10',
        bounds: { min: '0', max: '255' },
    },
    U32: {
        scalar: 'U32',
        signed: false,
        canonical: {
            pattern: unsignedCanonical,
            signed: false,
            allowLeadingZeros: false,
            allowNegativeZero: false,
        },
        external: 'number',
        transport: 'canonical-base-10',
        bounds: { min: '0', max: '4294967295' },
    },
    U64: {
        scalar: 'U64',
        signed: false,
        canonical: {
            pattern: unsignedCanonical,
            signed: false,
            allowLeadingZeros: false,
            allowNegativeZero: false,
        },
        external: 'text',
        transport: 'canonical-base-10',
        bounds: { min: '0', max: '18446744073709551615' },
    },
};

/** Bounds for an integer scalar under a program's integer policy. */
export function integerBounds(
    scalar: IntegerScalar,
    ints: IntegerPolicy = 'default',
): IntegerRange {
    const rule = schemaIntegerRules[scalar];
    return rule.policies?.[ints] ?? rule.bounds;
}

/** Whether canonical integer text is canonical for the scalar and within its admitted range. */
export function integerInRange(
    text: string,
    scalar: IntegerScalar,
    ints: IntegerPolicy = 'default',
): boolean {
    const rule = schemaIntegerRules[scalar];
    if (!new RegExp(rule.canonical.pattern, 'u').test(text)) return false;
    const bounds = integerBounds(scalar, ints);
    const value = BigInt(text);
    return value >= BigInt(bounds.min) && value <= BigInt(bounds.max);
}

export type FloatRule = {
    readonly scalar: 'Float';
    readonly external: 'number';
    readonly finite: true;
    readonly preservesSignedZero: true;
    /** Default `-0.0` is carried in portable/JSON data as this marker. */
    readonly signedZeroMarker: '-0';
    readonly transport: {
        readonly tag: number;
        readonly encoding: 'ieee754-binary64';
        readonly byteOrder: 'little-endian';
        readonly bytes: 8;
    };
};

export const schemaFloatRules: FloatRule = {
    scalar: 'Float',
    external: 'number',
    finite: true,
    preservesSignedZero: true,
    signedZeroMarker: '-0',
    transport: {
        tag: schemaInputTags.float.tag,
        encoding: schemaTransportEncodings.float,
        byteOrder: schemaTransportEncodings.floatByteOrder,
        bytes: schemaTransportEncodings.floatBytes,
    },
};

export type ScalarRule = {
    readonly scalar: Scalar;
    readonly external: 'boolean' | 'string' | 'number' | 'text';
    readonly inputTag: InputTagName;
    readonly transportTag: number;
    readonly integer?: IntegerScalarRule;
    readonly float?: FloatRule;
};

export const schemaScalarRules: Readonly<Record<Scalar, ScalarRule>> = {
    Bool: {
        scalar: 'Bool',
        external: 'boolean',
        inputTag: 'bool',
        transportTag: schemaInputTags.bool.tag,
    },
    String: {
        scalar: 'String',
        external: 'string',
        inputTag: 'string',
        transportTag: schemaInputTags.string.tag,
    },
    U8: {
        scalar: 'U8',
        external: 'number',
        inputTag: 'integer',
        transportTag: schemaInputTags.integer.tag,
        integer: schemaIntegerRules.U8,
    },
    U32: {
        scalar: 'U32',
        external: 'number',
        inputTag: 'integer',
        transportTag: schemaInputTags.integer.tag,
        integer: schemaIntegerRules.U32,
    },
    Int: {
        scalar: 'Int',
        external: 'text',
        inputTag: 'integer',
        transportTag: schemaInputTags.integer.tag,
        integer: schemaIntegerRules.Int,
    },
    U64: {
        scalar: 'U64',
        external: 'text',
        inputTag: 'integer',
        transportTag: schemaInputTags.integer.tag,
        integer: schemaIntegerRules.U64,
    },
    Float: {
        scalar: 'Float',
        external: 'number',
        inputTag: 'float',
        transportTag: schemaInputTags.float.tag,
        float: schemaFloatRules,
    },
};

// ---- Option / record / list / union / enum / default conventions ---------------------------

export const schemaConventions = {
    option: {
        externalTagKey: 'tag',
        externalValueKey: 'value',
        tags: { none: 'None', some: 'Some' },
        /** An omitted option field decodes as None (unless a declared default overrides it). */
        absentField: 'none',
        extraKeys: 'sorted-reject',
        accessors: 'reject',
    },
    record: {
        external: 'plain-object',
        keyOrder: 'declaration',
        /** Omitted keys use a declared default, become None for options, else fail. */
        missing: 'default-or-option-none-or-error',
        unknownKeys: 'sorted-reject-after-field-errors',
        duplicateKeys: 'reject-on-input',
        propertyAccess: 'own-data-descriptor',
        prototypeKeys: 'own-data',
        transportFieldOrder: schemaTransportEncodings.recordFields,
    },
    list: {
        external: 'array',
        itemPath: 'string-index',
        holes: 'reject',
        accessors: 'reject',
        extraKeys: 'sorted-reject',
        errors: 'collect-all',
        maxLength: schemaLimits.maxListLength,
    },
    union: {
        external: 'tagged-items-object',
        tagKey: 'tag',
        itemsKey: 'items',
        caseOrder: 'code-point-sorted',
        payload: 'positional',
        nullaryItems: 'absent-on-output-empty-accepted-on-input',
        payloadPath: 'string-index',
        arity: 'exact',
        errors: 'collect-all',
        /** Suffix of a `case-arity` error's expected text after the payload count. */
        arityExpectedSuffix: ' values',
    },
    enum: {
        external: 'case-name-string',
        caseOrder: 'declaration',
        transportIdentity: schemaTransportEncodings.unionCaseIdentity,
    },
    nominal: {
        /** A missing/duplicated nominal-typed slot names its canonical type, not its inlined kind. */
        slotExpectedText: 'canonical-type-name',
        recursion: 'first-expansion-inlined-back-edge-reference',
    },
    errorPath: {
        root: '',
        separator: '.',
        itemIndex: 'decimal-string',
    },
    defaults: {
        /** Float defaults keep signed zero as the `-0` portable marker. */
        signedZeroMarker: schemaFloatRules.signedZeroMarker,
        /** U8/U32 defaults are numbers externally; Int/U64 stay canonical text. */
        externalNumbers: ['U8', 'U32'] as readonly IntegerScalar[],
        externalText: ['Int', 'U64'] as readonly IntegerScalar[],
        recordFields: 'sorted-by-key',
        option: { none: { tag: 'None' }, some: { tag: 'Some', valueKey: 'value' } },
    },
} as const;

// ---- Plan node operations ------------------------------------------------------------------

export type PlanNominalMeta = {
    readonly identity: string;
    readonly name: string;
};

type PlanBase = {
    /** Identities of back-edges whose expansion this node is, in encounter order. */
    rec?: string[];
    /** The outermost nominal wrapper expanded at this node, if any. */
    nominal?: PlanNominalMeta;
};

export type ScalarValidation =
    | {
          readonly op: 'bool';
          readonly externalType: 'boolean';
          readonly typeError: SchemaErrorSpec;
      }
    | {
          readonly op: 'string';
          readonly externalType: 'string';
          readonly typeError: SchemaErrorSpec;
      }
    | {
          readonly op: 'float';
          readonly externalType: 'number';
          readonly finite: true;
          readonly preservesSignedZero: true;
          readonly typeError: SchemaErrorSpec;
          readonly finiteError: SchemaErrorSpec;
      }
    | {
          readonly op: 'integer';
          readonly scalar: IntegerScalar;
          readonly externalType: 'number' | 'text';
          readonly canonical: CanonicalIntegerRule;
          readonly bounds: IntegerRange;
          readonly errors: {
              readonly type: SchemaErrorSpec;
              readonly canonical: SchemaErrorSpec;
              readonly range: SchemaErrorSpec;
          };
      };

export type ScalarEncoding = {
    readonly op: 'scalar';
    readonly inputTag: 'bool' | 'string' | 'integer' | 'float';
    readonly inputConstructor: string;
    readonly transportTag: number;
    /** Present for integer scalars: how the typed value becomes canonical Input text. */
    readonly integerText?: 'number-to-decimal' | 'canonical-text';
};

export type PlanScalar = PlanBase & {
    readonly kind: 'scalar';
    readonly name: Scalar;
    /** Slot expected text: scalar name, overridden by a nominal wrapper. */
    readonly expected: string;
    /** Structural expected text used by the scalar's own failures. */
    readonly kindExpected: string;
    readonly validation: ScalarValidation;
    readonly encoding: ScalarEncoding;
};

export type PlanEnum = PlanBase & {
    readonly kind: 'enum';
    readonly cases: readonly SchemaEnumCase[];
    readonly expected: string;
    readonly kindExpected: string;
    readonly validation: {
        readonly op: 'enum';
        /** External value type failure: an enum's external form is a case-name string. */
        readonly typeError: SchemaErrorSpec;
        readonly shapeError: SchemaErrorSpec;
        readonly caseError: SchemaErrorSpec;
    };
    readonly encoding: {
        readonly op: 'enum';
        readonly inputTag: 'enum';
        readonly inputConstructor: string;
        readonly transportTag: number;
    };
};

export type PlanOption = PlanBase & {
    readonly kind: 'option';
    readonly inner: PlanNode;
    readonly expected: string;
    readonly kindExpected: string;
    readonly validation: {
        readonly op: 'option';
        readonly tags: { readonly none: string; readonly some: string };
        readonly tagError: SchemaErrorSpec;
        readonly shapeError: SchemaErrorSpec;
        readonly accessorError: SchemaErrorSpec;
        readonly unknownKeyError: SchemaErrorSpec;
        readonly missingValueError: SchemaErrorSpec;
        readonly cyclicError: SchemaErrorSpec;
    };
    readonly encoding: {
        readonly op: 'option';
        readonly inputNone: 'none';
        readonly inputSome: 'some';
        readonly noneTag: number;
        readonly someTag: number;
    };
};

export type PlanField = {
    readonly key: string;
    readonly description?: string;
    readonly shape: PlanNode;
    /** Normalized canonical default, keeping signed zero as `-0`; absent if none declared. */
    readonly default?: PortableSchemaDefault;
    /** What an omitted key does: use the default, become None, or fail. */
    readonly missing: 'default' | 'none' | 'error';
    /** Error when `missing` is `error`; its expected text names a nominal type where applicable. */
    readonly missingError: SchemaErrorSpec | null;
    readonly duplicateError: SchemaErrorSpec;
};

export type PlanRecord = PlanBase & {
    readonly kind: 'record';
    readonly fields: readonly PlanField[];
    readonly expected: string;
    readonly kindExpected: string;
    readonly validation: {
        readonly op: 'record';
        readonly missing: 'per-field';
        readonly unknownKeys: 'sorted-reject-after-field-errors';
        readonly duplicateKeys: 'reject-on-input';
        readonly shapeError: SchemaErrorSpec;
        readonly unknownKeyError: SchemaErrorSpec;
        readonly accessorError: SchemaErrorSpec;
        readonly cyclicError: SchemaErrorSpec;
    };
    readonly encoding: {
        readonly op: 'record';
        readonly inputTag: 'record';
        readonly inputConstructor: string;
        readonly transportTag: number;
        readonly fieldOrder: 'declaration';
    };
};

export type PlanList = PlanBase & {
    readonly kind: 'list';
    readonly item: PlanNode;
    readonly expected: string;
    readonly kindExpected: string;
    readonly validation: {
        readonly op: 'list';
        readonly elementErrors: 'collect-all';
        readonly itemPath: 'string-index';
        readonly shapeError: SchemaErrorSpec;
        readonly holeError: SchemaErrorSpec;
        readonly accessorError: SchemaErrorSpec;
        readonly extraKeyError: SchemaErrorSpec;
        readonly cyclicError: SchemaErrorSpec;
        readonly sparseError: SchemaErrorSpec;
        readonly maxLength: number;
    };
    readonly encoding: {
        readonly op: 'list';
        readonly inputTag: 'list';
        readonly inputConstructor: string;
        readonly transportTag: number;
    };
};

export type PlanUnionCase = {
    readonly name: string;
    readonly description?: string;
    readonly payload: readonly PlanNode[];
    readonly arity: number;
    readonly arityError: SchemaErrorSpec;
    /** Missing-payload error per position, naming a nominal payload type where applicable. */
    readonly payloadMissingErrors: readonly SchemaErrorSpec[];
};

export type PlanUnion = PlanBase & {
    readonly kind: 'union';
    readonly cases: readonly PlanUnionCase[];
    readonly expected: string;
    readonly kindExpected: string;
    readonly validation: {
        readonly op: 'union';
        readonly shapeError: SchemaErrorSpec;
        readonly tagError: SchemaErrorSpec;
        readonly accessorError: SchemaErrorSpec;
        readonly extraKeyError: SchemaErrorSpec;
        readonly itemsShapeError: SchemaErrorSpec;
        readonly itemsAccessorError: SchemaErrorSpec;
        readonly cyclicError: SchemaErrorSpec;
    };
    readonly encoding: {
        readonly op: 'union';
        readonly inputTag: 'case';
        readonly inputConstructor: string;
        readonly transportTag: number;
        readonly caseIdentity: 'name';
        readonly payload: 'positional';
    };
};

/**
 * A nominal reference: a back-edge to an earlier labelled expansion of `identity`, or an
 * unresolved external nominal (`external: true`) whose shape is described by its own schema.
 */
export type PlanNominal = PlanBase & {
    readonly kind: 'nominal';
    readonly identity: string;
    readonly name: string;
    readonly expected: string;
    readonly kindExpected: string;
    /** True when the nominal's shape is not published here and stays a schema reference. */
    readonly external?: true;
    readonly validation: {
        readonly op: 'ref';
        readonly identity: string;
        readonly name: string;
    };
    readonly encoding: {
        readonly op: 'ref';
        readonly identity: string;
        readonly name: string;
    };
};

export type PlanNode =
    | PlanScalar
    | PlanEnum
    | PlanOption
    | PlanRecord
    | PlanList
    | PlanUnion
    | PlanNominal;

/** One published nominal identity reached from the root expansion. */
export type PlanNominalEntry = {
    readonly identity: string;
    readonly name: string;
    readonly description?: string;
};

export type SchemaPlan = {
    readonly identity: string;
    readonly name: string;
    readonly description?: string;
    readonly ints: IntegerPolicy;
    readonly transportVersion: number;
    readonly root: PlanNode;
    /** Nominal closure: the root and every nominal expanded or referenced, in encounter order. */
    readonly nominals: readonly PlanNominalEntry[];
    /** True when the expansion has a back-edge label (the root type participates in a cycle). */
    readonly recursive: boolean;
};

export type SchemaPlanOptions = {
    ints?: IntegerPolicy;
    transportVersion?: number;
    /**
     * What to do with a nominal whose shape is not in `shapes`: `error` (the default) requires
     * every nominal to be published; `reference` keeps it as an external `PlanNominal`.
     */
    unresolved?: 'error' | 'reference';
};

const errorSpec = (code: SchemaErrorCode, expected: string): SchemaErrorSpec => ({
    code,
    expected,
});

const shapeError = (expected: string): SchemaErrorSpec =>
    errorSpec(schemaErrorCodes.shape, expected);

const typeError = (expected: string): SchemaErrorSpec => errorSpec(schemaErrorCodes.type, expected);

const unknownKeyError = (): SchemaErrorSpec =>
    errorSpec(schemaErrorCodes.unknown, schemaExpectedText.unknownField);

const accessorError = (): SchemaErrorSpec =>
    errorSpec(schemaErrorCodes.shape, schemaExpectedText.dataProperty);

const cyclicError = (): SchemaErrorSpec =>
    errorSpec(schemaErrorCodes.shape, schemaExpectedText.nonCyclic);

function scalarPlan(node: SchemaScalarSpec, ints: IntegerPolicy): PlanScalar {
    const name = node.name;
    const rule = schemaScalarRules[name];
    const expected = schemaScalarExpected[name];
    let validation: ScalarValidation;
    if (name === 'Bool') {
        validation = {
            op: 'bool',
            externalType: 'boolean',
            typeError: typeError(expected),
        };
    } else if (name === 'String') {
        validation = {
            op: 'string',
            externalType: 'string',
            typeError: typeError(expected),
        };
    } else if (name === 'Float') {
        validation = {
            op: 'float',
            externalType: 'number',
            finite: true,
            preservesSignedZero: true,
            typeError: typeError(expected),
            finiteError: errorSpec(schemaErrorCodes.nonFinite, schemaExpectedText.nonFinite),
        };
    } else {
        const integer = schemaIntegerRules[name];
        validation = {
            op: 'integer',
            scalar: name,
            externalType: integer.external,
            canonical: integer.canonical,
            bounds: integerBounds(name, ints),
            errors: {
                type: typeError(expected),
                canonical: errorSpec(
                    schemaErrorCodes.canonicalInteger,
                    schemaExpectedText.canonicalInteger,
                ),
                range: errorSpec(schemaErrorCodes.integerRange, schemaExpectedText.integerRange),
            },
        };
    }
    const inputTag = rule.inputTag as ScalarEncoding['inputTag'];
    return {
        kind: 'scalar',
        name,
        expected,
        kindExpected: expected,
        validation,
        encoding: {
            op: 'scalar',
            inputTag,
            inputConstructor: schemaInputTags[inputTag].constructor,
            transportTag: rule.transportTag,
            ...(rule.integer
                ? {
                      integerText:
                          rule.integer.external === 'number'
                              ? ('number-to-decimal' as const)
                              : ('canonical-text' as const),
                  }
                : {}),
        },
    };
}

function enumPlan(node: SchemaEnumSpec): PlanEnum {
    const cases: SchemaEnumCase[] = node.cases.map((one) => ({
        name: one.name,
        ...(one.description !== undefined ? { description: one.description } : {}),
    }));
    return {
        kind: 'enum',
        cases,
        expected: schemaKindExpected.enum,
        kindExpected: schemaKindExpected.enum,
        validation: {
            op: 'enum',
            typeError: typeError(schemaKindExpected.enum),
            shapeError: shapeError(schemaKindExpected.enum),
            caseError: errorSpec(schemaErrorCodes.enumCase, cases.map((one) => one.name).join('|')),
        },
        encoding: {
            op: 'enum',
            inputTag: 'enum',
            inputConstructor: schemaInputTags.enum.constructor,
            transportTag: schemaInputTags.enum.tag,
        },
    };
}

function optionPlan(node: SchemaOptionSpec, inner: PlanNode): PlanOption {
    void node;
    return {
        kind: 'option',
        inner,
        expected: schemaKindExpected.option,
        kindExpected: schemaKindExpected.option,
        validation: {
            op: 'option',
            tags: schemaConventions.option.tags,
            tagError: errorSpec(schemaErrorCodes.optionTag, schemaExpectedText.optionTag),
            shapeError: shapeError(schemaKindExpected.option),
            accessorError: accessorError(),
            unknownKeyError: unknownKeyError(),
            missingValueError: errorSpec(schemaErrorCodes.missing, inner.expected),
            cyclicError: cyclicError(),
        },
        encoding: {
            op: 'option',
            inputNone: 'none',
            inputSome: 'some',
            noneTag: schemaInputTags.none.tag,
            someTag: schemaInputTags.some.tag,
        },
    };
}

function recordPlan(node: SchemaRecordSpec, fields: ExpandedFieldInput<PlanNode>[]): PlanRecord {
    void node;
    const planFields: PlanField[] = fields.map((field) => {
        const normalized = portableDefault(field.default) ?? undefined;
        const missing =
            normalized !== undefined ? 'default' : field.shape.kind === 'option' ? 'none' : 'error';
        return {
            key: field.key,
            ...(field.description !== undefined ? { description: field.description } : {}),
            shape: field.shape,
            ...(normalized !== undefined ? { default: normalized } : {}),
            missing,
            missingError:
                missing === 'error'
                    ? errorSpec(schemaErrorCodes.missing, field.shape.expected)
                    : null,
            duplicateError: errorSpec(schemaErrorCodes.duplicate, field.shape.expected),
        };
    });
    return {
        kind: 'record',
        fields: planFields,
        expected: schemaKindExpected.record,
        kindExpected: schemaKindExpected.record,
        validation: {
            op: 'record',
            missing: 'per-field',
            unknownKeys: 'sorted-reject-after-field-errors',
            duplicateKeys: 'reject-on-input',
            shapeError: shapeError(schemaKindExpected.record),
            unknownKeyError: unknownKeyError(),
            accessorError: accessorError(),
            cyclicError: cyclicError(),
        },
        encoding: {
            op: 'record',
            inputTag: 'record',
            inputConstructor: schemaInputTags.record.constructor,
            transportTag: schemaInputTags.record.tag,
            fieldOrder: 'declaration',
        },
    };
}

function listPlan(node: SchemaListSpec, item: PlanNode): PlanList {
    void node;
    return {
        kind: 'list',
        item,
        expected: schemaKindExpected.list,
        kindExpected: schemaKindExpected.list,
        validation: {
            op: 'list',
            elementErrors: 'collect-all',
            itemPath: 'string-index',
            shapeError: shapeError(schemaKindExpected.list),
            holeError: errorSpec(schemaErrorCodes.missing, item.expected),
            accessorError: accessorError(),
            extraKeyError: unknownKeyError(),
            cyclicError: cyclicError(),
            sparseError: shapeError(schemaExpectedText.listWithoutHoles),
            maxLength: schemaLimits.maxListLength,
        },
        encoding: {
            op: 'list',
            inputTag: 'list',
            inputConstructor: schemaInputTags.list.constructor,
            transportTag: schemaInputTags.list.tag,
        },
    };
}

function unionPlan(node: SchemaUnionSpec, cases: ExpandedCaseInput<PlanNode>[]): PlanUnion {
    const planCases: PlanUnionCase[] = cases.map((entry) => {
        const arity = entry.payload.length;
        return {
            name: entry.name,
            ...(entry.description !== undefined ? { description: entry.description } : {}),
            payload: entry.payload,
            arity,
            arityError: errorSpec(
                schemaErrorCodes.caseArity,
                `${arity}${schemaConventions.union.arityExpectedSuffix}`,
            ),
            payloadMissingErrors: entry.payload.map((item) =>
                errorSpec(schemaErrorCodes.missing, item.expected),
            ),
        };
    });
    return {
        kind: 'union',
        cases: planCases,
        expected: schemaKindExpected.union,
        kindExpected: schemaKindExpected.union,
        validation: {
            op: 'union',
            shapeError: shapeError(schemaKindExpected.union),
            tagError: errorSpec(
                schemaErrorCodes.unionTag,
                planCases.map((entry) => entry.name).join('|'),
            ),
            accessorError: accessorError(),
            extraKeyError: unknownKeyError(),
            itemsShapeError: shapeError(schemaKindExpected.list),
            itemsAccessorError: accessorError(),
            cyclicError: cyclicError(),
        },
        encoding: {
            op: 'union',
            inputTag: 'case',
            inputConstructor: schemaInputTags.case.constructor,
            transportTag: schemaInputTags.case.tag,
            caseIdentity: 'name',
            payload: 'positional',
        },
    };
}

function nominalRefPlan(node: SchemaNominalSpec, external = false): PlanNominal {
    return {
        kind: 'nominal',
        identity: node.identity,
        name: node.name,
        expected: node.name,
        kindExpected: node.name,
        ...(external ? { external: true as const } : {}),
        validation: { op: 'ref', identity: node.identity, name: node.name },
        encoding: { op: 'ref', identity: node.identity, name: node.name },
    };
}

/** A node's structural expected text (a nominal slot's own expected text is `expected`). */
export function structuralExpected(node: PlanNode): string {
    return node.kindExpected;
}

/**
 * Compute the target-neutral plan for one published root type. `ints` selects the admitted
 * `Int` domain; the nominal closure and recursive labels follow `expandSchemaSpec`.
 */
export function planSchema(
    identity: string,
    shapes: ReadonlyMap<string, CheckedSchema>,
    options: SchemaPlanOptions = {},
): SchemaPlan {
    const root = shapes.get(identity);
    if (!root) throw Error(`No checked schema is published for ${identity}`);
    const ints = options.ints ?? 'default';
    const unresolved = options.unresolved ?? 'error';
    const nominals = new Map<string, PlanNominalEntry>();
    const recordNominal = (
        id: string,
        fallback?: { readonly name: string; readonly description?: string },
    ): void => {
        if (nominals.has(id)) return;
        const target = shapes.get(id);
        if (!target) {
            if (!fallback) throw Error(`No checked schema is published for ${id}`);
            nominals.set(id, {
                identity: id,
                name: fallback.name,
                ...(fallback.description !== undefined
                    ? { description: fallback.description }
                    : {}),
            });
            return;
        }
        nominals.set(id, {
            identity: id,
            name: target.name,
            ...(target.description !== undefined ? { description: target.description } : {}),
        });
    };
    recordNominal(identity);
    const labelHappened = { value: false };
    const planRoot = expandSchemaSpecWith<PlanNode>(identity, shapes, {
        scalar: (node) => scalarPlan(node, ints),
        enum: (node) => enumPlan(node),
        option: (node, inner) => optionPlan(node, inner),
        record: (node, fields) => recordPlan(node, fields),
        list: (node, item) => listPlan(node, item),
        union: (node, cases) => unionPlan(node, cases),
        backEdge: (node) => {
            recordNominal(node.identity);
            return nominalRefPlan(node);
        },
        nominal: (node, inner) => {
            recordNominal(node.identity);
            return {
                ...inner,
                nominal: { identity: node.identity, name: node.name },
                expected: node.name,
            };
        },
        unresolvedNominal: (node) => {
            if (unresolved !== 'reference')
                throw Error(`No checked schema is published for ${node.identity}`);
            recordNominal(node.identity, { name: node.name });
            return nominalRefPlan(node, true);
        },
        label: (inner, identities) => {
            labelHappened.value = true;
            return { ...inner, rec: [...(inner.rec ?? []), ...identities] };
        },
    });
    return {
        identity,
        name: root.name,
        ...(root.description !== undefined ? { description: root.description } : {}),
        ints,
        transportVersion: options.transportVersion ?? schemaTransportVersion,
        root: planRoot,
        nominals: [...nominals.values()],
        recursive: labelHappened.value,
    };
}
