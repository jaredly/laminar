import type { Linear } from './ast.ts';

/** A value expression that is not literal data, and why the compiler cannot embed it. */
export type NonLiteral = { node: Linear; reason: string };

/**
 * What a name or a field read means. A `const` value may be another constant, so its caller
 * decides which names are allowed; a field default may not name anything at all.
 */
export type LiteralNames = {
    id: (node: Linear & { type: 'id' }) => string | undefined;
    field: (node: Linear & { type: 'field' }) => string | undefined;
};

const noNames: LiteralNames = {
    id: () => 'this names a value',
    field: () => 'this reads a field',
};

/**
 * Why `value` is not literal data, if it is not: numbers, booleans, characters, strings
 * without interpolation, tuples, records, vectors, lists, tags and constructors of these.
 * A name or field read is whatever `names` says it is.
 */
export function nonLiteral(value: Linear, names: LiteralNames = noNames): NonLiteral | undefined {
    const all = (nodes: readonly Linear[]): NonLiteral | undefined => {
        for (const node of nodes) {
            const found = judge(node);
            if (found) return found;
        }
        return undefined;
    };
    const judge = (n: Linear): NonLiteral | undefined => {
        if (n.type === 'constructor' && n.spread) return { node: n, reason: 'this is a spread' };
        switch (n.type) {
            case 'number':
            case 'bool':
            case 'char':
                return undefined;
            case 'string':
                return n.interp.length
                    ? { node: n, reason: 'this string has interpolation' }
                    : undefined;
            case 'tuple':
            case 'vector':
                return all(n.items);
            case 'record':
                return all(n.fields.map((f) => f.value));
            case 'constructor':
                return all(n.args);
            case 'id': {
                const reason = names.id(n);
                return reason === undefined ? undefined : { node: n, reason };
            }
            case 'field': {
                const reason = names.field(n);
                return reason === undefined ? undefined : { node: n, reason };
            }
            case 'apply': {
                const callee = n.fn.type === 'id' ? n.fn : undefined;
                // `-x` and `not x` are calls of these, which no source can name.
                const operator =
                    n.fn.type === 'op' ||
                    callee?.text === '~-' ||
                    callee?.text === 'not' ||
                    (callee?.invented && callee.text === 'Bool.not');
                return {
                    node: n,
                    reason: operator
                        ? 'this uses an operator'
                        : callee?.invented
                          ? 'this copies with `!`'
                          : 'this is a call',
                };
            }
            case 'update':
                return { node: n, reason: 'this is a spread or a record update' };
            case 'case':
                return { node: n, reason: 'this chooses, with `if`, `match`, `&&` or `||`' };
            case 'fn':
                return { node: n, reason: 'this is a function' };
            case 'need':
                return { node: n, reason: 'this reads a dependency' };
            case 'index':
                return { node: n, reason: 'this reads an element' };
            case 'let':
                return { node: n, reason: 'this is a block of statements' };
            case 'inject':
                return { node: n, reason: 'this has an `inject`' };
            case 'throw':
                return { node: n, reason: 'this is a `throw`' };
            case 'try':
                return { node: n, reason: 'this is a `try`' };
            case 'assign':
                return { node: n, reason: 'this is an assignment' };
            case 'op':
                return { node: n, reason: 'this is an operator' };
        }
    };
    return judge(value);
}
