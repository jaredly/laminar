import {
    isIntegerType,
    isNumericType,
    isOrderedType,
    isScalarType,
    isWordType,
} from '../scalars.ts';
import { OPENED, type SemanticType } from './elaborated.ts';
import type { Ty } from './types.ts';
import { isBuiltinTypeName } from './type-names.ts';

/** A parameter index is stable across solver renaming and serialized IR. */
export type Predicate = 'Comparable' | 'Copyable' | 'Droppable' | 'Display' | NumberPredicate;
export type NumberPredicate = 'Numeric' | 'Ordered' | 'Integer' | 'Word';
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
/**
 * Why a closure is restricted. `linear`: it captured a linear value or an owned lens, so it must
 * be called, and cannot be copied. `state`: it captured a `mut` value it may change, so it cannot
 * be copied, though it may be dropped.
 */
export type Capture = 'linear' | 'state';
export type Bound = { predicate: Predicate; parameter: number };
/** Structural facts stay independent of the public equality capability. */
export type Nominal = {
    impossible: boolean;
    required: Set<number>;
    equalityImpossible?: boolean;
    equalityRequired?: Set<number>;
};
type NominalIdentity = { name: string; opaque?: boolean; deriveEq?: { loc: number } };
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
    nominal: ReadonlyMap<string, Nominal>,
    linear: (name: string) => boolean,
    /** Pure mode: no function, however it is held, can be copied. */
    singleUseFunctions = false,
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
            if (singleUseFunctions) return undefined;
            // A closure with state of its own may be dropped, but never copied.
            if (type.capture === 'linear' || (type.capture && predicate === 'Copyable'))
                return undefined;
            return ownership ? [] : undefined;
        case 'needs':
            // A row a union takes as a parameter; no value of it is ever held.
            return [];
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
                const [whole, held] = type.args as [Shape<V> & { tag: 'con' }, Shape<V>];
                if (!ownership) children = [whole];
                else if (held.tag === 'tuple' && !held.items.length) children = [];
                else if (linear(whole.name)) return undefined;
                else children = [held];
                break;
            }
            if (predicate === 'Display') return isScalarType(type.name) ? [] : undefined;
            if (ownership) {
                if (linear(type.name)) return undefined;
                // Structural function containment is independent of equality opt-in.
                if (singleUseFunctions && nominal.get(type.name)?.impossible) return undefined;
                children = type.name === 'Chan' ? [] : type.args;
            } else {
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
        const needed = requirements(predicate, child, nominal, linear, singleUseFunctions);
        if (!needed) return undefined;
        variables.push(...needed);
    }
    return variables;
}

/**
 * Compute two monotone fixed points over the same nominal graph. Structural function
 * containment drives pure-mode ownership; equality additionally seeds non-opted-in opaque
 * types as unavailable. Recursive parameter obligations can only grow in either pass.
 */
export function comparableUnions(
    constructors: readonly { definition: string; type: SemanticType | Ty }[],
    imported: ReadonlyMap<string, Nominal> = new Map(),
    identities: readonly NominalIdentity[] = [],
): Map<string, Nominal> {
    const structural = structuralUnions(
        constructors,
        imported,
        identities.map(({ name }) => ({ name })),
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
    );
    return new Map(
        [...structural].map(([name, s]) => [
            name,
            {
                ...s,
                equalityImpossible: equality.get(name)?.impossible ?? false,
                equalityRequired: equality.get(name)?.required ?? new Set(),
            },
        ]),
    );
}

function structuralUnions(
    constructors: readonly { definition: string; type: SemanticType | Ty }[],
    imported: ReadonlyMap<string, Nominal>,
    identities: readonly NominalIdentity[] = [],
): Map<string, Nominal> {
    const unions = new Map<string, Nominal>(
        [...imported].map(([name, summary]) => [
            name,
            { impossible: summary.impossible, required: new Set(summary.required) },
        ]),
    );
    for (const identity of identities) {
        if (identity.opaque && !identity.deriveEq)
            unions.set(identity.name, { impossible: true, required: new Set() });
        else if (!unions.has(identity.name))
            unions.set(identity.name, { impossible: false, required: new Set() });
    }
    const variants = constructors.flatMap(({ definition, type }) => {
        if (
            !definition.startsWith('constructor/') ||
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
    let changed = true;
    while (changed) {
        changed = false;
        for (const { result, fields } of variants) {
            const summary = unions.get(result.name)!;
            if (summary.impossible) continue;
            for (const field of fields) {
                const needed = requirements<string | number>(
                    'Comparable',
                    field,
                    unions,
                    () => false,
                );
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
    Droppable: ['linear-unconsumed', 'This function may drop the argument, so it cannot be linear'],
    Copyable: ['dup-linear', 'This function may copy the argument, so it cannot be linear'],
};
