import type { Expr } from '@/src/backend/imperative/code.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { unsupported } from './layouts.ts';
import { equalTables } from './maps.ts';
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
