import type { Expr } from '@/src/backend/imperative/code.ts';
import {
    displayKey,
    displayPlan,
    type DisplayChild,
    type DisplayPart,
    type DisplayScalar,
    type DisplayShape,
} from '@/src/display-shape.ts';
import type { Statement } from '../syntax.ts';
import { goBytes, goPart, goPartUses } from '../strings.ts';
import { floatText } from './display.ts';
import { goText } from './code.ts';
import type { GoLowering } from './module.ts';

/** A scalar as source writes it. */
function literal(low: GoLowering, scalar: DisplayScalar, value: Expr): Expr {
    const { go } = low.code;
    const { use } = low.names;
    if (scalar === 'string') return go`${use('quoteDisplay')}(${value})`;
    if (scalar === 'char') return go`${use('displayChar')}(${value})`;
    if (scalar === 'f64') return floatText(low, 'literal', value);
    goPartUses(scalar).forEach(use);
    return goText`${goPart(scalar, String(value))}`;
}

/** A statement that appends `text`, an expression for a string, to the `[]byte` at `builder`. */
export const appendText = (low: GoLowering, builder: string, text: Expr): Statement =>
    low.code.go`*${builder} = append(*${builder}, ${text}...)`;

/** Statements that append `value`, of layout `id`, as node `node` of `shape`. */
export function render(
    low: GoLowering,
    shape: DisplayShape,
    builder: string,
    value: Expr,
    id: string,
    node = 0,
): Statement[] {
    const { layout, element } = low.layouts;
    const { tagValue, type } = low.names;
    const { dot, go, payload } = low.code;
    const plan = displayPlan(layout, shape, id, node);
    if (plan.kind === 'text') return [appendText(low, builder, goBytes(plan.text))];
    if (plan.kind === 'scalar') return [appendText(low, builder, literal(low, plan.scalar, value))];
    const add = (text: string): Statement => appendText(low, 'b', goBytes(text));
    /** The child of a value of the record layout `holder`. */
    const child = (holder: string, whole: Expr, c: DisplayChild): Statement[] =>
        render(
            low,
            shape,
            'b',
            c.field === undefined ? whole : dot(whole, layout(holder).fields[c.field]!.name),
            c.layout,
            c.node,
        );
    const parts = (holder: string, whole: Expr, all: DisplayPart[]): Statement[] =>
        all.flatMap((p) => (typeof p === 'string' ? [add(p)] : child(holder, whole, p)));
    const generate = (): Statement[] => {
        if (plan.kind === 'record') return parts(id, 'value', plan.parts);
        if (plan.kind === 'union')
            return plan.cases.map((c, n): Statement => {
                const held = layout(id).fields[n]!;
                return {
                    head: go`if ${dot('value', 'tag')} == ${tagValue(id, n)}`,
                    body: parts(
                        held.kind === 'code' ? id : held.layout!,
                        payload('value', id, n),
                        c,
                    ),
                };
            });
        if (plan.kind === 'vector')
            return [
                add('[:'),
                {
                    head: 'for i := range value',
                    body: [
                        { head: 'if i > 0', body: [add(', ')] },
                        ...render(low, shape, 'b', 'value[i]', element(id), plan.element.node),
                    ],
                },
                add(':]'),
            ];
        if (plan.kind === 'table') {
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
                      add('('),
                      ...key,
                      add(', '),
                      ...render(
                          low,
                          shape,
                          'b',
                          'value.slots[i].value',
                          plan.value.layout,
                          plan.value.node,
                      ),
                      add(')'),
                  ]
                : key;
            return [
                add(plan.value ? 'Map([' : 'Set(['),
                'first := true',
                {
                    head: 'for i := range value.slots',
                    body: [
                        { head: 'if !value.slots[i].occupied', body: ['continue'] },
                        { head: 'if !first', body: [add(', ')] },
                        'first = false',
                        ...entry,
                    ],
                },
                add('])'),
            ];
        }
        const pair = payload('rest', id, plan.cons);
        const tail = dot(pair, layout(plan.pair).fields[1]!.name);
        return [
            add('['),
            'rest := value',
            {
                head: go`for first := true; ${dot('rest', 'tag')} == ${tagValue(id, plan.cons)}; first = false`,
                body: [
                    { head: 'if !first', body: [add(', ')] },
                    ...child(plan.pair, pair, plan.head),
                    go`rest = ${tail}`,
                ],
            },
            add(']'),
        ];
    };
    const helper = low.registry.vectorHelper(
        goText`show${low.registry.shapeNumber(displayKey(shape))}_${node}`,
        id,
        (name) => ({
            signature: goText`func ${name}(b *[]byte, value ${type(id)})`,
            body: generate(),
        }),
    );
    return [go`${helper}(${builder}, ${value})`];
}
