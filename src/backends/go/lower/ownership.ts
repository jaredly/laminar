import type { Expr } from '@/src/backend/imperative/code.ts';
import { lastSelf } from '@/src/backend/last-self.ts';
import type { Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { tableFields } from './table-layouts.ts';
import type { GoLowering } from './module.ts';

/**
 * Copy for affine `dup`. Vector buffers and boxed payloads are written in place by
 * their owner, so every allocation reached is copied. The host copies published values too, with no
 * instance.
 */
export function duplicate(low: GoLowering, expr: Expr, id: string): Expr {
    const { element, layout, reaches, variant } = low.layouts;
    const { tagValue, type } = low.names;
    const { caseMember, dot, go, joinCode, member } = low.code;
    const { vectorHelper } = low.registry;
    if (!reaches(id)) return expr;
    const shared = low.reference ? { shared: true as const } : {};
    const l = layout(id);
    if (l.kind === 'map' || l.kind === 'set') return copyTable(low, id, expr);
    if (l.kind === 'string_builder')
        return go`${type(id)}{text: append([]byte(nil), ${dot(expr, 'text')}...)}`;
    if (l.kind === 'vector')
        return go`${vectorHelper('dup', id, (name) => ({
            signature: goText`func ${name}(value ${type(id)}) ${type(id)}`,
            ...shared,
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
            ...shared,
            body:
                low.reference && lastSelf(low.layouts, id)
                    ? duplicateByLooping(low, id)
                    : [
                          ...l.fields.flatMap((_, n): Statement[] => {
                              const v = variant(id, n);
                              if (!v.boxed && !reaches(v.layout)) return [];
                              const held = go`value.${caseMember(id, n)}`;
                              return [
                                  {
                                      head: go`if ${dot('value', 'tag')} == ${tagValue(id, n)}`,
                                      body: v.boxed
                                          ? [
                                                go`box := new(${type(v.layout)})`,
                                                go`*box = ${duplicate(low, go`(*${held})`, v.layout)}`,
                                                go`${held} = box`,
                                            ]
                                          : [go`${held} = ${duplicate(low, held, v.layout)}`],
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

/**
 * The body of a deep copy of the union `value`, which goes along a list instead of calling itself
 * for the rest, so that a list of any length is copied in one frame: a stack that is too deep ends
 * the process. Any other such value (the left of a tree) takes a call.
 */
function duplicateByLooping(low: GoLowering, id: string): Statement[] {
    const { layout, reaches, variant } = low.layouts;
    const { tagValue, type } = low.names;
    const { caseMember, dot, go, joinCode, member, payload } = low.code;
    /** A copy of `expr` with what is at `path` left as it is. */
    const except = (expr: Expr, at: string, path: readonly number[]): Expr =>
        path.length
            ? go`${type(at)}{${joinCode(
                  layout(at).fields.map((f, n) => {
                      const held = (f as { layout: string }).layout;
                      const part = dot(expr, f.name);
                      return go`${member(f.name)}: ${n === path[0] ? except(part, held, path.slice(1)) : duplicate(low, part, held)}`;
                  }),
                  ', ',
              )}}`
            : expr;
    const arms = layout(id).fields.flatMap((_, n): Statement[] => {
        const v = variant(id, n);
        if (!v.boxed && !reaches(v.layout)) return [];
        const held = payload('hole', id, n);
        const place = go`hole.${caseMember(id, n)}`;
        const path = v.boxed ? lastSelf(low.layouts, id, v.layout) : undefined;
        return [
            {
                head: go`if ${dot('hole', 'tag')} == ${tagValue(id, n)}`,
                body: !v.boxed
                    ? [go`${place} = ${duplicate(low, held, v.layout)}`]
                    : [
                          go`box := new(${type(v.layout)})`,
                          go`*box = ${path ? except(held, v.layout, path) : duplicate(low, held, v.layout)}`,
                          go`${place} = box`,
                          ...(path
                              ? [
                                    go`hole = &${path.reduce(
                                        (at, k) => go`${at}.${member(`item${k}`)}`,
                                        go`box`,
                                    )}`,
                                    'continue',
                                ]
                              : []),
                      ],
            },
        ];
    });
    return [
        'out := value',
        '// What is still to copy: the copy so far points at the original from here on.',
        'hole := &out',
        { head: 'for', body: [...arms, 'return out'] },
    ];
}

function copyTable(low: GoLowering, id: string, expr: Expr): Expr {
    const [key, value] = tableFields(low, id);
    const name = low.registry.vectorHelper('table_dup', id, (name) => ({
        signature: goText`func ${name}(source ${low.names.type(id)}) ${low.names.type(id)}`,
        body: [
            'out := source',
            { head: 'if len(source.slots) == 0', body: ['return out'] },
            goText`out.slots = make([]${low.names.type(id)}Slot, len(source.slots))`,
            {
                head: 'for i := range source.slots',
                body: [
                    { head: 'if !source.slots[i].occupied', body: ['continue'] },
                    'out.slots[i] = source.slots[i]',
                    `out.slots[i].key = ${duplicate(low, 'source.slots[i].key', key)}`,
                    ...(value
                        ? [`out.slots[i].value = ${duplicate(low, 'source.slots[i].value', value)}`]
                        : []),
                ],
            },
            'return out',
        ],
    }));
    return low.code.go`${name}(${expr})`;
}
