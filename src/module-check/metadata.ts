// The metadata of every module checked or supplied so far. It gives no source spelling to the types
// it holds: a dependency's private implementation never enters an importer scope. It is built with
// mutable maps, and handed on as read-only ones.
import type { IRScheme } from '../core/ir-scheme.ts';
import { structuralEqual } from '../structural-equal.ts';
import type { CheckedInterface } from '../frontend/check.ts';
import type { TypeDefinition } from '../frontend/infer.ts';
import type { Scheme } from '../frontend/types.ts';

export type ProgramMetadata = {
    values: Map<string, { scheme: Scheme; definition: string }>;
    types: Map<string, TypeDefinition>;
    constructors: Map<string, Scheme>;
    implementation: {
        types: Map<string, TypeDefinition>;
        constructors: Map<string, Scheme>;
    };
};

/** The same metadata, for what only reads it. */
export type KnownMetadata = {
    readonly values: CheckedInterface['values'];
    readonly types: CheckedInterface['types'];
    readonly constructors: CheckedInterface['constructors'];
    readonly implementation: Readonly<NonNullable<CheckedInterface['implementation']>>;
};

/** Adds the type and constructor tables of one interface, public and compiler-only. */
export function addInterface(metadata: ProgramMetadata, checked: CheckedInterface): void {
    for (const [name, value] of checked.types) metadata.types.set(name, value);
    for (const [name, value] of checked.constructors) metadata.constructors.set(name, value);
    for (const [name, value] of checked.implementation?.types ?? [])
        metadata.implementation.types.set(name, value);
    for (const [name, value] of checked.implementation?.constructors ?? [])
        metadata.implementation.constructors.set(name, value);
}

/**
 * Adds the IR imports of a unit, or of a test, to `into`. A service template yields to an
 * earlier import of its definition, and two other imports of one definition must be equal.
 */
export function mergeImports(
    into: Map<string, IRScheme>,
    entries: readonly IRScheme[],
    context: 'IR' | 'test IR',
): void {
    for (const entry of entries) {
        const previous = into.get(entry.definition);
        if (entry.serviceTemplate && previous) continue;
        if (
            previous &&
            !previous.serviceTemplate &&
            !entry.serviceTemplate &&
            !structuralEqual(previous, entry)
        )
            throw Error(`Inconsistent ${context} import ${entry.definition}`);
        into.set(entry.definition, entry);
    }
}
