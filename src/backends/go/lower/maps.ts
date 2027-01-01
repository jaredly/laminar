import type { Expr } from '@/src/backend/imperative/code.ts';
import { isHashCollectionNative } from '@/src/runtime-imports.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { probe } from './equality.ts';
import { hashKey } from './hash.ts';
import { tableFields } from './table-layouts.ts';
import type { GoLowering } from './module.ts';
import type { NativeFunction } from './native-failures.ts';
import { duplicate } from './ownership.ts';
import { flush, readLens } from './storage.ts';

export { tableFields };

function grow(low: GoLowering, id: string): string {
    return low.registry.vectorHelper('table_grow', id, (name) => ({
        signature: goText`func ${name}(table *${low.names.type(id)})`,
        body: [
            'capacity := 8',
            {
                head: 'if len(table.slots) != 0',
                body: [
                    {
                        head: 'if len(table.slots) > int(^uint(0) >> 1) / 2',
                        body: ['panic("hash table growth")'],
                    },
                    'capacity = len(table.slots) * 2',
                ],
            },
            goText`slots := make([]${low.names.type(id)}Slot, capacity)`,
            {
                head: 'for _, slot := range table.slots',
                body: [
                    { head: 'if !slot.occupied', body: ['continue'] },
                    'at := int(slot.hash & uint64(capacity - 1))',
                    { head: 'for slots[at].occupied', body: ['at = (at + 1) & (capacity - 1)'] },
                    'slots[at] = slot',
                ],
            },
            'table.slots = slots',
        ],
    }));
}

function tagged(low: GoLowering, id: string, label: string, content?: Expr): Expr {
    const n = low.layouts.tagOf(id, label);
    return low.code.tagged(id, n, content ?? low.code.zero(low.layouts.variant(id, n).layout));
}

/** The body of a first-class native wrapper. Lens writeback happens only for mutations. */
export function tableNative({ low, op, abi, body }: NativeFunction): Expr | undefined {
    if (!isHashCollectionNative(op)) return undefined;
    if (op === 'mapNew' || op === 'setNew') return low.code.zero(abi.result);
    const lens = abi.arguments[0]!;
    const id = low.layouts.endpoint(lens, 'read');
    const [key, value] = tableFields(low, id);
    const result = abi.result;
    const write = (into: Statement[]) =>
        flush(low, 'arg0', lens, { layout: id, expression: 'table' }, into);
    const none = () => (value ? tagged(low, result, 'None') : 'false');
    const some = (v: Expr) => tagged(low, result, 'Some', v);
    body.push(`table := ${readLens(low, 'arg0', lens, id)}`);
    if (op.endsWith('Size')) return 'int64(table.length)';
    if (op.endsWith('Clear')) {
        body.push('clear(table.slots)', 'table.length = 0');
        write(body);
        return low.code.zero(result);
    }
    if (
        op.endsWith('Keys') ||
        op.endsWith('Values') ||
        op.endsWith('Entries') ||
        op.endsWith('ToList')
    ) {
        const cons = low.layouts.tagOf(result, 'cons');
        const cell = low.layouts.variant(result, cons);
        const { dot, member } = low.code;
        const fields = low.layouts.layout(cell.layout).fields;
        const head = op.endsWith('Values')
            ? duplicate(low, 'table.slots[i].value', value!)
            : op.endsWith('Entries')
              ? `${low.names.type((fields[0] as { layout: string }).layout)}{${member('item0')}: ${duplicate(low, 'table.slots[i].key', key)}, ${member('item1')}: ${duplicate(low, 'table.slots[i].value', value!)}}`
              : duplicate(low, 'table.slots[i].key', key);
        void dot;
        body.push(`list := ${tagged(low, result, 'nil')}`, {
            head: 'for i := len(table.slots) - 1; i >= 0; i--',
            body: [
                { head: 'if !table.slots[i].occupied', body: ['continue'] },
                `cell := &${low.names.type(cell.layout)}{${member('item0')}: ${head}, ${member('item1')}: list}`,
                `list = ${tagged(low, result, 'cons', 'cell')}`,
            ],
        });
        return 'list';
    }
    body.push(`hash := ${hashKey(low, 'arg1', key)}`, 'at := 0', {
        head: 'if len(table.slots) != 0',
        body: [`at = ${probe(low, id)}(table, hash, arg1)`],
    });
    if (op.endsWith('Contains')) return 'len(table.slots) != 0 && table.slots[at].occupied';
    if (op.endsWith('Get') || op.endsWith('Remove')) {
        body.push({
            head: 'if len(table.slots) == 0 || !table.slots[at].occupied',
            body: [`return ${none()}`],
        });
    }
    if (op.endsWith('Get')) return some(duplicate(low, 'table.slots[at].value', value!));
    if (op.endsWith('Insert')) {
        const present: Statement[] = value
            ? ['previous := table.slots[at].value', 'table.slots[at].value = arg2']
            : [];
        write(present);
        present.push(`return ${value ? some('previous') : 'false'}`);
        body.push(
            { head: 'if len(table.slots) != 0 && table.slots[at].occupied', body: present },
            {
                head: 'if len(table.slots) == 0 || table.length == len(table.slots) - len(table.slots)/4',
                body: [`${grow(low, id)}(&table)`, `at = ${probe(low, id)}(table, hash, arg1)`],
            },
            'table.slots[at].occupied = true',
            'table.slots[at].hash = hash',
            'table.slots[at].key = arg1',
            ...(value ? ['table.slots[at].value = arg2'] : []),
            'table.length++',
        );
        write(body);
        return value ? none() : 'true';
    }
    if (value) body.push('previous := table.slots[at].value');
    body.push(
        'mask := len(table.slots) - 1',
        {
            head: 'for next := (at + 1) & mask; table.slots[next].occupied; next = (next + 1) & mask',
            body: [
                'home := int(table.slots[next].hash & uint64(mask))',
                {
                    head: 'if ((at - home) & mask) < ((next - home) & mask)',
                    body: ['table.slots[at] = table.slots[next]', 'at = next'],
                },
            ],
        },
        `table.slots[at] = ${low.names.type(id)}Slot{}`,
        'table.length--',
    );
    write(body);
    return value ? some('previous') : 'true';
}
