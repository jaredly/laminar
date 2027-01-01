import type { Expr } from '@/src/backend/imperative/code.ts';
import { isWordStorage } from '@/src/scalars.ts';
import { unsupported } from './layouts.ts';
import { equalTables, isTable } from './maps.ts';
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
