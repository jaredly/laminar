import type { Expr } from '@/src/backend/imperative/code.ts';
import {
    displayKey,
    displayPlan,
    type DisplayPart,
    type DisplayScalar,
    type DisplayShape,
} from '@/src/display-shape.ts';
import { cBytes } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { floatText } from './float-text.ts';
import type { CLowering } from './module.ts';
import { markUnusedParameters } from './unused.ts';

/** The runtime function that appends a scalar as source writes it. Each borrows its value. */
const appenders: Readonly<Record<Exclude<DisplayScalar, 'f64'>, string>> = {
    bool: 'builder_bool',
    i64: 'builder_int',
    u8: 'builder_uint',
    u32: 'builder_uint',
    u64: 'builder_uint',
    char: 'builder_char_literal',
    string: 'builder_escaped',
};

export function appendLiteral(low: CLowering, builder: string, text: string): Statement {
    const { literal, length } = cBytes(text);
    return low.code.cc`${low.names.use('builder_bytes')}(${builder}, ${literal}, ${length});`;
}

/** Statements that append `value`, of layout `id`, as node `node` of `shape`. Borrows it. */
export function render(
    low: CLowering,
    shape: DisplayShape,
    builder: string,
    value: Expr,
    id: string,
    node = 0,
): Statement[] {
    const { layout, element } = low.layouts;
    const { tagValue, type, use } = low.names;
    const { cc, field, payload } = low.code;
    const plan = displayPlan(layout, shape, id, node);
    if (plan.kind === 'text') return [appendLiteral(low, builder, plan.text)];
    if (plan.kind === 'scalar')
        return [
            plan.scalar === 'f64'
                ? cc`${use('builder_string')}(${builder}, ${floatText(low, 'literal', value)});`
                : cc`${use(appenders[plan.scalar])}(${builder}, ${value});`,
        ];
    const parts = (all: DisplayPart[], whole: Expr): Statement[] =>
        all.flatMap((p) =>
            typeof p === 'string'
                ? [appendLiteral(low, 'b', p)]
                : render(
                      low,
                      shape,
                      'b',
                      p.field === undefined ? whole : field(whole, p.field),
                      p.layout,
                      p.node,
                  ),
        );
    const generate = (body: Statement[]): void => {
        if (plan.kind === 'record') body.push(...parts(plan.parts, 'value'));
        else if (plan.kind === 'union')
            plan.cases.forEach((c, n) =>
                body.push({
                    head: cc`if (value.tag == ${tagValue(id, n)})`,
                    body: parts(c, payload('value', id, n)),
                }),
            );
        else if (plan.kind === 'vector')
            body.push(
                appendLiteral(low, 'b', '[:'),
                {
                    head: 'for (size_t i = 0; i < value.length; i++)',
                    body: [
                        { head: 'if (i)', body: [appendLiteral(low, 'b', ', ')] },
                        ...render(
                            low,
                            shape,
                            'b',
                            'value.elements[i]',
                            element(id),
                            plan.element.node,
                        ),
                    ],
                },
                appendLiteral(low, 'b', ':]'),
            );
        else if (plan.kind === 'table') {
            const append = (text: string) => appendLiteral(low, 'b', text);
            const key = render(
                low,
                shape,
                'b',
                'value.slots[i].key',
                plan.key.layout,
                plan.key.node,
            );
            const entry = plan.value
                ? [
                      append('('),
                      ...key,
                      append(', '),
                      ...render(
                          low,
                          shape,
                          'b',
                          'value.slots[i].value',
                          plan.value.layout,
                          plan.value.node,
                      ),
                      append(')'),
                  ]
                : key;
            body.push(
                append(plan.value ? 'Map([' : 'Set(['),
                'bool first = true;',
                {
                    head: 'for (size_t i = 0; i < value.capacity; i++)',
                    body: [
                        { head: 'if (!value.slots[i].occupied)', body: ['continue;'] },
                        { head: 'if (!first)', body: [append(', ')] },
                        'first = false;',
                        ...entry,
                    ],
                },
                append('])'),
            );
        } else {
            const pair = payload('rest', id, plan.cons);
            body.push(
                appendLiteral(low, 'b', '['),
                cc`${type(id)} rest = value;`,
                {
                    head: cc`for (int first = 1; rest.tag == ${tagValue(id, plan.cons)}; first = 0)`,
                    body: [
                        { head: 'if (!first)', body: [appendLiteral(low, 'b', ', ')] },
                        ...render(
                            low,
                            shape,
                            'b',
                            field(pair, 0),
                            plan.head.layout,
                            plan.head.node,
                        ),
                        cc`rest = ${field(pair, 1)};`,
                    ],
                },
                appendLiteral(low, 'b', ']'),
            );
        }
        markUnusedParameters(body, ['b', 'value']);
    };
    const name = low.registry.nativeHelper(
        cText`show${low.registry.shapeNumber(displayKey(shape))}_${node}`,
        id,
        () => 'void',
        () => cText`string_builder *b, ${type(id)} value`,
        generate,
    );
    return [cc`${name}(${builder}, ${value});`];
}
