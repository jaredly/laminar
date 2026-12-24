import type { CheckedProgram } from '../modules.ts';
import type { FileItem } from '../frontend/ast.ts';
import type { SourceUnit } from '../sources.ts';
import type { TargetConfig } from '../backend/target.ts';
import { requireImport } from '../runtime-imports.ts';
import {
    createServiceBinding,
    type RuntimeAuthority,
    type ServiceBindingInput,
} from '../runtime-services.ts';
import { isCProfile, isDirectWasmProfile, isReferenceAbi } from '../boundary/types.ts';
import type { BindingFileInput } from '../boundary/types.ts';
import { fail, type LocalPlatform, type PlatformAdapter } from './manifest.ts';
import { nativeDefinition } from '../definition-names.ts';

/** A hosted operation the platform package declares, with where it is written. */
export type HostedOperation = {
    id: string;
    ownerId: string;
    signature: CheckedProgram['hostedDeclarations'][number]['type'];
    loc: { sourceId: string; span: { start: number; end: number } } | undefined;
};

/**
 * The hosted operations of a checked program, and their `Module.name` spellings (what an
 * adapter's `operations` table is keyed by).
 */
export function hostedOperations(
    checked: CheckedProgram,
    platform: LocalPlatform,
): { operations: HostedOperation[]; hostedNames: Map<string, string> } {
    const hostedNames = new Map<string, string>();
    const hostedMarks = new Map<
        string,
        { sourceId: string; span: { start: number; end: number } }
    >();
    for (const [unit, bindings] of checked.bindings) {
        const mark = (items: readonly FileItem[], prefix = '') => {
            for (const item of items) {
                if (item.type === 'impl') mark(item.items, `${prefix}${item.name.text}.`);
                if (item.type === 'decl' && item.hosted) {
                    const name = `${prefix}${item.name.text}`;
                    const id = bindings.values.get(name);
                    if (id) {
                        hostedNames.set(
                            id,
                            name.startsWith(`${unit.typeName}.`)
                                ? name
                                : `${unit.typeName}.${name}`,
                        );
                        hostedMarks.set(id, {
                            sourceId: unit.source.id,
                            span: { start: item.loc, end: item.loc + 1 },
                        });
                    }
                }
            }
        };
        mark(unit.items.filter((i) => i.type !== 'test' && i.type !== 'rejects') as FileItem[]);
    }
    const operations = checked.hostedDeclarations.map((entry) => ({
        id: entry.definition,
        ownerId: platform.id,
        signature: entry.type,
        loc: hostedMarks.get(entry.definition),
    }));
    return { operations, hostedNames };
}

/**
 * The runtime authority of a selection: which hosted operations the compiler implements as
 * services, and the validated service bindings (whose native imports the target must provide).
 */
export function runtimeAuthorityFor(input: {
    config: SourceUnit;
    platform: LocalPlatform;
    adapter: PlatformAdapter;
    target: TargetConfig;
    checked: CheckedProgram;
    operations: readonly HostedOperation[];
    resolvedServices: ReadonlyMap<string, ServiceBindingInput>;
    slots: RuntimeAuthority['slots'];
}): RuntimeAuthority {
    const { config, platform, adapter, checked, operations, resolvedServices } = input;
    return {
        schemaVersion: 1,
        ownerId: platform.id,
        slots: input.slots,
        operations: operations.map((op) => ({
            id: op.id,
            implementation: resolvedServices.has(op.id)
                ? ('service' as const)
                : ('foreign' as const),
        })),
        bindings: [...resolvedServices].map(([id, binding]) => {
            const declaration = checked.hostedDeclarations.find((d) => d.definition === id);
            if (!declaration)
                fail(config, 'runtime-services', `Missing checked runtime operation ${id}`);
            try {
                const service = createServiceBinding(declaration, platform.id, binding);
                requireImport(
                    nativeDefinition(service.behavior.name),
                    isCProfile(adapter.profile)
                        ? 'c'
                        : adapter.profile === 'go-native'
                          ? 'go'
                          : isDirectWasmProfile(adapter.profile)
                            ? 'wasm'
                            : 'ts',
                    input.target,
                );
                return service;
            } catch (error) {
                fail(config, 'runtime-services', String(error));
            }
        }),
    };
}

/**
 * The foreign operation and entry bindings: the entry wrappers resolved in the application
 * root, and, unless the caller supplied a bindings file, the selected adapter's symbol tables
 * as a parsed bindings file. Each hosted operation and each entry must be bound exactly once.
 */
export function deriveBindings(input: {
    root: SourceUnit;
    config: SourceUnit;
    checked: CheckedProgram;
    adapter: PlatformAdapter;
    entryNames: readonly string[];
    foreignOperations: readonly HostedOperation[];
    hostedNames: ReadonlyMap<string, string>;
    bindings: BindingFileInput | undefined;
}): {
    exports: {
        definition: string;
        loc: { sourceId: string; span: { start: number; end: number } };
    }[];
    bindings: BindingFileInput | undefined;
} {
    const { root, config, checked, adapter, entryNames, foreignOperations, hostedNames } = input;
    if (
        (adapter.profile === 'ts-node' ||
            adapter.profile === 'ts-browser' ||
            isDirectWasmProfile(adapter.profile)) &&
        foreignOperations.length &&
        // The reference interface (ABI 3) has no static operations module: the authored host entry
        // constructs the program with `createProgram(operations)`, from wherever it keeps them.
        !isReferenceAbi(adapter.abiVersion ?? 1) &&
        typeof (adapter.assembly as { operations?: unknown } | undefined)?.operations !== 'string'
    )
        fail(
            config,
            'operation-bindings',
            `A ${adapter.profile} adapter with hosted operations must declare its assembly "operations" module`,
        );
    const exports = entryNames.map((name) => {
        const definition = checked.rootScope.values.get(name);
        if (!definition) fail(root, 'missing-entry', `No application root entry ${name}`);
        return { definition, loc: { sourceId: root.id, span: { start: 0, end: 1 } } };
    });
    let bindings = input.bindings;
    if (!bindings) {
        const symbols = adapter.operations ?? {};
        if (
            Object.keys(symbols).length !== foreignOperations.length ||
            foreignOperations.some((op) => !symbols[hostedNames.get(op.id)!])
        )
            fail(
                config,
                'operation-bindings',
                'Selected adapter must implement every hosted operation exactly once',
            );
        const exported = adapter.exports ?? {};
        if (
            Object.keys(exported).length !== entryNames.length ||
            entryNames.some((name) => !exported[name])
        )
            fail(
                config,
                'entry-bindings',
                'Selected adapter must bind every entry wrapper exactly once',
            );
        bindings = {
            kind: 'parsed',
            source: config,
            file: {
                schemaVersion: 1,
                abiVersion: adapter.abiVersion,
                hosted: foreignOperations.map((op) => ({
                    operation: op.id,
                    symbol: symbols[hostedNames.get(op.id)!]!,
                })),
                exports: exports.map((entry, i) => ({
                    definition: entry.definition,
                    symbol: exported[entryNames[i]!]!,
                })),
            },
        };
    }
    return { exports, bindings };
}

/**
 * Canonical identities of the resources the package authorizes for the foreign boundary. This
 * comes only from declarations owned by this platform package, never from a path convention or
 * an adapter symbol. Private resources count: a hosted signature may name one even when
 * application source cannot.
 */
export function authorizedResources(
    checked: CheckedProgram,
    packageSources: readonly SourceUnit[],
): string[] {
    const platformSourceIds = new Set(packageSources.map((source) => source.id));
    const authorized = new Set<string>();
    for (const [unit, analysis] of checked.analyses) {
        if (!platformSourceIds.has(unit.source.id)) continue;
        for (const [identity, definition] of [
            ...analysis.interface.types,
            ...(analysis.interface.implementation?.types ?? []),
        ])
            if (definition.kind === 'nominal' && definition.resource) authorized.add(identity);
    }
    return [...authorized].sort();
}
