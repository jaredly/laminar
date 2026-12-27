import type { Expr } from '@/src/backend/imperative/code.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { Statement } from '../syntax.ts';
import { errorRowMapping } from '@/src/optimized-ir/errors.ts';
import { cText } from './code.ts';
import { unsupported } from './layouts.ts';
import type { CLowering } from './module.ts';

/**
 * An error as one of a larger union, whose cases are numbered differently. What a case
 * holds is moved, boxes and all.
 */
export function converted(low: CLowering, error: Expr, from: string, to: string): Expr {
    const { layout } = low.layouts;
    const { refs, tagValue, type, use } = low.names;
    const { caseMember, cc, variantField } = low.code;
    const { conversions, declarations, helpers } = low.registry;
    if (from === to) return error;
    // Singleton injections carry no tag choice. Transfer the original payload
    // without copying or releasing it; the expression is evaluated once.
    if (layout(from).fields.length === 1) {
        const mapping = errorRowMapping(
            layout(from).fields.map((f) => f.name),
            layout(to).fields.map((f) => f.name),
        );
        const at = mapping.cases[0]!.to;
        if (at < 0) return unsupported('An error its handler does not expect');
        return cc`(${type(to)}){.tag = ${tagValue(to, at)}, .as.${caseMember(to, at)} = ${variantField(error, from, 0)}}`;
    }
    const key = cText`${from}>${to}`;
    let name = conversions.get(key);
    if (!name) {
        const helper = low.names.package.unique(cText`convert_error${conversions.size}`);
        conversions.set(key, (name = helper));
        refs.within(helper, () => {
            const signature = cText`${type(to)} ${helper}(${type(from)} from)`;
            declarations.push(new Declaration(helper, signature + ';'));
            const target = layout(to).fields;
            const mapping = errorRowMapping(
                layout(from).fields.map((f) => f.name),
                target.map((f) => f.name),
            );
            helpers.push({
                name: helper,
                signature,
                body: [
                    ...layout(from).fields.map((_, n): Statement => {
                        const at = mapping.cases[n]!.to;
                        if (at < 0) return unsupported('An error its handler does not expect');
                        return {
                            head: cText`if (from.tag == ${tagValue(from, n)})`,
                            body: [
                                cText`return (${type(to)}){.tag = ${tagValue(to, at)}, .as.${caseMember(to, at)} = from.as.${caseMember(from, n)}};`,
                            ],
                        };
                    }),
                    'abort();',
                ],
            });
        });
    }
    return cc`${use(name)}(${error})`;
}
