import { maxCollectionBytes } from '@/src/resource-limits.ts';
import { tableBox } from '../layout.ts';
import { call, func, get, i32, iff, ins, set, type Instruction as I } from '../syntax.ts';
import { add, drop, load, op, ret, store, trap } from '../runtime.ts';
import { Builder, blockLoop, each } from './builder.ts';
import { children, tableIndex, type WasmLowering } from './module.ts';
import { disposer, equality } from './values.ts';

// Header holds the backing buffer, capacity and count. Each slot holds two boxed
// pointers and the cached hash. Zero is not a boxed key (even unit has a static box).
const slotBytes = 16;
export const capacityOf = (table: I) => load(table, tableBox.capacity);
export const countOf = (table: I) => load(table, tableBox.count);
export const slotAt = (base: I, index: I) => add(base, op('i32.mul', index, i32(slotBytes)));
export const slotKey = (slot: I) => load(slot);
export const slotValue = (slot: I) => load(slot, 4);
export const slotHash = (slot: I) => ins('i64.load', [slot], 8);

export const emptyTable = (b: Builder) => b.words([i32(0), i32(0), i32(0)]);
export const writeCount = (table: I, count: I) => store(table, count, tableBox.count);
export const writeValue = (slot: I, value: I) => store(slot, value, 4);
export const emptySlot = (slot: I) => store(slot, i32(0));

export function writeSlot(b: Builder, slot: I, key: I, value: I, hash: I): void {
    b.emit(store(slot, key));
    b.emit(writeValue(slot, value));
    b.emit(ins('i64.store', [slot, hash], 8));
}

export function eachSlot(b: Builder, table: I, visit: (slot: I, index: I) => void): void {
    const slots = b.save(load(table));
    each(b, capacityOf(table), (index) => {
        const slot = b.save(slotAt(slots, index));
        b.emit(
            iff(
                slotKey(slot),
                b.into(() => visit(slot, index)),
            ),
        );
    });
}

export function newSlots(b: Builder, capacity: I): I {
    const buffer = b.local();
    b.emit(set(buffer, i32(0)));
    b.emit(
        iff(
            capacity,
            b.into(() => {
                b.emit(set(buffer, call('allocate', op('i32.mul', capacity, i32(slotBytes)))));
                // The arena may have rewound over previously occupied slots.
                each(b, capacity, (index) => b.emit(emptySlot(slotAt(get(buffer), index))));
            }),
        ),
    );
    return get(buffer);
}

const maskOf = (capacity: I) => op('i32.sub', capacity, i32(1));
const home = (hash: I, mask: I) => op('i32.and', op('i32.wrap_i64', hash), mask);
const next = (index: I, mask: I) => op('i32.and', add(index, i32(1)), mask);
const distance = (from: I, to: I, mask: I) => op('i32.and', op('i32.sub', to, from), mask);
const moveSlot = (to: I, from: I) => ins('memory.copy', [to, from, i32(slotBytes)]);

const probes = new WeakMap<WasmLowering, Map<string, string>>();

/** Find an equal key or the first empty slot in a table with positive capacity. */
export function probeSlot(low: WasmLowering, table: I, key: I, hash: I, keyLayout: string): I {
    let names = probes.get(low);
    if (!names) probes.set(low, (names = new Map()));
    let name = names.get(keyLayout);
    if (!name) {
        name = 'probe_slot_' + names.size;
        names.set(keyLayout, name);
        const fn = func(name, 3);
        fn.params[2]!.type = 'i64';
        low.module.functions.push(fn);
        const b = new Builder(fn);
        const slots = b.save(load(get('p0'))),
            mask = b.save(maskOf(capacityOf(get('p0')))),
            index = b.local();
        b.emit(set(index, home(get('p2'), mask)));
        const body = b.into(() => {
            const slot = b.save(slotAt(slots, get(index))),
                key = b.save(slotKey(slot));
            b.emit(iff(op('i32.eqz', key), [ret(slot)]));
            b.emit(
                iff(op('i64.eq', slotHash(slot), get('p2')), [
                    iff(call(equality(low, keyLayout), key, get('p1')), [ret(slot)]),
                ]),
            );
            b.emit(set(index, next(get(index), mask)));
            b.emit(ins('br', [], 'probe'));
        });
        blockLoop(b, 'probeEnd', 'probe', body);
        b.trap(5);
    }
    return call(name, table, key, hash);
}

/** Find a live slot or return zero. Equality reuses the stored hash to probe. */
export function findSlot(
    low: WasmLowering,
    b: Builder,
    table: I,
    key: I,
    hash: () => I,
    keyLayout: string,
): I {
    const found = b.local();
    b.emit(set(found, i32(0)));
    b.emit(
        iff(
            countOf(table),
            b.into(() => {
                const slot = b.save(probeSlot(low, table, key, hash(), keyLayout));
                b.emit(iff(slotKey(slot), [set(found, slot)]));
            }),
        ),
    );
    return get(found);
}

/** Allocate the initial buffer or double it, reusing the slot's boxed values. */
export function growTable(low: WasmLowering, table: I): I {
    const name = 'grow_table';
    if (!low.module.functions.some((f) => f.name === name)) {
        const fn = func(name, 1);
        low.module.functions.push(fn);
        const b = new Builder(fn);
        const table = get('p0'),
            oldCapacity = b.save(capacityOf(table));
        const capacity = b.local();
        b.emit(
            iff(
                oldCapacity,
                [
                    iff(
                        op(
                            'i32.gt_u',
                            oldCapacity,
                            i32(Math.floor(maxCollectionBytes / (slotBytes * 2))),
                        ),
                        trap(1),
                    ),
                    set(capacity, op('i32.mul', oldCapacity, i32(2))),
                ],
                [set(capacity, i32(8))],
            ),
        );
        const grown = newSlots(b, get(capacity)),
            mask = b.save(maskOf(get(capacity)));
        eachSlot(b, table, (slot) => {
            const index = b.local(),
                destination = b.local();
            b.emit(set(index, home(slotHash(slot), mask)));
            const label = 'growProbe' + b.fn.locals.length;
            blockLoop(b, label + 'End', label, [
                set(destination, slotAt(grown, get(index))),
                ins('br_if', [op('i32.eqz', slotKey(get(destination)))], label + 'End'),
                set(index, next(get(index), mask)),
                ins('br', [], label),
            ]);
            b.emit(moveSlot(get(destination), slot));
        });
        b.emit(store(table, grown));
        b.emit(store(table, get(capacity), tableBox.capacity));
        b.emit(i32(0));
    }
    return drop(call(name, table));
}

/** Shift later keys whose probe path crosses the gap, leaving no tombstone. */
export function removeSlot(low: WasmLowering, table: I, slot: I): I {
    const name = 'remove_table_slot';
    if (!low.module.functions.some((f) => f.name === name)) {
        const fn = func(name, 2);
        low.module.functions.push(fn);
        const b = new Builder(fn);
        const table = get('p0'),
            slots = b.save(load(table)),
            mask = b.save(maskOf(capacityOf(table))),
            hole = b.local(),
            index = b.local();
        b.emit(set(hole, op('i32.div_u', op('i32.sub', get('p1'), slots), i32(slotBytes))));
        b.emit(set(index, next(get(hole), mask)));
        const body = b.into(() => {
            const current = b.save(slotAt(slots, get(index)));
            b.emit(ins('br_if', [op('i32.eqz', slotKey(current))], 'shiftEnd'));
            const origin = b.save(home(slotHash(current), mask));
            b.emit(
                iff(
                    op(
                        'i32.lt_u',
                        distance(origin, get(hole), mask),
                        distance(origin, get(index), mask),
                    ),
                    [moveSlot(slotAt(slots, get(hole)), current), set(hole, get(index))],
                ),
            );
            b.emit(set(index, next(get(index), mask)));
            b.emit(ins('br', [], 'shift'));
        });
        blockLoop(b, 'shiftEnd', 'shift', body);
        b.emit(emptySlot(slotAt(slots, get(hole))));
        b.emit(writeCount(table, op('i32.sub', countOf(table), i32(1))));
        b.emit(i32(0));
    }
    return drop(call(name, table, slot));
}

export const disposeItem = (low: WasmLowering, value: I, id: string): I =>
    drop(call('drop_value', value, tableIndex(low, disposer(low, id))));

export function disposeEntries(low: WasmLowering, b: Builder, id: string, table: I): void {
    const [key, value] = children(low, id);
    eachSlot(b, table, (slot) => {
        b.emit(disposeItem(low, slotKey(slot), key!));
        if (value) b.emit(disposeItem(low, slotValue(slot), value));
        b.emit(emptySlot(slot));
    });
    b.emit(writeCount(table, i32(0)));
}
