import {
    arrayResourceMessage,
    maxCollectionBytes,
    maxCollectionLength,
} from '@/src/resource-limits.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { requireImport } from '@/src/runtime-imports.ts';
import {
    call,
    f64,
    get,
    i32,
    i64,
    iff,
    ins,
    set,
    type Instruction as I,
    type ValueType,
} from '../syntax.ts';
import { add, at, global, globalSet, load, op, ret, store } from '../runtime.ts';
import { Builder, blockLoop, each } from './builder.ts';
import { clone, equality } from './values.ts';
import {
    layout,
    raise,
    scalarRead,
    scalarType,
    tag,
    text,
    unit,
    unsupported,
    type WasmLowering,
} from './module.ts';

/**
 * What a native sees before its own code runs: its operands and their scalar reads. `kind` and
 * `t` describe the first argument. A result leaves as a box (`box`), or as an error (`checked`).
 */
export type NativeCall = {
    readonly low: WasmLowering;
    readonly b: Builder;
    /** The native's name, without `native/`. */
    readonly name: string;
    readonly args: I[];
    readonly argLayouts: string[];
    readonly result: string;
    readonly kind: string;
    readonly t: ValueType;
    readonly a: I;
    readonly c: I;
    readonly x: I;
    readonly y: I;
    /** A new box for a scalar, of the result's type unless `type` is given. */
    readonly box: (value: I, type?: ValueType) => I;
    /** Raises `error` with the payload that `payload` builds, when `condition` holds. */
    readonly checked: (condition: I, error: string, payload: () => I) => void;
};

type NativeOperation = (n: NativeCall) => I;

/**
 * Lowers a call to a native into `b` and returns its result. The checks that every native makes
 * run first, in this order, and then the native's own operation; a name without one is refused.
 */
export function lowerNative(
    low: WasmLowering,
    b: Builder,
    definition: string,
    args: I[],
    argLayouts: string[],
    result: string,
): I {
    definition = runtimeDefinition(low.program.semantic.program, definition);
    requireImport(definition, 'wasm', low.program.target);
    const name = definition.startsWith('native/') ? definition.slice(7) : definition;
    const kind = argLayouts.length ? layout(low, argLayouts[0]).kind : 'unit';
    const t = argLayouts.length ? scalarType(low, argLayouts[0]) : 'i32';
    const a = args[0],
        c = args[1];
    const x = a && scalarRead(low, argLayouts[0], a),
        y = c && scalarRead(low, argLayouts[1], c);
    const native: NativeCall = {
        low,
        b,
        name,
        args,
        argLayouts,
        result,
        kind,
        t,
        a,
        c,
        x,
        y,
        box: (value, type = scalarType(low, result)) => b.scalar(value, type),
        checked: (condition, error, payload) => {
            const failure = b.into(() => {
                raise(low, b, error, payload());
                b.emit(ret(unit));
            });
            b.emit(iff(condition, failure));
        },
    };
    return (natives.get(name) ?? unsupported(`Native import ${definition}`))(native);
}

/**
 * Every native the Wasm backend implements, by runtime import name. `random` has no import, so
 * `requireImport` refuses it before this table is read; it is listed all the same.
 */
export const natives: ReadonlyMap<string, NativeOperation> = new Map<string, NativeOperation>([
    ['charList', charList],
    ['[::]', ({ b }) => b.words([i32(0), i32(0)])],
    ['[:push:]', push],
    ['array', array],
    ['size', size],
    ['[]', index],
    ['swapElements', swapElements],
    ['slice', slice],
    ['dup', dup],
    ['fst', ({ b, a }) => b.project(a, 0)],
    ['random', random],
    ['heapsize', ({ box }) => box(i64(0n))],
    ['getInput', getInput],
    ['print', (n) => output(n, true)],
    ['write', (n) => output(n, false)],
    ['+', (n) => arithmetic(n, '+')],
    ['-', (n) => arithmetic(n, '-')],
    ['*', (n) => arithmetic(n, '*')],
    ['/', (n) => arithmetic(n, '/')],
    ['%', (n) => arithmetic(n, '%')],
    ['~-', negate],
    ['<', (n) => compare(n, 'lt')],
    ['>', (n) => compare(n, 'gt')],
    ['<=', (n) => compare(n, 'le')],
    ['>=', (n) => compare(n, 'ge')],
    ['==', (n) => n.box(equalValues(n))],
    ['!=', (n) => n.box(op('i32.eqz', equalValues(n)))],
    ['assertEqual', assertEqual],
    ['assert', assert],
    ['panic', panic],
    ['not', ({ box, x }) => box(op('i32.eqz', x))],
    ['toFloat', ({ box, x }) => box(op('f64.convert_i64_s', x))],
    ['charCode', ({ box, x }) => box(op('i64.extend_i32_u', x))],
    ['charFromCode', charFromCode],
    ['round', (n) => rounding(n, 'round')],
    ['floor', (n) => rounding(n, 'floor')],
    ['ceil', (n) => rounding(n, 'ceil')],
    ['trunc', (n) => rounding(n, 'trunc')],
    ['toU8', resize],
    ['toU32', resize],
    ['toU64', resize],
    ['toInt', resize],
    ['bitAnd', (n) => bitLogic(n, 'and')],
    ['bitOr', (n) => bitLogic(n, 'or')],
    ['bitXor', (n) => bitLogic(n, 'xor')],
    ['bitNot', bitNot],
    ['bitShiftLeft', (n) => bitShift(n, 'shl')],
    ['bitShiftRight', (n) => bitShift(n, 'shr_u')],
    ['bitRotateLeft', (n) => bitRotate(n, 'rotl')],
    ['bitRotateRight', (n) => bitRotate(n, 'rotr')],
]);

/** A string's characters as a `List(Char)`: a `cons` cell for each, ending in `nil`. */
function charList({ low, b, a }: NativeCall): I {
    const cursor = b.local(),
        end = b.save(add(load(a), load(a, 4))),
        code = b.local(),
        byte = b.local();
    const nil = b.save(call('make_union', i32(tag(low, 'nil')), unit)),
        root = b.words([nil]),
        tail = b.local();
    b.emit(set(cursor, load(a)));
    b.emit(set(tail, root));
    const body = b.into(() => {
        b.emit(ins('br_if', [op('i32.ge_u', get(cursor), end)], 'charsEnd'));
        b.emit(set(byte, ins('i32.load8_u', [get(cursor)])));
        b.emit(set(cursor, add(get(cursor), i32(1))));
        const decode = (count: number, mask: number): I[] => {
            const nested: I[] = [set(code, op('i32.and', get(byte), i32(mask)))];
            for (let n = 1; n < count; n++)
                nested.push(
                    set(
                        code,
                        op(
                            'i32.or',
                            op('i32.shl', get(code), i32(6)),
                            op('i32.and', ins('i32.load8_u', [get(cursor)]), i32(63)),
                        ),
                    ),
                    set(cursor, add(get(cursor), i32(1))),
                );
            return nested;
        };
        b.emit(
            iff(
                op('i32.lt_u', get(byte), i32(128)),
                [set(code, get(byte))],
                [
                    iff(op('i32.lt_u', get(byte), i32(224)), decode(2, 31), [
                        iff(op('i32.lt_u', get(byte), i32(240)), decode(3, 15), decode(4, 7)),
                    ]),
                ],
            ),
        );
        const character = b.scalar(get(code), 'i32'),
            pair = b.words([character, nil]),
            node = b.save(call('make_union', i32(tag(low, 'cons')), pair));
        b.emit(store(get(tail), node));
        b.emit(set(tail, at(pair, 1)));
        b.emit(ins('br', [], 'chars'));
    });
    blockLoop(b, 'charsEnd', 'chars', body);
    return load(root);
}

/** `[:push:]`: a new vector one element longer, with the element at the end. */
function push({ b, a, c }: NativeCall): I {
    const old = b.save(load(a, 4)),
        n = b.save(add(old, i32(1)));
    const data = b.save(call('allocate', op('i32.mul', n, i32(4))));
    b.emit(ins('memory.copy', [data, load(a), op('i32.mul', old, i32(4))]));
    b.emit(store(add(data, op('i32.mul', old, i32(4))), c));
    return b.words([data, n]);
}

/** `array(n, element)`: a vector of `n` clones of the element. */
function array({ low, b, a, x, c, argLayouts, checked }: NativeCall): I {
    checked(op('i64.lt_s', x, i64(0n)), 'InvalidArrayLength', () => a);
    checked(
        op(
            'i64.gt_u',
            x,
            i64(BigInt(Math.min(maxCollectionLength, Math.floor(maxCollectionBytes / 4)))),
        ),
        'ResourceLimit',
        () => text(low, b, arrayResourceMessage),
    );
    const n = b.save(op('i32.wrap_i64', x)),
        data = b.save(call('allocate', op('i32.mul', n, i32(4))));
    each(b, n, (k) =>
        b.emit(store(add(data, op('i32.mul', k, i32(4))), call(clone(low, argLayouts[1]), c))),
    );
    return b.words([data, n]);
}

function size({ box, a }: NativeCall): I {
    return box(op('i64.extend_i32_u', load(call('lens_get', a), 4)));
}

/** Reads the vector that `lens` borrows into a local. Its length is an `i64`. */
function vectorAt(b: Builder, lens: I): { vector: I; length: I } {
    const vector = b.save(call('lens_get', lens));
    return { vector, length: op('i64.extend_i32_u', load(vector, 4)) };
}

/**
 * Raises IndexOutOfBounds unless `index` is below `length`. The payload is the operand that
 * was given as `arg` and the length.
 */
function checkIndex({ b, checked }: NativeCall, index: I, arg: I, length: I): void {
    checked(op('i64.ge_u', index, length), 'IndexOutOfBounds', () => {
        const count = b.scalar(length, 'i64');
        return b.words([arg, count]);
    });
}

/** `[]`: a borrow of the element at `x`. */
function index(n: NativeCall): I {
    const { b, a, x, args } = n;
    const { vector, length } = vectorAt(b, args[1]);
    checkIndex(n, x, a, length);
    const address = add(load(vector), op('i32.mul', op('i32.wrap_i64', x), i32(4)));
    return b.lens(0, address);
}

/** `swapElements(i, j, vector)`: exchanges the two elements. */
function swapElements(n: NativeCall): I {
    const { b, a, c, x, y, args } = n;
    const { vector, length } = vectorAt(b, args[2]);
    checkIndex(n, x, a, length);
    const address = add(load(vector), op('i32.mul', op('i32.wrap_i64', x), i32(4)));
    checkIndex(n, y, c, length);
    const other = add(load(vector), op('i32.mul', op('i32.wrap_i64', y), i32(4))),
        old = b.save(load(address));
    b.emit(store(address, load(other)));
    b.emit(store(other, old));
    return unit;
}

/** `slice(from, to, vector)`: a borrow of the elements from `from` up to `to`. */
function slice(n: NativeCall): I {
    const { b, a, c, x, y, args, checked } = n;
    const { vector, length } = vectorAt(b, args[2]);
    checked(op('i32.or', op('i64.gt_u', x, y), op('i64.gt_u', y, length)), 'InvalidSlice', () => {
        const count = b.scalar(length, 'i64');
        return b.words([c, count, a]);
    });
    return b.own(
        b.words([
            add(load(vector), op('i32.mul', op('i32.wrap_i64', x), i32(4))),
            op('i32.wrap_i64', op('i64.sub', y, x)),
        ]),
    );
}

function dup({ low, result, a }: NativeCall): I {
    return call(clone(low, result), call('lens_get', a));
}

/** `random(bound)`: a number from a xorshift generator, below `bound`. */
function random({ b, a, x, box, checked }: NativeCall): I {
    checked(
        op('i32.or', op('i64.eqz', x), op('i64.ge_u', x, i64(4294967296n))),
        'InvalidRandomBound',
        () => a,
    );
    b.emit(globalSet('rng', op('i32.xor', global('rng'), op('i32.shl', global('rng'), i32(13)))));
    b.emit(globalSet('rng', op('i32.xor', global('rng'), op('i32.shr_u', global('rng'), i32(17)))));
    b.emit(globalSet('rng', op('i32.xor', global('rng'), op('i32.shl', global('rng'), i32(5)))));
    return box(op('i64.extend_i32_u', op('i32.rem_u', global('rng'), op('i32.wrap_i64', x))));
}

/** Reads a line of standard input into a string, after the prompt that the string holds. */
function getInput({ low, b, a }: NativeCall): I {
    if (!low.module.imports.some((i) => i.name === 'read_line'))
        low.module.imports.push({
            module: 'laminar',
            name: 'read_line',
            params: [],
            results: ['i32'],
        });
    b.emit(call('write_string', load(a), load(a, 4)));
    return call('read_line');
}

/** `print` and `write`: a string on standard output, with a newline only for `print`. */
function output(n: NativeCall, newline: boolean): I {
    const { b, kind, a, name } = n;
    if (kind !== 'string') unsupported(`${name} requires String`);
    b.emit(call('write_string', load(a), load(a, 4)));
    if (newline) b.emit(call('putchar', i32(10)));
    return unit;
}

/** `+`, `-`, `*`, `/` and `%`. A quotient or remainder traps on a zero divisor. */
function arithmetic(n: NativeCall, name: '+' | '-' | '*' | '/' | '%'): I {
    const { b, kind, t, x, y, box, checked } = n;
    if (kind === 'string') return unsupported('String concatenation');
    const base = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '%': 'rem' }[name];
    const signed = kind === 'i64',
        float = t === 'f64';
    if ((name === '/' || name === '%') && !float) {
        checked(op(`${t}.eqz`, y), 'DivisionByZero', () => unit);
        if (signed) {
            // Wasm traps on MIN/-1; Laminar wraps that one quotient.
            const out = b.local('i64');
            b.emit(
                iff(
                    op('i64.eq', y, i64(-1n)),
                    [set(out, name === '/' ? op('i64.sub', i64(0n), x) : i64(0n))],
                    [set(out, op(`i64.${base}_s`, x, y))],
                ),
            );
            return box(get(out));
        }
    }
    let value =
        float && name === '%'
            ? call('remainder', x, y)
            : op(`${t}.${base}${['/', '%'].includes(name) && !float ? '_u' : ''}`, x, y);
    if (kind === 'u8') value = op('i32.and', value, i32(255));
    return box(value);
}

/** `~-`: the negation, which wraps a `U8` to its eight bits. */
function negate({ kind, t, x, box }: NativeCall): I {
    if (kind === 'string') return unsupported('String concatenation');
    let value = t === 'f64' ? op('f64.neg', x) : op(`${t}.sub`, t === 'i64' ? i64(0n) : i32(0), x);
    if (kind === 'u8') value = op('i32.and', value, i32(255));
    return box(value);
}

/** `<`, `>`, `<=` and `>=`. */
function compare({ kind, t, x, y, box }: NativeCall, operation: 'lt' | 'gt' | 'le' | 'ge'): I {
    return box(op(`${t}.${operation}${t === 'f64' ? '' : kind === 'i64' ? '_s' : '_u'}`, x, y));
}

/** `==`, `!=` and `assertEqual` compare with the layout of the first argument. */
function equalValues({ low, argLayouts, a, c }: NativeCall): I {
    return call(equality(low, argLayouts[0]), a, c);
}

function assertEqual(n: NativeCall): I {
    const { low, b, checked } = n;
    const eq = equalValues(n);
    checked(op('i32.eqz', eq), 'AssertionFailed', () => text(low, b, 'assertEqual failed'));
    return unit;
}

function assert({ low, b, x, checked }: NativeCall): I {
    checked(op('i32.eqz', x), 'AssertionFailed', () => text(low, b, 'The condition is false'));
    return unit;
}

function panic({ low, b, a }: NativeCall): I {
    raise(low, b, 'Panic', a);
    b.emit(ret(unit));
    return unit;
}

/**
 * `charFromCode`: a `Char` from a code point, which is at most 0x10FFFF and not a surrogate.
 */
function charFromCode({ x, a, box, checked }: NativeCall): I {
    checked(
        op(
            'i32.or',
            op('i64.gt_u', x, i64(0x10ffffn)),
            op('i32.and', op('i64.ge_u', x, i64(0xd800n)), op('i64.le_u', x, i64(0xdfffn))),
        ),
        'InvalidCharCode',
        () => a,
    );
    return box(op('i32.wrap_i64', x));
}

/** `round`, `floor`, `ceil` and `trunc`: a `Float` to an `Int`, which traps out of range. */
function rounding(n: NativeCall, name: 'round' | 'floor' | 'ceil' | 'trunc'): I {
    const { x, a, b, box, checked } = n;
    const rounded = b.save(
        name === 'round'
            ? op(
                  'f64.add',
                  op('f64.floor', x),
                  op(
                      'f64.convert_i64_s',
                      op(
                          'i64.extend_i32_u',
                          op('f64.ge', op('f64.sub', x, op('f64.floor', x)), f64(0.5)),
                      ),
                  ),
              )
            : op(`f64.${name}`, x),
        'f64',
    );
    checked(
        op(
            'i32.or',
            op('f64.ne', rounded, rounded),
            op(
                'i32.or',
                op('f64.lt', rounded, f64(-(2 ** 63))),
                op('f64.ge', rounded, f64(2 ** 63)),
            ),
        ),
        'IntConversion',
        () => a,
    );
    return box(op('i64.trunc_f64_s', rounded));
}

/** `toU8`, `toU32`, `toU64` and `toInt`: the low bits of the result's width. */
function resize({ low, result, t, x, box }: NativeCall): I {
    const to = scalarType(low, result);
    let value = t === to ? x : to === 'i64' ? op('i64.extend_i32_u', x) : op('i32.wrap_i64', x);
    if (layout(low, result).kind === 'u8') value = op('i32.and', value, i32(255));
    return box(value);
}

function bitNot({ kind, t, x, box }: NativeCall): I {
    return box(op(`${t}.xor`, x, t === 'i64' ? i64(-1n) : i32(kind === 'u8' ? 255 : -1)));
}

/** `bitAnd`, `bitOr` and `bitXor`. */
function bitLogic({ kind, t, x, y, box }: NativeCall, operation: 'and' | 'or' | 'xor'): I {
    let value = op(`${t}.${operation}`, x, y);
    if (kind === 'u8') value = op('i32.and', value, i32(255));
    return box(value);
}

/**
 * `bitShiftLeft` and `bitShiftRight`. A negative count raises NegativeShift, and a count of the
 * width or more gives zero.
 */
function bitShift(n: NativeCall, operation: 'shl' | 'shr_u'): I {
    const { kind, t, x, y, c, box, checked } = n;
    const width = kind === 'u8' ? 8 : t === 'i32' ? 32 : 64;
    checked(op('i64.lt_s', y, i64(0n)), 'NegativeShift', () => c);
    const rhs = t === 'i32' ? op('i32.wrap_i64', y) : y;
    let value = op(`${t}.${operation}`, x, rhs);
    value = op(
        'select',
        t === 'i32' ? i32(0) : i64(0n),
        value,
        op('i64.ge_u', y, i64(BigInt(width))),
    );
    if (kind === 'u8') value = op('i32.and', value, i32(255));
    return box(value);
}

/** `bitRotateLeft` and `bitRotateRight`. A `U8` rotates within its eight bits. */
function bitRotate(n: NativeCall, operation: 'rotl' | 'rotr'): I {
    const { kind, t, x, y, box } = n;
    const rhs = t === 'i32' ? op('i32.wrap_i64', y) : y;
    let value = op(`${t}.${operation}`, x, rhs);
    if (kind === 'u8') {
        const count = op('i32.and', rhs, i32(7)),
            back = op('i32.sub', i32(8), count);
        value =
            operation === 'rotl'
                ? op('i32.or', op('i32.shl', x, count), op('i32.shr_u', x, back))
                : op('i32.or', op('i32.shr_u', x, count), op('i32.shl', x, back));
        value = op('i32.and', value, i32(255));
    }
    return box(value);
}
