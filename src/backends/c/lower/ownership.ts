import { lastSelf } from '@/src/backend/last-self.ts';
import { boxPart } from '@/src/backend/storage.ts';
import type { Statement } from '../syntax.ts';
import { isExpr, type Expr } from '@/src/backend/imperative/code.ts';
import { callArguments } from '@/src/backend/imperative/tail-calls.ts';
import type { Data } from '../storage.ts';
import { cText } from './code.ts';
import { countCopy } from './counters.ts';
import type { Layouts } from './layouts.ts';
import { isTable, tableFields } from './table-layouts.ts';
import type { CLowering } from './module.ts';

/** A closure record: an environment and a `dispose` entry, plus one entry per invocation shape. */
function isCallable(layouts: Layouts, id: string): boolean {
    const l = layouts.layout(id);
    return (
        l.kind === 'record' &&
        l.fields.some((f) => f.name === 'environment') &&
        l.fields.some((f) => f.name === 'dispose')
    );
}

/**
 * A copy or shared read of a closure is one more holder of its environment, which is
 * reference counted. Each holder ends by calling the closure or disposing it, and either one
 * gives up exactly one reference. A closure with no captures has no environment to count.
 */
function shareCallable(low: CLowering, expr: Expr, id: string): Expr {
    const { type, use } = low.names;
    const { cc } = low.code;
    const { unionHelper } = low.registry;
    return cc`${unionHelper(
        'share',
        id,
        () => type(id),
        (body) => {
            body.pop();
            body.push(
                {
                    head: 'if (value.environment)',
                    body: [cc`${use('retain_context')}(value.environment);`],
                },
                'return value;',
            );
        },
    )}(${expr})`;
}

/** Deep copy for affine `dup`: each boxed payload gets its own allocation. */
export function duplicate(low: CLowering, expr: Expr, id: string): Expr {
    const { element, layout, variant } = low.layouts;
    const { tagValue, type, use } = low.names;
    const { caseMember, cc, dot, field, joinCode, payload } = low.code;
    const { unionHelper, vectorHelper } = low.registry;
    const l = layout(id);
    if (isCallable(low.layouts, id)) return shareCallable(low, expr, id);
    if (isTable(l.kind)) return copyTable(low, id, expr);
    if (l.kind === 'union')
        return cc`${unionHelper(
            'dup',
            id,
            () => type(id),
            (body) => {
                if (low.published && lastSelf(low.layouts, id))
                    return void body.push(...duplicateByLooping(low, id));
                body.push(cc`${type(id)} copy = value;`);
                l.fields.forEach((_, n) => {
                    const v = variant(id, n);
                    const copied = duplicate(low, payload('value', id, n), v.layout);
                    body.push({
                        head: cc`${n ? 'else if' : 'if'} (value.tag == ${tagValue(id, n)})`,
                        body: v.boxed
                            ? [
                                  cc`copy.as.${caseMember(id, n)} = ${use('allocate_context')}(sizeof *copy.as.${caseMember(id, n)});`,
                                  cc`*copy.as.${caseMember(id, n)} = ${copied};`,
                                  ...countCopy(low, cc`sizeof *copy.as.${caseMember(id, n)}`),
                              ]
                            : [cc`copy.as.${caseMember(id, n)} = ${copied};`],
                    });
                });
                body.push('return copy;');
            },
        )}(${expr})`;
    if (l.kind === 'string') return cc`${use('string_dup')}(${expr})`;
    if (l.kind === 'string_builder')
        return cc`(${type(id)}){${use('builder_dup')}(${dot(expr, 'cell')})}`;
    if (l.kind === 'vector')
        return cc`${vectorHelper(
            'dup',
            id,
            () => type(id),
            () => cText`${type(id)} value`,
            (body) =>
                body.push(
                    cc`${type(id)} copy = {0};`,
                    { head: 'if (!value.length)', body: ['return copy;'] },
                    'copy.length = copy.capacity = value.length;',
                    cc`copy.elements = ${use('allocate_context')}(copy.length * sizeof *copy.elements);`,
                    {
                        head: 'for (size_t i = 0; i < value.length; i++)',
                        body: [
                            cc`copy.elements[i] = ${duplicate(low, 'value.elements[i]', element(id))};`,
                        ],
                    },
                    ...countCopy(low, 'copy.length * sizeof *copy.elements'),
                    'return copy;',
                ),
        )}(${expr})`;
    if (l.kind === 'record' && l.fields.every((f) => f.kind === 'value'))
        return cc`(${type(id)}){${joinCode(
            l.fields.map((f, n) =>
                duplicate(low, field(expr, n), (f as { layout: string }).layout),
            ),
            ', ',
        )}}`;
    return expr;
}

/**
 * The body of a deep copy of the union `value`, which goes along a list instead of calling itself
 * for the rest, so a list of any length is copied in one frame. A host copies values whose size it
 * does not choose. As when dropping, any other such value (the left of a tree) takes a call.
 */
function duplicateByLooping(low: CLowering, id: string): Statement[] {
    const { layout, variant } = low.layouts;
    const { tagValue, type, use } = low.names;
    const { cc, field, joinCode, payload, star, variantField } = low.code;
    const T = type(id);
    /** A copy of `expr` with what is at `path` left as it is. */
    const except = (expr: Expr, at: string, path: readonly number[]): Expr =>
        path.length
            ? cc`(${type(at)}){${joinCode(
                  layout(at).fields.map((f, n) => {
                      const held = (f as { layout: string }).layout;
                      return n === path[0]
                          ? except(field(expr, n), held, path.slice(1))
                          : duplicate(low, field(expr, n), held);
                  }),
                  ', ',
              )}}`
            : expr;
    const hole = star('hole');
    const arms = layout(id).fields.flatMap((_, n): Statement[] => {
        const v = variant(id, n);
        const held = payload(hole, id, n);
        const place = variantField(hole, id, n);
        const head = cc`if (hole->tag == ${tagValue(id, n)})`;
        if (!v.boxed)
            return reaches(low.layouts, v.layout)
                ? [{ head, body: [cc`${place} = ${duplicate(low, held, v.layout)};`, 'break;'] }]
                : [];
        const path = lastSelf(low.layouts, id, v.layout);
        return [
            {
                head,
                body: [
                    cc`${type(v.layout)} *box = ${use('allocate_context')}(sizeof *box);`,
                    cc`*box = ${path ? except(held, v.layout, path) : duplicate(low, held, v.layout)};`,
                    ...countCopy(low, 'sizeof *box'),
                    cc`${place} = box;`,
                    ...(path
                        ? [cc`hole = &${path.reduce(field, star('box'))};`, 'continue;']
                        : ['break;']),
                ],
            },
        ];
    });
    return [
        cc`${T} copy = value;`,
        '/* What is still to copy: the copy so far points at the original from here on. */',
        cc`${T} *hole = &copy;`,
        { head: 'for (;;)', body: [...arms, 'break;'] },
        'return copy;',
    ];
}

/**
 * Whether a value of layout `id` may hold a counted allocation: a box, a buffer, a string or an
 * environment. One that does not has nothing to share or release, so nothing is emitted for it.
 */
export function reaches(layouts: Layouts, id: string): boolean {
    const l = layouts.layout(id);
    if (['string', 'string_builder', 'vector'].includes(l.kind) || isTable(l.kind)) return true;
    if (l.kind === 'union')
        return l.fields.some((_, n) => {
            const v = layouts.variant(id, n);
            return v.boxed || reaches(layouts, v.layout);
        });
    if (isCallable(layouts, id)) return true;
    return (
        l.kind === 'record' &&
        l.fields.some((f) => f.kind === 'value' && reaches(layouts, f.layout))
    );
}

/**
 * A shared read: one more reference to the same allocations, which nothing writes, or `expr`
 * itself where nothing is counted. A boxed payload, vector buffer or string is retained, not
 * copied; the holders' drops balance it.
 */
export function shareValue(low: CLowering, expr: Expr, id: string): Expr {
    const { layout, variant } = low.layouts;
    const { tagValue, type, use } = low.names;
    const { caseMember, cc, dot, field, joinCode, payload } = low.code;
    const { unionHelper, vectorHelper } = low.registry;
    const l = layout(id);
    if (!reaches(low.layouts, id)) return expr;
    if (isCallable(low.layouts, id)) return shareCallable(low, expr, id);
    if (l.kind === 'union')
        return cc`${unionHelper(
            'share',
            id,
            () => type(id),
            (body) => {
                l.fields.forEach((_, n) => {
                    const v = variant(id, n);
                    const arm: Statement[] = v.boxed
                        ? [cc`${use('retain_context')}(value.as.${caseMember(id, n)});`]
                        : reaches(low.layouts, v.layout)
                          ? [
                                cc`value.as.${caseMember(id, n)} = ${shareValue(low, payload('value', id, n), v.layout)};`,
                            ]
                          : [];
                    if (arm.length)
                        body.push({
                            head: cc`${body.length > 1 ? 'else if' : 'if'} (value.tag == ${tagValue(id, n)})`,
                            body: arm,
                        });
                });
                body.push('return value;');
            },
        )}(${expr})`;
    if (l.kind === 'string') return cc`${use('string_share')}(${expr})`;
    if (l.kind === 'string_builder')
        return cc`(${type(id)}){${use('builder_share')}(${dot(expr, 'cell')})}`;
    if (isTable(l.kind))
        return cc`${low.registry.nativeHelper(
            'table_share',
            id,
            () => type(id),
            () => cText`${type(id)} table`,
            (body) =>
                body.push(
                    {
                        head: 'if (table.slots)',
                        body: [cc`${use('retain_context')}(table.slots);`],
                    },
                    'return table;',
                ),
        )}(${expr})`;
    if (l.kind === 'vector')
        return cc`${vectorHelper(
            'share',
            id,
            () => type(id),
            () => cText`${type(id)} value`,
            (body) =>
                body.push(
                    {
                        head: 'if (value.elements)',
                        body: [cc`${use('retain_context')}(value.elements);`],
                    },
                    'return value;',
                ),
        )}(${expr})`;
    return cc`(${type(id)}){${joinCode(
        l.fields.map((f, n) => shareValue(low, field(expr, n), (f as { layout: string }).layout)),
        ', ',
    )}}`;
}

/**
 * The statements that empty `box`, which only `value` holds, with the last drop of a value of
 * the same type left to the next pass of a loop. That is the rest of a list, so a list of any
 * length is dropped in one frame. The box is released first, since a jump skips what follows.
 * Any other such value, like the left side of a tree, is still dropped by a call. Undefined if
 * there is none to leave.
 */
function dropLastByLooping(
    low: CLowering,
    drops: Statement[],
    self: string,
    type: string,
    box: string,
): Statement[] | undefined {
    const { use } = low.names;
    const { cc } = low.code;
    const dropped = (s: Statement): string | undefined =>
        isExpr(s) ? callArguments(String(s).slice(0, -1), self)?.[0] : undefined;
    const last = drops.findLastIndex((s) => dropped(s) !== undefined);
    if (last < 0) return undefined;
    return [
        ...drops.filter((_, i) => i !== last),
        cc`${type} rest = ${dropped(drops[last]!)!};`,
        cc`${use('release_context')}(${box});`,
        'value = rest;',
        'continue;',
    ];
}

/** Ends one holder of `data`: what it alone holds is released. */
export function drop(low: CLowering, data: Data, body: Statement[]): void {
    const { element, layout, unit, variant } = low.layouts;
    const { tagValue, type, use } = low.names;
    const { caseMember, cc, dot, entry, field, payload, zero } = low.code;
    const { unionHelper, usesImport, vectorHelper } = low.registry;
    if (Array.isArray(data)) {
        const box = boxPart(data);
        if (!box) return data.forEach((d) => drop(low, d, body));
        // As for a whole union: a box that others still hold is only released.
        const inner: Statement[] = [];
        data.slice(0, -1).forEach((d) => drop(low, d, inner));
        if (inner.length)
            body.push({
                head: cc`if (${use('unique_context')}(${box.expression}))`,
                body: inner,
            });
        body.push(cc`${use('release_context')}(${box.expression});`);
        return;
    }
    // Not even a call that does nothing, which would keep a self call from being a loop.
    if (!reaches(low.layouts, data.layout)) return;
    const l = layout(data.layout);
    if (l.kind === 'union') {
        const id = data.layout;
        const name = unionHelper(
            'drop',
            id,
            () => type(unit.id),
            (body, self) => {
                let loops = false;
                l.fields.forEach((_, n) => {
                    const v = variant(id, n);
                    const arm: Statement[] = [];
                    const inner: Statement[] = [];
                    drop(low, { expression: payload('value', id, n), layout: v.layout }, inner);
                    // A box that other holders still reference is only released, not emptied.
                    if (v.boxed && inner.length) {
                        const looping = dropLastByLooping(
                            low,
                            inner,
                            self,
                            type(id),
                            `value.as.${caseMember(id, n)}`,
                        );
                        loops ||= looping !== undefined;
                        arm.push({
                            head: cc`if (${use('unique_context')}(value.as.${caseMember(id, n)}))`,
                            body: looping ?? inner,
                        });
                    } else arm.push(...inner);
                    if (v.boxed)
                        arm.push(cc`${use('release_context')}(value.as.${caseMember(id, n)});`);
                    if (arm.length)
                        body.push({
                            head: cc`${body.length > 1 ? 'else if' : 'if'} (value.tag == ${tagValue(id, n)})`,
                            body: arm,
                        });
                });
                body.push(cc`return ${zero(unit.id)};`);
                if (loops) body.splice(0, body.length, { head: 'for (;;)', body: [...body] });
            },
        );
        body.push(cc`${name}(${data.expression});`);
    } else if (l.kind === 'string') {
        body.push(cc`${use('string_drop')}(${data.expression});`);
    } else if (l.kind === 'string_builder') {
        body.push(cc`${use('builder_drop')}(${dot(data.expression, 'cell')});`);
    } else if (isTable(l.kind)) {
        const id = data.layout;
        const name = low.registry.nativeHelper(
            'table_drop',
            id,
            () => 'void',
            () => cText`${type(id)} table`,
            (body) =>
                body.push({
                    head: 'if (table.slots)',
                    body: [
                        {
                            head: cc`if (${use('unique_context')}(table.slots))`,
                            body: dropTableSlots(low, id),
                        },
                        cc`${use('release_context')}(table.slots);`,
                    ],
                }),
        );
        body.push(cc`${name}(${data.expression});`);
    } else if (l.kind === 'vector') {
        const id = data.layout;
        const name = vectorHelper(
            'drop',
            id,
            () => 'void',
            () => cText`${type(id)} value`,
            (body) => {
                // A `slice` focus is a vector whose capacity says its elements belong to another, so
                // freeing one traps: that happens only when the view is replaced. The checker
                // refuses every way to move a view out. Programs without `slice` have no such vector.
                if (usesImport('slice'))
                    body.push({ head: 'if (value.capacity == SIZE_MAX)', body: ['abort();'] });
                const each: Statement[] = [];
                drop(low, { expression: 'value.elements[i]', layout: element(id) }, each);
                if (each.length)
                    body.push({
                        head: cc`if (value.elements && ${use('unique_context')}(value.elements))`,
                        body: [{ head: 'for (size_t i = 0; i < value.length; i++)', body: each }],
                    });
                body.push({
                    head: 'if (value.elements)',
                    body: [cc`${use('release_context')}(value.elements);`],
                });
            },
        );
        body.push(cc`${name}(${data.expression});`);
    } else if (l.fields.some((f) => f.name === 'dispose')) {
        body.push({
            head: cc`if (${dot(data.expression, 'dispose')})`,
            body: [
                cc`${entry(data.expression, data.layout, 'dispose')}(${dot(data.expression, 'environment')});`,
            ],
        });
    } else if (l.kind === 'record') {
        l.fields.forEach((f, i) => {
            if (f.kind === 'value')
                drop(low, { expression: field(data.expression, i), layout: f.layout }, body);
        });
    }
}

export function dropTableSlots(low: CLowering, id: string): Statement[] {
    const [key, value] = tableFields(low, id);
    const each: Statement[] = [{ head: 'if (!table.slots[i].occupied)', body: ['continue;'] }];
    drop(low, { expression: 'table.slots[i].key', layout: key }, each);
    if (value) drop(low, { expression: 'table.slots[i].value', layout: value }, each);
    each.push('table.slots[i].occupied = false;');
    return [{ head: 'for (size_t i = 0; i < table.capacity; i++)', body: each }];
}

function copyTable(low: CLowering, id: string, expression: Expr): Expr {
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
