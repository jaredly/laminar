import { runtimeErrorRow, type RuntimeErrorName } from './runtime-errors.ts';
import { BackendDiagnostic, type TargetConfig } from './backend/target.ts';
import type { Bound } from './core/semantic.ts';
import {
    Solver,
    ASYNC,
    FIXED,
    READ_LENS,
    REPLACEABLE,
    SHARED,
    CHANNEL,
    WAITS,
    cancelledCase,
    con,
    fn,
    plain,
    reads,
    record,
    flow,
    tuple,
    type FlowTy,
    type Ty,
} from './frontend/types.ts';
import { nativeName } from './definition-names.ts';

/** How a call boundary treats an argument or result: transferred data, or a lens capability. */
export type ImportConvention = 'owned' | 'lens';
/** Host services an import needs beyond the backend's own allocation and traps. */
export type HostCapability = 'stdout' | 'stdin' | 'files' | 'threads' | 'network';
export type ImportBackend = 'reference' | 'c' | 'go' | 'ts' | 'wasm';

/**
 * One runtime import. The source signature is the only typing authority; the
 * conventions restate its plain/flow structure for backends and are checked against
 * it. Source arity is the signature's arity: no backend passes a hidden context.
 */
export type RuntimeImport = {
    name: string;
    signature: (s: Solver) => Ty;
    arguments: readonly ImportConvention[];
    result: ImportConvention;
    capability?: HostCapability;
    /** Predicates indexed by the signature's quantified type parameters. */
    bounds?: readonly Bound[];
    /** The parameters that are functions it calls exactly once, which may hold linear values. */
    callsOnce?: readonly number[];
    /**
     * It waits, so it performs `Async`, and what calls it may be cancelled there unless it is
     * `uninterrupted`.
     */
    waits?: true | 'uninterrupted';
    /** Backends with an implementation. Every claim is exercised by tests. */
    backends: readonly ImportBackend[];
    semantics: string;
};

const int = con('Int'),
    float = con('Float'),
    char = con('Char'),
    bool = con('Bool'),
    string = con('String'),
    builder = con('StringBuilder');
const all = ['reference', 'c', 'go'] as const;
/** An operator on two values of one numeric or ordered type; the result is that type, or `result`. */
const operator = (
    name: string,
    bound: 'Numeric' | 'Ordered',
    semantics: string,
    result?: Ty,
): RuntimeImport => ({
    name,
    signature: (s) => {
        const a = s.fresh();
        return fn([reads(a), reads(a)], plain(result ?? a));
    },
    arguments: ['owned', 'owned'],
    result: 'owned',
    bounds: [{ predicate: bound, parameter: 0 }],
    backends: all,
    semantics,
});

/** A native from one scalar to another. */
const scalar = (name: string, from: Ty, to: Ty, semantics: string): RuntimeImport => ({
    name,
    signature: () => fn([reads(from)], plain(to)),
    arguments: ['owned'],
    result: 'owned',
    backends: all,
    semantics,
});

/** A bound of the target's `Int`. */
const intBound = (name: string, semantics: string): RuntimeImport => ({
    name,
    signature: () => fn([], plain(int)),
    arguments: [],
    result: 'owned',
    backends: all,
    semantics,
});

/** A bit operation on two words of one type. */
const bits = (name: string, semantics: string): RuntimeImport => ({
    ...operator(name, 'Numeric', semantics),
    bounds: [{ predicate: 'Word', parameter: 0 }],
});

/** A shift or rotation of a word by an `Int` number of bits. */
const shifting = (name: string, semantics: string): RuntimeImport => ({
    name,
    signature: (s) => {
        const a = s.fresh();
        return fn([reads(a), reads(int)], plain(a));
    },
    arguments: ['owned', 'owned'],
    result: 'owned',
    bounds: [{ predicate: 'Word', parameter: 0 }],
    backends: all,
    semantics,
});

/** A conversion between whole-number types, which keeps the low bits of the result's width. */
const resizing = (name: string, to: Ty): RuntimeImport => ({
    name,
    signature: (s) => {
        const a = s.fresh();
        return fn([reads(a)], plain(to));
    },
    arguments: ['owned'],
    result: 'owned',
    bounds: [{ predicate: 'Integer', parameter: 0 }],
    backends: all,
    semantics: `The ${(to as { name: string }).name} equal to a whole number modulo 2 to the power of its width. A word is zero-extended and an Int sign-extended; never traps`,
});

/** `==` and `!=` compare any two values of one type that holds no callable. */
const equality = (name: string, semantics: string): RuntimeImport => ({
    name,
    signature: (s) => {
        const a = s.fresh();
        return fn([reads(a), reads(a)], plain(bool));
    },
    arguments: ['owned', 'owned'],
    result: 'owned',
    backends: all,
    semantics,
});

/** One receiver-first Map/Set contract, with the key always quantified first. */
export const isHashCollectionNative = (name: string): boolean =>
    /^(map|set)(New|Size|Contains|Get|Insert|Remove|Clear|Keys|Values|Entries|ToList)$/.test(name);

/** The natives of `StringBuilder`. */
export const isStringBuilderNative = (name: string): boolean => name.startsWith('stringBuilder');

const hashCollection = (
    name: string,
    owner: 'Map' | 'Set',
    scheme: (types: {
        key: Ty;
        value: Ty;
        collection: Ty;
        read: FlowTy;
        write: () => FlowTy;
        option: Ty;
    }) => [FlowTy[], Ty],
    semantics: string,
    valueBound?: 'Copyable' | 'Droppable',
): RuntimeImport => {
    const signature = (s: Solver) => {
        const key = s.fresh(),
            value = owner === 'Map' ? s.fresh() : tuple(),
            collection = owner === 'Map' ? con(owner, key, value) : con(owner, key);
        const [args, result] = scheme({
            key,
            value,
            collection,
            read: flow(collection, collection, FIXED, READ_LENS),
            write: () => flow(collection, collection, s.fresh()),
            option: con('Option', value),
        });
        return { args, result: plain(result) };
    };
    const { args } = signature(new Solver());
    return {
        name,
        signature: (s) => {
            const { args, result } = signature(s);
            return fn(args, result);
        },
        arguments: args.map((arg) => (arg.tag === 'flow' ? 'lens' : 'owned')),
        result: 'owned',
        bounds: [
            { predicate: 'Hashable', parameter: 0 },
            ...(valueBound ? [{ predicate: valueBound, parameter: 1 }] : []),
        ],
        backends: ['reference', 'c', 'go', 'ts', 'wasm'],
        semantics,
    };
};

const importDefinitions: readonly RuntimeImport[] = [
    hashCollection('mapNew', 'Map', ({ collection }) => [[], collection], 'Creates an empty map.'),
    hashCollection('mapSize', 'Map', ({ read }) => [[read], int], 'Counts the entries in the map.'),
    hashCollection(
        'mapContains',
        'Map',
        ({ key, read }) => [[read, reads(key)], bool],
        'Tests whether the map contains the key.',
    ),
    hashCollection(
        'mapGet',
        'Map',
        ({ key, read, option }) => [[read, reads(key)], option],
        'Copies the value for the key, or returns None.',
        'Copyable',
    ),
    hashCollection(
        'mapInsert',
        'Map',
        ({ key, value, write, option }) => [[write(), plain(key), plain(value)], option],
        'Inserts the key and value, returning the previous value if present.',
    ),
    hashCollection(
        'mapRemove',
        'Map',
        ({ key, write, option }) => [[write(), reads(key)], option],
        'Removes the entry for the key, returning the value if present.',
    ),
    hashCollection(
        'mapClear',
        'Map',
        ({ write }) => [[write()], tuple()],
        'Drops all entries.',
        'Droppable',
    ),
    hashCollection(
        'mapKeys',
        'Map',
        ({ key, read }) => [[read], con('List', key)],
        'Copies the keys in table-slot order.',
    ),
    hashCollection(
        'mapValues',
        'Map',
        ({ value, read }) => [[read], con('List', value)],
        'Copies the values in table-slot order.',
        'Copyable',
    ),
    hashCollection(
        'mapEntries',
        'Map',
        ({ key, value, read }) => [[read], con('List', tuple(key, value))],
        'Copies the key-value pairs in table-slot order.',
        'Copyable',
    ),
    hashCollection('setNew', 'Set', ({ collection }) => [[], collection], 'Creates an empty set.'),
    hashCollection('setSize', 'Set', ({ read }) => [[read], int], 'Counts the keys in the set.'),
    hashCollection(
        'setContains',
        'Set',
        ({ key, read }) => [[read, reads(key)], bool],
        'Tests whether the set contains the key.',
    ),
    hashCollection(
        'setInsert',
        'Set',
        ({ key, write }) => [[write(), plain(key)], bool],
        'Inserts the key and returns whether it was new.',
    ),
    hashCollection(
        'setRemove',
        'Set',
        ({ key, write }) => [[write(), reads(key)], bool],
        'Removes the key and returns whether it was present.',
    ),
    hashCollection('setClear', 'Set', ({ write }) => [[write()], tuple()], 'Drops all keys.'),
    hashCollection(
        'setToList',
        'Set',
        ({ key, read }) => [[read], con('List', key)],
        'Copies the keys in table-slot order.',
    ),
    operator('+', 'Numeric', 'Addition: an Int wraps; a Float is IEEE-754 double addition'),
    operator('-', 'Numeric', 'Subtraction: an Int wraps; a Float is IEEE-754 double subtraction'),
    operator(
        '*',
        'Numeric',
        'Multiplication: an Int wraps; a Float is IEEE-754 double multiplication',
    ),
    operator(
        '/',
        'Numeric',
        'Division: an Int truncates toward zero, wraps for the least Int over -1 and throws DivisionByZero on a zero divisor; a Float is IEEE-754 double division',
    ),
    operator(
        '%',
        'Numeric',
        'ECMAScript remainder: truncated division, the result has the dividend sign. An Int throws DivisionByZero on a zero divisor',
    ),
    {
        name: '~-',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(a)], plain(a));
        },
        arguments: ['owned'],
        result: 'owned',
        bounds: [{ predicate: 'Numeric', parameter: 0 }],
        backends: all,
        semantics: 'Source `-x`: negation. An Int wraps; a Float changes sign, zero included',
    },
    bits('bitAnd', 'Bitwise AND of two words'),
    bits('bitOr', 'Bitwise OR of two words'),
    bits('bitXor', 'Bitwise exclusive OR of two words'),
    {
        name: 'bitNot',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(a)], plain(a));
        },
        arguments: ['owned'],
        result: 'owned',
        bounds: [{ predicate: 'Word', parameter: 0 }],
        backends: all,
        semantics: 'Bitwise complement of a word, within its width',
    },
    shifting(
        'bitShiftLeft',
        'Shifts a word left, discarding high bits. A count of its width or more gives 0; a negative count throws NegativeShift',
    ),
    shifting(
        'bitShiftRight',
        'Shifts a word right, filling with zeros. A count of its width or more gives 0; a negative count throws NegativeShift',
    ),
    shifting(
        'bitRotateLeft',
        'Rotates a word left by the count modulo its width; a negative count rotates right',
    ),
    shifting(
        'bitRotateRight',
        'Rotates a word right by the count modulo its width; a negative count rotates left',
    ),
    resizing('toU8', con('U8')),
    resizing('toU32', con('U32')),
    resizing('toU64', con('U64')),
    resizing('toInt', int),
    equality(
        '==',
        'Structural equality; numbers compare as IEEE-754 doubles (NaN is unequal to itself)',
    ),
    equality('!=', 'Structural inequality, the negation of `==`'),
    operator('<', 'Ordered', 'Ordered comparison; Floats compare as IEEE-754 doubles', bool),
    operator('>', 'Ordered', 'Ordered comparison; Floats compare as IEEE-754 doubles', bool),
    operator('>=', 'Ordered', 'Ordered comparison; Floats compare as IEEE-754 doubles', bool),
    operator('<=', 'Ordered', 'Ordered comparison; Floats compare as IEEE-754 doubles', bool),
    {
        name: 'not',
        signature: () => fn([reads(bool)], plain(bool)),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'Boolean negation',
    },
    intBound(
        'intMin',
        'The least Int the target holds: -2^63, or -(2^53 - 1) under default TypeScript integers',
    ),
    intBound(
        'intMax',
        'The greatest Int the target holds: 2^63 - 1, or 2^53 - 1 under default TypeScript integers',
    ),
    scalar('toFloat', int, float, 'The nearest Float to an Int'),
    scalar(
        'floatToBits',
        float,
        con('U64'),
        'The IEEE-754 bits of a Float; every NaN gives 0x7FF8000000000000',
    ),
    scalar(
        'floatFromBits',
        con('U64'),
        float,
        'The Float with the IEEE-754 bits of a U64; NaN payloads are not preserved',
    ),
    {
        name: 'u64MulHigh',
        signature: () => fn([reads(con('U64')), reads(con('U64'))], plain(con('U64'))),
        arguments: ['owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics: 'The high 64 bits of the unsigned 128-bit product of two U64s; never traps',
    },
    scalar('charCode', char, int, 'The Unicode scalar value of a Char'),
    scalar(
        'charFromCode',
        int,
        char,
        'The Char with a Unicode scalar value; throws InvalidCharCode for a surrogate or a value outside Unicode',
    ),
    scalar(
        'round',
        float,
        int,
        'The nearest Int, halves toward +Infinity; throws IntConversion if that is no Int',
    ),
    scalar(
        'floor',
        float,
        int,
        'The greatest Int no more than the Float; throws IntConversion if there is none',
    ),
    scalar(
        'ceil',
        float,
        int,
        'The least Int no less than the Float; throws IntConversion if there is none',
    ),
    scalar(
        'trunc',
        float,
        int,
        'The Float without its fraction; throws IntConversion if that is no Int',
    ),
    scalar(
        'sqrt',
        float,
        float,
        'The square root of a Float, correctly rounded; NaN below zero, and -0.0 for -0.0',
    ),
    // Each target's own math library computes these two, and IEEE 754 does not fix their rounding.
    scalar(
        'sin',
        float,
        float,
        'The sine of an angle in radians; NaN for an infinity. The last digits may differ between targets',
    ),
    scalar(
        'cos',
        float,
        float,
        'The cosine of an angle in radians; NaN for an infinity. The last digits may differ between targets',
    ),
    {
        name: 'panic',
        signature: (s) => fn([reads(string)], plain(s.fresh())),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'Never returns: throws Panic with the consumed string as the message',
    },
    {
        name: 'assert',
        signature: () => fn([reads(bool)], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'Throws AssertionFailed if the consumed condition is false',
    },
    {
        // Operands and bounds are those of `==`; see `builtinTypes`.
        ...equality(
            'assertEqual',
            'Throws AssertionFailed unless the operands are equal as `==` compares them',
        ),
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(a), reads(a)], plain(tuple()));
        },
    },
    {
        name: 'heapsize',
        signature: () => fn([], plain(int)),
        arguments: [],
        result: 'owned',
        backends: all,
        semantics: 'Size of the explicit source heap; the checked subset has none, so always 0',
    },
    {
        name: 'fst',
        signature: (s) => {
            const a = s.fresh(),
                b = s.fresh(),
                replacement = s.fresh();
            return fn([flow(tuple(a, b), tuple(replacement, b))], flow(a, replacement));
        },
        arguments: ['lens'],
        result: 'lens',
        backends: all,
        semantics: 'Projects the first component of a pair focus; the second is untouched',
    },
    {
        name: 'dup',
        signature: (s) => {
            const a = s.fresh();
            return fn([flow(a, a, FIXED, READ_LENS)], plain(a));
        },
        arguments: ['lens'],
        result: 'owned',
        backends: all,
        semantics: 'Deep copy of the focused data, which is restored unchanged',
    },
    {
        name: 'array',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(int), plain(a)], plain(con('Vector', a)));
        },
        arguments: ['owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics:
            'A vector of the given length (a non-negative integer, else throws InvalidArrayLength), each element a deep copy of the consumed value',
    },
    {
        name: 'size',
        signature: (s) => {
            const v = con('Vector', s.fresh());
            return fn([flow(v, v, FIXED, READ_LENS)], plain(int));
        },
        arguments: ['lens'],
        result: 'owned',
        backends: all,
        semantics: 'Number of elements of the focused vector, which is restored unchanged',
    },
    {
        name: '[]',
        signature: (s) => {
            const a = s.fresh(),
                v = con('Vector', a);
            return fn([reads(int), flow(v, v, s.fresh())], flow(a, a));
        },
        arguments: ['owned', 'lens'],
        result: 'lens',
        backends: all,
        semantics:
            'Source `v[i]`: focuses element i of the vector focus; throws IndexOutOfBounds unless i is in [0, length)',
    },
    {
        name: 'swapElements',
        signature: (s) => {
            const v = con('Vector', s.fresh());
            return fn([flow(v, v, s.fresh()), reads(int), reads(int)], plain(tuple()));
        },
        arguments: ['lens', 'owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics:
            'Exchanges elements i and j of the vector focus by moving them, so nothing is copied; throws IndexOutOfBounds unless both are in [0, length). Equal indexes leave the vector as it was',
    },
    {
        name: 'slice',
        signature: (s) => {
            const v = con('Vector', s.fresh());
            return fn([flow(v, v, s.fresh()), reads(int), reads(int)], flow(v, v, FIXED));
        },
        arguments: ['lens', 'owned', 'owned'],
        result: 'lens',
        backends: all,
        semantics:
            'Focuses elements [start, end) of the vector focus as a vector over the same storage, without copying; throws InvalidSlice unless 0 <= start <= end <= size. Elements can be read and written. The fixed view cannot be replaced or resized',
    },
    {
        name: '[::]',
        signature: (s) => fn([], plain(con('Vector', s.fresh()))),
        arguments: [],
        result: 'owned',
        backends: all,
        semantics: 'Source `[::]`: an empty vector',
    },
    {
        name: '[:push:]',
        signature: (s) => {
            const a = s.fresh(),
                v = con('Vector', a);
            return fn([plain(v), plain(a)], plain(v));
        },
        arguments: ['owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics: 'Source `[:a, b:]` items: consumes a vector and appends one element',
    },
    {
        name: 'vectorPush',
        signature: (s) => {
            const a = s.fresh(),
                v = con('Vector', a);
            return fn([flow(v, v, REPLACEABLE), plain(a)], plain(tuple()));
        },
        arguments: ['lens', 'owned'],
        result: 'owned',
        backends: all,
        semantics:
            'Appends the consumed element to the focused vector in place, requiring a replaceable writable lens',
    },
    {
        name: 'vectorTakeLast',
        signature: (s) => {
            const a = s.fresh(),
                v = con('Vector', a);
            return fn([flow(v, v, REPLACEABLE)], plain(a));
        },
        arguments: ['lens'],
        result: 'owned',
        backends: all,
        semantics:
            'Takes the last element out of the focused vector in place, which has to have one and requires a replaceable writable lens',
    },
    {
        name: 'vectorMove',
        signature: (s) => {
            const v = con('Vector', s.fresh());
            return fn([flow(v, v, REPLACEABLE), reads(int), reads(int)], plain(tuple()));
        },
        arguments: ['lens', 'owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics:
            'Moves the element at from to to in the focused vector in place, shifting those between them by one; both indexes are known to be in bounds and the lens must be replaceable and writable',
    },
    {
        // Only a `for mut x` loop over a vector uses these two (docs/done/for-loops-plan.md).
        name: '[:reverse:]',
        signature: (s) => {
            const v = con('Vector', s.fresh());
            return fn([plain(v)], plain(v));
        },
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'Consumes a vector and gives it back with its elements in the opposite order',
    },
    {
        name: '[:pop:]',
        signature: (s) => {
            const a = s.fresh(),
                v = con('Vector', a);
            return fn([flow(v, v, s.fresh())], plain(a));
        },
        arguments: ['lens'],
        result: 'owned',
        backends: all,
        semantics:
            'Takes the last element out of the focused vector, which has to have one: the compiler checks before it calls this',
    },
    {
        name: 'charList',
        signature: () => fn([reads(string)], plain(con('List', char))),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'Consumes a string and lists its Unicode code points',
    },
    {
        name: 'stringCharCount',
        signature: () => fn([reads(string)], plain(int)),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'The number of Unicode scalar values in a string',
    },
    {
        name: 'stringByteCount',
        signature: () => fn([reads(string)], plain(int)),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'The number of UTF-8 bytes in a string',
    },
    {
        name: 'stringSplit',
        signature: () => fn([reads(string), reads(string)], plain(con('List', string))),
        arguments: ['owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics:
            'Splits a string on literal non-overlapping separator matches, preserving empty fields including leading and trailing ones; an empty separator splits into one string per Unicode scalar',
    },
    {
        name: 'stringJoin',
        signature: () => fn([reads(con('List', string)), reads(string)], plain(string)),
        arguments: ['owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics: 'Joins the strings of a list, putting the separator between neighbours',
    },
    {
        name: 'stringStripPrefix',
        signature: () => fn([reads(string), reads(string)], plain(con('Option', string))),
        arguments: ['owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics:
            'The rest of a string after a prefix it starts with, in Some; None otherwise; an empty prefix gives the whole string',
    },
    {
        name: 'stringToUtf8',
        signature: () => fn([reads(string)], plain(con('Vector', con('U8')))),
        arguments: ['owned'],
        result: 'owned',
        backends: all,
        semantics: 'Consumes a string and gives a new vector of its UTF-8 bytes',
    },
    {
        name: 'stringFromUtf8',
        signature: () => {
            const bytes = con('Vector', con('U8'));
            const error = record([{ name: 'offset', type: int }]);
            return fn([flow(bytes, bytes, FIXED, READ_LENS)], plain(con('Result', string, error)));
        },
        arguments: ['lens'],
        result: 'owned',
        backends: all,
        semantics:
            'Decodes the focused bytes, which are restored unchanged, as strict UTF-8: Ok with a new string, or Err with the index of the first byte of the first ill-formed sequence',
    },
    {
        name: 'stringBuilderNew',
        signature: () => fn([], plain(builder)),
        arguments: [],
        result: 'owned',
        backends: ['reference', 'c', 'go'],
        semantics: 'A new empty string builder, with no buffer yet',
    },
    {
        name: 'stringBuilderAppend',
        // The type parameters are whether the builder can be replaced, and then the value's type.
        signature: (s) => fn([flow(builder, builder, s.fresh()), reads(s.fresh())], plain(tuple())),
        arguments: ['lens', 'owned'],
        result: 'owned',
        bounds: [{ predicate: 'Display', parameter: 1 }],
        backends: ['reference', 'c', 'go'],
        semantics:
            'Adds to the end of the focused builder the text that interpolating the consumed value gives',
    },
    {
        name: 'stringBuilderTake',
        signature: (s) => fn([flow(builder, builder, s.fresh())], plain(string)),
        arguments: ['lens'],
        result: 'owned',
        backends: ['reference', 'c', 'go'],
        semantics: 'Gives the text of the focused builder, which is left empty and may be reused',
    },
    {
        name: 'stringBuilderByteCount',
        signature: () => fn([flow(builder, builder, FIXED, READ_LENS)], plain(int)),
        arguments: ['lens'],
        result: 'owned',
        backends: ['reference', 'c', 'go'],
        semantics:
            'The number of UTF-8 bytes in the focused builder, which is restored unchanged, without visiting them',
    },
    {
        name: 'stringCompare',
        signature: () => fn([reads(string), reads(string)], plain(int)),
        arguments: ['owned', 'owned'],
        result: 'owned',
        backends: all,
        semantics:
            'Compares two strings by Unicode scalar value: -1, 0 or 1 as the first is less than, equal to or greater than the second; a proper prefix is less',
    },
    {
        name: 'getInput',
        signature: () => fn([reads(string)], plain(string)),
        arguments: ['owned'],
        result: 'owned',
        capability: 'stdin',
        backends: all,
        semantics:
            'Writes the consumed prompt to stdout, then reads one stdin line without its newline (end of input ends the line)',
    },
    {
        name: 'print',
        signature: () => fn([reads(string)], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        capability: 'stdout',
        backends: all,
        semantics: 'Writes the consumed string and a newline to stdout',
    },
    {
        name: 'write',
        signature: () => fn([reads(string)], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        capability: 'stdout',
        backends: all,
        semantics: 'Writes the consumed string to stdout with no newline, then flushes stdout',
    },
    {
        name: 'sleep',
        signature: () => fn([reads(int)], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        capability: 'threads',
        waits: true,
        backends: ['reference', 'go', 'ts'],
        semantics: 'Blocks the calling task for the given milliseconds; other tasks keep running',
    },
    {
        name: 'chanNew',
        signature: (s) => fn([], plain(con(CHANNEL, s.fresh()))),
        arguments: [],
        result: 'owned',
        capability: 'threads',
        backends: ['reference', 'go', 'ts'],
        semantics:
            'A new unbuffered channel of values of one type, named by a handle. Sending and receiving block until the other side arrives',
    },
    {
        name: 'chanSend',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(con(CHANNEL, a)), plain(a)], plain(tuple()));
        },
        arguments: ['owned', 'owned'],
        result: 'owned',
        capability: 'threads',
        waits: true,
        backends: ['reference', 'go', 'ts'],
        semantics:
            'Moves a value onto a channel, blocking until a task receives it. A function sent this way must be called exactly once by whoever receives it. Being cancelled here drops the value',
    },
    {
        // Its type is that of `chanSend`, since what a generic function sends is not known where it
        // is checked. So it says that it may be cancelled, though it never is.
        name: 'chanSendLinear',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(con(CHANNEL, a)), plain(a)], plain(tuple()));
        },
        arguments: ['owned', 'owned'],
        result: 'owned',
        capability: 'threads',
        waits: true,
        backends: ['reference', 'go', 'ts'],
        semantics:
            'The `chanSend` of a value that is not `Droppable` (`src/specialize/held-sends.ts`). Being cancelled would lose the value, so a task that is cancelled before or during it is told at its next wait',
    },
    {
        name: 'chanRecv',
        signature: (s) => {
            const a = s.fresh();
            return fn([reads(con(CHANNEL, a))], plain(a));
        },
        arguments: ['owned'],
        result: 'owned',
        capability: 'threads',
        waits: true,
        backends: ['reference', 'go', 'ts'],
        semantics: 'Receives a value from a channel, blocking until a task sends one',
    },
    {
        name: 'taskStart',
        // Starting a task performs whatever the task may. The task may be cancelled where it waits,
        // but starting it does not wait. The function always says that it may, so that a target has
        // one kind to call.
        signature: (s) => {
            const result = s.fresh();
            const work = fn(
                [],
                plain(result),
                undefined,
                undefined,
                record([cancelledCase(WAITS)]),
            ) as Ty & { tag: 'fn' };
            const start = fn([plain(work)], plain(con(CHANNEL, result))) as Ty & { tag: 'fn' };
            s.effects.include(work.effects, start.effects, -1, 'call');
            return start;
        },
        arguments: ['owned'],
        result: 'owned',
        // The result of a task that is cancelled is thrown away.
        bounds: [{ predicate: 'Droppable', parameter: 0 }],
        callsOnce: [0],
        capability: 'threads',
        backends: ['reference', 'go', 'ts'],
        semantics:
            'Makes a task that calls the consumed function, and returns its handle at once, before the task runs. The task owns everything the function captured: a closure may move or share values but never borrow, so no two tasks reach the same mutable data. It has a copy of the dependencies here, and is neither cancelled nor masked',
    },
    {
        name: 'taskWait',
        signature: (s) => {
            const result = s.fresh();
            return fn([reads(con('List', con(CHANNEL, result)))], plain(tuple(int, result)));
        },
        arguments: ['owned'],
        result: 'owned',
        capability: 'threads',
        waits: true,
        backends: ['reference', 'go', 'ts'],
        semantics:
            'Waits until one of the tasks in a list has finished, and gives its position and its result, which is taken from it and may not be asked for again. If some have finished already, does not wait, and takes the one that finished first. Waits for ever for one of no tasks. Being cancelled here leaves the tasks as they were',
    },
    {
        name: 'taskWaitAll',
        signature: (s) => fn([reads(con('List', con(CHANNEL, s.fresh())))], plain(int)),
        arguments: ['owned'],
        result: 'owned',
        capability: 'threads',
        waits: true,
        backends: ['reference', 'go', 'ts'],
        semantics:
            'Waits until every task in a list has finished, or one has thrown. Gives the position of the one that threw first, or -1 if none did. Takes no result. Being cancelled here leaves the tasks as they were',
    },
    {
        name: 'taskEnd',
        signature: (s) => fn([reads(con(CHANNEL, s.fresh()))], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        capability: 'threads',
        waits: 'uninterrupted',
        backends: ['reference', 'go', 'ts'],
        semantics:
            'Cancels a task, waits until it has unwound, and drops its result if nothing took it. If it has finished already, or is detached, only releases it. A task that is cancelled while it waits here is told later',
    },
    {
        name: 'taskDetach',
        signature: (s) => fn([reads(con(CHANNEL, s.fresh()))], plain(tuple())),
        arguments: ['owned'],
        result: 'owned',
        capability: 'threads',
        backends: ['reference', 'go', 'ts'],
        semantics: 'Lets a task outlive its handle, whose `taskEnd` then does nothing to it',
    },
];

/** Each contract becomes part of the registry signature before inference/generalization. */
const checkedErrors: Partial<Record<string, RuntimeErrorName[]>> = {
    getInput: ['IoError'],
    print: ['IoError'],
    write: ['IoError'],
    array: ['InvalidArrayLength', 'ResourceLimit'],
    '[]': ['IndexOutOfBounds'],
    swapElements: ['IndexOutOfBounds'],
    slice: ['InvalidSlice'],
    '/': ['DivisionByZero'],
    '%': ['DivisionByZero'],
    bitShiftLeft: ['NegativeShift'],
    bitShiftRight: ['NegativeShift'],
    charFromCode: ['InvalidCharCode'],
    round: ['IntConversion'],
    floor: ['IntConversion'],
    ceil: ['IntConversion'],
    trunc: ['IntConversion'],
    panic: ['Panic'],
    assert: ['AssertionFailed'],
    assertEqual: ['AssertionFailed'],
};
/** Verifiers use the same contract that builds source signatures. */
export const runtimeImportErrors = (definition: string): readonly RuntimeErrorName[] =>
    checkedErrors[importName(definition)] ?? [];

/** What is known of an argument of a native: its type by name, and its value if a literal. */
export type NativeOperand = { readonly type?: string; readonly literal?: bigint };
/** The errors that the arguments of a call can rule out, by native. */
const avoidableErrors: Record<string, RuntimeErrorName | undefined> = {
    '/': 'DivisionByZero',
    '%': 'DivisionByZero',
    array: 'InvalidArrayLength',
};
/** The error that what is given to this native may rule out, if there is one. */
export const avoidableError = (definition: string): RuntimeErrorName | undefined =>
    avoidableErrors[importName(definition)];
const avoidableNames: ReadonlySet<string | undefined> = new Set(Object.values(avoidableErrors));
/**
 * Whether some call can do without the error `name` because of its arguments. A `catch` may name
 * such an error where nothing raises it, so that an edit to the body leaves the arm legal.
 */
export const isAvoidableError = (name: string): name is RuntimeErrorName =>
    avoidableNames.has(name);
/**
 * The error of a native that these arguments rule out. The checker, lowering and the IR verifiers
 * all decide it here: dividing a Float raises nothing, nor does dividing by a literal other than
 * zero, and a literal length that is not negative is a valid one.
 */
export function ruledOutError(
    definition: string,
    operands: readonly (NativeOperand | undefined)[],
): RuntimeErrorName | undefined {
    const error = avoidableError(definition);
    const [first, second] = operands;
    const ruledOut =
        error === 'DivisionByZero'
            ? first?.type === 'Float' ||
              second?.type === 'Float' ||
              (second?.literal !== undefined && second.literal !== 0n)
            : first?.literal !== undefined && first.literal >= 0n;
    return ruledOut ? error : undefined;
}
const tsImports = new Set([
    '[::]',
    '[:push:]',
    '[:reverse:]',
    '[:pop:]',
    'array',
    'size',
    '[]',
    'swapElements',
    'slice',
    'vectorPush',
    'vectorTakeLast',
    'vectorMove',
    'write',
    '+',
    '-',
    '*',
    '/',
    '%',
    '~-',
    'bitAnd',
    'bitOr',
    'bitXor',
    'bitNot',
    'bitShiftLeft',
    'bitShiftRight',
    'bitRotateLeft',
    'bitRotateRight',
    'toU8',
    'toU32',
    'toU64',
    'toInt',
    '==',
    '!=',
    '<',
    '>',
    '<=',
    '>=',
    'not',
    'intMin',
    'intMax',
    'toFloat',
    'floatToBits',
    'floatFromBits',
    'u64MulHigh',
    'charCode',
    'charFromCode',
    'round',
    'floor',
    'ceil',
    'trunc',
    'sqrt',
    'sin',
    'cos',
    'panic',
    'assert',
    'assertEqual',
    'heapsize',
    'dup',
    'fst',
    'charList',
    'stringCharCount',
    'stringByteCount',
    'stringSplit',
    'stringJoin',
    'stringStripPrefix',
    'stringToUtf8',
    'stringFromUtf8',
    'stringBuilderNew',
    'stringBuilderAppend',
    'stringBuilderTake',
    'stringBuilderByteCount',
    'stringCompare',
    'print',
    'getInput',
]);
/** Direct Wasm owns these implementations; synchronous input requires a Node host. */
const wasmImports = new Set([
    '[:reverse:]',
    '[:pop:]',
    'vectorPush',
    'vectorTakeLast',
    'vectorMove',
    'getInput',
    '+',
    '-',
    '*',
    '/',
    '%',
    '~-',
    '==',
    '!=',
    '<',
    '>',
    '<=',
    '>=',
    'not',
    'bitAnd',
    'bitOr',
    'bitXor',
    'bitNot',
    'bitShiftLeft',
    'bitShiftRight',
    'bitRotateLeft',
    'bitRotateRight',
    'toU8',
    'toU32',
    'toU64',
    'toInt',
    'intMin',
    'intMax',
    'toFloat',
    'floatToBits',
    'floatFromBits',
    'u64MulHigh',
    'charCode',
    'charFromCode',
    'round',
    'floor',
    'ceil',
    'trunc',
    'sqrt',
    'sin',
    'cos',
    'assert',
    'assertEqual',
    'panic',
    'heapsize',
    'fst',
    'dup',
    'charList',
    'stringCharCount',
    'stringByteCount',
    'stringSplit',
    'stringJoin',
    'stringStripPrefix',
    'stringToUtf8',
    'stringFromUtf8',
    'stringBuilderNew',
    'stringBuilderAppend',
    'stringBuilderTake',
    'stringBuilderByteCount',
    'stringCompare',
    '[::]',
    '[:push:]',
    'array',
    'size',
    '[]',
    'swapElements',
    'slice',
    'print',
    'write',
]);
export const runtimeImports: readonly RuntimeImport[] = importDefinitions.map((original) => {
    let entry: RuntimeImport = tsImports.has(original.name)
        ? { ...original, backends: [...original.backends, 'ts'] }
        : original;
    if (wasmImports.has(entry.name)) entry = { ...entry, backends: [...entry.backends, 'wasm'] };
    const errors = checkedErrors[entry.name];
    return errors || entry.waits
        ? {
              ...entry,
              signature: (s) => {
                  const type = entry.signature(s);
                  if (type.tag !== 'fn') throw Error('A runtime import must be a function');
                  if (entry.waits) s.effects.add(type.effects, ASYNC, -1);
                  if (entry.waits === 'uninterrupted') return type;
                  return {
                      ...type,
                      throws: errors ? runtimeErrorRow(...errors) : record([cancelledCase(WAITS)]),
                  };
              },
          }
        : entry;
});

/** The natives from a Float to a Float, which every target's math library has by these names. */
export const floatFunctions: ReadonlySet<string> = new Set(['sqrt', 'sin', 'cos']);

/** Natives a backend may spell as an infix operator: scalar operands, no effects, no traps. */
export const infixImports: readonly string[] = [
    '+',
    '-',
    '*',
    '/',
    '==',
    '!=',
    '<',
    '>',
    '>=',
    '<=',
];

const byName = new Map(runtimeImports.map((i) => [i.name, i]));

/** Host capabilities each runtime profile provides. */
export const runtimeCapabilities: Record<TargetConfig['runtime'], readonly HostCapability[]> = {
    native: ['stdout', 'stdin', 'files'],
    android: ['stdout', 'stdin', 'files'],
    'wasm-node': ['stdout', 'stdin'],
    'wasm-browser': ['stdout'],
    // An embedded page product: its host owns all I/O through hosted operations, so a program
    // that reaches the native console, stdin or files is refused rather than silently discarded.
    'wasm-direct-browser': [],
    go: ['stdout', 'stdin', 'files', 'threads', 'network'],
    // The JS/TS runtime provides cooperative tasks and channels, not OS threads.
    js: ['stdout', 'stdin', 'files', 'network', 'threads'],
};

/** Strip the `native/` definition prefix used in typed IR. */
export function importName(definition: string): string {
    return nativeName(definition) ?? definition;
}

const targetNames: Record<ImportBackend, string> = {
    reference: 'reference',
    c: 'C',
    go: 'Go',
    ts: 'TypeScript',
    wasm: 'Wasm',
};
/** The natives behind `async` and `Task` (`src/frontend/task-library.ts`). */
const startsTasks: ReadonlySet<string> = new Set([
    'taskStart',
    'taskWait',
    'taskWaitAll',
    'taskEnd',
    'taskDetach',
]);

/**
 * The single availability check: the import exists, the backend implements it,
 * and (given a target) the target's runtime provides its host capability.
 */
export function requireImport(
    definition: string,
    backend: ImportBackend,
    target?: TargetConfig,
    origin?: string,
): RuntimeImport {
    const name = importName(definition);
    const entry = byName.get(name);
    if (!entry)
        throw new BackendDiagnostic(
            'unknown-import',
            `No runtime import registered for ${name}`,
            origin,
        );
    if (startsTasks.has(name) && !entry.backends.includes(backend))
        throw new BackendDiagnostic(
            'unsupported-async',
            `\`async\` starts a task, which the ${targetNames[backend]} target does not support yet`,
            origin,
        );
    if (
        !entry.backends.includes(backend) ||
        (backend === 'wasm' && name === 'getInput' && !target?.features.includes('stdin'))
    )
        throw new BackendDiagnostic(
            'unsupported-import',
            `Runtime import ${name} has no ${backend} implementation`,
            origin,
        );
    if (
        target &&
        entry.capability &&
        !runtimeCapabilities[target.runtime].includes(entry.capability)
    )
        throw new BackendDiagnostic(
            'unavailable-capability',
            `Runtime import ${name} needs ${entry.capability}, which the ${target.runtime} runtime does not provide`,
            origin,
        );
    return entry;
}

/** Whether any of the given import definitions performs host I/O. */
export const usesHost = (definitions: Iterable<string>): boolean =>
    [...definitions].some((d) => !!byName.get(importName(d))?.capability);

const variables = (t: Ty | FlowTy, into = new Set<number>()): Set<number> => {
    switch (t.tag) {
        case 'meta':
        case 'rigid':
            into.add(t.id);
            break;
        case 'con':
            t.args.forEach((a) => variables(a, into));
            break;
        case 'tuple':
            t.items.forEach((a) => variables(a, into));
            break;
        case 'record':
            t.fields.forEach((f) => variables(f.type, into));
            if (t.rest) variables(t.rest, into);
            break;
        case 'union':
            variables(t.row, into);
            break;
        case 'fn':
            t.args.forEach((a) => variables(a, into));
            variables(t.result, into);
            break;
        case 'plain':
            variables(t.value, into);
            break;
        case 'flow':
            variables(t.read, into);
            variables(t.write, into);
            break;
    }
    return into;
};

/**
 * A `reads` parameter promises the native does not keep its argument. A native can only keep a
 * value of a generic type by putting it in its result or another owned argument, so a type
 * variable of a `reads` parameter may not appear in either; use an owned parameter instead.
 */
export function checkReads(entry: RuntimeImport, type: Ty): void {
    if (type.tag !== 'fn') return;
    // A number is a scalar: reading one and giving back another keeps nothing.
    const numeric = new Set(['Numeric', 'Ordered', 'Integer', 'Word']);
    const parameters = [...variables(type)];
    const scalars = new Set(
        entry.bounds
            ?.filter((bound) => numeric.has(bound.predicate))
            .map((bound) => parameters[bound.parameter]),
    );
    const kept = new Set<number>();
    variables(type.result, kept);
    type.args.forEach((a) => a.tag === 'plain' && a.mode !== SHARED && variables(a, kept));
    type.args.forEach((a) => {
        // A channel is only a handle: reading one, or a list of them, reads nothing of what it carries.
        const read = a.tag === 'plain' && a.value.tag === 'con' ? a.value : undefined;
        const item = read?.name === 'List' ? read.args[0]! : read;
        if (item?.tag === 'con' && item.name === CHANNEL) return;
        if (
            a.tag === 'plain' &&
            a.mode === SHARED &&
            [...variables(a)].some((v) => kept.has(v) && !scalars.has(v))
        )
            throw new BackendDiagnostic(
                'invalid-import',
                `Runtime import ${entry.name} reads a generic argument it may keep; make that parameter owned`,
            );
    });
}

/** Conventions must restate the signature: plain is owned, flow is lens. */
export function checkConventions(entry: RuntimeImport, type: Ty): void {
    const convention = (f: FlowTy): ImportConvention => (f.tag === 'plain' ? 'owned' : 'lens');
    if (
        type.tag !== 'fn' ||
        type.args.length !== entry.arguments.length ||
        type.args.some((a, i) => convention(a) !== entry.arguments[i]) ||
        convention(type.result) !== entry.result
    )
        throw new BackendDiagnostic(
            'invalid-import',
            `Runtime import ${entry.name} conventions disagree with its signature`,
        );
}
