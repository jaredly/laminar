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
import { qualifiedName, type LoadedModule, type PlatformPackages } from './packages.ts';
import { declaringPackage, decodeDefinitionIdentity } from '../frontend/identity.ts';
import { nativeDefinition } from '../definition-names.ts';

/** A hosted operation a platform package declares, with where it is written. */
export type HostedOperation = {
    id: string;
    /** The package that declares it, whichever platform is selected. */
    ownerId: string;
    signature: CheckedProgram['hostedDeclarations'][number]['type'];
    loc: { sourceId: string; span: { start: number; end: number } } | undefined;
};

function operationOwner(definition: string): string {
    const owner = declaringPackage(decodeDefinitionIdentity(definition)?.sourceId);
    if (owner === undefined) throw Error(`No platform package declares ${definition}`);
    return owner;
}

/**
 * The hosted operations of a checked program, and the names an adapter's `operations` table is
 * keyed by: `Module.name`, after the package's id if that is not the selected one (`qualifiedName`).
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
                            qualifiedName(
                                operationOwner(id),
                                name.startsWith(`${unit.typeName}.`)
                                    ? name
                                    : `${unit.typeName}.${name}`,
                                platform.id,
                            ),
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
        ownerId: operationOwner(entry.definition),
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
    packages: PlatformPackages;
    adapter: PlatformAdapter;
    target: TargetConfig;
    checked: CheckedProgram;
    operations: readonly HostedOperation[];
    resolvedServices: ReadonlyMap<string, ServiceBindingInput>;
    slots: RuntimeAuthority['slots'];
}): RuntimeAuthority {
    const { config, adapter, checked, operations, resolvedServices } = input;
    const { selected, all } = input.packages;
    const dependencies = all.filter((one) => one !== selected).map((one) => one.id);
    return {
        schemaVersion: 1,
        ownerId: selected.id,
        ...(dependencies.length ? { dependencies } : {}),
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
                const service = createServiceBinding(declaration, operationOwner(id), binding, [
                    selected.id,
                    ...dependencies,
                ]);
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

/** What is wrong with a table that must bind each expected name once, or `undefined`. */
function tableProblem(
    table: Readonly<Record<string, string>>,
    expected: readonly string[],
): string | undefined {
    const known = new Set(expected);
    const list = (label: string, names: string[]) =>
        names.length ? [`${label} ${names.map((name) => `\`${name}\``).join(', ')}`] : [];
    const problems = [
        ...list(
            'missing',
            expected.filter((name) => !Object.hasOwn(table, name) || !table[name]),
        ),
        ...list(
            'unknown',
            Object.keys(table).filter((name) => !known.has(name)),
        ),
        ...list(
            'repeated',
            expected.filter((name, i) => expected.indexOf(name) !== i),
        ),
    ];
    return problems.length ? problems.join('; ') : undefined;
}

/**
 * The foreign operation and entry bindings: the entry wrappers resolved in the application
 * root, and, unless the caller supplied a bindings file, the selected adapter's symbol tables
 * as a parsed bindings file. Each hosted operation of the platform's own and listed modules, and
 * each entry, must be bound exactly once.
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
        const wrongOperations = tableProblem(
            symbols,
            foreignOperations.map((op) => hostedNames.get(op.id)!),
        );
        if (wrongOperations)
            fail(
                config,
                'operation-bindings',
                `Selected adapter must implement every hosted operation exactly once; ${wrongOperations}`,
            );
        const exported = adapter.exports ?? {};
        const wrongEntries = tableProblem(exported, entryNames);
        if (wrongEntries)
            fail(
                config,
                'entry-bindings',
                `Selected adapter must bind every entry wrapper exactly once; ${wrongEntries}`,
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
 * Canonical identities of the resources the platform authorizes for the foreign boundary. This
 * comes only from declarations in its own and its listed modules, never from a path convention or
 * an adapter symbol. Private resources count: a hosted signature may name one even when
 * application source cannot.
 */
export function authorizedResources(
    checked: CheckedProgram,
    declared: readonly LoadedModule[],
): string[] {
    const platformSourceIds = new Set(declared.map(({ source }) => source.id));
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
