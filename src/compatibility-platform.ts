/** Versioned bundled package data. Its bindings use the ordinary checked runtime ABI. */
import { declarationIdentity, definitionIdentity, unitIdentity } from './frontend/identity.ts';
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
export { compatibilityDeclarationSources } from './compatibility-sources.ts';
import {
    compatibilityDeclarationSources,
    compatibilityDualDeclarationSources,
} from './compatibility-sources.ts';
/** The default selection is an immutable compiler input, never inferred from source names. */
export type ResolvedPlatformSelection = {
    readonly kind: 'compatibility' | 'explicit';
    readonly ownerId: string;
    readonly authority: import('./runtime-services.ts').RuntimeAuthority;
    readonly bindings: import('./runtime-services.ts').CompilerServiceBindings;
};
import { builtinEffects } from './runtime-imports.ts';
import {
    serviceScheme,
    serviceForSlot,
    taskServiceSlots,
    createServiceBinding,
} from './runtime-services.ts';
import { importScheme } from './typed-ir/lower-typed.ts';
import { analyzeProgram, MemoryModuleHost } from './modules.ts';
import { platformModuleOptions } from './platform.ts';
import type { Scheme } from './frontend/types.ts';
import { freezeTree } from './frontend/elaborated.ts';

export function compatibilityOperation(name: string): string {
    const effect = builtinEffects[name]?.[0];
    if (!effect) throw Error(`Unknown compatibility operation ${name}`);
    const owner = compatibilityEffectOwners[effect];
    const source = `package/${encodeURIComponent(compatibilityPlatform.id)}/${owner}.lm`;
    return definitionIdentity(unitIdentity(source), declarationIdentity(source, [owner, name]));
}
const selectionTemplates = new Map<boolean, ResolvedPlatformSelection>();
/** Fresh maps per caller; no process-global mutable checking or execution authority. */
export function bundledPlatformSelection(linearTypes = false): ResolvedPlatformSelection {
    const cached = selectionTemplates.get(linearTypes);
    if (cached) return freezePlatformSelection(cached);
    const declarations = checkedBundledDeclarations(linearTypes);
    const bindings = new Map<
        string,
        { scheme: import('./frontend/types.ts').Scheme; definition: string; validated: true }
    >();
    const authority: import('./runtime-services.ts').RuntimeAuthority = {
        schemaVersion: 1,
        ownerId: compatibilityPlatform.id,
        compatibility: true,
        operations: [],
        bindings: [],
        slots: {},
    };
    for (const [name, effects] of Object.entries(builtinEffects)) {
        const definition = compatibilityOperation(name);
        const service = taskServiceSlots.includes(name as any)
            ? serviceForSlot(name as any)
            : `runtime.${name}`;
        const ids = effects.map((e) => compatibilityEffectAliases.get(e)!);
        const scheme = structuredClone(declarations.get(definition)!);
        if (!scheme) throw Error(`Missing bundled hosted declaration ${name}`);
        if (name === 'spawn') scheme.callsOnce = [0];
        bindings.set(name, { scheme, definition, validated: true });
        (authority.bindings as import('./runtime-services.ts').RuntimeServiceBinding[]).push(
            createServiceBinding(importScheme(definition, scheme), compatibilityPlatform.id, {
                service,
                effects: ids,
                version: 1,
            }),
        );
        (authority.operations as { id: string; implementation: 'service' }[]).push({
            id: definition,
            implementation: 'service',
        });
        if (taskServiceSlots.includes(name as any))
            authority.slots[name as import('./runtime-services.ts').TaskServiceSlot] = definition;
    }
    const selected = freezePlatformSelection({
        kind: 'compatibility',
        ownerId: compatibilityPlatform.id,
        authority,
        bindings,
    });
    selectionTemplates.set(linearTypes, selected);
    return selected;
}
/** The same tool-free package checker used by explicit platforms checks all bundled modules.
 * Only immutable declaration templates are cached; selections and maps are fresh per caller. */
const declarationCache = new Map<boolean, ReadonlyMap<string, Scheme>>();
function checkedBundledDeclarations(linearTypes: boolean): ReadonlyMap<string, Scheme> {
    const cached = declarationCache.get(linearTypes);
    if (cached) return cached;
    const sources = linearTypes
        ? compatibilityDualDeclarationSources
        : compatibilityDeclarationSources;
    const options = platformModuleOptions(
        compatibilityPlatform,
        'pf',
        '/laminar/bundled-check',
        new MemoryModuleHost(sources),
    );
    options.mode = linearTypes ? 'dual' : 'pure';
    options.serviceBindings = new Map(
        Object.entries(builtinEffects).map(([name, effects]) => [
            `#runtime/${name}`,
            {
                definition: compatibilityOperation(name),
                scheme: serviceScheme(
                    taskServiceSlots.includes(name as any)
                        ? serviceForSlot(name as any)
                        : `runtime.${name}`,
                    effects.map((e) => compatibilityEffectAliases.get(e)!),
                    linearTypes,
                ),
            },
        ]),
    );
    const checked = analyzeProgram(
        {
            id: 'laminar:bundled-check',
            path: '/laminar/bundled-check/main.lm',
            text: compatibilityPlatform.exposes.map((owner) => `import pf.${owner}`).join('\n'),
        },
        options,
    );
    const declarations = new Map<string, Scheme>();
    for (const analysis of checked.analyses.values())
        for (const value of analysis.interface.values.values())
            if (checked.hostedDeclarations.some((d) => d.definition === value.definition))
                declarations.set(value.definition, value.scheme);
    declarationCache.set(linearTypes, freezeTree(declarations));
    return declarations;
}
export function bundledDeclarationSources(linearTypes = false): Readonly<Record<string, string>> {
    return linearTypes ? compatibilityDualDeclarationSources : compatibilityDeclarationSources;
}

/** A read-only facade also prevents accidental mutation by JavaScript embedding callers. */
export function freezePlatformSelection(
    selection: ResolvedPlatformSelection,
): ResolvedPlatformSelection {
    if (selection.ownerId !== selection.authority.ownerId)
        throw Error('Resolved selection belongs to another platform');
    const entries = new Map(
        [...selection.bindings].map(([name, binding]) => [
            name,
            freezeTree(structuredClone(binding)),
        ]),
    );
    const bindings: import('./runtime-services.ts').CompilerServiceBindings = Object.freeze({
        get size() {
            return entries.size;
        },
        get: (name: string) => entries.get(name),
        has: (name: string) => entries.has(name),
        entries: () => entries.entries(),
        keys: () => entries.keys(),
        values: () => entries.values(),
        [Symbol.iterator]: () => entries[Symbol.iterator](),
        forEach: (
            callback: (
                value: { scheme: Scheme; definition: string; validated?: true },
                key: string,
                map: import('./runtime-services.ts').CompilerServiceBindings,
            ) => void,
            thisArg?: unknown,
        ) => entries.forEach((value, key) => callback.call(thisArg, value, key, bindings)),
    });
    return freezeTree({ ...selection, authority: structuredClone(selection.authority), bindings });
}
