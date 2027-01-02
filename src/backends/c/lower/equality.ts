import type { Expr } from '@/src/backend/imperative/code.ts';
import { isWordStorage } from '@/src/scalars.ts';
import { unsupported } from './layouts.ts';
import { isTable, tableFields } from './table-layouts.ts';
import type { CLowering } from './module.ts';

/** The layouts C compares with `==` and passes to a host by value. */
export function isDirect(kind: string): boolean {
    return (
        kind === 'i64' ||
        kind === 'f64' ||
        kind === 'bool' ||
        kind === 'char' ||
        isWordStorage(kind)
    );
}

/** Structural equality of two values of one layout, as a C boolean. */
export function equalValues(low: CLowering, left: Expr, right: Expr, id: string): Expr {
    const { element, layout, variant } = low.layouts;
    const { tagValue, use } = low.names;
    const { cc, field, joinCode, payload } = low.code;
    const { pairHelper } = low.registry;
    const l = layout(id);
    if (isDirect(l.kind)) return cc`(${left} == ${right})`;
    if (isTable(l.kind)) return equalTables(low, id, left, right);
    if (l.kind === 'unit') return '1';
    if (l.kind === 'string') return cc`${use('string_same')}(${left}, ${right})`;
    if (l.kind === 'union')
        return cc`${pairHelper('equal', id, (body) => {
            body.push({
                head: 'if (left.tag != right.tag)',
                body: ['return 0;'],
            });
            l.fields.forEach((_, n) => {
                const v = variant(id, n);
                body.push({
                    head: cc`if (left.tag == ${tagValue(id, n)})`,
                    body: [
                        cc`return ${equalValues(low, payload('left', id, n), payload('right', id, n), v.layout)};`,
                    ],
                });
            });
            body.push('return 1;');
        })}(${left}, ${right})`;
    if (l.kind === 'vector')
        return cc`${pairHelper('equal', id, (body) => {
            body.push(
                { head: 'if (left.length != right.length)', body: ['return 0;'] },
                {
                    head: 'for (size_t i = 0; i < left.length; i++)',
                    body: [
                        {
                            head: cc`if (!${equalValues(low, 'left.elements[i]', 'right.elements[i]', element(id))})`,
                            body: ['return 0;'],
                        },
                    ],
                },
                'return 1;',
            );
        })}(${left}, ${right})`;
    if (l.kind === 'string_builder') return unsupported('Equality of a string builder');
    if (l.fields.some((f) => f.kind !== 'value'))
        return unsupported('Equality of a value holding code');
    return cc`${pairHelper('equal', id, (body) =>
        body.push(
            cc`return ${joinCode(
                l.fields.length
                    ? l.fields.map((f, n) =>
                          equalValues(
                              low,
                              field('left', n),
                              field('right', n),
                              (f as { layout: string }).layout,
                          ),
                      )
                    : ['1'],
                ' && ',
            )};`,
        ),
    )}(${left}, ${right})`;
}

/** The slot that holds `key`, or the empty one where it would go. */
export function probe(low: CLowering, id: string): string {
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

function equalTables(low: CLowering, id: string, left: Expr, right: Expr): Expr {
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
