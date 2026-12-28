import type { SemanticType } from '../frontend/elaborated.ts';
import type { SpecializedProgram } from '../specialize/specialize.ts';
import { mapSemantic, ownershipKey, typeKey } from '../typed-ir/typed-ir.ts';

export type FunctionType = SemanticType & { tag: 'fn' };

/** A function type in what a host shares with the program (`SpecializedProgram.published`). */
export type BoundaryFunction = {
    type: FunctionType;
    /**
     * The host calls functions of the type and makes them. It does neither with one that an opaque
     * type hides, which it only holds, so that one keeps rules that a boundary would refuse.
     */
    crosses: boolean;
};

/** What a declared type holds, by its parameters. */
type Definition = {
    name: string;
    parameters: readonly string[];
    fields: readonly { type: SemanticType }[];
};

/** Tells apart types that a host calls differently, which `typeKey` alone does not. */
const calledKey = (type: SemanticType): string => `${typeKey(type)}\0${ownershipKey(type)}`;

/**
 * Every function type that a published type reaches, once each, also through the parameters and
 * results of others. No instruction of the program says that the host calls these, so the analysis
 * lists a call of each, like those that natives make (`nativeCallbacks`).
 */
export function boundaryFunctions(
    source: Pick<SpecializedProgram, 'published' | 'generic'>,
    definitions: readonly Definition[],
): BoundaryFunction[] {
    if (!source.published) return [];
    const found = new Map<string, BoundaryFunction>();
    const byName = new Map(definitions.map((d) => [d.name, d]));
    const opaque = new Set(source.generic.nominalTypes?.filter((t) => t.opaque).map((t) => t.name));
    const seen = { shown: new Set<string>(), hidden: new Set<string>() };
    const visit = (type: SemanticType, hidden: boolean): void => {
        if (type.tag === 'tuple') return type.items.forEach((item) => visit(item, hidden));
        if (type.tag !== 'con' && type.tag !== 'fn') return;
        const key = calledKey(type);
        const visited = hidden ? seen.hidden : seen.shown;
        if (visited.has(key)) return;
        visited.add(key);
        if (type.tag === 'fn') {
            if (!hidden || !found.has(key)) found.set(key, { type, crosses: !hidden });
            if (hidden) return;
            for (const flow of [...type.args, type.result])
                visit(flow.tag === 'flow' ? flow.read : flow.value, false);
            return;
        }
        const definition = byName.get(type.name);
        if (!definition) return;
        const held = new Map(definition.parameters.map((p, n) => [p, type.args[n]!]));
        for (const field of definition.fields)
            visit(
                mapSemantic(field.type, (p) => held.get(p)),
                hidden || opaque.has(type.name),
            );
    };
    source.published.forEach((type) => visit(type, false));
    return [...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, entry]) => entry);
}
