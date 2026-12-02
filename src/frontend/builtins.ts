import { Solver, con, fn, plain, reads, unionOf, type Scheme, type Ty } from './types.ts';
import { constructorKey, type NominalDefinition } from './infer.ts';
import { checkConventions, checkReads, runtimeImports } from '../runtime-imports.ts';

/** Native contracts keyed by runtime name, independent of public source spellings. */
export function builtinTypes(linearTypes = false): Map<string, Scheme> {
    const s = new Solver(),
        result = new Map<string, Scheme>();
    for (const entry of runtimeImports) {
        const type = entry.signature(s);
        checkConventions(entry, type);
        checkReads(entry, type);
        const scheme = s.generalize(type, []);
        if (entry.bound) scheme.bounds = [{ predicate: entry.bound, parameter: 0 }];
        const compares = ['==', '!=', 'assertEqual'].includes(entry.name);
        if (compares) scheme.bounds = [{ predicate: 'Comparable', parameter: 0 }];
        // `dup` and `array` copy in either language. Pure comparison consumes its operands.
        if (['dup', 'array'].includes(entry.name) || (linearTypes && compares))
            (scheme.bounds ??= []).push({ predicate: 'Copyable', parameter: 0 });
        result.set(entry.name, scheme);
    }
    return result;
}

/**
 * The built-in `:=` types, as these would declare them:
 * `type List(a) := [nil, cons(a, List(a))]` and `type Option(a) := [Some(a), None]`.
 * Only `List` may have lowercase cases, and its order is the order of its tags.
 */
export function preludeTypes(): Map<string, NominalDefinition> {
    const nominal = (
        name: string,
        cases: (element: Ty, self: Ty) => [string, Ty[]][],
    ): [string, NominalDefinition] => {
        // The parameter's variable is only ever replaced, never bound, so any will do.
        const element: Ty = { tag: 'meta', id: 0 },
            declared = cases(element, con(name, element));
        return [
            name,
            {
                kind: 'nominal',
                params: ['a'],
                quantified: [0],
                backing: unionOf(declared.map(([name, args]) => ({ name, args }))),
                cases: declared.map(([name]) => name),
            },
        ];
    };
    return new Map([
        nominal('List', (a, list) => [
            ['nil', []],
            ['cons', [a, list]],
        ]),
        nominal('Option', (a) => [
            ['Some', [a]],
            ['None', []],
        ]),
    ]);
}

/**
 * The constructors of the built-in types, each by its type and tag, as a declaration of the
 * type would derive them.
 */
export function preludeConstructors(): Map<string, Scheme> {
    return new Map(
        [...preludeTypes()].flatMap(([name, { backing, cases }]) => {
            const solver = new Solver(),
                // The first variable, which is the one the backing type names.
                element = solver.fresh(),
                row = backing.tag === 'union' && backing.row;
            return cases.map((tag): [string, Scheme] => {
                const payload =
                    row && row.tag === 'record' && row.fields.find((f) => f.name === tag)?.type;
                if (!payload || payload.tag !== 'tuple') throw new Error(`No case ${tag}`);
                const made = fn(payload.items.map(reads), plain(con(name, element)));
                return [constructorKey(name, tag), solver.generalize(made, [])];
            });
        }),
    );
}
