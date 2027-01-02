/**
 * Declarative semantics of the shared runtime helpers, as conformance data. Each helper names
 * the runtime import it implements, its argument and result layouts, and test vectors. A vector
 * is a small Laminar program with the text it prints and what it returns or the checked error
 * it raises. Targets run the same vectors; the reference evaluator is the oracle for them.
 *
 * What the helper does, which conventions it takes and which errors it may raise is not
 * repeated here. It comes from `runtime-imports.ts` (conventions, errors, semantics) and
 * `native-semantics.ts` (`mayThrow`), through `helperContract`.
 */
import type { RuntimeErrorName } from '../runtime-errors.ts';
import {
    importName,
    runtimeImportErrors,
    runtimeImports,
    type ImportConvention,
} from '../runtime-imports.ts';
import { nativeSemantics } from '../native-semantics.ts';
import { nativeDefinition } from '../definition-names.ts';

export type ScalarLayout = 'Int' | 'Float' | 'Bool' | 'Char' | 'String' | 'Unit' | 'U8';

/**
 * The shape of a value a helper takes or gives, in the order the result protocol reports it.
 * `element` is the helper's own type variable: every `element` in one helper is one type, and
 * the vectors cover the types it is used at.
 */
export type Layout =
    | { kind: 'scalar'; type: ScalarLayout }
    | { kind: 'word' }
    | { kind: 'vector'; element: Layout }
    | { kind: 'list'; element: Layout }
    | { kind: 'option'; element: Layout }
    | { kind: 'result'; ok: Layout; error: Layout }
    | { kind: 'record'; fields: readonly Layout[] }
    | { kind: 'element' };

export const scalar = (type: ScalarLayout): Layout => ({ kind: 'scalar', type });
export const vector = (element: Layout): Layout => ({ kind: 'vector', element });
export const list = (element: Layout): Layout => ({ kind: 'list', element });
export const option = (element: Layout): Layout => ({ kind: 'option', element });
export const result = (ok: Layout, error: Layout): Layout => ({ kind: 'result', ok, error });
export const record = (...fields: Layout[]): Layout => ({ kind: 'record', fields });
export const word: Layout = { kind: 'word' };
export const element: Layout = { kind: 'element' };

/**
 * One test vector. `source` is a Laminar program whose last expression is the entry, run through
 * the checked-entry wrapper. The output is what the program prints, empty by default. The
 * outcome is what the entry returns, reported as the result protocol reports values (vectors
 * and tuples as arrays, records as arrays in field-name order, characters as strings, words and
 * safe integers as numbers, larger Ints as bigints), or the checked error it raises, with the
 * fields of its payload as the protocol reports them.
 */
export type HelperVector = {
    readonly name: string;
    readonly source: string;
    readonly output?: string;
} & (
    | { readonly returns: unknown }
    | { readonly error: RuntimeErrorName; readonly payload?: readonly unknown[] }
);

export type HelperSpec = {
    /** A stable id for the helper, used in test names and by the target conformance lanes. */
    readonly name: string;
    /** The runtime import it implements. Absent for a display rule with no import. */
    readonly native?: string;
    /** Argument layouts, in source order. Conventions come from the import. */
    readonly arguments: readonly Layout[];
    readonly result: Layout;
    /** How the helper's text reads, where its output is text rather than a value. */
    readonly display?: string;
    readonly vectors: readonly HelperVector[];
};

/** What the runtime import of a helper contracts, read from the registry rather than copied. */
export type HelperContract = {
    readonly arguments: readonly ImportConvention[];
    readonly result: ImportConvention;
    readonly errors: readonly RuntimeErrorName[];
    readonly semantics: string;
    readonly mayThrow: boolean | undefined;
};

export function helperContract(spec: HelperSpec): HelperContract | undefined {
    if (!spec.native) return undefined;
    const name = importName(spec.native);
    const entry = runtimeImports.find((i) => i.name === name);
    if (!entry) throw Error(`No runtime import registered for ${name}`);
    return {
        arguments: entry.arguments,
        result: entry.result,
        errors: runtimeImportErrors(name),
        semantics: entry.semantics,
        mayThrow: nativeSemantics(nativeDefinition(name))?.mayThrow,
    };
}

// Shorthand for vectors. Errors with no payload pass none.
const ok = (name: string, source: string, returns: unknown, output?: string): HelperVector =>
    output === undefined ? { name, source, returns } : { name, source, returns, output };
const fails = (
    name: string,
    source: string,
    error: RuntimeErrorName,
    payload?: readonly unknown[],
    output?: string,
): HelperVector => ({
    name,
    source,
    error,
    ...(payload === undefined ? {} : { payload }),
    ...(output === undefined ? {} : { output }),
});

/** The high and low 32 bits of a `Float`'s bits, as a tuple of two numbers in a vector. */
const bitsOf = (float: string): string =>
    `(bitShiftRight(Float.toBits(${float}), 32), bitAnd(Float.toBits(${float}), U64.fromInteger(4294967295)))`;
/** A `U64` whose high and low 32 bits are the given numbers. */
const bitWord = (high: number, low: number): string =>
    `bitOr(bitShiftLeft(U64.fromInteger(${high}), 32), U64.fromInteger(${low}))`;

/** The product's high 64 bits, split into its high and low 32 bits, computed with BigInt. */
const highHalvesOf = (a: bigint, b: bigint): [number, number] => {
    const high = (a * b) >> 64n;
    return [Number(high >> 32n), Number(high & 0xffffffffn)];
};
/** Source for the high and low 32 bits of `U64.mulHigh` of two U64 expressions. */
const mulHighHalves = (a: string, b: string): string =>
    `(bitShiftRight(U64.mulHigh(${a}, ${b}), 32), bitAnd(U64.mulHigh(${a}, ${b}), U64.fromInteger(4294967295)))`;
/** A U64 value from its high and low 32-bit halves, as a BigInt. */
const wordOf = (high: number, low: number): bigint => (BigInt(high) << 32n) | BigInt(low);
/** A vector of `U64.mulHigh` whose expected halves are computed with BigInt. */
const mulHighVector = (name: string, a: bigint, b: bigint): HelperVector =>
    ok(
        name,
        mulHighHalves(
            bitWord(Number(a >> 32n), Number(a & 0xffffffffn)),
            bitWord(Number(b >> 32n), Number(b & 0xffffffffn)),
        ),
        highHalvesOf(a, b),
    );

export const runtimeHelpers: readonly HelperSpec[] = [
    {
        name: 'string-equality',
        native: '==',
        arguments: [scalar('String'), scalar('String')],
        result: scalar('Bool'),
        vectors: [
            ok('equal strings', '"x" == "x"', true),
            ok('different strings', '"x" == "y"', false),
            ok('a prefix is not equal', '"ab" == "abc"', false),
            ok('empty strings are equal', '"" == ""', true),
            ok('non-ASCII text', '"é 😀" == "é 😀"', true),
            ok('escapes compare by value', '"a\\nb" == "a\\nb"', true),
        ],
    },
    {
        name: 'structural-equality',
        native: '==',
        arguments: [element, element],
        result: scalar('Bool'),
        vectors: [
            ok('variants and tuples', '(Some((1, "a")) == Some((1, "a")), Some(1) == None)', [
                true,
                false,
            ]),
            ok('vectors compare their elements', '([:1, 2:] == [:1, 2:], [:1:] == [:1, 2:])', [
                true,
                false,
            ]),
            ok('NaN is unequal to itself', '(0.0 / 0.0) == (0.0 / 0.0)', false),
            ok('zero of either sign is zero', '0.0 == (0.0 * (0.0 - 1.0))', true),
            ok('unit is equal to unit', '() == ()', true),
        ],
    },
    {
        name: 'vector-index',
        native: '[]',
        arguments: [scalar('Int'), vector(element)],
        result: element,
        vectors: [
            ok('reads an element', '{let mut v = [:1, 2:]\n dup(~v[1])}', 2),
            ok('writes an element', '{let mut v = [:1, 2, 3:]\n v[1] := 9\n v}', [1, 9, 3]),
            ok('reads a string element', '{let mut v = [:"a", "b":]\n dup(~v[0])}', 'a'),
            fails('index past the end', '{let mut v = [:1:]\n dup(~v[1])}', 'IndexOutOfBounds', [
                [1, 1],
            ]),
            fails('negative index', '{let mut v = [:1:]\n dup(~v[0 - 1])}', 'IndexOutOfBounds', [
                [-1, 1],
            ]),
            fails(
                'write past the end',
                '{let mut v = [:1, 2:]\n v[2] := 9\n v}',
                'IndexOutOfBounds',
                [[2, 2]],
            ),
        ],
    },
    {
        name: 'vector-size',
        native: 'size',
        arguments: [vector(element)],
        result: scalar('Int'),
        vectors: [
            ok('size of a literal', '{let mut v = [:1, 2:]\n Vector.size(~v)}', 2),
            ok('size of an empty vector', '{let mut v = Vector.array(0, 0)\n Vector.size(~v)}', 0),
        ],
    },
    {
        name: 'vector-array',
        native: 'array',
        arguments: [scalar('Int'), element],
        result: vector(element),
        vectors: [
            ok('repeats the element', 'Vector.array(3, "a")', ['a', 'a', 'a']),
            ok(
                'each element is a copy',
                '{let mut v = Vector.array(2, [:"x", "y":])\n v[1][0] := "q"\n v}',
                [
                    ['x', 'y'],
                    ['q', 'y'],
                ],
            ),
            ok('zero length is empty', 'Vector.array(0, 7)', []),
            fails('negative length', 'Vector.array(0 - 1, 0)', 'InvalidArrayLength', [-1]),
        ],
    },
    {
        name: 'vector-swap',
        native: 'swapElements',
        arguments: [vector(element), scalar('Int'), scalar('Int')],
        result: scalar('Unit'),
        vectors: [
            ok(
                'exchanges two elements',
                '{let mut v = [:1, 2, 3:]\n Vector.swapElements(~v, 0, 2)\n v}',
                [3, 2, 1],
            ),
            ok(
                'equal indexes leave the vector as it was',
                '{let mut v = [:1, 2, 3:]\n Vector.swapElements(~v, 1, 1)\n v}',
                [1, 2, 3],
            ),
            fails(
                'index past the end',
                '{let mut v = [:1, 2, 3:]\n Vector.swapElements(~v, 0, 3)}',
                'IndexOutOfBounds',
                [[3, 3]],
            ),
            fails(
                'negative index',
                '{let mut v = [:1, 2, 3:]\n Vector.swapElements(~v, 0 - 1, 1)}',
                'IndexOutOfBounds',
                [[-1, 3]],
            ),
        ],
    },
    {
        name: 'vector-slice',
        native: 'slice',
        arguments: [vector(element), scalar('Int'), scalar('Int')],
        result: vector(element),
        vectors: [
            ok(
                'size of a slice',
                '{let mut v = [:1, 2, 3:]\n Vector.size(~Vector.slice(~v, 1, 3))}',
                2,
            ),
            ok(
                'an empty slice at the end',
                '{let mut v = [:1, 2, 3:]\n dup(~Vector.slice(~v, 3, 3))}',
                [],
            ),
            ok(
                'writes through the view',
                'fn bump(mut ~w) {w[0] := 9\n ()}\n{let mut v = [:1, 2, 3:]\n bump(~Vector.slice(~v, 1, 3))\n v}',
                [1, 9, 3],
            ),
            fails(
                'end past the size',
                '{let mut v = [:1, 2, 3:]\n Vector.size(~Vector.slice(~v, 1, 4))}',
                'InvalidSlice',
                [[4, 3, 1]],
            ),
            fails(
                'start after end',
                '{let mut v = [:1, 2, 3:]\n Vector.size(~Vector.slice(~v, 2, 1))}',
                'InvalidSlice',
                [[1, 3, 2]],
            ),
            fails(
                'negative start',
                '{let mut v = [:1, 2, 3:]\n Vector.size(~Vector.slice(~v, 0 - 1, 1))}',
                'InvalidSlice',
                [[1, 3, -1]],
            ),
        ],
    },
    {
        name: 'string-char-list',
        native: 'charList',
        arguments: [scalar('String')],
        result: list(scalar('Char')),
        vectors: [
            ok('code points in order', 'String.charList("aé😀")', ['a', 'é', '😀']),
            ok('empty string', 'String.charList("")', []),
        ],
    },
    {
        name: 'string-char-count',
        native: 'stringCharCount',
        arguments: [scalar('String')],
        result: scalar('Int'),
        vectors: [
            ok('empty string', 'String.charCount("")', 0),
            ok('ASCII', 'String.charCount("abc")', 3),
            ok('two-, three- and four-byte scalars', 'String.charCount("aé€😀")', 4),
            ok('a combining mark is a separate scalar', 'String.charCount("e\u0301")', 2),
            ok('NUL is a scalar', 'String.charCount("${Char.fromCode(0)}")', 1),
        ],
    },
    {
        name: 'string-byte-count',
        native: 'stringByteCount',
        arguments: [scalar('String')],
        result: scalar('Int'),
        vectors: [
            ok('empty string', 'String.byteCount("")', 0),
            ok('ASCII', 'String.byteCount("abc")', 3),
            ok('UTF-8 widths', 'String.byteCount("aé€😀")', 10),
            ok('a combining mark adds a second character', 'String.byteCount("e\u0301")', 3),
            ok('NUL is one byte', 'String.byteCount("${Char.fromCode(0)}")', 1),
        ],
    },
    {
        // The vectors go through `String.compare`, whose `Ordering` a `match` turns into an Int.
        name: 'string-compare',
        native: 'stringCompare',
        arguments: [scalar('String'), scalar('String')],
        result: scalar('Int'),
        vectors: [
            ok(
                'two empty strings',
                '{ match String.compare("", "") { Ordering.Less -> -1\n Ordering.Equal -> 0\n Ordering.Greater -> 1 } }',
                0,
            ),
            ok(
                'empty is less than any string',
                '{ match String.compare("", "a") { Ordering.Less -> -1\n Ordering.Equal -> 0\n Ordering.Greater -> 1 } }',
                -1,
            ),
            ok(
                'a proper prefix is less',
                '{ match String.compare("ab", "abc") { Ordering.Less -> -1\n Ordering.Equal -> 0\n Ordering.Greater -> 1 } }',
                -1,
            ),
            ok(
                'a longer string is greater',
                '{ match String.compare("abc", "ab") { Ordering.Less -> -1\n Ordering.Equal -> 0\n Ordering.Greater -> 1 } }',
                1,
            ),
            ok(
                'embedded NUL sorts below any scalar',
                '{ match String.compare("a${Char.fromCode(0)}", "a") { Ordering.Less -> -1\n Ordering.Equal -> 0\n Ordering.Greater -> 1 } }',
                1,
            ),
            ok(
                'NUL bytes compare as bytes',
                '{ match String.compare("a${Char.fromCode(0)}b", "a${Char.fromCode(0)}c") { Ordering.Less -> -1\n Ordering.Equal -> 0\n Ordering.Greater -> 1 } }',
                -1,
            ),
            ok(
                'U+1F600 is greater than U+FF21',
                '{ match String.compare("😀", "Ａ") { Ordering.Less -> -1\n Ordering.Equal -> 0\n Ordering.Greater -> 1 } }',
                1,
            ),
            ok(
                'a combining mark follows its base',
                '{ match String.compare("e\u0301", "é") { Ordering.Less -> -1\n Ordering.Equal -> 0\n Ordering.Greater -> 1 } }',
                -1,
            ),
            ok(
                'equal multi-byte text',
                '{ match String.compare("aé€😀", "aé€😀") { Ordering.Less -> -1\n Ordering.Equal -> 0\n Ordering.Greater -> 1 } }',
                0,
            ),
        ],
    },
    {
        name: 'string-split',
        native: 'stringSplit',
        arguments: [scalar('String'), scalar('String')],
        result: list(scalar('String')),
        vectors: [
            ok('empty text is one empty field', 'String.split("", ",")', ['']),
            ok('empty separator on empty text', 'String.split("", "")', []),
            ok('empty separator splits scalars', 'String.split("aé😀", "")', ['a', 'é', '😀']),
            ok('leading, consecutive and trailing empties', 'String.split(",a,,b,", ",")', [
                '',
                'a',
                '',
                'b',
                '',
            ]),
            ok('a multiscalar separator', 'String.split("x::y::z", "::")', ['x', 'y', 'z']),
            ok('non-overlapping matches', 'String.split("aaaa", "aa")', ['', '', '']),
            ok('a Unicode separator', 'String.split("a😀b😀c", "😀")', ['a', 'b', 'c']),
            ok('a NUL separator', 'String.split("a${Char.fromCode(0)}b", "${Char.fromCode(0)}")', [
                'a',
                'b',
            ]),
        ],
    },
    {
        name: 'string-join',
        native: 'stringJoin',
        arguments: [list(scalar('String')), scalar('String')],
        result: scalar('String'),
        vectors: [
            ok('empty list', 'String.join([], ",")', ''),
            ok('empty parts keep separators', 'String.join(["", "a", "", "b", ""], ",")', ',a,,b,'),
            ok('empty separator', 'String.join(["a", "b"], "")', 'ab'),
            ok('multiscalar separator', 'String.join(["a", "b"], "::")', 'a::b'),
            ok('Unicode parts', 'String.join(["é", "😀"], "|")', 'é|😀'),
            ok('NUL separator', 'String.join(["a", "b"], "${Char.fromCode(0)}")', 'a\0b'),
        ],
    },
    {
        name: 'string-to-utf8',
        native: 'stringToUtf8',
        arguments: [scalar('String')],
        result: vector(scalar('U8')),
        vectors: [
            ok('empty text', 'String.toUtf8("")', []),
            ok(
                'one to four byte scalars',
                'String.toUtf8("aé€😀")',
                [97, 195, 169, 226, 130, 172, 240, 159, 152, 128],
            ),
            ok('NUL', 'String.toUtf8("${Char.fromCode(0)}")', [0]),
        ],
    },
    {
        name: 'string-from-utf8',
        native: 'stringFromUtf8',
        arguments: [vector(scalar('U8'))],
        result: result(scalar('String'), record(scalar('Int'))),
        vectors: [
            ok(
                'text with every sequence length',
                '{ let mut b = String.toUtf8("aé€😀")\n String.fromUtf8(~b) }',
                { kind: 'variant', name: 'Ok', items: ['aé€😀'] },
            ),
            ok(
                'a byte order mark is kept',
                '{ let mut b = [:U8.fromInteger(239), U8.fromInteger(187), U8.fromInteger(191):]\n String.fromUtf8(~b) }',
                { kind: 'variant', name: 'Ok', items: ['\ufeff'] },
            ),
            ok(
                'a stray continuation byte',
                '{ let mut b = [:U8.fromInteger(97), U8.fromInteger(128):]\n String.fromUtf8(~b) }',
                { kind: 'variant', name: 'Err', items: [[1]] },
            ),
            ok(
                'an overlong form',
                '{ let mut b = [:U8.fromInteger(192), U8.fromInteger(128):]\n String.fromUtf8(~b) }',
                { kind: 'variant', name: 'Err', items: [[0]] },
            ),
            ok(
                'a surrogate',
                '{ let mut b = [:U8.fromInteger(237), U8.fromInteger(160), U8.fromInteger(128):]\n String.fromUtf8(~b) }',
                { kind: 'variant', name: 'Err', items: [[0]] },
            ),
            ok(
                'a value above U+10FFFF',
                '{ let mut b = [:U8.fromInteger(244), U8.fromInteger(144), U8.fromInteger(128), U8.fromInteger(128):]\n String.fromUtf8(~b) }',
                { kind: 'variant', name: 'Err', items: [[0]] },
            ),
            ok(
                'a truncated sequence',
                '{ let mut b = [:U8.fromInteger(97), U8.fromInteger(195):]\n String.fromUtf8(~b) }',
                { kind: 'variant', name: 'Err', items: [[1]] },
            ),
        ],
    },
    {
        name: 'string-strip-prefix',
        native: 'stringStripPrefix',
        arguments: [scalar('String'), scalar('String')],
        result: option(scalar('String')),
        vectors: [
            ok('matching prefix', 'String.stripPrefix("hello", "he")', {
                kind: 'variant',
                name: 'Some',
                items: ['llo'],
            }),
            ok('missing prefix', 'String.stripPrefix("hello", "lo")', {
                kind: 'variant',
                name: 'None',
                items: [],
            }),
            ok('an empty prefix keeps the whole text', 'String.stripPrefix("abc", "")', {
                kind: 'variant',
                name: 'Some',
                items: ['abc'],
            }),
            ok('the whole text is the prefix', 'String.stripPrefix("abc", "abc")', {
                kind: 'variant',
                name: 'Some',
                items: [''],
            }),
            ok('empty text and empty prefix', 'String.stripPrefix("", "")', {
                kind: 'variant',
                name: 'Some',
                items: [''],
            }),
            ok('empty text and a non-empty prefix', 'String.stripPrefix("", "a")', {
                kind: 'variant',
                name: 'None',
                items: [],
            }),
            ok('Unicode prefix', 'String.stripPrefix("é😀!", "é😀")', {
                kind: 'variant',
                name: 'Some',
                items: ['!'],
            }),
            ok(
                'NUL in the prefix',
                'String.stripPrefix("a${Char.fromCode(0)}b", "a${Char.fromCode(0)}")',
                { kind: 'variant', name: 'Some', items: ['b'] },
            ),
        ],
    },
    {
        name: 'add',
        native: '+',
        arguments: [element, element],
        result: element,
        vectors: [
            ok('an Int wraps at 64 bits', '9223372036854775807 + 1', -9223372036854775808n),
            ok('a Float is IEEE-754 addition', '0.1 + 0.2', 0.30000000000000004),
        ],
    },
    {
        name: 'division',
        native: '/',
        arguments: [element, element],
        result: element,
        vectors: [
            ok('an Int truncates toward zero', '(0 - 7) / 2', -3),
            ok(
                'the least Int over -1 wraps',
                '(0 - 9223372036854775807 - 1) / (0 - 1)',
                -9223372036854775808n,
            ),
            ok('a Float divided by zero is infinite', '1.0 / 0.0', Infinity),
            fails('an Int divided by zero', '{1 / 0}', 'DivisionByZero'),
        ],
    },
    {
        name: 'remainder',
        native: '%',
        arguments: [element, element],
        result: element,
        vectors: [
            ok('the result has the dividend sign', '(0 - 7) % 2', -1),
            fails('an Int remainder by zero', '{7 % 0}', 'DivisionByZero'),
        ],
    },
    {
        name: 'float-round',
        native: 'round',
        arguments: [scalar('Float')],
        result: scalar('Int'),
        vectors: [
            ok('halves go toward +Infinity', '(Float.round(2.5), Float.round(0.0 - 2.5))', [3, -2]),
            ok('the largest value below one half is zero', 'Float.round(0.49999999999999994)', 0),
            fails(
                'no Int for the value',
                '{Float.round(1000000000000000000000000000000.0)}',
                'IntConversion',
                [1e30],
            ),
        ],
    },
    {
        name: 'float-floor',
        native: 'floor',
        arguments: [scalar('Float')],
        result: scalar('Int'),
        vectors: [
            ok('the greatest Int not above', 'Float.floor(0.0 - 2.5)', -3),
            fails(
                'no Int at 2 to the 63',
                '{Float.floor(9223372036854775808.0)}',
                'IntConversion',
                [9223372036854775808],
            ),
        ],
    },
    {
        name: 'float-sqrt',
        native: 'sqrt',
        arguments: [scalar('Float')],
        result: scalar('Float'),
        vectors: [
            ok('is correctly rounded', 'Float.sqrt(2.0)', 1.4142135623730951),
            ok('keeps the sign of zero', '(Float.sqrt(0.0), Float.sqrt(-0.0))', [0, -0]),
            ok('is NaN below zero', '(Float.sqrt(-1.0), Float.sqrt(-1.0 / 0.0))', [NaN, NaN]),
            ok('of infinity', 'Float.sqrt(1.0 / 0.0)', Infinity),
        ],
    },
    // The last digits of these two are each target's own, so the inexact ones are rounded.
    {
        name: 'float-sin',
        native: 'sin',
        arguments: [scalar('Float')],
        result: scalar('Float'),
        vectors: [
            ok('keeps the sign of zero', '(Float.sin(0.0), Float.sin(-0.0))', [0, -0]),
            ok(
                'takes radians',
                '(Float.round(Float.sin(1.0) * 1000000000000.0), Float.round(Float.sin(-100000.0) * 1000000000000.0))',
                [841470984808, -35748797972],
            ),
            ok('is NaN for an infinity', 'Float.sin(1.0 / 0.0)', NaN),
        ],
    },
    {
        name: 'float-cos',
        native: 'cos',
        arguments: [scalar('Float')],
        result: scalar('Float'),
        vectors: [
            ok('is one at zero', '(Float.cos(0.0), Float.cos(-0.0))', [1, 1]),
            ok(
                'takes radians',
                '(Float.round(Float.cos(1.0) * 1000000000000.0), Float.round(Float.cos(-100000.0) * 1000000000000.0))',
                [540302305868, -999360807438],
            ),
            ok('is NaN for an infinity', 'Float.cos(1.0 / 0.0)', NaN),
        ],
    },
    // A word is compared through its halves, each below 2^32, so that every target reports it
    // exactly; a U64 above the safe integers would otherwise round on the way back.
    {
        name: 'float-to-bits',
        native: 'floatToBits',
        arguments: [scalar('Float')],
        result: word,
        vectors: [
            ok('of one', bitsOf('1.0'), [1072693248, 0]),
            ok('of minus one', bitsOf('-1.0'), [3220176896, 0]),
            ok('of positive zero', bitsOf('0.0'), [0, 0]),
            ok('of negative zero keeps its sign', bitsOf('-0.0'), [2147483648, 0]),
            ok('of infinity', bitsOf('1.0 / 0.0'), [2146435072, 0]),
            ok('of minus infinity', bitsOf('-1.0 / 0.0'), [4293918720, 0]),
            ok('of a NaN from zero over zero', bitsOf('0.0 / 0.0'), [2146959360, 0]),
            ok('of a NaN below zero', bitsOf('Float.sqrt(-1.0)'), [2146959360, 0]),
        ],
    },
    {
        name: 'float-from-bits',
        native: 'floatFromBits',
        arguments: [word],
        result: scalar('Float'),
        vectors: [
            ok('of the bits of one', `Float.fromBits(${bitWord(1072693248, 0)}) == 1.0`, true),
            ok(
                'keeps the sign of zero',
                `(1.0 / Float.fromBits(${bitWord(2147483648, 0)}) < 0.0, 1.0 / Float.fromBits(${bitWord(0, 0)}) > 0.0)`,
                [true, true],
            ),
            ok('of the smallest subnormal', bitsOf(`Float.fromBits(${bitWord(0, 1)})`), [0, 1]),
            ok(
                'of the largest subnormal',
                bitsOf(`Float.fromBits(${bitWord(1048575, 4294967295)})`),
                [1048575, 4294967295],
            ),
            ok(
                'of the smallest normal',
                bitsOf(`Float.fromBits(${bitWord(1048576, 0)})`),
                [1048576, 0],
            ),
            ok(
                'of the largest finite',
                bitsOf(`Float.fromBits(${bitWord(2146435071, 4294967295)})`),
                [2146435071, 4294967295],
            ),
            ok('of infinity', `Float.fromBits(${bitWord(2146435072, 0)}) == 1.0 / 0.0`, true),
            ok(
                'of a signalling NaN, which toBits makes canonical',
                bitsOf(`Float.fromBits(${bitWord(2146435072, 1)})`),
                [2146959360, 0],
            ),
        ],
    },
    {
        name: 'u64-mul-high',
        native: 'u64MulHigh',
        arguments: [word, word],
        result: word,
        vectors: [
            mulHighVector('of zero and one', 0n, 1n),
            mulHighVector('of one and the maximum', 1n, (1n << 64n) - 1n),
            mulHighVector('of zero and the maximum', 0n, (1n << 64n) - 1n),
            mulHighVector('of the maximum squared', (1n << 64n) - 1n, (1n << 64n) - 1n),
            mulHighVector('of the maximum and one', (1n << 64n) - 1n, 1n),
            mulHighVector('of 2^32 squared', 1n << 32n, 1n << 32n),
            mulHighVector('of 2^32 - 1 times 2^32', (1n << 32n) - 1n, 1n << 32n),
            mulHighVector(
                'of the low halves squared, which carry',
                (1n << 32n) - 1n,
                (1n << 32n) - 1n,
            ),
            mulHighVector('of 2^63 times 2', 1n << 63n, 2n),
            mulHighVector('of 2^63 squared', 1n << 63n, 1n << 63n),
            mulHighVector(
                'of two values with only their high halves set',
                ((1n << 32n) - 1n) << 32n,
                ((1n << 32n) - 1n) << 32n,
            ),
            mulHighVector('of (2^32 + 1) times the maximum', (1n << 32n) + 1n, (1n << 64n) - 1n),
            // Fixed pairs of 32-bit halves from a seeded xorshift generator, as [high, low] for each operand.
            mulHighVector(
                'random pair 1',
                wordOf(2137794571, 3936936935),
                wordOf(3832617351, 486124512),
            ),
            mulHighVector(
                'random pair 2',
                wordOf(890718785, 1488494775),
                wordOf(1657675770, 3629849654),
            ),
            mulHighVector(
                'random pair 3',
                wordOf(3968046892, 2545313678),
                wordOf(217650739, 3195218113),
            ),
            mulHighVector(
                'random pair 4',
                wordOf(270491269, 2642271952),
                wordOf(534288165, 1345360237),
            ),
            mulHighVector(
                'random pair 5',
                wordOf(2274643051, 310840079),
                wordOf(919213157, 3383961305),
            ),
            mulHighVector(
                'random pair 6',
                wordOf(884749420, 2811942612),
                wordOf(887637675, 1850267257),
            ),
            mulHighVector(
                'random pair 7',
                wordOf(2653696489, 1128593813),
                wordOf(1866761263, 3045242150),
            ),
            mulHighVector(
                'random pair 8',
                wordOf(516639162, 2943891916),
                wordOf(3217678927, 1987001023),
            ),
            mulHighVector(
                'random pair 9',
                wordOf(2612012206, 3255741194),
                wordOf(4030080404, 2700686556),
            ),
            mulHighVector(
                'random pair 10',
                wordOf(1161599540, 1912893877),
                wordOf(393137097, 2112271382),
            ),
        ],
    },
    {
        name: 'char-from-code',
        native: 'charFromCode',
        arguments: [scalar('Int')],
        result: scalar('Char'),
        vectors: [
            ok('a scalar value', 'Char.fromCode(65)', 'A'),
            fails('a surrogate', '{Char.fromCode(55296)}', 'InvalidCharCode', [55296]),
            fails(
                'past the last code point',
                '{Char.fromCode(1114112)}',
                'InvalidCharCode',
                [1114112],
            ),
        ],
    },
    {
        name: 'char-code',
        native: 'charCode',
        arguments: [scalar('Char')],
        result: scalar('Int'),
        vectors: [
            ok('code of a character', 'Char.code(Char.fromCode(128512))', 128512),
            ok('code of an accented character', "Char.code('é')", 233),
        ],
    },
    {
        name: 'word-from-int',
        native: 'toU8',
        arguments: [scalar('Int')],
        result: word,
        vectors: [
            ok('keeps the low bits', 'U8.fromInteger(257)', 1),
            ok('a negative Int keeps its low bits', 'U8.fromInteger(0 - 1)', 255),
        ],
    },
    {
        name: 'bit-and',
        native: 'bitAnd',
        arguments: [word, word],
        result: word,
        vectors: [ok('bitwise and', 'bitAnd(U8.fromInteger(12), U8.fromInteger(10))', 8)],
    },
    {
        name: 'bit-shift-left',
        native: 'bitShiftLeft',
        arguments: [word, scalar('Int')],
        result: word,
        vectors: [
            ok('discards the high bits', 'bitShiftLeft(U8.fromInteger(255), 1)', 254),
            ok('a count of the width gives zero', 'bitShiftLeft(U8.fromInteger(1), 8)', 0),
            fails(
                'a negative count',
                'bitShiftLeft(U8.fromInteger(1), 0 - 1)',
                'NegativeShift',
                [-1],
            ),
        ],
    },
    {
        name: 'bit-shift-right',
        native: 'bitShiftRight',
        arguments: [word, scalar('Int')],
        result: word,
        vectors: [
            ok('fills with zeros', 'bitShiftRight(U8.fromInteger(128), 7)', 1),
            ok('a count of the width gives zero', 'bitShiftRight(U8.fromInteger(128), 8)', 0),
            fails(
                'a negative count',
                'bitShiftRight(U8.fromInteger(1), 0 - 1)',
                'NegativeShift',
                [-1],
            ),
        ],
    },
    {
        name: 'bit-rotate-left',
        native: 'bitRotateLeft',
        arguments: [word, scalar('Int')],
        result: word,
        vectors: [
            ok('rotates by the count', 'bitRotateLeft(U8.fromInteger(129), 1)', 3),
            ok('the count is taken modulo the width', 'bitRotateLeft(U8.fromInteger(1), 9)', 2),
            ok('a negative count rotates right', 'bitRotateLeft(U8.fromInteger(1), 0 - 1)', 128),
        ],
    },
    {
        name: 'print',
        native: 'print',
        arguments: [scalar('String')],
        result: scalar('Unit'),
        display: 'The string as its value, then a newline. No quoting or escaping.',
        vectors: [
            ok('writes text and a newline', 'print("hi")', null, 'hi\n'),
            ok('an empty string is a bare newline', 'print("")', null, '\n'),
            ok('escapes are the string value', 'print("x\\ty\\"\\\\")', null, 'x\ty"\\\n'),
            ok('non-ASCII text', 'print("é😀")', null, 'é😀\n'),
            ok('a sequence keeps its order', '{print("a")\n print("b${1}")\n 3}', 3, 'a\nb1\n'),
        ],
    },
    {
        name: 'write',
        native: 'write',
        arguments: [scalar('String')],
        result: scalar('Unit'),
        display: 'The string as its value, with no newline.',
        vectors: [ok('writes without a newline', '{write("a")\n write("b")}', null, 'ab')],
    },
    {
        name: 'assert',
        native: 'assert',
        arguments: [scalar('Bool')],
        result: scalar('Unit'),
        vectors: [
            ok('a true condition passes', 'assert(true)', null),
            fails('a false condition', '{assert(1 == 2)}', 'AssertionFailed', [
                'The condition is false',
            ]),
        ],
    },
    {
        name: 'assert-equal',
        native: 'assertEqual',
        arguments: [element, element],
        result: scalar('Unit'),
        display:
            'The failure message gives each operand as source writes it: a Float keeps its point (`1.0`), a string is quoted, a Char is in single quotes, and NaN, Infinity and -0.0 are spelled out.',
        vectors: [
            ok('equal values pass', '{assertEqual(1, 1)}', null),
            fails('strings are quoted', '{assertEqual("a", "b")}', 'AssertionFailed', [
                'assertEqual failed\n  actual:   "a"\n  expected: "b"',
            ]),
            fails(
                'an integral Float keeps its point',
                '{assertEqual(0.0 - 3.0, 1.0)}',
                'AssertionFailed',
                ['assertEqual failed\n  actual:   -3.0\n  expected: 1.0'],
            ),
            fails(
                'a fractional Float and a Float from an Int literal',
                '{assertEqual(1.5, 2)}',
                'AssertionFailed',
                ['assertEqual failed\n  actual:   1.5\n  expected: 2.0'],
            ),
            fails('negative zero', '{assertEqual(0.0 * (0.0 - 1.0), 1.0)}', 'AssertionFailed', [
                'assertEqual failed\n  actual:   -0.0\n  expected: 1.0',
            ]),
            fails('NaN', '{assertEqual(0.0 / 0.0, 1.0)}', 'AssertionFailed', [
                'assertEqual failed\n  actual:   NaN\n  expected: 1.0',
            ]),
            fails('characters', "{assertEqual('a', 'b')}", 'AssertionFailed', [
                "assertEqual failed\n  actual:   'a'\n  expected: 'b'",
            ]),
            fails('tuples', '{assertEqual((1, "x"), (2, "y"))}', 'AssertionFailed', [
                'assertEqual failed\n  actual:   (1, "x")\n  expected: (2, "y")',
            ]),
            fails('variants', '{assertEqual(Some(1), None)}', 'AssertionFailed', [
                'assertEqual failed\n  actual:   Some(1)\n  expected: None',
            ]),
            fails('vectors', '{assertEqual([:1:], [:2:])}', 'AssertionFailed', [
                'assertEqual failed\n  actual:   [:1:]\n  expected: [:2:]',
            ]),
            fails('records', '{assertEqual({y: "b", x: 1}, {x: 2, y: "c"})}', 'AssertionFailed', [
                'assertEqual failed\n  actual:   {x: 1, y: "b"}\n  expected: {x: 2, y: "c"}',
            ]),
            fails(
                'nested and empty records',
                '{assertEqual({a: {b: ()}, e: {}}, {a: {b: ()}, e: {}, })\n assertEqual({a: [:{b: 1}:], e: ((), ())}, {a: [:{b: 2}:], e: ((), ())})}',
                'AssertionFailed',
                [
                    'assertEqual failed\n  actual:   {a: [:{b: 1}:], e: ((), ())}\n  expected: {a: [:{b: 2}:], e: ((), ())}',
                ],
            ),
            fails(
                'records that erase to one layout',
                '{try {\n assertEqual({x: 1}, {x: 2})\n } catch { AssertionFailed(m) -> print(m) }\n assertEqual({y: 1}, {y: 2})}',
                'AssertionFailed',
                ['assertEqual failed\n  actual:   {y: 1}\n  expected: {y: 2}'],
                'assertEqual failed\n  actual:   {x: 1}\n  expected: {x: 2}\n',
            ),
            fails(
                'a generic helper at two records',
                'fn same(a, b) { assertEqual(a, b) }\n{try {\n same({x: 1}, {x: 2})\n } catch { AssertionFailed(m) -> print(m) }\n same({y: 1}, {y: 2})}',
                'AssertionFailed',
                ['assertEqual failed\n  actual:   {y: 1}\n  expected: {y: 2}'],
                'assertEqual failed\n  actual:   {x: 1}\n  expected: {x: 2}\n',
            ),
            fails(
                'a generic helper at a Float',
                'fn same(a, b) { assertEqual(a, b) }\n{same((1.0, 1), (2.0, 1))}',
                'AssertionFailed',
                ['assertEqual failed\n  actual:   (1.0, 1)\n  expected: (2.0, 1)'],
            ),
            fails(
                'the native as a value at two records',
                'fn check(f, a, b) { f(a, b) }\n{try {\n check(assertEqual, {x: 1}, {x: 2})\n } catch { AssertionFailed(m) -> print(m) }\n check(assertEqual, {y: 1}, {y: 2})}',
                'AssertionFailed',
                ['assertEqual failed\n  actual:   {y: 1}\n  expected: {y: 2}'],
                'assertEqual failed\n  actual:   {x: 1}\n  expected: {x: 2}\n',
            ),
            fails(
                'recursive and nominal types',
                'type Tree = [Leaf, Node(Tree, {key: Int, label: String}, Tree)]\ntype Point = {x: Int, y: Float}\ntype Id = Int\n{assertEqual((Tree.Node(Leaf, {label: "a", key: 1}, Leaf), Point.{y: 2.0, x: 1}, Id.(7)), (Tree.Node(Node(Leaf, {key: 0, label: "z"}, Leaf), {key: 1, label: "a"}, Leaf), Point.{x: 1, y: 3.0}, Id.(8)))}',
                'AssertionFailed',
                [
                    'assertEqual failed\n  actual:   (Node(Leaf, {key: 1, label: "a"}, Leaf), Point({x: 1, y: 2.0}), Id(7))\n  expected: (Node(Node(Leaf, {key: 0, label: "z"}, Leaf), {key: 1, label: "a"}, Leaf), Point({x: 1, y: 3.0}), Id(8))',
                ],
            ),
            fails(
                'a generic type that recurs through a list and a vector',
                'type Rose(a) = [Rose(a, List(Rose(a)), Vector(Rose(a)))]\n{assertEqual(Rose.Rose((1, 2.0), [Rose.Rose((2, 0.5), [], [::])], [::]), Rose.Rose((1, 2.0), [], [:Rose.Rose((3, 1.0), [], [::]):]))}',
                'AssertionFailed',
                [
                    'assertEqual failed\n  actual:   Rose((1, 2.0), [Rose((2, 0.5), [], [::])], [::])\n  expected: Rose((1, 2.0), [], [:Rose((3, 1.0), [], [::]):])',
                ],
            ),
            fails(
                'structural variants',
                'fn pick(n) { if n == 0 { Empty } else { if n == 1 { One({at: n}) } else { Two(n, "t") } } }\n{assertEqual((pick(0), pick(1)), (pick(2), pick(0)))}',
                'AssertionFailed',
                [
                    'assertEqual failed\n  actual:   (Empty, One({at: 1}))\n  expected: (Two(2, "t"), Empty)',
                ],
            ),
            fails(
                'vectors of records, booleans and floats',
                "{assertEqual(([:(1, true), (2, false):], [:1.0, 2.5:], [:'a':]), ([::], [::], [::]))}",
                'AssertionFailed',
                [
                    "assertEqual failed\n  actual:   ([:(1, true), (2, false):], [:1.0, 2.5:], [:'a':])\n  expected: ([::], [::], [::])",
                ],
            ),
            fails(
                'an opaque type',
                'type opaque Secret = Int\nimpl Secret {\n derive eq\n}\n{assertEqual((Secret.(1), [:Secret.(2):]), (Secret.(3), [:Secret.(2):]))}',
                'AssertionFailed',
                [
                    'assertEqual failed\n  actual:   (<Secret>, [:<Secret>:])\n  expected: (<Secret>, [:<Secret>:])',
                ],
            ),
            fails('lists', '{assertEqual([[1.0], []], [[1.0], [2.5]])}', 'AssertionFailed', [
                'assertEqual failed\n  actual:   [[1.0], []]\n  expected: [[1.0], [2.5]]',
            ]),
            fails(
                'words and booleans',
                '{assertEqual((U8.fromInteger(255), U32.fromInteger(7), U64.fromInteger(9), true), (U8.fromInteger(0), U32.fromInteger(7), U64.fromInteger(9), false))}',
                'AssertionFailed',
                ['assertEqual failed\n  actual:   (255, 7, 9, true)\n  expected: (0, 7, 9, false)'],
            ),
            fails(
                'escaped strings and characters',
                "{assertEqual((\"q\\\"b\\\\s\\n\\t\\r\\b\\e\\${x} é\", '\\'', '\\n', '\"'), (\"\", 'a', '\\\\', 'é'))}",
                'AssertionFailed',
                [
                    "assertEqual failed\n  actual:   (\"q\\\"b\\\\s\\n\\t\\r\\b\\e\\${x} é\", '\\'', '\\n', '\\\"')\n  expected: (\"\", 'a', '\\\\', 'é')",
                ],
            ),
            fails(
                'large and special Floats',
                '{assertEqual([:1.0 / 0.0, 1000000.0 * 1000000.0 * 1000000.0 * 1000.0, 1.0 / 10000000.0:], [::])}',
                'AssertionFailed',
                ['assertEqual failed\n  actual:   [:Infinity, 1e+21, 1e-7:]\n  expected: [::]'],
            ),
        ],
    },
    {
        name: 'panic',
        native: 'panic',
        arguments: [scalar('String')],
        result: element,
        vectors: [fails('the message is the payload', '{panic("boom")}', 'Panic', ['boom'])],
    },
    {
        name: 'number-display',
        display:
            'Interpolation: an Int is its decimal digits; a Float is ECMAScript Number::toString (shortest round-trip digits, positional from 1e-7 up to 1e21, exponent outside that, no point for integral values, -0 as 0); Infinity, -Infinity and NaN by name; a Bool as true or false.',
        arguments: [],
        result: scalar('String'),
        vectors: [
            ok('integers', '"${1} ${0 - 2}"', '1 -2'),
            ok(
                'Int extremes',
                '"${9223372036854775807} ${0 - 9223372036854775807 - 1}"',
                '9223372036854775807 -9223372036854775808',
            ),
            ok('integral Floats drop the point', '"${1.0} ${0.0 - 2.0}"', '1 -2'),
            ok(
                'fractions use the shortest digits',
                '"${2.5} ${0.1 + 0.2} ${1.0 / 3.0}"',
                '2.5 0.30000000000000004 0.3333333333333333',
            ),
            ok(
                'positional up to 1e21',
                '"${1000000.0 * 1000000.0 * 1000000.0 * 100.0} ${1.0 / 1000000.0}"',
                '100000000000000000000 0.000001',
            ),
            ok(
                'exponent outside the positional range',
                '"${1000000.0 * 1000000.0 * 1000000.0 * 1000.0} ${1.0 / 10000000.0} ${3.0 / 20000000.0}"',
                '1e+21 1e-7 1.5e-7',
            ),
            ok(
                'special values',
                '"${1.0 / 0.0} ${0.0 - 1.0 / 0.0} ${0.0 / 0.0} ${0.0 * (0.0 - 1.0)}"',
                'Infinity -Infinity NaN 0',
            ),
            ok('booleans', '"${true} ${false}"', 'true false'),
        ],
    },
];
