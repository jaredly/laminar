// What checked items publish, in the form the item keys of `frontend/item-graph.ts` take
// (docs/plans/aggressive-caching.md, Phase 1). A function publishes its interface hash; a
// type, which has no scheme, publishes its group's key, so a changed declaration changes
// everything that names it.
import type { AnalysisDefinition } from './frontend/elaborated.ts';
import { definitionIdentity } from './frontend/identity.ts';
import { refId, type Publish } from './frontend/item-graph.ts';
import { definitionInterfaceFingerprint } from './hot/fingerprint.ts';

/**
 * `publish` for a file whose definitions are checked, by definition identity (as
 * `definitionIdentity(unitId, name)` makes it). A function that was recovered or has no
 * elaboration publishes nothing, so its group key stands for it, as does a constant's.
 */
export function publishChecked(
    unitId: string,
    definitions: ReadonlyMap<string, AnalysisDefinition>,
): Publish {
    return (group, _key, lookup) => {
        if (group.kind !== 'functions') return undefined;
        const published = new Map<string, string>();
        for (const { defines, constant } of group.members) {
            if (defines?.kind !== 'value' || constant) continue;
            const definition = definitions.get(definitionIdentity(unitId, defines.name));
            const hash =
                definition &&
                definitionInterfaceFingerprint(definition, (name) =>
                    lookup({ kind: 'type', name }),
                );
            if (hash !== undefined) published.set(refId(defines), hash);
        }
        return published;
    };
}
