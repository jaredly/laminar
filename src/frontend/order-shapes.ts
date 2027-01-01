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

/** How the generated source compares `x{i}` with `y{i}`. */
export type CompareAt = (index: number) => string;

/** Compares each pair of `indices` in turn, until one is not `Equal`. */
export function lexicographic(
    indices: readonly number[],
    indent: string,
    compare: CompareAt,
): string {
    const [first, ...rest] = indices;
    if (first === undefined) return 'Ordering.Equal';
    if (!rest.length) return compare(first);
    const inner = `${indent}    `;
    return `match ${compare(first)} {
${inner}Ordering.Equal -> ${lexicographic(rest, inner, compare)}
${inner}other -> other
${indent}}`;
}

/**
 * The parts of the order of a union, whose cases are ordered as given: `body` compares `left`
 * with `right`, numbering the payloads of all the cases from 0. With more than one case it
 * calls `rank(right)`, and `rank` is the body of that function of `value`. Where the tags
 * differ, their ranks decide: a `match` of the other value inside each arm of the first would
 * make the definition quadratic in the number of cases.
 */
export function unionOrder(
    cases: readonly { name: string; arity: number }[],
    /** What a constructor is qualified with: `''`, or `Type.`. */
    qualifier: string,
    compare: CompareAt,
): { rank?: string; body: string } {
    let next = 0;
    const spelled = cases.map(({ name, arity }) => {
        const indices = count(arity).map(() => next++);
        const spell = (item: (i: number) => string) =>
            arity ? `${qualifier}${name}(${indices.map(item).join(', ')})` : qualifier + name;
        return { indices, spell };
    });
    const ranked = cases.length > 1;
    const arms = spelled.map(
        ({ indices, spell }, i) => `        ${spell((k) => `x${k}`)} -> match right {
            ${spell((k) => `y${k}`)} -> ${lexicographic(indices, '            ', compare)}${
                ranked
                    ? `\n            _ -> if ${i} < rank(right) { Ordering.Less } else { Ordering.Greater }`
                    : ''
            }
        }`,
    );
    return {
        ...(ranked
            ? {
                  rank: `match value {
${spelled.map((c, i) => `        ${c.spell(() => '_')} -> ${i}`).join('\n')}
    }`,
              }
            : {}),
        body: `match left {
${arms.join('\n')}
    }`,
    };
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
    const compare: CompareAt = (i) => `x${i}.compare(y${i})`;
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
    ${lexicographic(all, '    ', compare)}
}
`;
    }
    let next = 0;
    const type = `[${shape.cases
        .map(({ name, arity }) =>
            arity ? `${name}(${count(arity).map(() => `t${next++}`)})` : name,
        )
        .join(', ')}]`;
    const { rank, body } = unionOrder(shape.cases, '', compare);
    const ranking = rank
        ? `rank :: (${type}) => Int
fn rank(value) {
    ${rank}
}

`
        : '';
    return `${ranking}${header(type, components, 'left', 'right')}
    ${body}
}
`;
}
