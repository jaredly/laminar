import type { IRPattern, IRScheme } from '@/src/typed-ir/typed-ir.ts';
import { constructorsOfType } from '@/src/typed-ir/typed-ir.ts';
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
export function matchStatements(
    type: SemanticType,
    imports: readonly IRScheme[],
    arms: { pattern: IRPattern; condition: Expression; body: Statement[] }[],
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
            (irrefutable(b!.pattern) ||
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
    const labels: (string | undefined)[] = [];
    let valid = arms.length > 0 && (string || tags.length > 0);
    for (const [index, arm] of arms.entries()) {
        const p = arm.pattern;
        const label =
            string && p.kind === 'literal' && typeof p.value === 'string'
                ? p.value
                : !string &&
                    tags.length &&
                    (p.kind === 'constructor' || p.kind === 'variant') &&
                    p.items.every(irrefutable)
                  ? p.name
                  : undefined;
        if (label === undefined && !(index === arms.length - 1 && irrefutable(p))) valid = false;
        if (label !== undefined && labels.includes(label)) valid = false;
        labels.push(label);
    }
    const exhaustive =
        labels.at(-1) === undefined ||
        (!string && tags.length > 0 && tags.every((tag) => labels.includes(tag)));
    if (valid && exhaustive) {
        return [
            {
                kind: 'switch',
                value: string ? matched : { kind: 'member', object: matched, key: 'tag' },
                cases: arms.map((arm, index) => ({
                    value:
                        labels[index] === undefined
                            ? undefined
                            : { kind: 'literal', value: labels[index]! },
                    body: arm.body,
                    terminal,
                })),
            },
        ];
    }
    // An irrefutable arm terminates ordered matching. No later test may run.
    const chain = (index: number): Statement[] => {
        const arm = arms[index];
        if (!arm) return [trap];
        if (irrefutable(arm.pattern)) return arm.body;
        return [
            { kind: 'if', condition: arm.condition, then: arm.body, otherwise: chain(index + 1) },
        ];
    };
    return chain(0);
}
