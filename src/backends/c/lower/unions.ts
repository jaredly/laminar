import type { Expr } from '@/src/backend/imperative/code.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { Statement } from '../syntax.ts';
import { errorRowMapping } from '@/src/optimized-ir/errors.ts';
import { markUnusedParameters } from './function.ts';
import type { LowerContext, UnionHelperKind } from './context.ts';

/** Union and conversion helpers: recursive C functions per union layout, and error conversions. Moved verbatim out of `lowerC`; `ctx` carries what these bodies read. */
export function unionFamily(ctx: LowerContext) {
    const {
        cText,
        cc,
        declarations,
        dot,
        drop,
        helpers,
        layout,
        packageNames,
        refs,
        spelling,
        tagValue,
        type,
        unionHelpers,
        unsupported,
        use,
    } = ctx;
    // Union operations are recursive C functions, generated once per layout on first use;
    // `ctx.unionHelpers` names the ones already made.
    const unionHelper = (
        kind: UnionHelperKind,
        id: string,
        result: () => string,
        generate: (body: Statement[]) => void,
        parameter: () => string = () => type(id),
    ): string => {
        const key = cText`${kind}:${id}`;
        const existing = unionHelpers.get(key);
        if (existing) return use(existing);
        const name = cText`${kind}_${spelling(id)}`;
        unionHelpers.set(key, name);
        use(name);
        // The signature's types are the helper's, not its first caller's.
        refs.within(name, () => {
            const returned = result();
            const signature = cText`${returned}${returned.endsWith('*') ? '' : ' '}${name}(${parameter()} value)`;
            declarations.push(new Declaration(name, signature + ';'));
            const body: Statement[] = [];
            generate(body);
            markUnusedParameters(body, ['value']);
            helpers.push({ name, signature, body });
        });
        return name;
    };
    const conversions = new Map<string, string>();
    /**
     * An error as one of a larger union, whose cases are numbered differently. What a case
     * holds is moved, boxes and all.
     */
    const converted = (error: Expr, from: string, to: string): Expr => {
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
            return cc`(${type(to)}){.tag = ${tagValue(to, at)}, .as.v${at} = ${dot(dot(error, 'as'), 'v0')}}`;
        }
        const key = cText`${from}>${to}`;
        let name = conversions.get(key);
        if (!name) {
            const helper = packageNames.unique(cText`convert_error${conversions.size}`);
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
                        ...layout(from).fields.map((f, n): Statement => {
                            const at = mapping.cases[n]!.to;
                            if (at < 0) return unsupported('An error its handler does not expect');
                            return {
                                head: cText`if (from.tag == ${tagValue(from, n)})`,
                                body: [
                                    cText`return (${type(to)}){.tag = ${tagValue(to, at)}, .as.v${at} = from.as.v${n}};`,
                                ],
                            };
                        }),
                        'abort();',
                    ],
                });
            });
        }
        return cc`${use(name)}(${error})`;
    };
    return {
        unionHelper,
        converted,
    };
}
