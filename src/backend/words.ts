/**
 * How the C and Go backends name unsigned word operations. Each is a function in both: C
 * promotes a narrow word to a signed `int`, and Go refuses a constant that overflows, so
 * neither target's own operators are left to the call site.
 */
import { scalarTypes, type WordStorage } from '../scalars.ts';

/** The helper suffix of each native that works on words, by the native's name. */
export const wordOperations: Record<string, string> = {
    '+': 'add',
    '-': 'sub',
    '*': 'mul',
    '/': 'div',
    '%': 'rem',
    '~-': 'neg',
    bitAnd: 'and',
    bitOr: 'or',
    bitXor: 'xor',
    bitNot: 'not',
    bitShiftLeft: 'shl',
    bitShiftRight: 'shr',
    bitRotateLeft: 'rotl',
    bitRotateRight: 'rotr',
};
/** The storage each conversion native produces. `toInt` gives an `Int`. */
export const wordConversions: Record<string, WordStorage | 'i64'> = {
    toU8: 'u8',
    toU32: 'u32',
    toU64: 'u64',
    toInt: 'i64',
};
export const wordBits: Record<WordStorage, number> = {
    u8: scalarTypes.U8.bits,
    u32: scalarTypes.U32.bits,
    u64: scalarTypes.U64.bits,
};
export const wordStorages = Object.keys(wordBits) as WordStorage[];
