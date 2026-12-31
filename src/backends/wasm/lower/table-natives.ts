import { call, get, i32, iff, set, type Instruction as I } from '../syntax.ts';
import { add, op, store } from '../runtime.ts';
import { keyHash } from './hash.ts';
import { children, tag, unit } from './module.ts';
import { endpoint } from './patterns.ts';
import {
    capacityOf,
    countOf,
    disposeEntries,
    disposeItem,
    eachSlot,
    emptyTable,
    findSlot,
    growTable,
    probeSlot,
    removeSlot,
    slotKey,
    slotValue,
    writeCount,
    writeSlot,
    writeValue,
} from './tables.ts';
import { clone } from './values.ts';
import type { NativeCall } from './natives.ts';

function receiver({ low, b, a, argLayouts }: NativeCall) {
    const table = b.save(call('lens_get', a)),
        id = endpoint(low, argLayouts[0]!),
        [key, value] = children(low, id);
    return { table, id, key: key!, value };
}

const found = (n: NativeCall, table: I, key: string) =>
    findSlot(n.low, n.b, table, n.c, () => keyHash(n.low, n.b, key, n.c), key);

function option(n: NativeCall, present: I, payload: () => I): I {
    const { b, low } = n;
    const result = b.local();
    b.emit(
        iff(
            present,
            b.into(() => b.emit(set(result, call('make_union', i32(tag(low, 'Some')), payload())))),
            [set(result, call('make_union', i32(tag(low, 'None')), unit))],
        ),
    );
    return get(result);
}

function size(n: NativeCall): I {
    return n.box(op('i64.extend_i32_u', countOf(receiver(n).table)));
}

function contains(n: NativeCall): I {
    const { table, key } = receiver(n);
    return n.box(op('i32.ne', found(n, table, key), i32(0)));
}

function getValue(n: NativeCall): I {
    const { low } = n;
    const { table, key, value } = receiver(n);
    const slot = found(n, table, key);
    return option(n, slot, () => call(clone(low, value!), slotValue(slot)));
}

function insert(n: NativeCall): I {
    const { low, b, c } = n;
    const { table, key, value } = receiver(n);
    const hash = b.save(keyHash(low, b, key, c), 'i64');
    b.emit(iff(op('i32.eqz', capacityOf(table)), [growTable(low, table)]));
    const slot = b.local(),
        prior = b.local();
    b.emit(set(slot, probeSlot(low, table, c, hash, key)));
    const replaced = b.save(op('i32.ne', slotKey(get(slot)), i32(0)));
    const payload = n.args[2] ?? i32(0);
    const replace = b.into(() => {
        if (value) {
            b.emit(set(prior, slotValue(get(slot))));
            b.emit(writeValue(get(slot), payload));
        }
        b.emit(disposeItem(low, c, key));
    });
    const put = b.into(() => {
        const count = b.save(add(countOf(table), i32(1)));
        b.emit(
            iff(
                op(
                    'i32.gt_u',
                    op('i32.mul', count, i32(4)),
                    op('i32.mul', capacityOf(table), i32(3)),
                ),
                [growTable(low, table), set(slot, probeSlot(low, table, c, hash, key))],
            ),
        );
        writeSlot(b, get(slot), c, payload, hash);
        b.emit(writeCount(table, count));
    });
    b.emit(iff(replaced, replace, put));
    return value ? option(n, replaced, () => get(prior)) : n.box(op('i32.eqz', replaced));
}

function remove(n: NativeCall): I {
    const { low, b } = n;
    const { table, key, value } = receiver(n);
    const slot = found(n, table, key);
    const removed = b.local();
    b.emit(
        iff(
            slot,
            b.into(() => {
                if (value) b.emit(set(removed, slotValue(slot)));
                b.emit(disposeItem(low, slotKey(slot), key));
                b.emit(removeSlot(low, table, slot));
            }),
        ),
    );
    return value ? option(n, slot, () => get(removed)) : n.box(op('i32.ne', slot, i32(0)));
}

function clear(n: NativeCall): I {
    const { table, id } = receiver(n);
    disposeEntries(n.low, n.b, id, table);
    return unit;
}

function collect(n: NativeCall): I {
    const { low, b, name } = n;
    const { table, key, value } = receiver(n);
    const cons = i32(tag(low, 'cons')),
        nil = b.save(call('make_union', i32(tag(low, 'nil')), unit)),
        head = b.local(),
        tail = b.local();
    b.emit(set(head, nil));
    eachSlot(b, table, (slot) => {
        const copyKey = () => call(clone(low, key), slotKey(slot));
        const copyValue = () => call(clone(low, value!), slotValue(slot));
        const item =
            name === 'mapEntries'
                ? b.words([copyKey(), copyValue()])
                : name === 'mapValues'
                  ? copyValue()
                  : copyKey();
        const pair = b.words([item, nil]);
        const node = b.save(call('make_union', cons, pair));
        b.emit(iff(get(tail), [store(get(tail), node)], [set(head, node)]));
        b.emit(set(tail, add(pair, i32(4))));
    });
    return get(head);
}

const empty = ({ b }: NativeCall): I => emptyTable(b);

export const tableNatives: Record<string, (n: NativeCall) => I> = {
    mapNew: empty,
    mapSize: size,
    mapContains: contains,
    mapGet: getValue,
    mapInsert: insert,
    mapRemove: remove,
    mapClear: clear,
    mapKeys: collect,
    mapValues: collect,
    mapEntries: collect,
    setNew: empty,
    setSize: size,
    setContains: contains,
    setInsert: insert,
    setRemove: remove,
    setClear: clear,
    setToList: collect,
};
