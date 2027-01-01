import {
    LaminarTrap,
    LaminarThrow,
    Char,
    Vector,
    HashMap,
    HashSet,
    isListCell,
    reportedMarker,
    reportingName,
} from './runtime.ts';
/** Independent scalar semantics used by generated modules. */
export interface Num<T> {
    binary(op: string, a: T, b: T): T;
    neg(a: T): T;
    bits(op: string, a: T, b: T | number | bigint): T;
    integer(a: T): bigint;
}
export const checkedInt = (n: number): number => {
    if (!Number.isSafeInteger(n))
        throw new LaminarTrap('int-range', 'Int exceeds the safe range; use exact integers');
    return n === 0 ? 0 : n;
};
export const scalarError = (code: string, ...items: unknown[]): never => {
    throw new LaminarThrow({ tag: code, items });
};
export const numInt: Num<number> = {
    bits: () => scalarError('word-type'),
    integer: BigInt,
    binary(op, a, b) {
        if ((op === '/' || op === '%') && b === 0) return scalarError('DivisionByZero');
        return checkedInt(
            op === '+'
                ? a + b
                : op === '-'
                  ? a - b
                  : op === '*'
                    ? a * b
                    : op === '/'
                      ? Math.trunc(a / b)
                      : a % b,
        );
    },
    neg: (a) => checkedInt(-a),
};
export const numFloat: Num<number> = {
    bits: () => scalarError('word-type'),
    integer: () => scalarError('integer-type'),
    binary: (op, a, b) =>
        op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b : a % b,
    neg: (a) => -a,
};
const bigNum = (bits: number, signed: boolean): Num<bigint> => {
    const wrap = (n: bigint) => (signed ? BigInt.asIntN(bits, n) : BigInt.asUintN(bits, n));
    return {
        integer: (a) => a,
        bits: (op, a, b) => wordBits(op, a, b, bits),
        binary(op, a, b) {
            if ((op === '/' || op === '%') && b === 0n) return scalarError('DivisionByZero');
            return wrap(
                op === '+'
                    ? a + b
                    : op === '-'
                      ? a - b
                      : op === '*'
                        ? a * b
                        : op === '/'
                          ? a / b
                          : a % b,
            );
        },
        neg: (a) => wrap(-a),
    };
};
export const numExact = bigNum(64, true),
    numU64 = bigNum(64, false);
const smallWord = (bits: number): Num<number> => {
    const big = bigNum(bits, false);
    return {
        integer: BigInt,
        bits: (op, a, b) => wordBits(op, a, b, bits),
        binary: (op, a, b) => Number(big.binary(op, BigInt(a), BigInt(b))),
        neg: (a) => Number(big.neg(BigInt(a))),
    };
};
export const numU8 = smallWord(8),
    numU32 = smallWord(32);
export const wordBits = <T extends number | bigint>(
    op: string,
    a: T,
    b: T | number | bigint,
    bits: number,
): T => {
    const x = BigInt(a),
        y = BigInt(b),
        width = BigInt(bits);
    let n: bigint;
    if (op === 'bitAnd') n = x & y;
    else if (op === 'bitOr') n = x | y;
    else if (op === 'bitXor') n = x ^ y;
    else if (op === 'bitNot') n = ~x;
    else if (op === 'bitShiftLeft' || op === 'bitShiftRight') {
        if (y < 0n) return scalarError('NegativeShift', b);
        n = y >= width ? 0n : op === 'bitShiftLeft' ? x << y : x >> y;
    } else {
        const count = (((op === 'bitRotateRight' ? -y : y) % width) + width) % width;
        n = (x << count) | (x >> (width - count));
    }
    const value = BigInt.asUintN(bits, n);
    return (typeof a === 'bigint' ? value : Number(value)) as T;
};
export const scalarEqual = (a: unknown, b: unknown): boolean => {
    // List keys may be long and separate copies of one another.
    while (isListCell(a) && isListCell(b)) {
        if (!scalarEqual(a.items[0], b.items[0])) return false;
        a = a.items[1];
        b = b.items[1];
    }
    if (a instanceof HashMap || b instanceof HashMap) {
        if (!(a instanceof HashMap && b instanceof HashMap) || a.table.size !== b.table.size)
            return false;
        for (const { key, value } of a.table) {
            const found = b.table.get(key);
            if (!found || !scalarEqual(value, found.value)) return false;
        }
        return true;
    }
    if (a instanceof HashSet || b instanceof HashSet) {
        if (!(a instanceof HashSet && b instanceof HashSet) || a.table.size !== b.table.size)
            return false;
        for (const { key } of a.table) if (!b.table.get(key)) return false;
        return true;
    }
    if (a instanceof Vector || b instanceof Vector)
        return a instanceof Vector && b instanceof Vector && scalarEqual(a.items, b.items);
    if (a === b) return true;
    if (a instanceof Char && b instanceof Char) return a.code === b.code;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    const left = Object.keys(a)
            .filter((k) => k !== '$opaque')
            .sort(),
        right = Object.keys(b)
            .filter((k) => k !== '$opaque')
            .sort();
    return (
        left.length === right.length &&
        left.every(
            (k, i) =>
                k === right[i] &&
                scalarEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
        )
    );
};
// Kept independent from the evaluator. These escapes match the source language.
const scalarEscapes: readonly (readonly [string, string])[] = [
    ['\\', '\\\\'],
    ['"', '\\"'],
    ['${', '\\${'],
    ['\n', '\\n'],
    ['\t', '\\t'],
    ['\r', '\\r'],
    ['\b', '\\b'],
    ['\x1b', '\\e'],
];
const quoteScalar = (value: string): string =>
    '"' +
    value.replace(
        /\\|"|\$\{|\n|\t|\r|\x08|\x1b/g,
        (part) => scalarEscapes.find(([key]) => key === part)![1],
    ) +
    '"';
const displayData = (a: unknown): unknown => {
    if (a instanceof Vector) return new Vector(a.items.map(displayData));
    if (a instanceof Char) return String.fromCodePoint(a.code);
    if (Array.isArray(a)) return a.map(displayData);
    if (a && typeof a === 'object') {
        if ('tag' in a) return a;
        return Object.keys(a)
            .sort()
            .map((k) => displayData((a as Record<string, unknown>)[k]));
    }
    return a;
};
const displayScalarValue = (value: unknown, nested = false): string => {
    if (value instanceof Vector)
        return '[:' + value.items.map((v) => displayScalarValue(v, true)).join(', ') + ':]';
    if (value === null) return '()';
    if (Array.isArray(value))
        return '(' + value.map((v) => displayScalarValue(v, true)).join(', ') + ')';
    if (nested && typeof value === 'string') return quoteScalar(value);
    return String(value);
};
export const scalarDisplay = (value: unknown): string => displayScalarValue(displayData(value));
/** A node of the compiler's `DisplayShape`: how the operands of an assertion are typed. */
type DisplayNode = {
    readonly kind: string;
    readonly float?: true;
    readonly items?: readonly number[];
    readonly fields?: readonly { readonly name: string; readonly value: number }[];
    readonly cases?: readonly {
        readonly name: string;
        readonly text: string;
        readonly args: readonly number[];
    }[];
    readonly element?: number;
    readonly key?: number;
    readonly value?: number;
    readonly text?: string;
};
/** `value` as source would write it. `at` is its node of `shape`; -1 if that is not known. */
export const scalarDescribe = (value: unknown, shape: readonly DisplayNode[], at = 0): string => {
    const marker = reportedMarker(value);
    if (marker) return marker;
    const node = shape[at];
    const all = (items: readonly unknown[], nodes: (k: number) => number | undefined) =>
        items.map((v, k) => scalarDescribe(v, shape, nodes(k) ?? -1)).join(', ');
    if (value instanceof Vector) return '[:' + all(value.items, () => node?.element) + ':]';
    if (value instanceof HashMap)
        return (
            'Map([' +
            Array.from(
                value.table,
                ({ key, value }) =>
                    '(' + all([key, value], (k) => (k ? node?.value : node?.key)) + ')',
            ).join(', ') +
            '])'
        );
    if (value instanceof HashSet)
        return (
            'Set([' +
            all(
                Array.from(value.table, ({ key }) => key),
                () => node?.key,
            ) +
            '])'
        );
    if (value instanceof Char) {
        const char = String.fromCodePoint(value.code);
        return (
            "'" +
            (char === "'" ? "\\'" : (scalarEscapes.find(([key]) => key === char)?.[1] ?? char)) +
            "'"
        );
    }
    if (Array.isArray(value)) return '(' + all(value, (k) => node?.items?.[k]) + ')';
    if (value && typeof value === 'object') {
        if ('tag' in value && 'items' in value && Array.isArray(value.items)) {
            const tag = String(value.tag),
                items: readonly unknown[] = value.items,
                found = node?.cases?.find((c) => c.name === tag);
            // Every `nil` and `cons` chain is written as a list.
            if (tag === 'nil') return '[]';
            if (tag === 'cons' && items.length === 2) {
                const head = node?.kind === 'list' ? node.element : found?.args[0];
                const out: unknown[] = [];
                let rest = value as { tag: unknown; items: readonly unknown[] };
                while (rest.tag === 'cons') {
                    out.push(rest.items[0]);
                    rest = rest.items[1] as typeof rest;
                }
                return '[' + all(out, () => head) + ']';
            }
            return (
                reportingName(tag) +
                (items.length ? '(' + all(items, (k) => found?.args[k]) + ')' : '')
            );
        }
        const record = value as Record<string, unknown>;
        return (
            '{' +
            Object.keys(record)
                .sort()
                .map((k) => {
                    const field = node?.fields?.find((f) => f.name === k)?.value ?? -1;
                    return k + ': ' + scalarDescribe(record[k], shape, field);
                })
                .join(', ') +
            '}'
        );
    }
    if (typeof value === 'string') return quoteScalar(value);
    if (typeof value === 'number' && node?.float && Number.isInteger(value))
        return Object.is(value, -0)
            ? '-0.0'
            : /e/.test(String(value))
              ? String(value)
              : String(value) + '.0';
    return displayScalarValue(value, true);
};
export const roundInt = (
    op: 'round' | 'floor' | 'ceil' | 'trunc',
    a: number,
    exact: boolean,
): number | bigint => {
    const n = Math[op](a);
    if (!exact) return checkedInt(n);
    if (!(n >= -(2 ** 63) && n < 2 ** 63)) return scalarError('IntConversion', a);
    return BigInt(n);
};

/** The IEEE-754 bits of a Float as a U64; every NaN gives the canonical quiet NaN. */
export const floatToBits = (x: number): bigint => {
    if (Number.isNaN(x)) return 0x7ff8000000000000n;
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, x);
    return view.getBigUint64(0);
};
/** The Float whose IEEE-754 bits are the given U64. */
export const floatFromBits = (bits: bigint): number => {
    const view = new DataView(new ArrayBuffer(8));
    view.setBigUint64(0, BigInt.asUintN(64, bits));
    return view.getFloat64(0);
};
/** The high 64 bits of the unsigned 128-bit product of two U64s. */
export const u64MulHigh = (a: bigint, b: bigint): bigint => (a * b) >> 64n;

export const scalarOrder = (op: string, a: unknown, b: unknown): boolean => {
    const x = a instanceof Char ? a.code : a,
        y = b instanceof Char ? b.code : b;
    if (
        (typeof x !== 'number' && typeof x !== 'bigint') ||
        (typeof y !== 'number' && typeof y !== 'bigint')
    )
        return scalarError('ordered-type');
    return op === '<' ? x < y : op === '>' ? x > y : op === '<=' ? x <= y : x >= y;
};
