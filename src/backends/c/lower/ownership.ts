import { boxPart } from '@/src/backend/storage.ts';
import type { Statement } from '../syntax.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Data } from '../storage.ts';
import type { LowerContext } from './context.ts';

/** Ownership: sharing, duplicating and dropping values by layout. Moved verbatim out of `lowerC`; `ctx` carries what these bodies read. */
export function ownershipFamily(ctx: LowerContext) {
    const {
        cText,
        cc,
        dot,
        element,
        field,
        joinCode,
        layout,
        payload,
        slices,
        tagValue,
        type,
        unionHelper,
        unit,
        use,
        variant,
        vectorHelper,
        zero,
    } = ctx;
    /** A closure record: an environment and a `dispose` entry, plus one entry per invocation shape. */
    const isCallable = (id: string): boolean => {
        const l = layout(id);
        return (
            l.kind === 'record' &&
            l.fields.some((f) => f.name === 'environment') &&
            l.fields.some((f) => f.name === 'dispose')
        );
    };
    /**
     * A copy or shared read of a closure is one more holder of its environment, which is
     * reference counted. Each holder ends by calling the closure or disposing it, and either one
     * gives up exactly one reference. A closure with no captures has no environment to count.
     */
    const shareCallable = (expr: Expr, id: string): Expr =>
        cc`${unionHelper(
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
    /** Deep copy for affine `dup`: each boxed payload gets its own allocation. */
    const duplicate = (expr: Expr, id: string): Expr => {
        const l = layout(id);
        if (isCallable(id)) return shareCallable(expr, id);
        if (l.kind === 'union')
            return cc`${unionHelper(
                'dup',
                id,
                () => type(id),
                (body) => {
                    body.push(cc`${type(id)} copy = value;`);
                    l.fields.forEach((_, n) => {
                        const v = variant(id, n);
                        const copied = duplicate(payload('value', id, n), v.layout);
                        body.push({
                            head: cc`${n ? 'else if' : 'if'} (value.tag == ${tagValue(id, n)})`,
                            body: v.boxed
                                ? [
                                      cc`copy.as.v${n} = ${use('allocate_context')}(sizeof *copy.as.v${n});`,
                                      cc`*copy.as.v${n} = ${copied};`,
                                  ]
                                : [cc`copy.as.v${n} = ${copied};`],
                        });
                    });
                    body.push('return copy;');
                },
            )}(${expr})`;
        if (l.kind === 'string') return cc`${use('string_dup')}(${expr})`;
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
                                cc`copy.elements[i] = ${duplicate('value.elements[i]', element(id))};`,
                            ],
                        },
                        'return copy;',
                    ),
            )}(${expr})`;
        if (l.kind === 'record' && l.fields.every((f) => f.kind === 'value'))
            return cc`(${type(id)}){${joinCode(
                l.fields.map((f, n) => duplicate(field(expr, n), (f as { layout: string }).layout)),
                ', ',
            )}}`;
        return expr;
    };
    /**
     * A shared read: one more reference to the same allocations, which nothing writes. A boxed
     * payload, vector buffer or string is retained, not copied; the holders' drops balance it.
     */
    const reaches = (id: string): boolean => {
        const l = layout(id);
        if (l.kind === 'union' || l.kind === 'string' || l.kind === 'vector') return true;
        if (isCallable(id)) return true;
        return l.kind === 'record' && l.fields.some((f) => f.kind === 'value' && reaches(f.layout));
    };
    const shareValue = (expr: Expr, id: string): Expr => {
        const l = layout(id);
        if (!reaches(id)) return expr;
        if (isCallable(id)) return shareCallable(expr, id);
        if (l.kind === 'union')
            return cc`${unionHelper(
                'share',
                id,
                () => type(id),
                (body) => {
                    l.fields.forEach((_, n) => {
                        const v = variant(id, n);
                        const arm: Statement[] = v.boxed
                            ? [cc`${use('retain_context')}(value.as.v${n});`]
                            : reaches(v.layout)
                              ? [
                                    cc`value.as.v${n} = ${shareValue(payload('value', id, n), v.layout)};`,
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
            l.fields.map((f, n) => shareValue(field(expr, n), (f as { layout: string }).layout)),
            ', ',
        )}}`;
    };
    /** Two-argument helpers (structural equality), generated once per layout on first use. */
    const drop = (data: Data, body: Statement[]): void => {
        if (Array.isArray(data)) {
            const box = boxPart(data);
            if (!box) return data.forEach((d) => drop(d, body));
            // As for a whole union: a box that others still hold is only released.
            const inner: Statement[] = [];
            data.slice(0, -1).forEach((d) => drop(d, inner));
            if (inner.length)
                body.push({
                    head: cc`if (${use('unique_context')}(${box.expression}))`,
                    body: inner,
                });
            body.push(cc`${use('release_context')}(${box.expression});`);
            return;
        }
        const l = layout(data.layout);
        if (l.kind === 'union') {
            const id = data.layout;
            const name = unionHelper(
                'drop',
                id,
                () => type(unit.id),
                (body) => {
                    l.fields.forEach((_, n) => {
                        const v = variant(id, n);
                        const arm: Statement[] = [];
                        const inner: Statement[] = [];
                        drop({ expression: payload('value', id, n), layout: v.layout }, inner);
                        // A box that other holders still reference is only released, not emptied.
                        if (v.boxed && inner.length)
                            arm.push({
                                head: cc`if (${use('unique_context')}(value.as.v${n}))`,
                                body: inner,
                            });
                        else arm.push(...inner);
                        if (v.boxed) arm.push(cc`${use('release_context')}(value.as.v${n});`);
                        if (arm.length)
                            body.push({
                                head: cc`${body.length > 1 ? 'else if' : 'if'} (value.tag == ${tagValue(id, n)})`,
                                body: arm,
                            });
                    });
                    body.push(cc`return ${zero(unit.id)};`);
                },
            );
            body.push(cc`${name}(${data.expression});`);
        } else if (l.kind === 'string') {
            body.push(cc`${use('string_drop')}(${data.expression});`);
        } else if (l.kind === 'vector') {
            const id = data.layout;
            const name = vectorHelper(
                'drop',
                id,
                () => 'void',
                () => cText`${type(id)} value`,
                (body) => {
                    if (slices)
                        body.push({ head: 'if (value.capacity == SIZE_MAX)', body: ['abort();'] });
                    const each: Statement[] = [];
                    drop({ expression: 'value.elements[i]', layout: element(id) }, each);
                    if (each.length)
                        body.push({
                            head: cc`if (value.elements && ${use('unique_context')}(value.elements))`,
                            body: [
                                { head: 'for (size_t i = 0; i < value.length; i++)', body: each },
                            ],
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
                    cc`${dot(data.expression, 'dispose')}(${dot(data.expression, 'environment')});`,
                ],
            });
        } else if (l.kind === 'record') {
            l.fields.forEach((f, i) => {
                if (f.kind === 'value')
                    drop({ expression: field(data.expression, i), layout: f.layout }, body);
            });
        }
    };
    return { isCallable, shareCallable, duplicate, reaches, shareValue, drop };
}
