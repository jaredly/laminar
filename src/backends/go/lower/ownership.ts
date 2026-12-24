import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import type { GoLowering } from './module.ts';

/**
 * Copy for affine `dup`. Vector buffers and boxed payloads are written in place by
 * their owner, so every allocation reached is copied.
 */
export function duplicate(low: GoLowering, expr: Expr, id: string): Expr {
    const { element, layout, reaches, variant } = low.layouts;
    const { tagValue, type } = low.names;
    const { dot, go, joinCode, member } = low.code;
    const { vectorHelper } = low.registry;
    if (!reaches(id)) return expr;
    const l = layout(id);
    if (l.kind === 'vector')
        return go`${vectorHelper('dup', id, (name) => ({
            signature: goText`func ${name}(value ${type(id)}) ${type(id)}`,
            body: [
                go`out := make(${type(id)}, len(value))`,
                {
                    head: 'for i := range value',
                    body: [go`out[i] = ${duplicate(low, 'value[i]', element(id))}`],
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
                    if (!v.boxed && !reaches(v.layout)) return [];
                    return [
                        {
                            head: go`if value.tag == ${tagValue(id, n)}`,
                            body: v.boxed
                                ? [
                                      go`box := new(${type(v.layout)})`,
                                      go`*box = ${duplicate(low, go`(*value.v${n})`, v.layout)}`,
                                      go`value.v${n} = box`,
                                  ]
                                : [go`value.v${n} = ${duplicate(low, go`value.v${n}`, v.layout)}`],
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
                    ? go`${member(f.name)}: ${duplicate(low, dot(expr, f.name), f.layout)}`
                    : go`${member(f.name)}: ${dot(expr, f.name)}`,
            ),
            ', ',
        )}}`;
    return expr;
}
