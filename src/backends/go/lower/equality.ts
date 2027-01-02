import type { Expr } from '@/src/backend/imperative/code.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { unsupported } from './layouts.ts';
import { tableFields } from './table-layouts.ts';
import type { GoLowering } from './module.ts';

/** Structural equality of two values of one layout, as a Go boolean. */
export function equalValues(low: GoLowering, left: Expr, right: Expr, id: string): Expr {
    const { element, layout, variant } = low.layouts;
    const { tagValue, type } = low.names;
    const { dot, go, joinCode, payload } = low.code;
    const l = layout(id);
    if (l.kind === 'map' || l.kind === 'set') return equalTables(low, left, right, id);
    if (l.kind === 'string_builder') return unsupported('Equality of a string builder');
    if (isScalarStorage(l.kind) || l.kind === 'unit') return go`(${left} == ${right})`;
    const helper = (body: () => Statement[]) =>
        go`${low.registry.vectorHelper('equal', id, (name) => ({
            signature: goText`func ${name}(left ${type(id)}, right ${type(id)}) bool`,
            body: body(),
        }))}(${left}, ${right})`;
    if (l.kind === 'union')
        return helper(() => [
            {
                head: go`if ${dot('left', 'tag')} != ${dot('right', 'tag')}`,
                body: ['return false'],
            },
            ...l.fields.map((_, n): Statement => ({
                head: go`if ${dot('left', 'tag')} == ${tagValue(id, n)}`,
                body: [
                    go`return ${equalValues(low, payload('left', id, n), payload('right', id, n), variant(id, n).layout)}`,
                ],
            })),
            'return true',
        ]);
    if (l.kind === 'vector')
        return helper(() => [
            { head: 'if len(left) != len(right)', body: ['return false'] },
            {
                head: 'for i := range left',
                body: [
                    {
                        head: go`if !${equalValues(low, 'left[i]', 'right[i]', element(id))}`,
                        body: ['return false'],
                    },
                ],
            },
            'return true',
        ]);
    if (l.fields.some((f) => f.kind !== 'value'))
        return unsupported('Equality of a value holding code');
    return helper(() => [
        go`return ${joinCode(
            l.fields.length
                ? l.fields.map((f) =>
                      equalValues(
                          low,
                          dot('left', f.name),
                          dot('right', f.name),
                          (f as { layout: string }).layout,
                      ),
                  )
                : ['true'],
            ' && ',
        )}`,
    ]);
}

/** The slot that holds `key`, or the empty one where it would go. */
export function probe(low: GoLowering, id: string): string {
    const [key] = tableFields(low, id);
    return low.registry.vectorHelper('table_probe', id, (name) => ({
        signature: goText`func ${name}(table ${low.names.type(id)}, hash uint64, key ${low.names.type(key)}) int`,
        body: [
            'mask := len(table.slots) - 1',
            'i := int(hash & uint64(mask))',
            {
                head: 'for table.slots[i].occupied',
                body: [
                    {
                        head: `if table.slots[i].hash == hash && ${equalValues(low, 'table.slots[i].key', 'key', key)}`,
                        body: ['break'],
                    },
                    'i = (i + 1) & mask',
                ],
            },
            'return i',
        ],
    }));
}

function equalTables(low: GoLowering, left: Expr, right: Expr, id: string): Expr {
    const [, value] = tableFields(low, id);
    const name = low.registry.vectorHelper('table_equal', id, (name) => ({
        signature: goText`func ${name}(left, right ${low.names.type(id)}) bool`,
        body: [
            { head: 'if left.length != right.length', body: ['return false'] },
            {
                head: 'for _, slot := range left.slots',
                body: [
                    { head: 'if !slot.occupied', body: ['continue'] },
                    `at := ${probe(low, id)}(right, slot.hash, slot.key)`,
                    { head: 'if !right.slots[at].occupied', body: ['return false'] },
                    ...(value
                        ? [
                              {
                                  head: `if !${equalValues(low, 'slot.value', 'right.slots[at].value', value)}`,
                                  body: ['return false'],
                              },
                          ]
                        : []),
                ],
            },
            'return true',
        ],
    }));
    return low.code.go`${name}(${left}, ${right})`;
}
