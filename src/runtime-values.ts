import { reportedMarker, reportingName } from './reporting.ts';
/**
 * What runtime values mean, apart from how a program is run: the parts of the reference
 * evaluator that the linear IR's JavaScript runtime shares with it. A value of a kind named
 * here has one shape in both. Like the evaluator, this is platform-neutral.
 */
import { BackendDiagnostic } from './backend/target.ts';
import { displayValue } from './frontend/display.ts';
import { scalarTypes, type WordType } from './scalars.ts';
import type { OpenTable } from './open-table.ts';
import type { CharValue, WordValue } from './typed-ir/typed-ir.ts';

/** A list is an array too, as a tuple is. Marking it lets a failed assertion show which. */
export const lists = new WeakSet<unknown[]>();
export const list = <T>(items: T[]): T[] => {
    lists.add(items);
    return items;
};

/**
 * A record is the array of its fields in name order, the shape a result is reported in. The
 * generic IR names fields, so the names travel beside the array.
 */
export const fieldNames = new WeakMap<unknown[], readonly string[]>();
export const named = <T>(items: T[], names: readonly string[]): T[] => {
    fieldNames.set(items, names);
    return items;
};
/** `map` that keeps a record a record, and a list a list. */
export const mapItems = <T>(items: T[], f: (v: T, i: number) => T): T[] => {
    const names = fieldNames.get(items);
    const result = items.map(f);
    if (lists.has(items)) return list(result);
    return names ? named(result, names) : result;
};

/** The code points of a string, as the list that `charList` gives. */
export const charList = (text: string): CharValue[] =>
    list([...text].map((c): CharValue => ({ kind: 'char', code: c.codePointAt(0)! })));

/** The number of Unicode scalar values in a string. */
export const stringCharCount = (text: string): number => [...text].length;

/** The number of UTF-8 bytes in a string. */
export const stringByteCount = (text: string): number => {
    let count = 0;
    for (const character of text) {
        const code = character.codePointAt(0)!;
        count += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
    return count;
};

/** Code point order, which is not `<` on JavaScript strings: that compares UTF-16 units. */
export const stringCompare = (left: string, right: string): number => {
    let i = 0,
        j = 0;
    while (i < left.length && j < right.length) {
        const a = left.codePointAt(i)!,
            b = right.codePointAt(j)!;
        if (a !== b) return a < b ? -1 : 1;
        i += a > 0xffff ? 2 : 1;
        j += b > 0xffff ? 2 : 1;
    }
    return i < left.length ? 1 : j < right.length ? -1 : 0;
};

/** Split on literal non-overlapping separator matches; an empty separator gives scalars. */
export const stringSplit = (text: string, separator: string): string[] =>
    separator === '' ? [...text] : text.split(separator);

/** Join strings with a separator between neighbours. */
export const stringJoin = (parts: readonly string[], separator: string): string =>
    parts.join(separator);

/** The rest after a prefix, or undefined when the text does not start with it. */
export const stringStripPrefix = (text: string, prefix: string): string | undefined =>
    text.startsWith(prefix) ? text.slice(prefix.length) : undefined;

/** A constructed value: a list is the array of its elements, and anything else is tagged. */
export const construct = <T>(name: string, args: T[]) =>
    name === 'nil'
        ? list<T>([])
        : name === 'cons' && Array.isArray(args[1])
          ? list<T>([args[0]!, ...(args[1] as T[])])
          : { kind: 'variant' as const, name, items: args };

type Compound =
    | CharValue
    | WordValue
    | { kind: 'variant'; name: string; items: unknown[] }
    | { kind: 'vector'; items: unknown[] }
    | { kind: 'map' | 'set'; table: OpenTable<unknown, unknown> }
    | { kind: 'builder'; text: string; bytes: number }
    | { kind: 'function' | 'native' };

/** Structural equality; numbers compare as IEEE doubles, so NaN is unequal to itself. */
export const equal = (a: unknown, b: unknown): boolean => {
    if (Array.isArray(a))
        return Array.isArray(b) && a.length === b.length && a.every((x, i) => equal(x, b[i]));
    if (a && typeof a === 'object') {
        const x = a as Compound,
            y = b as Compound;
        if (!b || typeof b !== 'object' || Array.isArray(b) || x.kind !== y.kind) return false;
        if (x.kind === 'variant' && y.kind === 'variant')
            return (
                x.name === y.name &&
                x.items.length === y.items.length &&
                x.items.every((v, i) => equal(v, y.items[i]))
            );
        if (x.kind === 'char' && y.kind === 'char') return x.code === y.code;
        if (x.kind === 'word' && y.kind === 'word') return x.value === y.value;
        if (x.kind === 'vector' && y.kind === 'vector')
            return (
                x.items.length === y.items.length && x.items.every((v, i) => equal(v, y.items[i]))
            );
        if ((x.kind === 'map' || x.kind === 'set') && (y.kind === 'map' || y.kind === 'set')) {
            if (x.table.size !== y.table.size) return false;
            for (const { key, value } of x.table) {
                const found = y.table.get(key);
                if (!found || !equal(value, found.value)) return false;
            }
            return true;
        }
        throw new BackendDiagnostic(
            'unsupported-reference-equality',
            'Callable values cannot be compared',
        );
    }
    return a === b;
};

/** A backend ran successfully, but its returned value has no supported REPL representation. */
export class UnsupportedReplValue extends BackendDiagnostic {
    constructor(message: string) {
        super('repl-value-unsupported', message);
    }
}

/** Result values: vectors are reported as arrays, as the result protocol prints them. */
export function report(value: unknown): unknown {
    const marker = reportedMarker(value);
    if (marker) return marker;
    if (Array.isArray(value)) return value.map(report);
    if (value && typeof value === 'object') {
        const v = value as Compound;
        if (v.kind === 'vector') return v.items.map(report);
        if (v.kind === 'map')
            return Array.from(v.table, ({ key, value }) => [report(key), report(value)]);
        if (v.kind === 'set') return Array.from(v.table, ({ key }) => report(key));
        // Reported as its text, as compiled programs print one.
        if (v.kind === 'builder') return v.text;
        if (v.kind === 'variant')
            return { ...v, name: reportingName(v.name), items: v.items.map(report) };
        // Reported as compiled programs print one: a string.
        if (v.kind === 'char') return String.fromCodePoint(v.code);
        // And a word as they print one: a number.
        if (v.kind === 'word') return report(v.value);
    }
    if (typeof value === 'bigint') {
        const small = Number(value);
        return Number.isSafeInteger(small) ? small : value;
    }
    return value;
}

/** A value as interpolation shows it: a `Char` is itself, wherever it is. */
export const interpolated = (value: unknown): string => displayValue(report(value));

/** The natives from scalars (and, for equality, any data) to a scalar. */
export const scalarNativeNames = [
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
    '>=',
    '<=',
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
] as const;
export type ScalarNativeName = (typeof scalarNativeNames)[number];
const isScalarNative = (name: string): name is ScalarNativeName =>
    (scalarNativeNames as readonly string[]).includes(name);

type Scalar = CharValue | WordValue | number | bigint | boolean;

/** An error that a native throws: the case's label, and what it holds. */
export type Thrown = { label: string; payload: unknown[] };

/** The canonical quiet NaN that every `Float.toBits` of a NaN gives. */
const CANONICAL_NAN_BITS = 0x7ff8000000000000n;
const bitView = new DataView(new ArrayBuffer(8));
/** The IEEE-754 bits of a double; every NaN gives the canonical pattern. */
export function floatBits(value: number): bigint {
    if (Number.isNaN(value)) return CANONICAL_NAN_BITS;
    bitView.setFloat64(0, value);
    return bitView.getBigUint64(0);
}
/** The double whose IEEE-754 bits are `bits`, which are taken modulo 2^64. */
export function floatOfBits(bits: bigint): number {
    bitView.setBigUint64(0, BigInt.asUintN(64, bits));
    return bitView.getFloat64(0);
}

/**
 * What the scalar native `name` throws for these arguments, if it throws. `data` reads an
 * argument.
 */
export function scalarFailure(name: string, data: (n: number) => unknown): Thrown | undefined {
    const thrown = (label: string, ...payload: unknown[]): Thrown => ({ label, payload });
    switch (name) {
        case '/':
        case '%': {
            const divisor = data(1);
            const zero =
                typeof divisor === 'bigint'
                    ? divisor === 0n
                    : !!divisor &&
                      typeof divisor === 'object' &&
                      (divisor as WordValue).kind === 'word' &&
                      (divisor as WordValue).value === 0n;
            return zero ? thrown('DivisionByZero') : undefined;
        }
        case 'bitShiftLeft':
        case 'bitShiftRight':
            return (data(1) as bigint) < 0n ? thrown('NegativeShift', data(1)) : undefined;
        case 'charFromCode': {
            const code = data(0) as bigint;
            return code < 0n || code > 0x10ffffn || (code >= 0xd800n && code <= 0xdfffn)
                ? thrown('InvalidCharCode', code)
                : undefined;
        }
        case 'round':
        case 'floor':
        case 'ceil':
        case 'trunc': {
            const value = data(0) as number;
            return value >= -(2 ** 63) && value < 2 ** 63
                ? undefined
                : thrown('IntConversion', value);
        }
        default:
            return undefined;
    }
}

/**
 * Run the scalar native `name`, or give undefined if it is not one. `data` reads an argument
 * and `error` reports a failure, which a caller that can raise has checked for first.
 */
export function scalarNative(
    name: string,
    data: (n: number) => unknown,
    error: (message: string) => never,
): Scalar | undefined {
    if (!isScalarNative(name)) return undefined;
    const int = (n: number): bigint => {
        const v = data(n);
        return typeof v === 'bigint' ? v : error('Expected an Int');
    };
    const float = (n: number): number => {
        const v = data(n);
        return typeof v === 'number' ? v : error('Expected a Float');
    };
    const asWord = (v: unknown): WordValue | undefined =>
        v && typeof v === 'object' && !Array.isArray(v) && (v as Compound).kind === 'word'
            ? (v as WordValue)
            : undefined;
    const word = (n: number): WordValue => asWord(data(n)) ?? error('Expected a word');
    /** A word of the first operand's type, keeping only the bits that fit. */
    const wrapped = (value: bigint, type: WordType = word(0).type): WordValue => ({
        kind: 'word',
        type,
        value: BigInt.asUintN(scalarTypes[type].bits, value),
    });
    /** An `Int` or a word, as the whole number it stands for. */
    const integral = (n: number): bigint => asWord(data(n))?.value ?? int(n);
    const shift = (apply: (a: bigint, n: bigint, width: bigint) => bigint): WordValue => {
        const { type, value } = word(0),
            count = int(1);
        return wrapped(apply(value, count, BigInt(scalarTypes[type].bits)));
    };
    const amount = (n: bigint): bigint => (n < 0n ? error('Negative shift count') : n);
    const rotate = (value: bigint, count: bigint, width: bigint): bigint => {
        const n = ((count % width) + width) % width;
        return (value << n) | (value >> (width - n));
    };
    /** An operator takes two numbers of one kind, which only the values may say. */
    const arithmetic = (
        ints: (a: bigint, b: bigint) => bigint,
        floats: (a: number, b: number) => number,
    ): Scalar =>
        asWord(data(0))
            ? wrapped(ints(word(0).value, word(1).value))
            : typeof data(0) === 'bigint'
              ? BigInt.asIntN(64, ints(int(0), int(1)))
              : floats(float(0), float(1));
    const char = (n: number): number => {
        const v = data(n) as CharValue | null;
        return v && typeof v === 'object' && !Array.isArray(v) && v.kind === 'char'
            ? v.code
            : error('Expected a Char');
    };
    const compare = (holds: (a: number | bigint, b: number | bigint) => boolean): boolean => {
        const first = data(0);
        if (asWord(first)) return holds(word(0).value, word(1).value);
        return typeof first === 'bigint'
            ? holds(int(0), int(1))
            : typeof first === 'number'
              ? holds(float(0), float(1))
              : holds(char(0), char(1));
    };
    const divisor = (b: bigint): bigint => (b === 0n ? error('Int division by zero') : b);
    /** The Int a rounded Float is, if it is one. */
    const whole = (v: number): bigint =>
        v >= -(2 ** 63) && v < 2 ** 63 ? BigInt(v) : error(`No Int for the Float ${v}`);
    switch (name) {
        case '+':
            return arithmetic(
                (a, b) => a + b,
                (a, b) => a + b,
            );
        case '-':
            return arithmetic(
                (a, b) => a - b,
                (a, b) => a - b,
            );
        case '*':
            return arithmetic(
                (a, b) => a * b,
                (a, b) => a * b,
            );
        case '/':
            return arithmetic(
                (a, b) => a / divisor(b),
                (a, b) => a / b,
            );
        case '%':
            return arithmetic(
                (a, b) => a % divisor(b),
                (a, b) => a % b,
            );
        case 'bitAnd':
            return wrapped(word(0).value & word(1).value);
        case 'bitOr':
            return wrapped(word(0).value | word(1).value);
        case 'bitXor':
            return wrapped(word(0).value ^ word(1).value);
        case 'bitNot':
            return wrapped(~word(0).value);
        case 'bitShiftLeft':
            return shift((a, n, width) => (amount(n) < width ? a << n : 0n));
        case 'bitShiftRight':
            return shift((a, n, width) => (amount(n) < width ? a >> n : 0n));
        case 'bitRotateLeft':
            return shift(rotate);
        case 'bitRotateRight':
            return shift((a, n, width) => rotate(a, -n, width));
        case 'toU8':
            return wrapped(integral(0), 'U8');
        case 'toU32':
            return wrapped(integral(0), 'U32');
        case 'toU64':
            return wrapped(integral(0), 'U64');
        case 'toInt':
            return BigInt.asIntN(64, integral(0));
        case '~-':
            if (asWord(data(0))) return wrapped(-word(0).value);
            return typeof data(0) === 'bigint' ? BigInt.asIntN(64, -int(0)) : -float(0);
        case '==':
            return equal(data(0), data(1));
        case '!=':
            return !equal(data(0), data(1));
        case '<':
            return compare((a, b) => a < b);
        case '>':
            return compare((a, b) => a > b);
        case '>=':
            return compare((a, b) => a >= b);
        case '<=':
            return compare((a, b) => a <= b);
        case 'not':
            return !data(0);
        // Int is 64 bits wherever a value of this file's kind is computed.
        case 'intMin':
            return -(1n << 63n);
        case 'intMax':
            return (1n << 63n) - 1n;
        case 'toFloat':
            return Number(int(0));
        case 'floatToBits':
            return wrapped(floatBits(float(0)), 'U64');
        case 'floatFromBits':
            return floatOfBits(integral(0));
        case 'u64MulHigh':
            return wrapped((integral(0) * integral(1)) >> 64n, 'U64');
        case 'charCode':
            return BigInt(char(0));
        case 'charFromCode': {
            const code = int(0);
            return code >= 0n && code <= 0x10ffffn && !(code >= 0xd800n && code <= 0xdfffn)
                ? { kind: 'char', code: Number(code) }
                : error(`No Char has the code ${code}`);
        }
        case 'round':
            return whole(Math.round(float(0)));
        case 'floor':
            return whole(Math.floor(float(0)));
        case 'ceil':
            return whole(Math.ceil(float(0)));
        case 'trunc':
            return whole(Math.trunc(float(0)));
        case 'sqrt':
        case 'sin':
        case 'cos':
            return Math[name](float(0));
    }
}
