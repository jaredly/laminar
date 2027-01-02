/** Programs over `String.toUtf8` and `String.fromUtf8`, with what each returns. */

/** A vector literal of bytes. */
export const byteVector = (bytes: readonly number[]): string =>
    `[:${bytes.map((b) => `U8.fromInteger(${b})`).join(', ')}:]`;

/** Every ill-formed class, with the index of the first byte of the first ill-formed sequence. */
export const illFormed: readonly (readonly [string, readonly number[], number])[] = [
    ['a stray continuation byte', [0x61, 0x80], 1],
    ['an overlong two byte form of NUL', [0xc0, 0x80], 0],
    ['an overlong two byte form', [0xc1, 0xbf], 0],
    ['an overlong three byte form', [0xe0, 0x9f, 0x80], 0],
    ['an overlong four byte form', [0xf0, 0x8f, 0xbf, 0xbf], 0],
    ['a surrogate', [0xed, 0xa0, 0x80], 0],
    ['a value above U+10FFFF', [0xf4, 0x90, 0x80, 0x80], 0],
    ['a lead byte above the range', [0xf5, 0x80, 0x80, 0x80], 0],
    ['a byte that never occurs', [0xff], 0],
    ['a truncated two byte sequence', [0x61, 0xc3], 1],
    ['a truncated three byte sequence', [0xe2, 0x82], 0],
    ['a truncated four byte sequence', [0x61, 0x62, 0xf0, 0x9f, 0x98], 2],
    ['a lead byte followed by ASCII', [0xc3, 0x41], 0],
    ['an error after a longer scalar', [0xc3, 0xa9, 0xff], 2],
];

/** Well-formed text at the edges of each sequence length. */
export const wellFormed: readonly (readonly [string, readonly number[], string])[] = [
    ['ASCII', [0x68, 0x69], 'hi'],
    ['the greatest ASCII byte', [0x7f], '\u007f'],
    ['two byte scalars', [0xc2, 0x80, 0xdf, 0xbf], '\u0080\u07ff'],
    [
        'three byte scalars',
        [0xe0, 0xa0, 0x80, 0xed, 0x9f, 0xbf, 0xee, 0x80, 0x80, 0xef, 0xbf, 0xbf],
        '\u0800\ud7ff\ue000\uffff',
    ],
    ['four byte scalars', [0xf0, 0x90, 0x80, 0x80, 0xf4, 0x8f, 0xbf, 0xbf], '\u{10000}\u{10ffff}'],
    ['NUL', [0x61, 0x00, 0x62], 'a\0b'],
    ['a byte order mark', [0xef, 0xbb, 0xbf, 0x61], '\ufeffa'],
];
