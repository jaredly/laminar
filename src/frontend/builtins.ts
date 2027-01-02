import {
    Solver,
    NOWHERE,
    con,
    fn,
    plain,
    reads,
    record,
    unionOf,
    mapEffects,
    type Scheme,
    type Ty,
} from './types.ts';
import { freezeChecked } from './elaborated.ts';
import { constructorKey } from './identity.ts';
import type { NominalDefinition } from './nominal.ts';
import { checkConventions, checkReads, runtimeImports } from '../runtime-imports.ts';

/**
 * The contract of one runtime import. Retained builtins add no effect of their own; a
 * runtime-service template adds the effects of the selected platform's declarations.
 */
export function nativeScheme(
    entry: (typeof runtimeImports)[number],
    solver: Solver,
    declaredEffects: readonly string[] = [],
): Scheme {
    const type = entry.signature(solver);
    if (type.tag === 'fn')
        for (const name of declaredEffects) solver.effects.add(type.effects, name, NOWHERE);
    checkConventions(entry, type);
    checkReads(entry, type);
    const scheme = solver.generalize(type);
    numberEffects(scheme);
    if (entry.bounds) scheme.bounds = [...entry.bounds];
    const compares = ['==', '!=', 'assertEqual'].includes(entry.name);
    if (compares) scheme.bounds = [{ predicate: 'Comparable', parameter: 0 }];
    if (['dup', 'array'].includes(entry.name) || compares)
        (scheme.bounds ??= []).push({ predicate: 'Copyable', parameter: 0 });
    if (entry.callsOnce) scheme.callsOnce = [...entry.callsOnce];
    return scheme;
}

let builtins: ReadonlyMap<string, Scheme> | undefined;

/**
 * Native contracts keyed by runtime name, independent of public source spellings. The map is the
 * caller's own; the schemes are shared, so never changed, as they are the same for every check.
 */
export function builtinTypes(): Map<string, Scheme> {
    if (!builtins) {
        const solver = new Solver();
        builtins = new Map(
            runtimeImports.map((entry) => [entry.name, freezeChecked(nativeScheme(entry, solver))]),
        );
    }
    return new Map(builtins);
}

/**
 * Number a scheme's effect variables from -1, so that two builds of the builtins are equal.
 * A use renames them all, and no fresh variable is negative.
 */
function numberEffects(scheme: Scheme): void {
    if (!scheme.effects) return;
    const numbers = new Map(scheme.effects.map((e, i) => [e.id, -1 - i]));
    const at = (id: number) => numbers.get(id) ?? id;
    scheme.body = mapEffects(scheme.body, at);
    scheme.effects = scheme.effects.map((e) => ({
        ...e,
        id: at(e.id),
        includes: e.includes.map(at),
        limits: e.limits.map((limit) => ({ ...limit, vars: limit.vars.map(at) })),
    }));
}

/**
 * The built-in nominal types, as these would declare them:
 * `type List(a) = [nil, cons(a, List(a))]`, `type Option(a) = [Some(a), None]`,
 * `type Result(a, e) = [Ok(a), Err(e)]`, `type Ordering = [Less, Equal, Greater]` and `type Range = {start: Int, end: Int}`, which
 * `start..end` builds.
 * Only `List` may have lowercase cases, and its order is the order of its tags.
 */
export function preludeTypes(): Map<string, NominalDefinition> {
    const nominal = (
        name: string,
        params: readonly string[],
        cases: (elements: readonly Ty[], self: Ty) => [string, Ty[]][],
    ): [string, NominalDefinition] => {
        // A parameter's variable is only ever replaced, never bound, so these will do.
        const elements: Ty[] = params.map((_, id) => ({ tag: 'meta', id })),
            declared = cases(elements, con(name, ...elements));
        return [
            name,
            {
                kind: 'nominal',
                params: [...params],
                quantified: params.map((_, id) => id),
                backing: unionOf(declared.map(([name, args]) => ({ name, args }))),
                cases: declared.map(([name]) => name),
            },
        ];
    };
    return new Map([
        nominal('List', ['a'], (a, list) => [
            ['nil', []],
            ['cons', [a[0]!, list]],
        ]),
        nominal('Option', ['a'], ([a]) => [
            ['Some', [a!]],
            ['None', []],
        ]),
        nominal('Result', ['a', 'e'], ([a, e]) => [
            ['Ok', [a!]],
            ['Err', [e!]],
        ]),
        nominal('Ordering', [], () => [
            ['Less', []],
            ['Equal', []],
            ['Greater', []],
        ]),
        [
            'Range',
            {
                kind: 'nominal',
                params: [],
                quantified: [],
                backing: record([
                    { name: 'start', type: con('Int') },
                    { name: 'end', type: con('Int') },
                ]),
                cases: ['Range'],
                wraps: true,
            },
        ],
    ]);
}

/**
 * The constructors of the built-in types, each by its type and tag, as a declaration of the
 * type would derive them.
 */
export function preludeConstructors(): Map<string, Scheme> {
    return new Map(
        [...preludeTypes()].flatMap(([name, { params, backing, cases, wraps }]) => {
            const solver = new Solver(),
                // The first variables, which are the ones the backing type names.
                elements = params.map(() => solver.fresh()),
                row = backing.tag === 'union' && backing.row;
            const declare = (tag: string, payload: readonly Ty[]): [string, Scheme] => [
                constructorKey(name, tag),
                solver.generalize(fn(payload.map(reads), plain(con(name, ...elements)))),
            ];
            if (wraps) return [declare(name, [backing])];
            return cases.map((tag) => {
                const payload =
                    row && row.tag === 'record' && row.fields.find((f) => f.name === tag)?.type;
                if (!payload || payload.tag !== 'tuple') throw new Error(`No case ${tag}`);
                return declare(tag, payload.items);
            });
        }),
    );
}
