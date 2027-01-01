/**
 * The Map/Set key encoding. All integers are little-endian, with signed Int encoded
 * as 64-bit two's complement. Lengths and element counts are unsigned 64-bit.
 *
 * Each value starts with the one-byte tag below. Bool adds 0 or 1; Char adds a
 * 32-bit Unicode scalar; each word adds bytes of its own width. Strings add a byte
 * count followed by UTF-8. Tuples (including unit), records and lists add an item
 * count, then each item in order. Records use the tuple tag and field-name order.
 * The field names are fixed by the key type. A variant adds the byte count and UTF-8
 * bytes of its case's public name, then its payload count and payloads. Transparent
 * nominal constructors use the same representation as other variants.
 *
 * Feed bytes left to right through FNV-1a, then apply the SplitMix64 finalizer
 * without the generator's increment. All products wrap modulo 2^64.
 */
import { scalarTypes, type WordType } from './scalars.ts';

export type StructuralHashValue =
    | bigint
    | boolean
    | string
    | null
    | { kind: 'char'; code: number }
    | { kind: 'word'; type: WordType; value: bigint }
    | { kind: 'tuple' | 'record' | 'list'; items: readonly StructuralHashValue[] }
    | { kind: 'variant'; name: string; items: readonly StructuralHashValue[] };

export const structuralHashTags = {
    int: 1,
    U8: 2,
    U32: 3,
    U64: 4,
    bool: 5,
    char: 6,
    string: 7,
    tuple: 8,
    record: 8,
    list: 9,
    variant: 10,
} as const;
export const structuralHashOffset = 0xcbf29ce484222325n;
export const structuralHashPrime = 0x100000001b3n;
export const structuralHashMix1 = 0xbf58476d1ce4e5b9n;
export const structuralHashMix2 = 0x94d049bb133111ebn;

const utf8 = new TextEncoder();
const u64 = (value: bigint): bigint => BigInt.asUintN(64, value);

export function hashStructural(value: StructuralHashValue): bigint {
    let hash = structuralHashOffset;
    const tags = structuralHashTags;
    const byte = (value: bigint) => {
        hash = u64((hash ^ value) * structuralHashPrime);
    };
    const integer = (value: bigint, bytes: number) => {
        for (let i = 0; i < bytes; i++, value >>= 8n) byte(value & 0xffn);
    };
    const text = (value: string) => {
        const encoded = utf8.encode(value);
        integer(BigInt(encoded.length), 8);
        for (const part of encoded) byte(BigInt(part));
    };
    const items = (values: readonly StructuralHashValue[]) => {
        integer(BigInt(values.length), 8);
        for (const item of values) write(item);
    };
    const write = (value: StructuralHashValue): void => {
        if (typeof value === 'bigint') {
            byte(BigInt(tags.int));
            integer(value, 8);
        } else if (typeof value === 'boolean') {
            byte(BigInt(tags.bool));
            byte(value ? 1n : 0n);
        } else if (typeof value === 'string') {
            byte(BigInt(tags.string));
            text(value);
        } else if (value === null) {
            byte(BigInt(tags.tuple));
            integer(0n, 8);
        } else if (value.kind === 'word') {
            byte(BigInt(tags[value.type]));
            integer(value.value, scalarTypes[value.type].bits / 8);
        } else {
            byte(BigInt(tags[value.kind]));
            if (value.kind === 'char') {
                integer(BigInt(value.code), 4);
            } else {
                if (value.kind === 'variant') text(value.name);
                items(value.items);
            }
        }
    };
    write(value);
    hash = u64((hash ^ (hash >> 30n)) * structuralHashMix1);
    hash = u64((hash ^ (hash >> 27n)) * structuralHashMix2);
    return hash ^ (hash >> 31n);
}
