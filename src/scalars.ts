/**
 * The one table of scalar types. Everything that treats a type as a scalar, from bounds to
 * layouts, asks here, so a new one is a new row plus its operations.
 */
export const scalarTypes = {
    Int: { storage: 'i64', kind: 'signed', bits: 64, numeric: true, ordered: true },
    Float: { storage: 'f64', kind: 'float', bits: 64, numeric: true, ordered: true },
    Char: { storage: 'char', kind: 'char', bits: 32, numeric: false, ordered: true },
    U8: { storage: 'u8', kind: 'unsigned', bits: 8, numeric: true, ordered: true },
    U32: { storage: 'u32', kind: 'unsigned', bits: 32, numeric: true, ordered: true },
    U64: { storage: 'u64', kind: 'unsigned', bits: 64, numeric: true, ordered: true },
    Bool: { storage: 'bool', kind: 'bool', bits: 1, numeric: false, ordered: false },
    String: { storage: 'string', kind: 'string', bits: undefined, numeric: false, ordered: false },
} as const;

export type ScalarType = keyof typeof scalarTypes;
export type ScalarStorage = (typeof scalarTypes)[ScalarType]['storage'];

export const scalarStorages: readonly ScalarStorage[] = Object.values(scalarTypes).map(
    (s) => s.storage,
);

export const isScalarType = (name: string): name is ScalarType => Object.hasOwn(scalarTypes, name);

export const isScalarStorage = (kind: string): kind is ScalarStorage =>
    (scalarStorages as readonly string[]).includes(kind);

/** The storage of a scalar type, or undefined for any other. */
export const scalarStorage = (name: string): ScalarStorage | undefined =>
    isScalarType(name) ? scalarTypes[name].storage : undefined;

/** A channel is a handle, whatever it carries, and this is how a handle is stored. */
export const handleStorage = scalarTypes.Int.storage;

/** Whether a type satisfies `Numeric`, which arithmetic needs. */
export const isNumericType = (name: string): boolean =>
    isScalarType(name) && scalarTypes[name].numeric;

/** Whether a type satisfies `Ordered`, which `<` and its kin need. */
export const isOrderedType = (name: string): boolean =>
    isScalarType(name) && scalarTypes[name].ordered;

/** The unsigned word types: they wrap, and only they have bit operations. */
export type WordType = 'U8' | 'U32' | 'U64';
export type WordStorage = 'u8' | 'u32' | 'u64';
export const wordTypes: readonly WordType[] = ['U8', 'U32', 'U64'];
export const isWordType = (name: string): name is WordType =>
    (wordTypes as readonly string[]).includes(name);
export const isWordStorage = (kind: string | undefined): kind is WordStorage =>
    kind === 'u8' || kind === 'u32' || kind === 'u64';
/** Whether a storage holds a whole number, whose division can trap. */
export const isIntegerStorage = (kind: string | undefined): boolean =>
    kind === 'i64' || isWordStorage(kind);
/** Whether a type satisfies `Integer`, which the width conversions need. */
export const isIntegerType = (name: string): boolean => name === 'Int' || isWordType(name);
export const maxWord = (type: WordType): bigint => 2n ** BigInt(scalarTypes[type].bits) - 1n;

export const minInt = -(2n ** 63n);
export const maxInt = 2n ** 63n - 1n;

/**
 * Strict UTF-8: the text that the bytes spell, or the index of the first byte of the first
 * ill-formed sequence. A byte order mark and NUL are characters like any other.
 */
export function decodeUtf8(
    bytes: ArrayLike<number | bigint>,
): { readonly text: string } | { readonly offset: number } {
    let text = '';
    for (let i = 0; i < bytes.length;) {
        const first = Number(bytes[i]);
        let length = 1;
        let code = first;
        // The range of the second byte is what excludes overlong forms, surrogates and values
        // above U+10FFFF.
        let low = 0x80;
        let high = 0xbf;
        if (first >= 0xc2 && first <= 0xdf) {
            length = 2;
            code = first & 0x1f;
        } else if (first >= 0xe0 && first <= 0xef) {
            length = 3;
            code = first & 0x0f;
            if (first === 0xe0) low = 0xa0;
            if (first === 0xed) high = 0x9f;
        } else if (first >= 0xf0 && first <= 0xf4) {
            length = 4;
            code = first & 0x07;
            if (first === 0xf0) low = 0x90;
            if (first === 0xf4) high = 0x8f;
        } else if (first >= 0x80) return { offset: i };
        for (let k = 1; k < length; k++) {
            const next = i + k < bytes.length ? Number(bytes[i + k]) : -1;
            if (next < (k === 1 ? low : 0x80) || next > (k === 1 ? high : 0xbf))
                return { offset: i };
            code = (code << 6) | (next & 0x3f);
        }
        text += String.fromCodePoint(code);
        i += length;
    }
    return { text };
}

/** The UTF-8 bytes of a string. */
export function encodeUtf8(text: string): number[] {
    const bytes: number[] = [];
    for (const character of text) {
        const code = character.codePointAt(0)!;
        if (code < 0x80) bytes.push(code);
        else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        else if (code < 0x10000)
            bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        else
            bytes.push(
                0xf0 | (code >> 18),
                0x80 | ((code >> 12) & 0x3f),
                0x80 | ((code >> 6) & 0x3f),
                0x80 | (code & 0x3f),
            );
    }
    return bytes;
}
