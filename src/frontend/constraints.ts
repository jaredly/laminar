import {
    isIntegerType,
    isNumericType,
    isOrderedType,
    isScalarType,
    isWordType,
} from '../scalars.ts';
import {
    OPENED,
    type Capture,
    type NumberPredicate,
    type Predicate,
    type SemanticType,
} from '../core/semantic.ts';
import type { Ty } from './types.ts';
import { isBuiltinTypeName } from './type-names.ts';
import { isConstructor } from '../definition-names.ts';

// The constraint vocabulary lives in core; re-exported here so existing import sites keep
// working.
export type { Bound, Capture, NumberPredicate, Predicate } from '../core/semantic.ts';

const numberPredicates: Record<NumberPredicate, (name: string) => boolean> = {
    Numeric: isNumericType,
    Ordered: isOrderedType,
    Integer: isIntegerType,
    Word: isWordType,
};
/**
 * The predicates only scalar types satisfy. A type nothing else decides is then `Int`, or
 * `U32` if it must be a word.
 */
export const isNumberPredicate = (predicate: Predicate): predicate is NumberPredicate =>
    Object.hasOwn(numberPredicates, predicate);
export const impliesPredicate = (evidence: Predicate, required: Predicate): boolean =>
    evidence === required ||
    (evidence === 'Hashable' &&
        (required === 'Comparable' || required === 'Copyable' || required === 'Droppable'));
/** Structural facts stay independent of the public equality capability. */
export type Nominal = {
    impossible: boolean;
    required: Set<number>;
    equalityImpossible?: boolean;
    equalityRequired?: Set<number>;
    hashImpossible?: boolean;
    hashRequired?: Set<number>;
};
/** What is known of the nominal types in scope, by name. */
export type NominalFacts = { get(name: string): Nominal | undefined };
type NominalIdentity = {
    name: string;
    opaque?: boolean;
    linear?: boolean;
    deriveEq?: { loc: number };
};
type Constructor = { definition: string; type: SemanticType };

// Solver variables have numeric identities; detached IR variables have namespaced strings.
type Shape<V> =
    | { tag: 'meta' | 'rigid' | 'variable'; id: V }
    | { tag: 'fn'; capture?: Capture }
    | { tag: 'tuple'; items: Shape<V>[] }
    | { tag: 'record'; fields: { type: Shape<V> }[]; rest?: Shape<V> }
    | { tag: 'needs' }
    | { tag: 'union'; row: Shape<V> }
    | { tag: 'con'; name: string; args: Shape<V>[] };
/** Return the variable obligations, or undefined when the concrete shape cannot satisfy it. */
export function requirements<V>(
    predicate: Predicate,
    type: Shape<V>,
    nominal: NominalFacts,
    linear: (name: string) => boolean,
): V[] | undefined {
    if (isNumberPredicate(predicate)) {
        if (type.tag === 'meta' || type.tag === 'rigid' || type.tag === 'variable')
            return [type.id];
        const satisfies = numberPredicates[predicate];
        return type.tag === 'con' && satisfies(type.name) ? [] : undefined;
    }
    const ownership = predicate === 'Copyable' || predicate === 'Droppable';
    let children: Shape<V>[];
    switch (type.tag) {
        case 'meta':
        case 'rigid':
        case 'variable':
            return [type.id];
        case 'fn':
            // A closure with state of its own may be dropped, but never copied.
            if (type.capture === 'linear' || (type.capture && predicate === 'Copyable'))
                return undefined;
            return ownership ? [] : undefined;
        case 'needs':
            // A row a union takes as a parameter; no value of it is ever held.
            return predicate === 'Hashable' ? undefined : [];
        case 'tuple':
            children = type.items;
            break;
        case 'record':
            if (predicate === 'Display') return undefined;
            // The remainder is a variable until it is known, so it carries the obligation.
            children = type.fields.map((f) => f.type);
            if (type.rest) children.push(type.rest);
            break;
        case 'union':
            if (predicate === 'Display') return undefined;
            // The row is a record of payloads, or the variable standing for it.
            children = [type.row];
            break;
        case 'con': {
            if (type.name === OPENED) {
                if (predicate === 'Hashable') return undefined;
                const [whole, held] = type.args as [Shape<V> & { tag: 'con' }, Shape<V>];
                if (!ownership) children = [whole];
                else if (held.tag === 'tuple' && !held.items.length) children = [];
                else if (linear(whole.name)) return undefined;
                else children = [held];
                break;
            }
            if (predicate === 'Display') return isScalarType(type.name) ? [] : undefined;
            if (predicate === 'Hashable') {
                if (linear(type.name)) return undefined;
                if (isScalarType(type.name)) return type.name === 'Float' ? undefined : [];
                if (type.name === 'List' || type.name === 'Option' || type.name === 'Result') {
                    children = type.args;
                    break;
                }
                if (isBuiltinTypeName(type.name)) return undefined;
                const summary = nominal.get(type.name);
                if (summary?.hashImpossible !== false) return undefined;
                children = [...summary.hashRequired!].map((index) => type.args[index]!);
            } else if (ownership) {
                if (linear(type.name)) return undefined;
                children = type.name === 'Chan' ? [] : type.args;
            } else {
                if (type.name === 'StringBuilder') return undefined;
                const summary = nominal.get(type.name);
                // Missing nominal metadata is not evidence that a type is transparent.
                if (!summary && !isBuiltinTypeName(type.name)) return undefined;
                if (summary?.equalityImpossible ?? summary?.impossible) return undefined;
                children = summary
                    ? [...(summary.equalityRequired ?? summary.required)].map(
                          (index) => type.args[index]!,
                      )
                    : type.args;
            }
            break;
        }
    }
    const variables: V[] = [];
    for (const child of children) {
        const needed = requirements(predicate, child, nominal, linear);
        if (!needed) return undefined;
        variables.push(...needed);
    }
    return variables;
}

/**
 * Compute the capability fixed points over the same nominal graph. Recursive
 * parameter obligations can only grow.
 * Only the types given are solved for. `known` has the finished facts of any other they hold.
 */
export function comparableUnions(
    constructors: readonly { definition: string; type: SemanticType | Ty }[],
    imported: ReadonlyMap<string, Nominal> = new Map(),
    identities: readonly NominalIdentity[] = [],
    known: NominalFacts['get'] = () => undefined,
): Map<string, Nominal> {
    const structural = structuralUnions(
        constructors,
        imported,
        identities.map(({ name }) => ({ name })),
        (name) => {
            const found = known(name);
            return found && { impossible: found.impossible, required: found.required };
        },
    );
    const equality = structuralUnions(
        constructors,
        new Map(
            [...imported].map(([name, s]) => [
                name,
                {
                    impossible: s.equalityImpossible ?? s.impossible,
                    required: s.equalityRequired ?? s.required,
                },
            ]),
        ),
        identities,
        known,
    );
    const hashFacts = (summary: Nominal | undefined) =>
        summary && {
            impossible: summary.hashImpossible ?? true,
            required: summary.hashRequired ?? new Set<number>(),
        };
    const hash = structuralUnions(
        constructors,
        new Map([...imported].map(([name, summary]) => [name, hashFacts(summary)!])),
        identities,
        (name) => hashFacts(known(name)),
        'Hashable',
    );
    return new Map(
        [...structural].map(([name, s]) => [
            name,
            {
                ...s,
                equalityImpossible: equality.get(name)?.impossible ?? false,
                equalityRequired: equality.get(name)?.required ?? new Set(),
                hashImpossible: hash.get(name)?.impossible ?? true,
                hashRequired: hash.get(name)?.required ?? new Set(),
            },
        ]),
    );
}

function structuralUnions(
    constructors: readonly { definition: string; type: SemanticType | Ty }[],
    imported: ReadonlyMap<string, Nominal>,
    identities: readonly NominalIdentity[],
    known: NominalFacts['get'],
    predicate: 'Comparable' | 'Hashable' = 'Comparable',
): Map<string, Nominal> {
    const unions = new Map<string, Nominal>(
        [...imported].map(([name, summary]) => [
            name,
            { impossible: summary.impossible, required: new Set(summary.required) },
        ]),
    );
    for (const identity of identities) {
        if (
            (identity.opaque && (!identity.deriveEq || predicate === 'Hashable')) ||
            (identity.linear && predicate === 'Hashable')
        )
            unions.set(identity.name, { impossible: true, required: new Set() });
        else if (!unions.has(identity.name))
            unions.set(identity.name, { impossible: false, required: new Set() });
    }
    const variants = constructors.flatMap(({ definition, type }) => {
        if (
            !isConstructor(definition) ||
            type.tag !== 'fn' ||
            type.result.tag !== 'plain' ||
            type.result.value.tag !== 'con'
        )
            return [];
        const result = type.result.value;
        if (!unions.has(result.name))
            unions.set(result.name, { impossible: false, required: new Set() });
        return [{ result, fields: type.args.flatMap((a) => (a.tag === 'plain' ? [a.value] : [])) }];
    });
    const facts: NominalFacts = {
        get: (name) => {
            const summary = unions.get(name) ?? known(name);
            return summary && predicate === 'Hashable'
                ? { ...summary, hashImpossible: summary.impossible, hashRequired: summary.required }
                : summary;
        },
    };
    let changed = true;
    while (changed) {
        changed = false;
        for (const { result, fields } of variants) {
            const summary = unions.get(result.name)!;
            if (summary.impossible) continue;
            for (const field of fields) {
                const needed = requirements<string | number>(predicate, field, facts, () => false);
                if (!needed) {
                    summary.impossible = changed = true;
                    break;
                }
                for (const variable of needed) {
                    const i = result.args.findIndex(
                        (a) => (a.tag === 'variable' || a.tag === 'meta') && a.id === variable,
                    );
                    if (i >= 0 && !summary.required.has(i)) {
                        summary.required.add(i);
                        changed = true;
                    }
                }
            }
        }
    }
    return unions;
}

/** Nominal linear types are identified by their exported constructors. */
export function linearUnions(
    imports: readonly (Constructor & { linearResult?: true })[],
): Set<string> {
    return new Set(
        imports.flatMap(({ linearResult, type }) =>
            linearResult &&
            type.tag === 'fn' &&
            type.result.tag === 'plain' &&
            type.result.value.tag === 'con'
                ? [type.result.value.name]
                : [],
        ),
    );
}

export const predicateErrors: Record<Predicate, [string, string]> = {
    Numeric: ['not-numeric', 'Arithmetic needs an Int, a Float, a U8, a U32 or a U64'],
    Ordered: ['not-ordered', '`<`, `>`, `<=` and `>=` need a number or a Char'],
    Integer: ['not-integer', 'This conversion needs an Int, a U8, a U32 or a U64'],
    Word: ['not-word', 'Bit operations need a U8, a U32 or a U64'],
    Display: [
        'not-displayable',
        'Interpolation requires Display (String, Char, a number, Bool, or a tuple of displayable values)',
    ],
    Comparable: [
        'not-comparable',
        'Equality requires comparable data; opaque types must opt in with `derive eq`, and functions cannot be compared',
    ],
    Hashable: [
        'not-hashable',
        'Hashable requires copyable data built from supported scalar and structural types',
    ],
    Droppable: ['linear-unconsumed', 'This function may drop the argument, so it cannot be linear'],
    Copyable: ['dup-linear', 'This function may copy the argument, so it cannot be linear'],
};
