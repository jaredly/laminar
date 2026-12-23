import type { LowerContext } from './context.ts';
import { errorRowMapping } from '@/src/optimized-ir/errors.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { Statement } from '../syntax.ts';

/** Conversions between generated helpers: an error as a larger union, and a string as a char list. Moved verbatim out of `lowerGo`; `ctx` carries the closures these bodies read. */
export function conversionFamily(ctx: LowerContext) {
    const {
        layout,
        type,
        tagValue,
        tagOf,
        variant,
        dot,
        use,
        packageNames,
        addHelper,
        goText,
        go,
        unsupported,
    } = ctx;
    const conversions = new Map<string, string>();
    /** An error as one of a larger union, whose cases are numbered differently. */
    const converted = (error: Expr, from: string, to: string): Expr => {
        if (from === to) return error;
        // A closed singleton has exactly one possible tag. Preserve its payload
        // ownership and evaluate it once; no routing function or test is needed.
        if (layout(from).fields.length === 1) {
            const mapping = errorRowMapping(
                layout(from).fields.map((f) => f.name),
                layout(to).fields.map((f) => f.name),
            );
            const at = mapping.cases[0]!.to;
            if (at < 0) return unsupported('An error its handler does not expect');
            return go`${type(to)}{tag: ${tagValue(to, at)}, v${at}: ${dot(error, 'v0')}}`;
        }
        const key = goText`${from}>${to}`;
        let name = conversions.get(key);
        if (!name) {
            conversions.set(
                key,
                (name = packageNames.unique(goText`convertError${conversions.size}`)),
            );
            const target = layout(to).fields;
            const mapping = errorRowMapping(
                layout(from).fields.map((f) => f.name),
                target.map((f) => f.name),
            );
            const helper = name;
            addHelper(helper, () => ({
                signature: goText`func ${helper}(from ${type(from)}) ${type(to)}`,
                body: [
                    ...layout(from).fields.map((_, n): Statement => {
                        const at = mapping.cases[n]!.to;
                        if (at < 0) return unsupported('An error its handler does not expect');
                        return {
                            head: goText`if from.tag == ${tagValue(from, n)}`,
                            body: [
                                goText`return ${type(to)}{tag: ${tagValue(to, at)}, v${at}: from.v${n}}`,
                            ],
                        };
                    }),
                    'panic("unmatched case")',
                ],
            }));
        }
        return go`${use(name)}(${error})`;
    };

    /** `charList` splits a string at code point boundaries into a list, built last first. */
    const charLists = new Map<string, string>();
    const charList = (result: string): string => {
        const existing = charLists.get(result);
        if (existing) return use(existing);
        const name = packageNames.unique(`char_list_${type(result)}`);
        charLists.set(result, name);
        const nil = tagOf(result, 'nil'),
            cons = tagOf(result, 'cons'),
            cell = variant(result, cons);
        if (!cell.boxed) return unsupported('List cells must be boxed');
        addHelper(name, () => ({
            signature: goText`func ${name}(value string) ${type(result)}`,
            body: [
                // The conversion reads each byte that begins no character as U+FFFD.
                'points := []rune(value)',
                go`out := ${type(result)}{tag: ${tagValue(result, nil)}}`,
                {
                    head: 'for n := len(points) - 1; n >= 0; n--',
                    body: [
                        go`cell := new(${type(cell.layout)})`,
                        go`*cell = ${type(cell.layout)}{item0: points[n], item1: out}`,
                        go`out = ${type(result)}{tag: ${tagValue(result, cons)}, v${cons}: cell}`,
                    ],
                },
                'return out',
            ],
        }));
        return use(name);
    };
    return { converted, charList };
}
