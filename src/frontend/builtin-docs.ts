// Shared descriptions for the builtins that source programs can name. Signatures come from the
// existing scheme tables, so there is one typing authority and one place for prose.
import { builtinSourceBindings } from './builtin-modules.ts';
import { header } from './infer/walkers.ts';
import { walkerMemberSpellings } from './walker-library.ts';
import { keyedWalkers, walkers, type WalkMode } from './where-clauses.ts';
import { bundledMembers } from '../bundled-members.ts';
import { builtinTypes, preludeTypes } from './builtins.ts';
import {
    declarationIdentity,
    decodeDeclarationIdentity,
    decodeDefinitionIdentity,
} from './identity.ts';
import { printType } from './types.ts';

export type BuiltinInfo = Readonly<{
    /** The source-visible spelling, such as `Bool.not` or `dup`. */
    name: string;
    kind: 'function' | 'type';
    /** The runtime name for a function builtin, such as `not`. */
    native?: string;
    signature?: string;
    description?: string;
}>;

const displayName = (name: string): string =>
    decodeDeclarationIdentity(name)?.path.join('.') ?? name;

/** Descriptions keyed by runtime name, shared by globals and their qualified member spellings. */
const descriptions: Readonly<Record<string, string>> = {
    // Globals.
    dup: 'Deep copy of the focused data, restoring the original unchanged.',
    fst: 'Focuses the first component of a pair, leaving the second untouched.',
    panic: 'Never returns; throws `Panic` with the consumed string as its message.',
    assert: 'Throws `AssertionFailed` unless the consumed condition is true.',
    assertEqual: 'Throws `AssertionFailed` unless the two values are equal as `==` compares them.',
    bitAnd: 'Bitwise AND of two words.',
    bitOr: 'Bitwise OR of two words.',
    bitXor: 'Bitwise exclusive OR of two words.',
    bitNot: 'Bitwise complement of a word, within its width.',
    bitShiftLeft: 'Shifts a word left, discarding high bits; a negative count throws.',
    bitShiftRight: 'Shifts a word right, filling with zeros; a negative count throws.',
    bitRotateLeft: 'Rotates a word left by a count modulo its width.',
    bitRotateRight: 'Rotates a word right by a count modulo its width.',
    // Qualified members.
    array: 'Builds a vector of the given length, each element a copy of the consumed value.',
    size: 'Number of elements in the focused vector, which is restored unchanged. A dot call like `items.size()` lends the vector for the call.',
    swapElements: 'Exchanges two elements of a vector focus by moving them.',
    slice: 'Focuses the elements in `[start, end)` of a vector without copying.',
    vectorPush:
        'Appends an element to the focused vector in place. A dot call like `items.push(x)` lends the vector for the call.',
    vectorMove:
        'Moves an element of the focused vector to another in-bounds index, shifting the elements between them.',
    vectorTakeLast: 'Takes the last element out of the focused vector, which has to have one.',
    mapNew: 'Creates an empty map.',
    mapSize: 'Counts the entries in the map.',
    mapContains: 'Tests whether the map contains the key.',
    mapGet: 'Copies the value for the key, or returns None.',
    mapInsert: 'Inserts the key and value, returning the previous value if present.',
    mapRemove: 'Removes the entry for the key, returning the value if present.',
    mapClear: 'Drops all entries.',
    mapKeys: 'Copies the keys in table-slot order.',
    mapValues: 'Copies the values in table-slot order.',
    mapEntries: 'Copies the key-value pairs in table-slot order.',
    setNew: 'Creates an empty set.',
    setSize: 'Counts the keys in the set.',
    setContains: 'Tests whether the set contains the key.',
    setInsert: 'Inserts the key and returns whether it was new.',
    setRemove: 'Removes the key and returns whether it was present.',
    setClear: 'Drops all keys.',
    setToList: 'Copies the keys in table-slot order.',
    charList: 'Consumes a string and returns its Unicode code points as a list.',
    stringCharCount: 'Number of Unicode scalar values in a string.',
    stringByteCount: 'Number of UTF-8 bytes in a string.',
    stringSplit:
        'Splits a string on literal, non-overlapping separator matches, preserving empty fields including leading and trailing ones; an empty separator splits into one string per Unicode scalar.',
    stringJoin:
        'Joins a list of strings with a separator between neighbours, in one buffered pass.',
    stringStripPrefix:
        'The rest of a string after a prefix it starts with, in `Some`; `None` otherwise; an empty prefix gives the whole string.',
    stringCompare:
        'Compares two strings by Unicode scalar value: -1, 0 or 1. A proper prefix is less.',
    'Char.isAsciiAlpha': 'Whether a `Char` is an ASCII letter: `A`-`Z` or `a`-`z`.',
    'Char.isAsciiDigit': 'Whether a `Char` is an ASCII digit: `0`-`9`.',
    'Char.isAsciiAlnum': 'Whether a `Char` is an ASCII letter or digit.',
    stringToUtf8: 'Consumes a string and returns its UTF-8 bytes as a new `Vector(U8)`.',
    stringFromUtf8:
        'Decodes bytes as strict UTF-8, without taking them: `Ok(text)`, or `Err({offset})` with the index of the first byte of the first ill-formed sequence. Nothing is replaced, and a byte order mark is kept.',
    stringBuilderNew: 'Creates an empty string builder, which allocates nothing.',
    stringBuilderAppend:
        'Appends what interpolating the value gives, and consumes the value. Takes time in proportion to the text it adds, averaged over many appends.',
    stringBuilderTake: 'Returns the text and leaves the builder empty.',
    stringBuilderByteCount: 'Number of UTF-8 bytes in the builder, which is unchanged.',
    charCode: 'The Unicode scalar value of a `Char`.',
    charFromCode: 'The `Char` with a Unicode scalar value; throws on an invalid scalar.',
    toFloat: 'The nearest `Float` to an `Int`.',
    sqrt: 'The square root of a `Float`; NaN below zero.',
    floatToBits:
        'The IEEE-754 bits of a `Float` as a `U64`. Every NaN gives 0x7FF8000000000000, so NaN payloads are not preserved.',
    floatFromBits:
        'The `Float` whose IEEE-754 bits are the given `U64`. NaN payloads are not preserved.',
    u64MulHigh:
        'The high 64 bits of the full 128-bit product of two `U64`s, so the result never exceeds 2^64 - 2.',
    sin: 'The sine of an angle in radians. The last digits may differ between backends.',
    cos: 'The cosine of an angle in radians. The last digits may differ between backends.',
    'Int.abs':
        'The distance of an `Int` from zero. The least `Int` has no positive counterpart, and wraps to itself.',
    'Int.min': 'The lesser of two `Int`s.',
    'Int.max': 'The greater of two `Int`s.',
    'Float.abs': 'The distance of a `Float` from zero: 0.0 for -0.0, and NaN for NaN.',
    'Float.min': 'The lesser of two `Float`s. NaN if either is NaN, and -0.0 is less than 0.0.',
    'Float.max': 'The greater of two `Float`s. NaN if either is NaN, and 0.0 is greater than -0.0.',
    'Float.fromInteger':
        'The nearest `Float` to a whole number of any type, a `U64` past the greatest `Int` included.',
    'Float.parse':
        'The `Float` that a whole string spells, rounded to nearest with ties to even: a decimal number with an optional `-`, fraction and exponent, or `NaN`, `Infinity` or `-Infinity`. `None` if it is anything else or rounds past the greatest finite `Float`.',
    'Float.toString':
        'The text of a `Float` as interpolation prints it, except that `-0.0` is `-0`. `Float.parse` reads it back.',
    ...Object.fromEntries(
        (['Int', 'U8', 'U32', 'U64'] as const).flatMap((type) => {
            const text = type === 'Int' ? 'digits after an optional `-`' : 'digits';
            const article = type === 'Int' ? 'an' : 'a';
            const range =
                type === 'Int'
                    ? ' Default TypeScript integers hold only `-(2^53 - 1)` to `2^53 - 1`.'
                    : '';
            return [
                [
                    `${type}.parse`,
                    `The \`${type}\` that a whole string of decimal ${text} spells; \`None\` if it is anything else or out of range.${range}`,
                ],
                [
                    `${type}.parseHex`,
                    `The \`${type}\` that a whole string of hexadecimal ${text}, in either case and without a prefix, spells; \`None\` if it is anything else or out of range.${range}`,
                ],
                [
                    `${type}.parseBinary`,
                    `The \`${type}\` that a whole string of binary ${text}, without a prefix, spells; \`None\` if it is anything else or out of range.${range}`,
                ],
                [`${type}.toString`, `The decimal digits of ${article} \`${type}\`.`],
                [
                    `${type}.toHex`,
                    `The lowercase hexadecimal digits of ${article} \`${type}\`, without a prefix.`,
                ],
                [
                    `${type}.toBinary`,
                    `The binary digits of ${article} \`${type}\`, without a prefix.`,
                ],
            ];
        }),
    ),
    round: 'The nearest `Int` to a `Float`, rounding halves toward positive infinity.',
    floor: 'The greatest `Int` no greater than a `Float`.',
    ceil: 'The least `Int` no less than a `Float`.',
    trunc: 'The `Float` with its fraction removed, converted to `Int`.',
    toInt: 'The `Int` equal to a whole number modulo its width.',
    toU8: 'The `U8` equal to a whole number modulo its width.',
    toU32: 'The `U32` equal to a whole number modulo its width.',
    toU64: 'The `U64` equal to a whole number modulo its width.',
    not: 'Boolean negation.',
    'Map.isEmpty': 'Whether the map contains no entries.',
    'Map.getOr': 'Copies the value for the key, or returns the supplied default when absent.',
    'Map.fromList': 'Builds a map from pairs, keeping the last value for each key.',
    'Set.isEmpty': 'Whether the set contains no keys.',
    'Set.fromList': 'Builds a set from a list, ignoring duplicate keys.',
    'Set.union': 'Builds a set containing keys from either input.',
    'Set.intersection': 'Builds a set containing keys present in both inputs.',
    'Set.difference': 'Builds a set containing keys in the first input and absent from the second.',
    ...Object.fromEntries(
        walkerMemberSpellings.map((name) => {
            const [owner, member] = name.split('.');
            const modes: readonly WalkMode[] = ['shared', 'owned', 'read', 'write'];
            const keyed = Object.values(keyedWalkers).includes(member as never);
            const mode = modes.find((mode) => (keyed ? keyedWalkers : walkers)[mode] === member)!;
            const source = `\`${header(mode, keyed)}\` loop over a \`${owner}\``;
            return [
                name,
                keyed
                    ? `Calls \`visit\` on each key and element in order, as a ${source} runs its body.`
                    : `Calls \`visit\` on each element in order, as a ${source} runs its body.`,
            ];
        }),
    ),
    'Vector.pop': 'Takes the last element out of the vector, if there is one.',
    'Vector.unshift': 'Puts an element at the front of the vector, moving the others up. O(n).',
    'Vector.shift': 'Takes the first element out of the vector, if there is one. O(n).',
    'Vector.insert':
        'Puts an element at an index up to the size; throws IndexOutOfBounds otherwise. O(n).',
    'Vector.remove': 'Takes out the element at an index; throws IndexOutOfBounds. O(n).',
    'Vector.append': 'Consumes another vector, moving its elements to the end of this one.',
    'Vector.truncate': 'Keeps at most the first length elements, dropping the rest.',
    'Vector.clear': 'Drops every element.',
    'List.map': 'Applies a pure callback to every element in order, returning owned results.',
    'List.filterMap': 'Keeps the payload of each `Some` result and skips `None`, in order.',
    'List.all':
        'Whether a pure predicate holds for every element, stopping at the first false one.',
    'List.tryMap': 'Applies a pure fallible callback in order, stopping at the first `Err`.',
};

const typeDescriptions: Readonly<Record<string, string>> = {
    Bool: 'Boolean value: `true` or `false`.',
    Int: 'Integer number.',
    Float: 'Floating-point number.',
    Char: 'One Unicode scalar value.',
    String: 'Unicode text.',
    U8: 'Unsigned 8-bit whole number.',
    U32: 'Unsigned 32-bit whole number.',
    U64: 'Unsigned 64-bit whole number.',
    Vector: 'Contiguous sequence of elements.',
    Map: 'Mutable collection associating hashable keys with values.',
    Set: 'Mutable collection of distinct hashable keys.',
    StringBuilder: 'Mutable buffer that text is appended to.',
    List: 'Singly linked list, with `nil` and `cons` cases.',
    Option: 'Either `Some(value)` or `None`.',
    Result: 'Either `Ok(value)` or `Err(error)`.',
    Ordering: 'The result of a comparison: `Less`, `Equal` or `Greater`.',
    Range: 'Each `Int` from `start` up to, not including, `end`, written `start..end`.',
};

const typeParameters: Readonly<Record<string, readonly string[]>> = {
    Vector: ['a'],
    Map: ['k', 'v'],
    Set: ['k'],
    List: ['a'],
    Option: ['a'],
};

type BuiltinIndex = {
    byName: ReadonlyMap<string, BuiltinInfo>;
    byTarget: ReadonlyMap<string, BuiltinInfo>;
    all: readonly BuiltinInfo[];
};

let index: BuiltinIndex | undefined;

function build(): BuiltinIndex {
    const byName = new Map<string, BuiltinInfo>();
    const byTarget = new Map<string, BuiltinInfo>();
    // The canonical scheme table owns every function signature.
    const schemes = builtinTypes();
    for (const [name, { scheme, definition }] of builtinSourceBindings()) {
        const native = definition.startsWith('native/') ? definition.slice(7) : undefined;
        const signature = scheme
            ? printType(scheme.body, scheme, undefined, undefined, displayName)
            : undefined;
        const info: BuiltinInfo = {
            name,
            kind: 'function',
            ...(native && { native }),
            ...(signature && { signature }),
            ...(native && descriptions[native] && { description: descriptions[native] }),
        };
        byName.set(name, info);
        if (native && schemes.has(native)) byTarget.set(definition, info);
    }
    for (const [name, { scheme, definition }] of bundledMembers().bindings) {
        const signature = printType(scheme.body, scheme, undefined, undefined, displayName);
        const info: BuiltinInfo = {
            name,
            kind: 'function',
            signature,
            ...(descriptions[name] && { description: descriptions[name] }),
        };
        byName.set(name, info);
        byTarget.set(definition, info);
        const declared = decodeDefinitionIdentity(definition);
        if (declared) byTarget.set(declarationIdentity(declared.sourceId, declared.path), info);
    }
    const prelude = preludeTypes();
    for (const [name, description] of Object.entries(typeDescriptions)) {
        const params = typeParameters[name] ?? prelude.get(name)?.params;
        const signature = `type ${name}${params?.length ? `(${params.join(', ')})` : ''}`;
        byName.set(name, { name, kind: 'type', signature, description });
    }
    return { byName, byTarget, all: [...byName.values()] };
}

function builtinIndex(): BuiltinIndex {
    index ??= build();
    return index;
}

export function builtinInfoByName(name: string): BuiltinInfo | undefined {
    return builtinIndex().byName.get(name);
}

/** Look up a builtin by the compiler identity `native/...` recorded on occurrences. */
export function builtinInfoByTarget(target: string): BuiltinInfo | undefined {
    return builtinIndex().byTarget.get(target);
}

export function builtinInfos(): readonly BuiltinInfo[] {
    return builtinIndex().all;
}
