// The `compare` of the structural types. Tuples, closed records and closed unions have no `impl`,
// so the compiler writes one definition for each *shape* of them: an arity, a set of field names,
// or a set of tags with their arities. The definition has one type variable for each component and
// asks for the `compare` of each in its `where` clause, so that components resolve as any other
// constraint does.
//
// A shape's source is ordinary Laminar, checked like a bundled library (`bundled-members.ts`). Its
// module id spells the shape, so the definition identity is the same in every module and cache,
// and the definition can be rebuilt from an identity alone.
import { orderModuleId } from './order-library.ts';

/** Field names and tags are in code point order. */
export type OrderShape =
    | { kind: 'tuple'; arity: number }
    | { kind: 'record'; fields: readonly string[] }
    | { kind: 'union'; cases: readonly { name: string; arity: number }[] };

const prefix = `${orderModuleId}/`;

export function orderShapeModuleId(shape: OrderShape): string {
    const spelled =
        shape.kind === 'tuple'
            ? String(shape.arity)
            : shape.kind === 'record'
              ? shape.fields.join(',')
              : shape.cases.map((c) => `${c.name}.${c.arity}`).join(',');
    return `${prefix}${shape.kind}/${spelled}`;
}

/** The shape that `moduleId` spells, if it is the id of a shape's module. */
export function orderShapeOfModule(moduleId: string): OrderShape | undefined {
    if (!moduleId.startsWith(prefix)) return undefined;
    const [kind, spelled = ''] = moduleId.slice(prefix.length).split('/');
    const parts = spelled ? spelled.split(',') : [];
    if (kind === 'tuple') return { kind, arity: Number(spelled) };
    if (kind === 'record') return { kind, fields: parts };
    if (kind === 'union')
        return {
            kind,
            cases: parts.map((part) => {
                const [name, arity] = part.split('.');
                return { name: name!, arity: Number(arity) };
            }),
        };
    return undefined;
}

const count = (length: number): number[] => Array.from({ length }, (_, i) => i);

/** What each entry of the shape's `where` clause orders, in the order of the clause. */
export function orderShapeComponents(shape: OrderShape): string[] {
    switch (shape.kind) {
        case 'tuple':
            return count(shape.arity).map((i) => `item ${i + 1}`);
        case 'record':
            return shape.fields.map((name) => `field \`${name}\``);
        case 'union':
            return shape.cases.flatMap(({ name, arity }) =>
                count(arity).map((i) =>
                    arity === 1
                        ? `the payload of case \`${name}\``
                        : `item ${i + 1} of case \`${name}\``,
                ),
            );
    }
}

/** Compares `x{i}` with `y{i}` for each of `indices`, until one pair is not `Equal`. */
function lexicographic(indices: readonly number[], indent: string): string {
    const [first, ...rest] = indices;
    if (first === undefined) return 'Ordering.Equal';
    const head = `x${first}.compare(y${first})`;
    if (!rest.length) return head;
    const inner = `${indent}    `;
    return `match ${head} {
${inner}Ordering.Equal -> ${lexicographic(rest, inner)}
${inner}other -> other
${indent}}`;
}

/** The signature and the opening line of `compare`, for values of `type`. */
function header(type: string, components: number, left: string, right: string): string {
    const clause = count(components)
        .map((i) => `\n    t${i}.compare : (t${i}, t${i}) => Ordering,`)
        .join('');
    return `compare :: (${type}, ${type}) => Ordering${clause ? ` where [${clause}\n]` : ''}
fn compare(${left}, ${right}) {`;
}

/** The source of the module of `shape`, which defines `compare`. */
export function orderShapeSource(shape: OrderShape): string {
    const components = orderShapeComponents(shape).length;
    const all = count(components);
    if (shape.kind !== 'union') {
        const spell = (item: (i: number) => string) =>
            shape.kind === 'tuple'
                ? `(${all.map(item).join(', ')})`
                : `{${all.map((i) => `${shape.fields[i]}: ${item(i)}`).join(', ')}}`;
        return `${header(
            spell((i) => `t${i}`),
            components,
            spell((i) => `x${i}`),
            spell((i) => `y${i}`),
        )}
    ${lexicographic(all, '    ')}
}
`;
    }
    let next = 0;
    const cases = shape.cases.map(({ name, arity }) => {
        const indices = count(arity).map(() => next++);
        const spell = (item: (i: number) => string) =>
            arity ? `${name}(${indices.map(item).join(', ')})` : name;
        return { indices, spell };
    });
    const type = `[${cases.map((c) => c.spell((i) => `t${i}`)).join(', ')}]`;
    // Where the tags differ, their ranks decide. A `match` of the other value inside each arm
    // of the first would make the definition quadratic in the number of cases.
    const ranked = cases.length > 1;
    const rank = ranked
        ? `rank :: (${type}) => Int
fn rank(value) {
    match value {
${cases.map((c, i) => `        ${c.spell(() => '_')} -> ${i}`).join('\n')}
    }
}

`
        : '';
    const arms = cases.map(
        ({ indices, spell }, i) => `        ${spell((k) => `x${k}`)} -> match right {
            ${spell((k) => `y${k}`)} -> ${lexicographic(indices, '            ')}${
                ranked
                    ? `\n            _ -> if ${i} < rank(right) { Ordering.Less } else { Ordering.Greater }`
                    : ''
            }
        }`,
    );
    return `${rank}${header(type, components, 'left', 'right')}
    match left {
${arms.join('\n')}
    }
}
`;
}
