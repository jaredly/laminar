import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { loadField, stringBox } from '../layout.ts';
import { add, global, globalSet, load, op, store, trap } from '../runtime.ts';
import { call, func, get, i32, i64, iff, ins, set, type Instruction as I } from '../syntax.ts';
import { poisonReclaimed } from './arena.ts';
import { Builder } from './builder.ts';
import {
    children,
    isWasmScalarKind,
    layout,
    physicalFields,
    scalarRead,
    scalarType,
    staticText,
    text,
    unsupported,
    type WasmLowering,
} from './module.ts';
import { pointerWord, readScalar, value, type FunctionState } from './state.ts';

/**
 * The text of an interpolation is built in one allocation. First the length of every part is known,
 * then the string is allocated, its box and its bytes together, and each part is written to its
 * place. The digits of a whole number are written there directly.
 *
 * A Float, a Char and a quoted String have a text of their own first. The arena frees nothing by
 * itself, so a program that shows many Floats would fill it with these, and with what Float display
 * allocates on the way. Nothing but the finished text is used again, so it is moved down to where
 * the first of them began, and the rest is given back (`keep_string`).
 */

/** What is shown, before any text is made. A value is in a local, so it can be read twice. */
type Shown =
    | { kind: 'literal'; text: string }
    | { kind: 'scalar'; scalar: string; value: I }
    | { kind: 'string'; pointer: I; quoted: boolean };

/** A part with its length. `write` puts its bytes at an address. */
type Part =
    | { kind: 'literal'; text: string }
    | { kind: 'measured'; length: I; write: (at: I) => void };

const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);

/** Calls a function of `ConcreteProgram.floatDisplay`, which gives a String of its own. */
export function floatText(
    low: WasmLowering,
    kind: keyof NonNullable<ConcreteProgram['floatDisplay']>,
    value: I,
): I {
    const id = low.program.floatDisplay?.[kind];
    const code = id === undefined ? undefined : low.codes.get(id);
    if (!code) return unsupported(`The program has no Float ${kind}`);
    return call(`${code}_direct`, i32(0), value);
}

/** The parts of one value. A String within a tuple is quoted. */
function showValue(
    low: WasmLowering,
    b: Builder,
    id: string,
    pointer: I,
    nested: boolean,
): Shown[] {
    const { kind } = layout(low, id);
    if (kind === 'unit') return [{ kind: 'literal', text: '()' }];
    if (kind === 'string') return [{ kind: 'string', pointer, quoted: nested }];
    if (isWasmScalarKind(kind)) return [showScalar(low, b, id, scalarRead(low, id, pointer))];
    if (kind !== 'record') return unsupported(`String interpolation of ${kind}`);
    const fields = physicalFields(low, id);
    const shown: Shown[] = [{ kind: 'literal', text: '(' }];
    children(low, id).forEach((child, n) => {
        if (n) shown.push({ kind: 'literal', text: ', ' });
        const field = fields[n]!,
            held = loadField(field, pointer);
        if (field.access === 'inline') shown.push(showScalar(low, b, child, held));
        else shown.push(...showValue(low, b, child, b.save(held), true));
    });
    shown.push({ kind: 'literal', text: ')' });
    return shown;
}

const showScalar = (low: WasmLowering, b: Builder, id: string, raw: I): Shown => ({
    kind: 'scalar',
    scalar: layout(low, id).kind,
    value: b.save(raw, scalarType(low, id)),
});

/** Joins literals that are next to each other, and drops empty ones. */
function joinLiterals(shown: readonly Shown[]): Shown[] {
    const joined: Shown[] = [];
    for (const one of shown) {
        const last = joined.at(-1);
        if (one.kind !== 'literal') joined.push(one);
        else if (last?.kind === 'literal')
            joined[joined.length - 1] = { kind: 'literal', text: last.text + one.text };
        else if (one.text) joined.push(one);
    }
    return joined;
}

/** Whether a part needs a String that is garbage once the text is made. */
const isIntermediate = (one: Shown): boolean =>
    one.kind === 'scalar'
        ? one.scalar === 'f64' || one.scalar === 'char'
        : one.kind === 'string' && one.quoted;

/** The String of a part that is one already, or that has to be made. */
function ownString(low: WasmLowering, one: Shown): I | undefined {
    if (one.kind === 'string')
        return one.quoted
            ? call(
                  'quote_string',
                  load(one.pointer, stringBox.bytes),
                  load(one.pointer, stringBox.length),
              )
            : one.pointer;
    if (one.kind === 'scalar' && one.scalar === 'f64') return floatText(low, 'display', one.value);
    if (one.kind === 'scalar' && one.scalar === 'char') return call('format_char', one.value);
    return undefined;
}

function measure(low: WasmLowering, b: Builder, one: Shown): Part {
    if (one.kind === 'literal') return one;
    const made = ownString(low, one);
    if (made) {
        const string = one.kind === 'string' && !one.quoted ? made : b.save(made);
        const length = b.save(load(string, stringBox.length));
        return {
            kind: 'measured',
            length,
            write: (at) => b.emit(ins('memory.copy', [at, load(string, stringBox.bytes), length])),
        };
    }
    if (one.kind !== 'scalar') return unsupported(`String interpolation of a ${one.kind}`);
    const { scalar, value } = one;
    if (scalar === 'bool')
        return {
            kind: 'measured',
            length: op('select', i32(4), i32(5), value),
            write: (at) =>
                b.emit(
                    iff(
                        value,
                        b.into(() => writeLiteral(low, b, at, 0, utf8('true'))),
                        b.into(() => writeLiteral(low, b, at, 0, utf8('false'))),
                    ),
                ),
        };
    const writeDigits = (at: I, length: I, digits: I) =>
        b.emit(call('write_word', add(at, length), digits));
    if (scalar !== 'i64') {
        const digits = scalar === 'u64' ? value : op('i64.extend_i32_u', value);
        const length = b.save(call('word_length', digits));
        return { kind: 'measured', length, write: (at) => writeDigits(at, length, digits) };
    }
    const negative = op('i64.lt_s', value, i64(0n));
    const digits = b.save(op('select', op('i64.sub', i64(0n), value), value, negative), 'i64');
    const length = b.save(add(call('word_length', digits), negative));
    return {
        kind: 'measured',
        length,
        write: (at) => {
            // The digits of a number that is not negative take the place of the sign.
            b.emit(ins('i32.store8', [at, i32(45)]));
            writeDigits(at, length, digits);
        },
    };
}

/** The most bytes that are written by stores, which for more would be larger than a copy. */
const storedBytes = 8;

function writeLiteral(low: WasmLowering, b: Builder, at: I, offset: number, bytes: Uint8Array) {
    if (bytes.length > storedBytes) {
        b.emit(
            ins('memory.copy', [add(at, i32(offset)), staticText(low, bytes), i32(bytes.length)]),
        );
        return;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    let n = 0;
    for (; n + 8 <= bytes.length; n += 8)
        b.emit(ins('i64.store', [at, i64(view.getBigInt64(n, true))], offset + n));
    for (; n + 4 <= bytes.length; n += 4)
        b.emit(ins('i32.store', [at, i32(view.getInt32(n, true))], offset + n));
    for (; n < bytes.length; n++) b.emit(ins('i32.store8', [at, i32(bytes[n]!)], offset + n));
}

/** Gives the sum of the lengths. A sum that could pass 2^32 is stopped before it can wrap. */
function totalLength(low: WasmLowering, b: Builder, parts: readonly Part[]): I {
    const maxBytes = low.maxPages * 65536;
    const fixed = parts.reduce(
        (sum, part) => sum + (part.kind === 'literal' ? utf8(part.text).length : 0),
        0,
    );
    const lengths = parts.flatMap((part) => (part.kind === 'measured' ? [part.length] : []));
    if (fixed + lengths.length * maxBytes < 2 ** 32)
        return [...lengths, ...(fixed ? [i32(fixed)] : [])].reduce(add);
    const total = b.local();
    b.emit(set(total, i32(fixed)));
    for (const length of lengths) {
        b.emit(set(total, add(get(total), length)));
        b.emit(iff(op('i32.gt_u', get(total), i32(maxBytes)), trap(1)));
    }
    return get(total);
}

/** Lowers a string literal with its interpolated values. */
export function interpolate(
    f: FunctionState,
    head: string,
    parts: readonly { value: string; tail: string }[],
): I {
    const { low, b } = f;
    const shown: Shown[] = [{ kind: 'literal', text: head }];
    for (const part of parts) {
        const id = f.types.get(part.value)!,
            held = value(f, part.value);
        if (isWasmScalarKind(layout(low, id).kind))
            shown.push(showScalar(low, b, id, readScalar(f, held, 'interpolation operand')));
        else
            shown.push(
                ...showValue(
                    low,
                    b,
                    id,
                    b.save(pointerWord(f, held, 'interpolation operand')),
                    false,
                ),
            );
        shown.push({ kind: 'literal', text: part.tail });
    }
    return buildText(low, b, joinLiterals(shown));
}

/** The String that interpolation makes of one value alone, for a pointer to it in a local. */
export function displayed(low: WasmLowering, b: Builder, id: string, pointer: I): I {
    if (layout(low, id).kind === 'string') return pointer;
    return buildText(low, b, joinLiterals(showValue(low, b, id, pointer, false)));
}

/** Makes one String of parts whose values are all in locals. */
function buildText(low: WasmLowering, b: Builder, all: readonly Shown[]): I {
    if (!all.length) return text(low, b, '');
    if (all.length === 1 && all[0]!.kind === 'literal') return text(low, b, all[0]!.text);

    // Every value is in a local by now, so nothing made from here on is used outside.
    const mark = all.some(isIntermediate) ? b.save(global('heap')) : undefined;
    const alone = mark && all.length === 1 ? ownString(low, all[0]!) : undefined;
    if (mark && alone) return call(keepString(low), mark, alone);

    const measured = all.map((one) => measure(low, b, one));
    const total = b.save(totalLength(low, b, measured));
    const result = b.save(call('allocate', add(total, i32(stringBox.size))));
    b.emit(store(result, add(result, i32(stringBox.size)), stringBox.bytes));
    b.emit(store(result, total, stringBox.length));
    // The next byte to write is at `base + offset`.
    let base = result,
        offset: number = stringBox.size;
    const at = b.local();
    measured.forEach((part, n) => {
        if (part.kind === 'literal') {
            const bytes = utf8(part.text);
            writeLiteral(low, b, base, offset, bytes);
            offset += bytes.length;
            return;
        }
        if (offset) b.emit(set(at, add(base, i32(offset))));
        part.write(get(at));
        base = get(at);
        offset = 0;
        if (n < measured.length - 1) b.emit(set(at, add(get(at), part.length)));
    });
    return mark ? call(keepString(low), mark, result) : result;
}

/**
 * `keep_string(mark, string)`: gives back all that was allocated since the arena's cursor was at
 * `mark`, except the string, which is moved there.
 */
function keepString(low: WasmLowering): string {
    const name = 'keep_string';
    if (low.module.functions.some((fn) => fn.name === name)) return name;
    const fn = func(name, 2),
        b = new Builder(fn),
        mark = get('p0'),
        string = get('p1');
    low.module.functions.push(fn);
    const bytes = b.save(load(string, stringBox.bytes)),
        length = b.save(load(string, stringBox.length)),
        end = low.options.poisonReclaimed ? b.save(global('heap')) : undefined;
    b.emit(globalSet('heap', mark));
    // This writes only the header at the mark, where the bytes of no string can be. They can be
    // where the new box goes, so they are moved first.
    const kept = b.save(call('allocate', add(length, i32(stringBox.size))));
    const moved = add(kept, i32(stringBox.size));
    b.emit(ins('memory.copy', [moved, bytes, length]));
    b.emit(store(kept, moved, stringBox.bytes));
    b.emit(store(kept, length, stringBox.length));
    if (end) poisonReclaimed(b, global('heap'), end).forEach((one) => b.emit(one));
    b.emit(kept);
    return name;
}
