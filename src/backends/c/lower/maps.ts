import type { Expr } from '@/src/backend/imperative/code.ts';
import { isHashCollectionNative } from '@/src/runtime-imports.ts';
import type { Statement } from '../syntax.ts';
import { equalValues } from './equality.ts';
import { hashKey } from './hash.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';
import type { NativeFunction } from './native-failures.ts';
import { drop, duplicate } from './ownership.ts';
import { flush, readLens } from './storage.ts';

export function tableFields(low: CLowering, id: string): [string, string?] {
    const [key, value] = low.layouts.layout(id).fields;
    if (key?.kind !== 'pointer' || !key.layout || (value && value.kind !== 'pointer'))
        return unsupported('Malformed hash table layout');
    return [key.layout, value?.layout];
}

export const isTable = (kind: string) => kind === 'map' || kind === 'set';

function probe(low: CLowering, id: string): string {
    const { type } = low.names;
    const { cc } = low.code;
    const [key] = tableFields(low, id);
    return low.registry.nativeHelper(
        'table_probe',
        id,
        () => 'size_t',
        () => `${type(id)} table, uint64_t hash, ${type(key)} key`,
        (body) =>
            body.push(
                'size_t mask = table.capacity - 1;',
                'size_t i = (size_t)hash & mask;',
                {
                    head: 'while (table.slots[i].occupied)',
                    body: [
                        {
                            head: cc`if (table.slots[i].hash == hash && ${equalValues(low, 'table.slots[i].key', 'key', key)})`,
                            body: ['break;'],
                        },
                        'i = (i + 1) & mask;',
                    ],
                },
                'return i;',
            ),
    );
}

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

export function dropTableSlots(low: CLowering, id: string): Statement[] {
    const [key, value] = tableFields(low, id);
    const each: Statement[] = [{ head: 'if (!table.slots[i].occupied)', body: ['continue;'] }];
    drop(low, { expression: 'table.slots[i].key', layout: key }, each);
    if (value) drop(low, { expression: 'table.slots[i].value', layout: value }, each);
    each.push('table.slots[i].occupied = false;');
    return [{ head: 'for (size_t i = 0; i < table.capacity; i++)', body: each }];
}

export function copyTable(low: CLowering, id: string, expression: Expr): Expr {
    const { type, use } = low.names;
    const { cc } = low.code;
    const [key, value] = tableFields(low, id);
    const copy = low.registry.nativeHelper(
        'table_copy',
        id,
        () => type(id),
        () => `${type(id)} source`,
        (body) =>
            body.push(
                cc`${type(id)} copy = source;`,
                { head: 'if (!source.capacity)', body: ['return copy;'] },
                cc`copy.slots = ${use('allocate_context')}(source.capacity * sizeof *copy.slots);`,
                {
                    head: 'for (size_t i = 0; i < source.capacity; i++)',
                    body: [
                        'copy.slots[i].occupied = source.slots[i].occupied;',
                        { head: 'if (!source.slots[i].occupied)', body: ['continue;'] },
                        'copy.slots[i].hash = source.slots[i].hash;',
                        cc`copy.slots[i].key = ${duplicate(low, 'source.slots[i].key', key)};`,
                        ...(value
                            ? [
                                  cc`copy.slots[i].value = ${duplicate(low, 'source.slots[i].value', value)};`,
                              ]
                            : []),
                    ],
                },
                'return copy;',
            ),
    );
    return cc`${copy}(${expression})`;
}

export function equalTables(low: CLowering, id: string, left: Expr, right: Expr): Expr {
    const { cc } = low.code;
    const [, value] = tableFields(low, id);
    const equal = low.registry.pairHelper('table_equal', id, (body) =>
        body.push(
            { head: 'if (left.length != right.length)', body: ['return false;'] },
            {
                head: 'for (size_t i = 0; i < left.capacity; i++)',
                body: [
                    { head: 'if (!left.slots[i].occupied)', body: ['continue;'] },
                    cc`size_t j = ${probe(low, id)}(right, left.slots[i].hash, left.slots[i].key);`,
                    {
                        head: 'if (!right.slots[j].occupied)',
                        body: ['return false;'],
                    },
                    ...(value
                        ? [
                              {
                                  head: cc`if (!${equalValues(low, 'left.slots[i].value', 'right.slots[j].value', value)})`,
                                  body: ['return false;'],
                              },
                          ]
                        : []),
                ],
            },
            'return true;',
        ),
    );
    return cc`${equal}(${left}, ${right})`;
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
