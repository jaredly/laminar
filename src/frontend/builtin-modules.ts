// Public builtin spellings and their existing native identities. Runtime contracts remain
// in builtins.ts, independent of which names the source prelude makes visible.
import { isHostService } from '../host-services.ts';
import { runtimeImports, type RuntimeImport } from '../runtime-imports.ts';
import { builtinTypes } from './builtins.ts';
import { builtinSourceInventory, type BuiltinSourceEntry } from './builtin-table.ts';
import { isBuiltinTypeName, isPreludeTypeName } from './type-names.ts';
import type { Scheme } from './types.ts';
import { unitIdentity } from './identity.ts';
import { nativeDefinition } from '../definition-names.ts';
import { listMemberSpellings } from './list-library.ts';
import { vectorMemberSpellings } from './vector-library.ts';
import { mapMemberSpellings } from './map-library.ts';
import { setMemberSpellings } from './set-library.ts';
import { charMemberSpellings } from './char-library.ts';
import { numberMemberSpellings } from './number-library.ts';
import { walkerMemberSpellings } from './walker-library.ts';
import { orderMemberSpellings } from './order-library.ts';

/** The inventory data lives in `builtin-table.ts`; re-exported here for existing import sites. */
export { builtinSourceInventory, movedBuiltinNames } from './builtin-table.ts';
export type { BuiltinSourceEntry } from './builtin-table.ts';

/** Reject incomplete inventories and aliases that would silently overwrite one another. */
export function validateBuiltinSourceInventory(
    inventory: readonly BuiltinSourceEntry[] = builtinSourceInventory,
    imports: readonly RuntimeImport[] = runtimeImports,
): void {
    const targets = new Set(imports.map((entry) => entry.name));
    const classified = new Set<string>(),
        members = new Set<string>();
    for (const entry of inventory) {
        if (!targets.has(entry.native))
            throw new Error(`Unknown builtin native target: ${entry.native}`);
        if (classified.has(entry.native))
            throw new Error(`Duplicate builtin native classification: ${entry.native}`);
        classified.add(entry.native);
        if (entry.visibility !== 'member') continue;
        if (!isBuiltinTypeName(entry.owner) && !isPreludeTypeName(entry.owner))
            throw new Error(`Unknown builtin member owner: ${entry.owner}`);
        const name = `${entry.owner}.${entry.member}`;
        if (!/^[a-z_][a-zA-Z0-9_]*$/.test(entry.member))
            throw new Error(`Invalid builtin member name: ${name}`);
        if (members.has(name)) throw new Error(`Duplicate builtin member: ${name}`);
        members.add(name);
    }
    for (const target of targets)
        if (!classified.has(target)) throw new Error(`Unclassified builtin native: ${target}`);
}

/**
 * Qualified source bindings, with contracts derived from the same authority as
 * legacy globals. Definition IDs remain native IDs, even when a public spelling changes.
 */
export function builtinMemberBindings(): Map<string, { scheme: Scheme; definition: string }> {
    validateBuiltinSourceInventory();
    const schemes = builtinTypes();
    return new Map(
        builtinSourceInventory.flatMap((entry) =>
            entry.visibility === 'member'
                ? [
                      [
                          `${entry.owner}.${entry.member}`,
                          {
                              scheme: schemes.get(entry.native)!,
                              definition: nativeDefinition(entry.native),
                          },
                      ] as const,
                  ]
                : [],
        ),
    );
}

/** Source prelude: retained globals, protected syntax natives and qualified members. */
export function builtinSourceBindings(): Map<string, { scheme: Scheme; definition: string }> {
    const schemes = builtinTypes();
    return new Map([
        ...builtinSourceInventory.flatMap((entry) =>
            entry.visibility === 'member' ||
            entry.visibility === 'service' ||
            entry.visibility === 'library' ||
            entry.visibility === 'internal' ||
            isHostService(entry.native)
                ? []
                : [
                      [
                          entry.native,
                          {
                              scheme: schemes.get(entry.native)!,
                              definition: nativeDefinition(entry.native),
                          },
                      ] as const,
                  ],
        ),
        ...builtinMemberBindings(),
    ]);
}

/** The natives that only the compiler-supplied module checked as `unitId` sees, by name. */
export function libraryBindings(
    unitId: string,
): Map<string, { scheme: Scheme; definition: string }> {
    const natives = builtinSourceInventory.flatMap((entry) =>
        entry.visibility === 'library' && unitIdentity(entry.module) === unitId
            ? [entry.native]
            : [],
    );
    if (!natives.length) return new Map();
    const schemes = builtinTypes();
    return new Map(
        natives.map((native) => [
            native,
            { scheme: schemes.get(native)!, definition: nativeDefinition(native) },
        ]),
    );
}

let sourceNames: ReadonlySet<string> | undefined;
/**
 * The names `builtinSourceBindings` binds. They do not depend on the language's linear types,
 * and a caller that wants only the names has no use for the contracts, which cost a pass over
 * every runtime import to build.
 */
export function builtinSourceNames(): ReadonlySet<string> {
    sourceNames ??= new Set([
        ...mapMemberSpellings,
        ...setMemberSpellings,
        ...listMemberSpellings,
        ...charMemberSpellings,
        ...numberMemberSpellings,
        ...walkerMemberSpellings,
        ...vectorMemberSpellings,
        ...orderMemberSpellings,
        ...builtinSourceInventory.flatMap((entry) =>
            entry.visibility === 'member'
                ? [`${entry.owner}.${entry.member}`]
                : entry.visibility === 'service' ||
                    entry.visibility === 'library' ||
                    entry.visibility === 'internal' ||
                    isHostService(entry.native)
                  ? []
                  : [entry.native],
        ),
    ]);
    return sourceNames;
}
