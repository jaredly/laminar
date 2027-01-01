import { maxCollectionBytes } from '@/src/resource-limits.ts';
import { builderBox, stringBox, wasmHeaderBytes } from '../layout.ts';
import { call, func, get, i32, iff, ins, set, type Instruction as I } from '../syntax.ts';
import { add, drop, global, globalSet, load, op, ret, store, trap } from '../runtime.ts';
import { Builder } from './builder.ts';
import { builderList, unit, type WasmLowering } from './module.ts';
import type { NativeCall } from './natives.ts';
import { display } from './values.ts';

// A `StringBuilder` is a box of its buffer, length and capacity. It is changed where it is, and an
// empty one has no buffer.
//
// What grows an older builder in a pass of a loop, or another region whose memory is given back at
// its end, allocates there a buffer that has to outlive it. So each grown buffer is in a list, from
// the newest, which is also from the highest address. A rewind drops from it the buffers it gives
// back, and stops at one that a builder from before the region still holds. Whether a builder is
// from before is a comparison of addresses, since the arena only ever goes up within a region. The
// buffer of a copy is not in the list: it is as old as the copy's box, so the two go together.
const minCapacity = 16;

export const textOf = (builder: I): I => load(builder, builderBox.data);
export const lengthOf = (builder: I): I => load(builder, builderBox.length);
const capacityOf = (builder: I): I => load(builder, builderBox.capacity);

// The two words in front of a buffer, which only the header of a boxed value would use.
const nextWord = -wasmHeaderBytes,
    ownerWord = nextWord + 4;
const beside = (buffer: I, offset: number): I => add(buffer, i32(offset));

/** A new box with a buffer that has the text and no room for more. */
export function copyBuilder(b: Builder, builder: I): I {
    const length = b.save(lengthOf(builder)),
        data = b.local();
    b.emit(
        iff(length, [
            set(data, call('allocate', length)),
            ins('memory.copy', [get(data), textOf(builder), length]),
        ]),
    );
    return b.words([get(data), length, length]);
}

/** Calls a function of the module, which `build` writes the first time it is needed. */
function helper(
    low: WasmLowering,
    name: string,
    args: I[],
    build: (b: Builder, ...parameters: I[]) => void,
): I {
    if (!low.module.functions.some((f) => f.name === name)) {
        const fn = func(name, args.length);
        low.module.functions.push(fn);
        build(new Builder(fn), ...fn.params.map((p) => get(p.name)));
    }
    return call(name, ...args);
}

/**
 * Adds `length` bytes at `bytes` to the text. A buffer that is too small is replaced by one of at
 * least twice its capacity, so nothing may keep the address of a builder's text over an append.
 */
const appendBytes = (low: WasmLowering, builder: I, bytes: I, length: I): I =>
    helper(low, 'builder_append', [builder, bytes, length], (b, builder, bytes, length) => {
        const old = b.save(lengthOf(builder)),
            total = b.save(add(old, length));
        // Neither this sum nor twice a capacity can pass 32 bits.
        b.emit(iff(op('i32.gt_u', total, i32(maxCollectionBytes)), trap(1)));
        const grow = b.into(() => {
            const capacity = b.local();
            const atLeast = (least: I): I =>
                iff(op('i32.lt_u', get(capacity), least), [set(capacity, least)]);
            b.emit(set(capacity, op('i32.shl', capacityOf(builder), i32(1))));
            b.emit(
                iff(op('i32.gt_u', get(capacity), i32(maxCollectionBytes)), [
                    set(capacity, i32(maxCollectionBytes)),
                ]),
            );
            b.emit(atLeast(i32(minCapacity)));
            b.emit(atLeast(total));
            const data = b.save(call('allocate', get(capacity)));
            b.emit(ins('memory.copy', [data, textOf(builder), old]));
            b.emit(store(beside(data, nextWord), global(builderList)));
            b.emit(store(beside(data, ownerWord), builder));
            b.emit(globalSet(builderList, data));
            b.emit(store(builder, data, builderBox.data));
            b.emit(store(builder, get(capacity), builderBox.capacity));
        });
        b.emit(iff(op('i32.gt_u', total, capacityOf(builder)), grow));
        b.emit(ins('memory.copy', [add(textOf(builder), old), bytes, length]));
        b.emit(store(builder, total, builderBox.length));
        b.emit(i32(0));
    });

/**
 * Where the arena may be rewound to, for a region that began at `mark`: there, or past the newest
 * buffer that a builder from before the region holds. The list keeps only what is below that.
 */
export const rewindBuilders = (low: WasmLowering, mark: I): I =>
    helper(low, 'rewind_builders', [mark], (b, mark) => {
        const buffer = b.local(),
            owner = b.local();
        b.emit(set(buffer, global(builderList)));
        const end = op(
            'i32.and',
            add(add(get(buffer), capacityOf(get(owner))), i32(wasmHeaderBytes - 1)),
            i32(-wasmHeaderBytes),
        );
        b.emit({
            op: 'loop',
            args: [],
            immediate: 'newest',
            then: [
                iff(op('i32.lt_u', get(buffer), mark), [
                    globalSet(builderList, get(buffer)),
                    ret(mark),
                ]),
                set(owner, load(beside(get(buffer), ownerWord))),
                iff(op('i32.lt_u', get(owner), mark), [
                    // It may have outgrown this one since.
                    iff(op('i32.eq', textOf(get(owner)), get(buffer)), [
                        globalSet(builderList, get(buffer)),
                        ret(end),
                    ]),
                ]),
                set(buffer, load(beside(get(buffer), nextWord))),
                ins('br', [], 'newest'),
            ],
        });
        b.emit(ins('unreachable'));
    });

const focused = ({ b, a }: NativeCall): I => b.save(call('lens_get', a));

/** `StringBuilder.append`: the text is what interpolation makes of the value. */
function append(n: NativeCall): I {
    const { low, b, c, argLayouts } = n;
    const shown = b.save(call(display(low, argLayouts[1]!), c));
    b.emit(
        drop(
            appendBytes(
                low,
                focused(n),
                load(shown, stringBox.bytes),
                load(shown, stringBox.length),
            ),
        ),
    );
    return unit;
}

/** `StringBuilder.take`: a copy of the text. The builder keeps its buffer for what comes next. */
function take(n: NativeCall): I {
    const { b } = n;
    const builder = focused(n);
    const text = b.save(call('string_slice', textOf(builder), i32(0), lengthOf(builder)));
    b.emit(store(builder, i32(0), builderBox.length));
    return text;
}

export const stringBuilderNatives: Record<string, (n: NativeCall) => I> = {
    stringBuilderNew: ({ b }) => b.words([i32(0), i32(0), i32(0)]),
    stringBuilderAppend: append,
    stringBuilderTake: take,
    stringBuilderByteCount: (n) => n.box(op('i64.extend_i32_u', lengthOf(focused(n)))),
};
