import {
    CHANNEL,
    FIXED_NAME,
    OPENED,
    REPLACEABLE_NAME,
    type SemanticType,
} from '@/src/core/semantic.ts';
import { reportingName } from '@/src/reporting.ts';
import { constructorsOfType, nominalCase, typeKey, type Schemes } from '@/src/typed-ir/typed-ir.ts';

type Copier = 'share' | 'runtime' | Helper;
type Helper = { name: string; shape?: Shape; fallback?: true };
type Field = { name: string; copier: Copier };
type Case = { tag: string; items: Copier[] };
type Shape =
    | { kind: 'vector'; element: Copier }
    | { kind: 'tuple'; items: Copier[] }
    | { kind: 'record'; fields: Field[] }
    | { kind: 'nominal'; cases: Case[] };

const scalars = new Set(['Bool', 'Char', 'Float', 'Int', 'String', 'U8', 'U32', 'U64', CHANNEL]);
const opaque = new Set([OPENED, FIXED_NAME, REPLACEABLE_NAME]);
const maxDepth = 12;
const q = JSON.stringify;

const nameOf = (plan: Copier): string | undefined =>
    plan === 'share' ? undefined : plan === 'runtime' || plan.fallback ? 'rt.copy' : plan.name;
const copy = (plan: Copier, expression: string): string => {
    const name = nameOf(plan);
    return name === undefined ? expression : `${name}(${expression})`;
};
const helper = (plan: Copier | undefined): plan is Helper => typeof plan === 'object';

/**
 * rt.copy treats any object with a nonempty own items array as a spine. Follow the last
 * item of tagged cases, and of records with a tuple named items, when checking for cycles.
 */
function spineTails(node: Helper): Helper[] {
    const shape = node.shape!;
    switch (shape.kind) {
        case 'nominal':
            return shape.cases.map(({ items }) => items.at(-1)).filter(helper);
        case 'record': {
            const items = shape.fields.find(({ name }) => name === 'items')?.copier;
            const tail =
                helper(items) && items.shape?.kind === 'tuple'
                    ? items.shape.items.at(-1)
                    : undefined;
            return helper(tail) ? [tail] : [];
        }
        default:
            return [];
    }
}

function markMutualSpines(helpers: readonly Helper[]): void {
    const tails = new Map(helpers.map((node) => [node, spineTails(node)]));
    for (const node of helpers) {
        const seen = new Set<Helper>();
        const pending = tails.get(node)!.filter((tail) => tail !== node);
        while (pending.length) {
            const next = pending.pop()!;
            if (next === node) {
                node.fallback = true;
                break;
            }
            if (seen.has(next)) continue;
            seen.add(next);
            pending.push(...tails.get(next)!);
        }
    }
}

/**
 * Reserve all requested root types before asking for a copier or printing declarations.
 * Missing subtrees use rt.copy. In particular, a fresh type encountered beyond the depth
 * bound uses rt.copy at that edge, and can still be planned if requested as a root later.
 */
export function createTsCopiers(
    imports: Schemes,
    reserveName: (key: string, hint: string) => string,
    { javascript = false, closedValues = false } = {},
) {
    const plans = new Map<string, Copier>();
    const helpers: Helper[] = [];
    let checked = false;
    function plan(type: SemanticType, depth = 0): Copier {
        const key = typeKey(type);
        const known = plans.get(key);
        if (known !== undefined) return known;
        if (depth >= maxDepth) return 'runtime';
        const descend = (type: SemanticType) => plan(type, depth + 1);
        const remember = (copier: Copier): Copier => {
            plans.set(key, copier);
            return copier;
        };
        const make = (hint: string, shape: () => Shape): Helper => {
            const copier: Helper = { name: reserveName(key, hint) };
            remember(copier);
            helpers.push(copier);
            checked = false;
            copier.shape = shape();
            return copier;
        };
        switch (type.tag) {
            case 'tuple':
                return type.items.length
                    ? make('copyTuple', () => ({ kind: 'tuple', items: type.items.map(descend) }))
                    : remember('share');
            case 'record':
                return type.rest
                    ? remember('runtime')
                    : make('copyRecord', () => ({
                          kind: 'record',
                          fields: type.fields.map(({ name, type }) => ({
                              name,
                              copier: descend(type),
                          })),
                      }));
            case 'con': {
                if (scalars.has(type.name)) return remember('share');
                // The table's copier preserves lookup evidence, capacity and slot order.
                if (type.name === 'Map' || type.name === 'Set') return remember('runtime');
                if (type.name === 'StringBuilder') return remember('runtime');
                if (opaque.has(type.name)) return remember('runtime');
                if (type.name === 'Vector' && type.args.length === 1)
                    return make('copyVector', () => ({
                        kind: 'vector',
                        element: descend(type.args[0]!),
                    }));
                const cases = constructorsOfType(imports, type.name).map((tag) => ({
                    tag,
                    items: nominalCase(imports, type, tag),
                }));
                if (!cases.length || cases.some(({ items }) => items === undefined))
                    return remember('runtime');
                return make(`copy${reportingName(type.name)}`, () => ({
                    kind: 'nominal',
                    cases: cases.map(({ tag, items }) => ({ tag, items: items!.map(descend) })),
                }));
            }
            default:
                return remember('runtime');
        }
    }
    function checkSpines(): void {
        if (checked) return;
        markMutualSpines(helpers);
        checked = true;
    }
    return {
        reserve(type: SemanticType): void {
            plan(type);
        },
        copier(type: SemanticType): string | undefined {
            checkSpines();
            return nameOf(plans.get(typeKey(type)) ?? 'runtime');
        },
        declarations(): string {
            checkSpines();
            return helpers
                .filter((copier) => !copier.fallback)
                .map((copier) => print(copier, javascript, closedValues))
                .join('\n');
        },
    };
}

function print(node: Helper, javascript: boolean, closedValues: boolean): string {
    const shape = node.shape!;
    const cast = javascript ? '' : ' as T';
    const any = javascript ? '' : ': any';
    const start = javascript
        ? `function ${node.name}(value) {`
        : `function ${node.name}<T>(value: T): T {`;
    const result = (expression: string) => `return ${expression}${cast};`;
    const wrap = (...body: string[]) => [start, ...body, '}'].join('\n');
    const read = `const v${any} = value;`;
    // Laminar closed rows have exactly their declared fields. Raw TypeScript callers can
    // pass wider values, so check the actual own enumerable shape at untrusted boundaries.
    const exact = (count: number, overwritten: string[]): string =>
        [
            `Reflect.ownKeys(v).length === ${count}`,
            ...overwritten.map(
                (field) => `Object.prototype.propertyIsEnumerable.call(v, ${q(field)})`,
            ),
        ].join(' && ');
    const items = (plans: Copier[], source: string): string =>
        `[${plans.map((plan, k) => copy(plan, `${source}[${k}]`)).join(', ')}]`;
    switch (shape.kind) {
        case 'vector': {
            const element = nameOf(shape.element);
            const cloned = element ? `v.items.map(${element})` : 'v.items.slice()';
            return wrap(read, result(`new Vector(${cloned})`));
        }
        case 'tuple':
            return wrap(read, result(items(shape.items, 'v')));
        case 'record': {
            const copied = shape.fields.filter(({ copier }) => nameOf(copier) !== undefined);
            const guard = closedValues
                ? []
                : [
                      'const proto = v == null ? undefined : Object.getPrototypeOf(v);',
                      `if ((proto !== null && proto !== Object.prototype) || !(${exact(
                          shape.fields.length,
                          copied.map(({ name }) => name),
                      )})) return rt.copy(value);`,
                  ];
            const fields = copied.map(
                ({ name, copier }) => `, [${q(name)}]: ${copy(copier, `v[${q(name)}]`)}`,
            );
            return wrap(read, ...guard, result(`{ ...v${fields.join('')} }`));
        }
        case 'nominal': {
            const tag = closedValues
                ? 'v.tag'
                : `v && typeof v === 'object' && (${exact(2, ['tag', 'items'])}) ? v.tag : undefined`;
            const looping = shape.cases.some(({ items }) => items.at(-1) === node);
            if (!looping)
                return wrap(
                    read,
                    `switch (${tag}) {`,
                    ...shape.cases.map(
                        ({ tag, items: plans }) =>
                            `case ${q(tag)}: ${result(`{ ...v, items: ${items(plans, 'v.items')} }`)}`,
                    ),
                    'default: return rt.copy(value);',
                    '}',
                );
            const array = javascript ? '' : ': any[]';
            return wrap(
                `let v${any} = value;`,
                `let root${any};`,
                `let tail${array}${javascript ? '' : ' | undefined'};`,
                'for (;;) {',
                `let items${array};`,
                'let next = false;',
                `switch (${tag}) {`,
                ...shape.cases.map(({ tag, items: plans }) => {
                    const next = plans.at(-1) === node;
                    const payload = next ? plans.slice(0, -1) : plans;
                    return `case ${q(tag)}: items = ${items(payload, 'v.items')}; ${next ? 'next = true; ' : ''}break;`;
                }),
                'default:',
                'if (!tail) return rt.copy(value);',
                'tail.push(rt.copy(v));',
                result('root'),
                '}',
                'const out = { ...v, items };',
                'if (tail) tail.push(out);',
                'else root = out;',
                `if (!next) ${result('root')}`,
                'tail = items;',
                'v = v.items[items.length];',
                '}',
            );
        }
    }
}
