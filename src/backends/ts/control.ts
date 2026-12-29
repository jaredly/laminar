import type { IRArmPattern, IRPattern, IRScheme } from '@/src/typed-ir/typed-ir.ts';
import { armPatterns, constructorsOfType } from '@/src/typed-ir/typed-ir.ts';
import type { SemanticType } from '@/src/frontend/elaborated.ts';
import type { Expression, Statement } from './syntax.ts';

/** Only unguarded heads can share a switch. Payload tests stay ordered: a tag
 * match alone does not establish that a nested literal pattern will match. */
export function irrefutable(pattern: IRPattern): boolean {
    switch (pattern.kind) {
        case 'bind':
        case 'drop':
        case 'others':
            return true;
        case 'tuple':
            return pattern.items.every(irrefutable);
        case 'record':
            return pattern.fields.every((field) => irrefutable(field.pattern));
        default:
            return false;
    }
}
/** Whether an arm matches every value of its type, which one of its patterns then does. */
const catchesAll = (pattern: IRArmPattern): boolean => armPatterns(pattern).some(irrefutable);
export function matchStatements(
    type: SemanticType,
    imports: readonly IRScheme[],
    arms: { pattern: IRArmPattern; condition: Expression; body: Statement[] }[],
    terminal = true,
    /** The variable that holds the matched value. */
    name = 'matched',
): Statement[] {
    const matched: Expression = { kind: 'verbatim-literal', source: name };
    const trap: Statement = {
        kind: 'throw',
        value: { kind: 'opaque', source: "new LaminarTrap('unmatched-case')" },
    };
    const boolean = type.tag === 'con' && type.name === 'Bool';
    if (boolean && arms.length === 2) {
        const [a, b] = arms;
        if (
            a!.pattern.kind === 'literal' &&
            typeof a!.pattern.value === 'boolean' &&
            (catchesAll(b!.pattern) ||
                (b!.pattern.kind === 'literal' && b!.pattern.value === !a!.pattern.value))
        ) {
            return [
                {
                    kind: 'if',
                    condition: matched,
                    then: a!.pattern.value ? a!.body : b!.body,
                    otherwise: a!.pattern.value ? b!.body : a!.body,
                },
            ];
        }
    }
    const tags =
        type.tag === 'con'
            ? constructorsOfType(imports, type.name)
            : type.tag === 'union' && type.row.tag === 'record' && !type.row.rest
              ? type.row.fields.map((f) => f.name)
              : [];
    const string = type.tag === 'con' && type.name === 'String';
    /** The values that each arm is for. The last arm has none if it takes the rest. */
    const labels: string[][] = [];
    let valid = arms.length > 0 && (string || tags.length > 0);
    for (const [index, arm] of arms.entries()) {
        const label = (p: IRPattern): string | undefined =>
            string && p.kind === 'literal' && typeof p.value === 'string'
                ? p.value
                : !string &&
                    tags.length &&
                    (p.kind === 'constructor' || p.kind === 'variant') &&
                    p.items.every(irrefutable)
                  ? p.name
                  : undefined;
        const found = armPatterns(arm.pattern).map(label);
        if (index === arms.length - 1 && catchesAll(arm.pattern)) {
            labels.push([]);
            continue;
        }
        const own = found.filter((l) => l !== undefined);
        if (own.length < found.length) valid = false;
        labels.push(own);
    }
    const all = labels.flat();
    if (new Set(all).size < all.length) valid = false;
    const exhaustive =
        labels.at(-1)?.length === 0 ||
        (!string && tags.length > 0 && tags.every((tag) => all.includes(tag)));
    if (valid && exhaustive) {
        return [
            {
                kind: 'switch',
                value: string ? matched : { kind: 'member', object: matched, key: 'tag' },
                cases: arms.map((arm, index) => {
                    const [value, ...also] = labels[index]!.map((value): Expression => ({
                        kind: 'literal',
                        value,
                    }));
                    return {
                        value,
                        ...(also.length ? { also } : {}),
                        body: arm.body,
                        terminal,
                    };
                }),
            },
        ];
    }
    // An irrefutable arm terminates ordered matching. No later test may run.
    const chain = (index: number): Statement[] => {
        const arm = arms[index];
        if (!arm) return [trap];
        if (catchesAll(arm.pattern)) return arm.body;
        return [
            { kind: 'if', condition: arm.condition, then: arm.body, otherwise: chain(index + 1) },
        ];
    };
    return chain(0);
}
