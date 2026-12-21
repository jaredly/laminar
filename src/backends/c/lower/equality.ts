import type { Expr } from '@/src/backend/imperative/code.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import { isWordStorage } from '@/src/scalars.ts';
import type { Statement } from '../syntax.ts';
import { markUnusedParameters } from './function.ts';
import type { LowerContext } from './context.ts';

/**
 * Equality helpers: a C comparison function per type, and the pairs it needs. Moved verbatim
 * out of `lowerC`; `ctx` carries what these bodies read.
 */
export function equalityFamily(ctx: LowerContext) {
    const {
        cText,
        cc,
        declarations,
        element,
        field,
        helpers,
        joinCode,
        layout,
        layouts,
        payload,
        refs,
        spelling,
        tagValue,
        type,
        unit,
        unsupported,
        use,
        variant,
    } = ctx;
    const pairHelpers = new Map<string, string>();
    const pairHelper = (
        kind: string,
        id: string,
        generate: (body: Statement[]) => void,
    ): string => {
        const key = cText`${kind}:${id}`;
        const existing = pairHelpers.get(key);
        if (existing) return use(existing);
        const name = cText`${kind}_${spelling(id)}`;
        pairHelpers.set(key, name);
        use(name);
        refs.within(name, () => {
            const signature = cText`_Bool ${name}(${type(id)} left, ${type(id)} right)`;
            declarations.push(new Declaration(name, signature + ';'));
            const body: Statement[] = [];
            generate(body);
            markUnusedParameters(body, ['left', 'right']);
            helpers.push({ name, signature, body });
        });
        return name;
    };
    /** The layouts C compares with `==` and passes to a host by value. */
    const isDirect = (kind: string) =>
        kind === 'i64' ||
        kind === 'f64' ||
        kind === 'bool' ||
        kind === 'char' ||
        isWordStorage(kind);
    /** Structural equality of two values of one layout, as a C boolean. */
    const equalValues = (left: Expr, right: Expr, id: string): Expr => {
        const l = layout(id);
        if (isDirect(l.kind)) return cc`(${left} == ${right})`;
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
                            cc`return ${equalValues(payload('left', id, n), payload('right', id, n), v.layout)};`,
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
                                head: cc`if (!${equalValues('left.elements[i]', 'right.elements[i]', element(id))})`,
                                body: ['return 0;'],
                            },
                        ],
                    },
                    'return 1;',
                );
            })}(${left}, ${right})`;
        if (l.fields.some((f) => f.kind !== 'value'))
            return unsupported('Equality of a value holding code');
        return cc`${pairHelper('equal', id, (body) =>
            body.push(
                cc`return ${joinCode(
                    l.fields.length
                        ? l.fields.map((f, n) =>
                              equalValues(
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
    };
    return {
        pairHelper,
        isDirect,
        equalValues,
    };
}
