/** Versioned declaration data for the bundled platform. Runtime calls still use the
 * compatibility-only legacy bridge until the service and entry migration stages. */
import { declarationIdentity } from './frontend/identity.ts';
import type { EffectName } from './effects.ts';
import type { LocalPlatform } from './platform.ts';

export const COMPATIBILITY_PLATFORM_VERSION = 1;
export const compatibilityEffectOwners = {
    Stdout: 'Console',
    Stdin: 'Console',
    FileRead: 'File',
    FileWrite: 'File',
    Network: 'Network',
    Spawn: 'Task',
    Channel: 'Channel',
    Sleep: 'Clock',
    Random: 'Random',
    Heap: 'Runtime',
} as const satisfies Record<EffectName, string>;
export const compatibilityPlatform: LocalPlatform = {
    id: 'laminar:compatibility:v1',
    root: '/laminar/compatibility/v1',
    exposes: [...new Set(Object.values(compatibilityEffectOwners))],
    requirements: [],
    adapters: [],
};
/** Same canonical module/declaration encoding as every selected local package. */
export const compatibilityEffectAliases = new Map(
    Object.entries(compatibilityEffectOwners).map(([name, owner]) => [
        name,
        declarationIdentity(`package/${encodeURIComponent(compatibilityPlatform.id)}/${owner}.lm`, [
            owner,
            name,
        ]),
    ]),
);
/** Host snapshots, independent of physical installation location. */
export const compatibilityDeclarationSources: Readonly<Record<string, string>> = Object.fromEntries(
    compatibilityPlatform.exposes.map((owner) => [
        `${compatibilityPlatform.root}/${owner}.lm`,
        `type ${owner} := {}\nimpl ${owner} {\n${Object.entries(compatibilityEffectOwners)
            .filter(([, module]) => module === owner)
            .map(([name]) => `    effect ${name}`)
            .join('\n')}\n}\n`,
    ]),
);
