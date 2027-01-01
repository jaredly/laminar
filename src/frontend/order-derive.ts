// `derive ord`: the `compare` member of a nominal type, written as the Laminar definition one
// would write by hand. Cases and record fields are ordered as the type declares them.
//
// Each component is compared with `Ordering.of`, which takes any ordered type: a dot call on a
// tuple or a record would mean a field. The definition asks, in its `where` clause, for the
// `compare` of each type parameter that the backing mentions.
import type { Decl, Id, Linear, Loc, Type, TypeDecl } from './ast.ts';
import { lexicographic, unionOrder, type CompareAt } from './order-shapes.ts';
import { parseSource } from '../parse.ts';

export type DerivedOrd = { signature: Decl; fn: Linear & { type: 'fn' } };

const count = (length: number): number[] => Array.from({ length }, (_, i) => i);

/** Every type name written in `type`. */
function mentioned(type: unknown, found: Set<string>): Set<string> {
    if (!type || typeof type !== 'object') return found;
    if ((type as Type).type === 'id') found.add((type as Id).text);
    else for (const child of Object.values(type)) mentioned(child, found);
    return found;
}

/**
 * The body of `compare` for `backing`, the patterns of its two parameters, and what each
 * component that is compared is, in the order of their numbers.
 */
function definition(
    name: string,
    backing: Type,
    compare: CompareAt,
): { left: string; right: string; body: string; components: string[] } | { error: string } {
    const of = `of \`${name}\``;
    if (backing.type === 'union') {
        if (backing.rest) return { error: '`derive ord` needs every case to be written out' };
        const cases = backing.cases.map((c) => ({ name: c.name, arity: c.args.length }));
        const components = cases.flatMap(({ name: tag, arity }) =>
            count(arity).map((i) =>
                arity === 1
                    ? `the payload of case \`${tag}\` ${of}`
                    : `item ${i + 1} of case \`${tag}\` ${of}`,
            ),
        );
        if (!cases.length) return { left: '_', right: '_', body: 'Ordering.Equal', components };
        const { rank, body } = unionOrder(cases, `${name}.`, compare);
        return {
            left: 'left',
            right: 'right',
            body: rank
                ? `fn rank(value) {
        ${rank}
    }
    ${body}`
                : body,
            components,
        };
    }
    if (backing.type === 'record' && backing.rest)
        return { error: '`derive ord` needs every field to be written out' };
    const components =
        backing.type === 'record'
            ? backing.fields.map((field) => `field \`${field.name}\` ${of}`)
            : backing.type === 'tuple'
              ? backing.items.map((_, i) => `item ${i + 1} ${of}`)
              : [`what \`${name}\` wraps`];
    const all = count(components.length);
    const pattern = (item: (i: number) => string) => {
        if (!all.length) return '_';
        if (backing.type === 'record')
            return `${name}.{${all.map((i) => `${backing.fields[i]!.name}: ${item(i)}`).join(', ')}}`;
        return `${name}.(${all.map(item).join(', ')})`;
    };
    return {
        left: pattern((i) => `x${i}`),
        right: pattern((i) => `y${i}`),
        body: lexicographic(all, '    ', compare),
        components,
    };
}

/** `tree` with every position at `at`, and each placeholder replaced by what it stands for. */
function place<T>(tree: T, at: { loc: Loc; end: Loc }, uses: ReadonlyMap<string, string>): T {
    if (Array.isArray(tree)) return tree.map((one) => place(one, at, uses)) as T;
    if (!tree || typeof tree !== 'object') return tree;
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(tree))
        copy[key] = key === 'loc' ? at.loc : key === 'end' ? at.end : place(child, at, uses);
    const component = copy.type === 'id' ? uses.get(copy.text as string) : undefined;
    if (component !== undefined) {
        copy.text = 'Ordering.of';
        copy.componentOf = component;
    }
    return copy as T;
}

/**
 * The signature and function of the derived `compare` of `declared`, under its plain names,
 * which are to be read in the scope of its `impl`. Every position is `at`, the `derive`, which
 * is where anything wrong with the definition is reported.
 */
export function deriveOrd(
    declared: TypeDecl & { type: 'nominal' },
    at: { loc: Loc; end: Loc },
): DerivedOrd | { error: string } {
    const name = declared.name.text;
    // Unlikely as the name of a field, a case or a type, which are all that is written beside it.
    const placeholder = (i: number) => `ordering__${i}`;
    const made = definition(name, declared.backing, (i) => `${placeholder(i)}(x${i}, y${i})`);
    if ('error' in made) return made;
    const parameters = declared.args?.map((a) => a.text) ?? [];
    const type = parameters.length ? `${name}(${parameters.join(', ')})` : name;
    const used = mentioned(declared.backing, new Set());
    const clause = parameters
        .filter((p) => used.has(p))
        .map((p) => `\n    ${p}.compare : (${p}, ${p}) => Ordering,`)
        .join('');
    const source = `compare :: (${type}, ${type}) => Ordering${clause ? ` where [${clause}\n]` : ''}
fn compare(${made.left}, ${made.right}) {
    ${made.body}
}
`;
    const parsed = parseSource(source);
    const [signature, fn] = parsed.items.map((item) =>
        item.kind === 'valid' ? item.value : undefined,
    );
    if (parsed.diagnostics.length || signature?.type !== 'decl' || fn?.type !== 'fn')
        throw new Error(`The compiler failed to parse a derived \`compare\`:\n${source}`);
    const uses = new Map(made.components.map((component, i) => [placeholder(i), component]));
    return {
        signature: place(signature, at, uses),
        fn: { ...place(fn, at, uses), derivedOrd: true },
    };
}
