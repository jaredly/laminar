import { goBytes } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { LowerContext } from './context.ts';

/** Ownership: whether a layout reaches heap data, and copying and displaying values. Moved verbatim out of `lowerGo`; `ctx` carries what these bodies read. */
export function ownershipFamily(ctx: LowerContext) {
    const {
        dot,
        element,
        field,
        go,
        goText,
        joinCode,
        layout,
        stringPart,
        tagValue,
        type,
        unsupported,
        use,
        variant,
        vectorHelper,
    } = ctx;
    /**
     * Whether values of a layout can reach heap data that is written in place: a
     * vector buffer or a boxed union payload. Every live value owns its allocations.
     */
    const heapReach = new Map<string, boolean>();
    const reachesHeap = (id: string): boolean => {
        const known = heapReach.get(id);
        if (known !== undefined) return known;
        heapReach.set(id, false);
        const l = layout(id);
        const result =
            l.kind === 'vector' ||
            (l.kind === 'union' && l.fields.some((f) => f.kind === 'pointer')) ||
            l.fields.some((f) => f.kind !== 'code' && !!f.layout && reachesHeap(f.layout));
        heapReach.set(id, result);
        return result;
    };
    /**
     * Copy for affine `dup`. Vector buffers and boxed payloads are written in place by
     * their owner, so every allocation reached is copied.
     */
    const copyValue = (expr: Expr, id: string): Expr => {
        if (!reachesHeap(id)) return expr;
        const l = layout(id);
        if (l.kind === 'vector')
            return go`${vectorHelper('dup', id, (name) => ({
                signature: goText`func ${name}(value ${type(id)}) ${type(id)}`,
                body: [
                    go`out := make(${type(id)}, len(value))`,
                    {
                        head: 'for i := range value',
                        body: [go`out[i] = ${copyValue('value[i]', element(id))}`],
                    },
                    'return out',
                ],
            }))}(${expr})`;
        if (l.kind === 'union')
            return go`${vectorHelper('dup', id, (name) => ({
                signature: goText`func ${name}(value ${type(id)}) ${type(id)}`,
                body: [
                    ...l.fields.flatMap((_, n): Statement[] => {
                        const v = variant(id, n);
                        if (!v.boxed && !reachesHeap(v.layout)) return [];
                        return [
                            {
                                head: go`if value.tag == ${tagValue(id, n)}`,
                                body: v.boxed
                                    ? [
                                          go`box := new(${type(v.layout)})`,
                                          go`*box = ${copyValue(go`(*value.v${n})`, v.layout)}`,
                                          go`value.v${n} = box`,
                                      ]
                                    : [go`value.v${n} = ${copyValue(go`value.v${n}`, v.layout)}`],
                            },
                        ];
                    }),
                    'return value',
                ],
            }))}(${expr})`;
        if (l.kind === 'record')
            return go`${type(id)}{${joinCode(
                l.fields.map((f) =>
                    f.kind === 'value'
                        ? go`${field(f.name)}: ${copyValue(dot(expr, f.name), f.layout)}`
                        : go`${field(f.name)}: ${dot(expr, f.name)}`,
                ),
                ', ',
            )}}`;
        return expr;
    };
    const display = (id: string, expr: Expr, nested = false): Expr => {
        const l = layout(id);
        if (nested && l.kind === 'string') return go`${use('quoteDisplay')}(${expr})`;
        if (l.kind !== 'record' && l.kind !== 'unit') return stringPart(l.kind, expr);
        const helper = vectorHelper('display', id, (name) => {
            const parts: Expr[] = [goBytes('(')];
            l.fields.forEach((f, i) => {
                if (f.kind !== 'value') return unsupported('Invalid tuple display layout');
                if (i) parts.push(goBytes(', '));
                parts.push(display(f.layout, dot('v', f.name), true));
            });
            parts.push(goBytes(')'));
            return {
                signature: goText`func ${name}(v ${type(id)}) string`,
                body: [go`return ${joinCode(parts, ' + ')}`],
            };
        });
        return go`${helper}(${expr})`;
    };
    return { reachesHeap, copyValue, display };
}
