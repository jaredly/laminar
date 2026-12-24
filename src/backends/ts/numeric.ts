import {
    LaminarTrap,
    LaminarThrow,
    Char,
    Vector,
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
//#region words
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
//#endregion
export const scalarEqual = (a: unknown, b: unknown): boolean => {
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
type DisplayShape = {
    readonly [key: string]: unknown;
    tag?: string;
    name?: string;
    items?: DisplayShape[];
    fields?: { name: string; type: DisplayShape }[];
    row?: DisplayShape;
    args?: DisplayShape[];
};
export const scalarDescribe = (value: unknown, shape?: DisplayShape): string => {
    const marker = reportedMarker(value);
    if (marker) return marker;
    if (value instanceof Vector)
        return '[:' + value.items.map((v) => scalarDescribe(v, shape?.args?.[0])).join(', ') + ':]';
    if (value instanceof Char) {
        const char = String.fromCodePoint(value.code);
        return (
            "'" +
            (char === "'" ? "\\'" : (scalarEscapes.find(([key]) => key === char)?.[1] ?? char)) +
            "'"
        );
    }
    if (Array.isArray(value))
        return '(' + value.map((v, k) => scalarDescribe(v, shape?.items?.[k])).join(', ') + ')';
    if (value && typeof value === 'object') {
        if ('tag' in value && 'items' in value && Array.isArray(value.items)) {
            const items = value.items,
                itemShapes = shape?.row?.fields?.find((f) => f.name === value.tag)?.type.items;
            return (
                reportingName(String(value.tag)) +
                (items.length
                    ? '(' + items.map((v, k) => scalarDescribe(v, itemShapes?.[k])).join(', ') + ')'
                    : '')
            );
        }
        return (
            '{' +
            Object.keys(value)
                .sort()
                .map(
                    (k) =>
                        k +
                        ': ' +
                        scalarDescribe(
                            (value as Record<string, unknown>)[k],
                            shape?.fields?.find((f) => f.name === k)?.type,
                        ),
                )
                .join(', ') +
            '}'
        );
    }
    if (typeof value === 'string') return quoteScalar(value);
    if (typeof value === 'number' && shape?.name === 'Float' && Number.isInteger(value))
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
