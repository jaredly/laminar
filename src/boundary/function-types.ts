// What a function type says about its calls, made self-contained for the reference interface.
//
// Checked types write effects as sets that refer to one another by ids local to one published
// signature (`SemanticEffects`), and `typeKey` ignores them along with a function's kind and the
// ownership of its positions. The boundary needs both: a function's own complete effect list,
// and an identity that tells apart any two function types with different calling conventions.
import type { SemanticEffects, SemanticFlow, SemanticType } from '../frontend/elaborated.ts';
import { typeKey } from '../typed-ir/typed-ir.ts';
import { child, key, type KeyPart } from '../keys.ts';
import { compareCodePoints } from '../core/text.ts';

type FunctionType = SemanticType & { tag: 'fn' };

/**
 * Where a type stands in the signature. `result`: the producer decides what a function there
 * performs, so the effects listed are all of them. `parameter`: whoever calls the signature
 * decides, so only a stated bound closes the set. `both`: storage that is read and written.
 */
export type Variance = 'result' | 'parameter' | 'both';

export const flipVariance = (variance: Variance): Variance =>
    variance === 'both' ? 'both' : variance === 'result' ? 'parameter' : 'result';

const sortedNames = (names: Iterable<string>): string[] =>
    [...new Set(names)].sort(compareCodePoints);

/**
 * Rewrite every effect set of `signature` in terms of effect names alone, so that a function type
 * means the same wherever it is copied (into a nominal's payload, or another signature's graph):
 *
 * - a closed set lists its names, with a matching `limits` when the signature states a bound;
 * - an open one (it can reach an effect parameter nothing bounds) keeps a nonempty `includes`.
 *
 * An absent set is left absent. `functionEffects` reads the result.
 */
export function closeEffects(signature: FunctionType): FunctionType {
    const sets = new Map<string, SemanticEffects>();
    /** Sets a caller of the signature may choose. */
    const chosen = new Set<string>();
    const collectFlow = (flow: SemanticFlow, variance: Variance): void => {
        if (flow.tag === 'plain') return collect(flow.value, variance);
        if (flow.effects) add(flow.effects, variance);
        collect(flow.read, 'both');
        collect(flow.write, 'both');
    };
    const add = (effects: SemanticEffects, variance: Variance): void => {
        sets.set(effects.id, effects);
        if (variance !== 'result') chosen.add(effects.id);
    };
    const collect = (type: SemanticType, variance: Variance): void => {
        switch (type.tag) {
            case 'variable':
                return;
            case 'con':
                return type.args.forEach((arg) => collect(arg, variance));
            case 'tuple':
                return type.items.forEach((item) => collect(item, variance));
            case 'record':
                return type.fields.forEach((field) => collect(field.type, variance));
            case 'union':
                return collect(type.row, variance);
            case 'needs':
                return type.entries.forEach((entry) => collect(entry.type, variance));
            case 'fn':
                if (type.effects) add(type.effects, variance);
                if (type.throws) collect(type.throws, variance);
                if (type.needs) collect(type.needs, flipVariance(variance));
                type.args.forEach((arg) => collectFlow(arg, flipVariance(variance)));
                collectFlow(type.result, variance);
        }
    };
    collect(signature, 'result');

    type Closed = { names: string[]; bounded: boolean };
    /** Everything the set can hold, or undefined when it is open. */
    const close = (id: string, open: readonly string[]): Closed | undefined => {
        const set = sets.get(id);
        if (!set || open.includes(id)) return undefined;
        const inside = [...open, id];
        const union = (names: readonly string[], ids: readonly string[]) => {
            const parts = ids.map((other) => close(other, inside));
            return parts.some((part) => !part)
                ? undefined
                : new Set([...names, ...parts.flatMap((part) => part!.names)]);
        };
        // Every limit holds, so the bound is what all the closed ones allow.
        const limits = (set.limits ?? []).flatMap((limit) => union(limit.names, limit.vars) ?? []);
        if (limits.length) {
            const allowed = [...limits[0]!].filter((name) => limits.every((l) => l.has(name)));
            return { names: sortedNames([...set.names, ...allowed]), bounded: true };
        }
        if (chosen.has(id)) return undefined;
        // A set already being closed adds nothing new to one that includes it.
        const names = union(
            set.names,
            set.includes.filter((other) => !inside.includes(other)),
        );
        return names && { names: sortedNames(names), bounded: false };
    };
    const closed = (effects: SemanticEffects): SemanticEffects => {
        const set = close(effects.id, []);
        return set
            ? {
                  id: effects.id,
                  names: set.names,
                  includes: [],
                  ...(set.bounded ? { limits: [{ names: set.names, vars: [] }] } : {}),
              }
            : { id: effects.id, names: [...effects.names], includes: [effects.id] };
    };
    const rewriteFlow = (flow: SemanticFlow): SemanticFlow =>
        flow.tag === 'plain'
            ? { ...flow, value: rewrite(flow.value) }
            : {
                  ...flow,
                  read: rewrite(flow.read),
                  write: rewrite(flow.write),
                  ...(flow.effects ? { effects: closed(flow.effects) } : {}),
              };
    const rewrite = (type: SemanticType): SemanticType => {
        switch (type.tag) {
            case 'variable':
                return type;
            case 'con':
                return { ...type, args: type.args.map(rewrite) };
            case 'tuple':
                return { ...type, items: type.items.map(rewrite) };
            case 'record':
                return {
                    ...type,
                    fields: type.fields.map((f) => ({ name: f.name, type: rewrite(f.type) })),
                };
            case 'union':
                return { ...type, row: rewrite(type.row) };
            case 'needs':
                return {
                    ...type,
                    entries: type.entries.map((e) => ({ name: e.name, type: rewrite(e.type) })),
                };
            case 'fn':
                return {
                    ...type,
                    args: type.args.map(rewriteFlow),
                    result: rewriteFlow(type.result),
                    ...(type.needs ? { needs: rewrite(type.needs) } : {}),
                    ...(type.throws ? { throws: rewrite(type.throws) } : {}),
                    ...(type.effects ? { effects: closed(type.effects) } : {}),
                };
        }
    };
    return rewrite(signature) as FunctionType;
}

/**
 * The complete effects of a function type from `closeEffects`, or from a nominal's declaration
 * (which must state them, and has no effect parameters). Undefined when the row is open: it
 * includes something unbounded, or it is a parameter's and nothing limits what may be passed.
 */
export function functionEffects(
    type: FunctionType,
    variance: Variance,
): readonly string[] | undefined {
    const effects = type.effects;
    if (effects?.includes.length) return undefined;
    if (variance !== 'result' && !effects?.limits?.length) return undefined;
    return sortedNames(effects?.names ?? []);
}

export function mentionsFunction(type: SemanticType): boolean {
    switch (type.tag) {
        case 'fn':
            return true;
        case 'variable':
            return false;
        case 'con':
            return type.args.some(mentionsFunction);
        case 'tuple':
            return type.items.some(mentionsFunction);
        case 'record':
            return type.fields.some((field) => mentionsFunction(field.type));
        case 'union':
            return mentionsFunction(type.row);
        case 'needs':
            return type.entries.some((entry) => mentionsFunction(entry.type));
    }
}

/**
 * `typeKey`, but two function types share a key only when they have one calling convention: kind,
 * effects and the ownership of every position count. It equals `typeKey` for a type that holds no
 * function, so no existing identity moves. Expects types from `closeEffects`.
 */
export function boundaryTypeKey(type: SemanticType): string {
    if (!mentionsFunction(type)) return typeKey(type);
    const position = (flow: SemanticFlow): KeyPart =>
        flow.tag === 'plain'
            ? child(key('plain', flow.mode ?? 'owned', child(boundaryTypeKey(flow.value))))
            : child(
                  key(
                      'lens',
                      `lens-${flow.lensMode ?? 'write'}`,
                      child(boundaryTypeKey(flow.read)),
                      child(boundaryTypeKey(flow.write)),
                  ),
              );
    switch (type.tag) {
        case 'con':
            return key('con', type.name, ...type.args.map((arg) => child(boundaryTypeKey(arg))));
        case 'tuple':
            return key('tuple', ...type.items.map((item) => child(boundaryTypeKey(item))));
        case 'record':
            return key(
                'record',
                ...type.fields.flatMap((field) => [field.name, child(boundaryTypeKey(field.type))]),
                type.rest ? child(boundaryTypeKey(type.rest)) : null,
            );
        case 'union':
            return key('union', child(boundaryTypeKey(type.row)));
        case 'fn':
            return key(
                'fn',
                type.capture ?? null,
                child(key('effects', ...sortedNames(type.effects?.names ?? []))),
                child(key('args', ...type.args.map(position))),
                position(type.result),
                type.needs ? child(boundaryTypeKey(type.needs)) : null,
                type.throws ? child(boundaryTypeKey(type.throws)) : null,
                ...(type.released ? [child(key('released', ...type.released))] : []),
            );
        default:
            return typeKey(type);
    }
}
