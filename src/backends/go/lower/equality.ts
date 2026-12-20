import type { LowerContext } from './context.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '../syntax.ts';

/** Structural equality of two values of one layout, as a Go boolean. Moved verbatim out of `lowerGo`; `ctx` carries the closures these bodies read. */
export function equalityFamily(ctx: LowerContext) {
    const {
        layout,
        type,
        tagValue,
        variant,
        payload,
        dot,
        element,
        go,
        goText,
        joinCode,
        unsupported,
        vectorHelper,
    } = ctx;
    /** Structural equality of two values of one layout, as a Go boolean. */
    const equalValues = (left: Expr, right: Expr, id: string): Expr => {
        const l = layout(id);
        if (isScalarStorage(l.kind) || l.kind === 'unit') return go`(${left} == ${right})`;
        const helper = (body: (name: string) => Statement[]) =>
            go`${vectorHelper('equal', id, (name) => ({
                signature: goText`func ${name}(left ${type(id)}, right ${type(id)}) bool`,
                body: body(name),
            }))}(${left}, ${right})`;
        if (l.kind === 'union')
            return helper(() => [
                { head: 'if left.tag != right.tag', body: ['return false'] },
                ...l.fields.map((_, n): Statement => ({
                    head: go`if left.tag == ${tagValue(id, n)}`,
                    body: [
                        go`return ${equalValues(payload('left', id, n), payload('right', id, n), variant(id, n).layout)}`,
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
                            head: go`if !${equalValues('left[i]', 'right[i]', element(id))}`,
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
                              dot('left', f.name),
                              dot('right', f.name),
                              (f as { layout: string }).layout,
                          ),
                      )
                    : ['true'],
                ' && ',
            )}`,
        ]);
    };
    return { equalValues };
}
