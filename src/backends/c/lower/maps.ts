import type { Expr } from '@/src/backend/imperative/code.ts';
import { isHashCollectionNative } from '@/src/runtime-imports.ts';
import type { Statement } from '../syntax.ts';
import { probe } from './equality.ts';
import { hashKey } from './hash.ts';
import { isTable, tableFields } from './table-layouts.ts';
import type { CLowering } from './module.ts';
import type { NativeFunction } from './native-failures.ts';
import { drop, duplicate, dropTableSlots } from './ownership.ts';
import { flush, readLens } from './storage.ts';

export { isTable, tableFields };

function growth(low: CLowering, id: string): string {
    const { type, use } = low.names;
    const { cc } = low.code;
    return low.registry.nativeHelper(
        'table_grow',
        id,
        () => 'void',
        () => `${type(id)} *table`,
        (body) =>
            body.push(
                {
                    head: 'if (table->capacity > SIZE_MAX / 2 / sizeof *table->slots)',
                    body: [cc`${use('laminar_out_of_memory')}("hash table growth");`],
                },
                'size_t capacity = table->capacity ? table->capacity * 2 : 8;',
                cc`struct ${type(id)}_slot *slots = ${use('allocate_context')}(capacity * sizeof *slots);`,
                'size_t mask = capacity - 1;',
                {
                    head: 'for (size_t i = 0; i < capacity; i++)',
                    body: ['slots[i].occupied = false;'],
                },
                {
                    head: 'for (size_t i = 0; i < table->capacity; i++)',
                    body: [
                        { head: 'if (!table->slots[i].occupied)', body: ['continue;'] },
                        'size_t at = (size_t)table->slots[i].hash & mask;',
                        {
                            head: 'while (slots[at].occupied)',
                            body: ['at = (at + 1) & mask;'],
                        },
                        'slots[at] = table->slots[i];',
                    ],
                },
                { head: 'if (table->slots)', body: [cc`${use('release_context')}(table->slots);`] },
                'table->slots = slots;',
                'table->capacity = capacity;',
            ),
    );
}

function tagged(
    low: CLowering,
    id: string,
    label: string,
    content: Expr | undefined,
    body: Statement[],
): Expr {
    const { tagOf, variant } = low.layouts;
    const { tagValue, type, use } = low.names;
    const { cc, caseMember, zero } = low.code;
    const n = tagOf(id, label);
    const cell = variant(id, n);
    let payload = content ?? zero(cell.layout);
    if (cell.boxed) {
        body.push(
            cc`${type(cell.layout)} *cell = ${use('allocate_context')}(sizeof *cell);`,
            cc`*cell = ${payload};`,
        );
        payload = 'cell';
    }
    return cc`(${type(id)}){.tag=${tagValue(id, n)}, .as.${caseMember(id, n)}=${payload}}`;
}

export function tableNative({ low, op, abi, body }: NativeFunction): Expr | undefined {
    if (op === 'mapNew' || op === 'setNew') return low.code.zero(abi.result);
    if (!isHashCollectionNative(op)) return undefined;
    const { endpoint, tagOf, variant } = low.layouts;
    const { type } = low.names;
    const { cc, zero } = low.code;
    const lens = abi.arguments[0]!;
    const id = endpoint(lens, 'read');
    const [key, value] = tableFields(low, id);
    const result = abi.result;
    const write = (body: Statement[]) =>
        flush(low, 'arg0', lens, { expression: 'table', layout: id }, body);
    const noItem = (body: Statement[]) =>
        value ? tagged(low, result, 'None', undefined, body) : 'false';
    const item = (value: Expr, body: Statement[]) => tagged(low, result, 'Some', value, body);

    body.push(cc`${type(id)} table = ${readLens(low, 'arg0', lens, id)};`);
    if (op.endsWith('Size')) return '(int64_t)table.length';
    if (op.endsWith('Clear')) {
        body.push(...dropTableSlots(low, id), 'table.length = 0;');
        write(body);
        return zero(result);
    }
    if (
        op.endsWith('Keys') ||
        op.endsWith('Values') ||
        op.endsWith('Entries') ||
        op.endsWith('ToList')
    ) {
        const cons = variant(result, tagOf(result, 'cons'));
        const head = op.endsWith('Values')
            ? duplicate(low, 'table.slots[i].value', value!)
            : op.endsWith('Entries')
              ? cc`{${duplicate(low, 'table.slots[i].key', key)}, ${duplicate(low, 'table.slots[i].value', value!)}}`
              : duplicate(low, 'table.slots[i].key', key);
        const loop: Statement[] = [{ head: 'if (!table.slots[i].occupied)', body: ['continue;'] }];
        const cell = tagged(low, result, 'cons', cc`(${type(cons.layout)}){${head}, list}`, loop);
        loop.push(cc`list = ${cell};`);
        const nil = tagged(low, result, 'nil', undefined, body);
        body.push(cc`${type(result)} list = ${nil};`, {
            head: 'for (size_t i = table.capacity; i-- > 0;)',
            body: loop,
        });
        return 'list';
    }

    const inserting = op.endsWith('Insert');
    body.push(
        cc`uint64_t hash = ${hashKey(low, 'arg1', key)};`,
        cc`size_t at = table.capacity ? ${probe(low, id)}(table, hash, arg1) : 0;`,
    );
    if (!inserting) drop(low, { expression: 'arg1', layout: key }, body);
    if (op.endsWith('Contains')) return 'table.capacity && table.slots[at].occupied';
    const missing: Statement[] = [];
    const absent = noItem(missing);
    missing.push(cc`return ${absent};`);
    if (op.endsWith('Get') || op.endsWith('Remove'))
        body.push({ head: 'if (!table.capacity || !table.slots[at].occupied)', body: missing });
    if (op.endsWith('Get')) return item(duplicate(low, 'table.slots[at].value', value!), body);

    if (inserting) {
        const present: Statement[] = [];
        drop(low, { expression: 'arg1', layout: key }, present);
        if (value) {
            present.push(
                cc`${type(value)} previous = table.slots[at].value;`,
                'table.slots[at].value = arg2;',
            );
        }
        write(present);
        const replaced = value ? item('previous', present) : 'false';
        present.push(cc`return ${replaced};`);
        body.push(
            { head: 'if (table.capacity && table.slots[at].occupied)', body: present },
            {
                head: 'if (!table.capacity || table.length == table.capacity - table.capacity / 4)',
                body: [
                    cc`${growth(low, id)}(&table);`,
                    cc`at = ${probe(low, id)}(table, hash, arg1);`,
                ],
            },
            'table.slots[at].occupied = true;',
            'table.slots[at].hash = hash;',
            'table.slots[at].key = arg1;',
            ...(value ? ['table.slots[at].value = arg2;'] : []),
            'table.length++;',
        );
        write(body);
        return value ? noItem(body) : 'true';
    }

    if (value) body.push(cc`${type(value)} previous = table.slots[at].value;`);
    drop(low, { expression: 'table.slots[at].key', layout: key }, body);
    body.push(
        'size_t mask = table.capacity - 1;',
        {
            head: 'for (size_t next = (at + 1) & mask; table.slots[next].occupied; next = (next + 1) & mask)',
            body: [
                'size_t home = (size_t)table.slots[next].hash & mask;',
                {
                    head: 'if (((at - home) & mask) < ((next - home) & mask))',
                    body: ['table.slots[at] = table.slots[next];', 'at = next;'],
                },
            ],
        },
        'table.slots[at].occupied = false;',
        'table.length--;',
    );
    write(body);
    return value ? item('previous', body) : 'true';
}
