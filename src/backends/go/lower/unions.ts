import type { LowerContext } from './context.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '../syntax.ts';

/** Scattered sums: a union whose constructors are reached through field pointers (a constructor lens). Moved verbatim out of `lowerGo`; `ctx` carries the closures these bodies read. */
export function unionFamily(ctx: LowerContext) {
    const { layout, variant, type, tagValue, go, dot, star, field, joinCode, zero, payload } = ctx;
    /** A scattered constructor lens: a tag plus a pointer to each payload field. */
    const sumParts = (
        id: string,
    ):
        | {
              union: string;
              pointers: { name: string; variant: number; index: number; layout: string }[];
          }
        | undefined => {
        const l = layout(id);
        const tag = l.fields.find((f) => f.kind === 'tag');
        if (tag?.kind !== 'tag') return undefined;
        return {
            union: tag.layout,
            pointers: l.fields.flatMap((f) => {
                const m = /^v(\d+)(?:_(\d+))?$/.exec(f.name);
                return f.kind === 'pointer' && f.layout && m
                    ? [
                          {
                              name: f.name,
                              variant: Number(m[1]),
                              index: m[2] === undefined ? 0 : Number(m[2]),
                              layout: f.layout,
                          },
                      ]
                    : [];
            }),
        };
    };

    /** The union value a scattered lens currently denotes, read through its field pointers. */
    const sumValue = (expression: Expr, id: string): Expr => {
        const parts = sumParts(id)!;
        const arms = layout(parts.union).fields.map((_, k) => {
            const v = variant(parts.union, k);
            const pointers = parts.pointers
                .filter((p) => p.variant === k)
                .sort((a, b) => a.index - b.index);
            const contents: Expr =
                pointers.length === 0
                    ? zero(v.layout)
                    : pointers[0]!.name.includes('_')
                      ? go`${type(v.layout)}{${joinCode(
                            pointers.map(
                                (p) =>
                                    go`${field(`item${p.index}`)}: ${star(dot(expression, p.name))}`,
                            ),
                            ', ',
                        )}}`
                      : star(dot(expression, pointers[0]!.name));
            return {
                k,
                value: go`${type(parts.union)}{tag: ${tagValue(parts.union, k)}, v${k}: ${contents}}`,
            };
        });
        if (arms.length === 1) return arms[0]!.value;
        return go`func() ${type(parts.union)} {
\tswitch ${dot(expression, 'tag')} {
${joinCode(
    arms
        .slice(0, -1)
        .map((a) => go`\tcase ${tagValue(parts.union, a.k)}:\n\t\treturn ${a.value}\n`),
    '',
)}\t}
\treturn ${arms[arms.length - 1]!.value}
}()`;
    };

    /** Write a replacement union back through a scattered lens's field pointers. */
    const sumWriteBack = (expression: Expr, id: string, replacement: Expr, body: Statement[]) => {
        const parts = sumParts(id)!;
        body.push({
            kind: 'if',
            arms: [
                {
                    condition: go`${dot(replacement, 'tag')} != ${dot(expression, 'tag')}`,
                    body: ['panic("constructor lens tag mismatch")'],
                },
            ],
        });
        layout(parts.union).fields.forEach((_, k) => {
            const pointers = parts.pointers
                .filter((p) => p.variant === k)
                .sort((a, b) => a.index - b.index);
            if (!pointers.length) return;
            const payloadOf = payload(replacement, parts.union, k);
            body.push({
                kind: 'if',
                arms: [
                    {
                        condition: go`${dot(replacement, 'tag')} == ${tagValue(parts.union, k)}`,
                        body: pointers.map((p) =>
                            pointers[0]!.name.includes('_')
                                ? go`${star(dot(expression, p.name))} = ${dot(payloadOf, `item${p.index}`)}`
                                : go`${star(dot(expression, p.name))} = ${payloadOf}`,
                        ),
                    },
                ],
            });
        });
    };
    return { sumParts, sumValue, sumWriteBack };
}
