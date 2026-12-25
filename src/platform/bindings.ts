import type { CheckedProgram } from '../modules.ts';
import type { FileItem, Id } from '../frontend/ast.ts';
import { SourceRegistry, type SourceUnit } from '../sources.ts';
import { CompileError } from '../core/errors.ts';
import type { Diagnostic } from '../diagnostics.ts';
import type { TargetConfig } from '../backend/target.ts';
import { requireImport } from '../runtime-imports.ts';
import {
    createServiceBinding,
    type RuntimeAuthority,
    type ServiceBindingInput,
} from '../runtime-services.ts';
import { isCProfile, isDirectWasmProfile } from '../boundary/types.ts';
import type { BindingFileInput } from '../boundary/types.ts';
import { backendForProfile, backendLabel, symbolProblem } from '../boundary/bindings.ts';
import { foreignName } from './foreign-names.ts';
import { fail, type PlatformAdapter } from './manifest.ts';
import {
    idSpan,
    type LoadedModule,
    type PlatformPackage,
    type PlatformPackages,
} from './packages.ts';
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

/** How the selected platform's own files spell a hosted operation. */
export type HostedName = {
    name: string;
    /** For another package's operation, the `uses` alias that starts `name`, and the package. */
    alias?: Id;
    ownerId?: string;
};

/**
 * The first `uses` entry of the selected contract that lists a module of another package, and the
 * module's name there: the exposed one, if the platform it is used from renames it.
 */
function usedAs(
    selected: PlatformPackage,
    owner: string,
    module: string,
): { alias: Id; module: string } {
    for (const { entry, listed } of selected.uses.values())
        for (const [name, ref] of listed)
            if (ref.owner.id === owner && ref.name === module)
                return { alias: entry.alias, module: `${entry.alias.text}.${name}` };
    throw Error(`No \`uses\` entry lists ${owner}/${module}`);
}

function operationOwner(definition: string): string {
    const owner = declaringPackage(decodeDefinitionIdentity(definition)?.sourceId);
    if (owner === undefined) throw Error(`No platform package declares ${definition}`);
    return owner;
}

/**
 * The hosted operations of a checked program, and how the selected platform's own files spell
 * them: `Module.name` for its own, and `alias.Module.name` for another package's. The names that a
 * host uses derive from these (`foreignName`).
 */
export function hostedOperations(
    checked: CheckedProgram,
    { selected }: PlatformPackages,
): { operations: HostedOperation[]; hostedNames: Map<string, HostedName> } {
    const hostedNames = new Map<string, HostedName>();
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
                        const module = unit.typeName!;
                        const owner = operationOwner(id);
                        const used =
                            owner === selected.id ? undefined : usedAs(selected, owner, module);
                        const operation = name.startsWith(`${module}.`)
                            ? name.slice(module.length + 1)
                            : name;
                        hostedNames.set(id, {
                            name: `${used?.module ?? module}.${operation}`,
                            ...(used && { alias: used.alias, ownerId: owner }),
                        });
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

/** A hosted operation or entry to bind, with where it is declared. */
type NamedBinding = HostedName & {
    loc: { sourceId: string; span: { start: number; end: number } };
};

/**
 * The foreign symbol of each binding, derived from its Laminar name by `foreignName`. A problem with
 * another package's operation is reported at its alias, which the platform's author can rename.
 */
function foreignSymbols(
    config: SourceUnit,
    checked: CheckedProgram,
    adapter: PlatformAdapter,
    bindings: readonly NamedBinding[],
): string[] {
    const backend = backendForProfile(adapter.profile);
    const language = backendLabel(backend);
    const diagnostics: Diagnostic[] = [];
    const report = (binding: NamedBinding, message: string, related: Diagnostic['related'] = []) =>
        diagnostics.push({
            stage: 'usage',
            code: 'platform/foreign-name',
            message,
            primary: binding.loc,
            related,
            help: [],
        });
    const used = new Map<string, NamedBinding>();
    const symbols = bindings.map((binding) => {
        const { name } = binding;
        const symbol = foreignName(name, adapter.profile);
        if (symbol === undefined) {
            report(
                binding,
                `\`${name}\` has no ${language} name: each part must have a letter or digit and only letters, digits and \`_\`; ${binding.alias ? `\`${binding.ownerId}\` must rename it` : 'rename it'}`,
            );
            return '';
        }
        const problem = symbolProblem(symbol, backend);
        if (problem)
            report(
                binding,
                `The ${language} name of \`${name}\` is \`${symbol}\`, which is ${problem === 'reserved' ? 'reserved' : 'not a valid name there'}; rename ${binding.alias ? `the alias \`${binding.alias.text}\`` : `\`${name}\``}`,
            );
        const previous = used.get(symbol);
        if (previous) {
            // Report the one with an alias to rename. One alias cannot separate its own names.
            const [at, other] = binding.alias ? [binding, previous] : [previous, binding];
            const module = (one: NamedBinding) => one.name.split('.')[1];
            const advice = !at.alias
                ? 'rename one of them'
                : at.alias !== other.alias
                  ? `rename the alias \`${at.alias.text}\``
                  : module(at) !== module(other)
                    ? 'list one of the modules under another alias'
                    : `\`${at.ownerId}\` must rename one of them`;
            const [marked, related] = at.alias ? [at, other] : [binding, previous];
            report(
                marked,
                `\`${previous.name}\` and \`${name}\` have the same ${language} name \`${symbol}\`; ${advice}`,
                [{ ...related.loc, label: `\`${related.name}\` is here` }],
            );
        } else used.set(symbol, binding);
        return symbol;
    });
    if (diagnostics.length)
        throw CompileError.inSources(
            new SourceRegistry([...checked.graph.sources.list(), config]),
            diagnostics,
        );
    return symbols;
}

/**
 * The foreign operation and entry bindings: the entry wrappers resolved in the application
 * root, and, unless the caller supplied a bindings file, a parsed bindings file with the symbol
 * of each entry and of each hosted operation of the platform's own and listed modules, derived
 * from its Laminar name (`foreignName`).
 */
export function deriveBindings(input: {
    root: SourceUnit;
    contract: SourceUnit;
    config: SourceUnit;
    checked: CheckedProgram;
    adapter: PlatformAdapter;
    entryNames: readonly string[];
    /** The names foreign entry symbols derive from, parallel to `entryNames`. */
    publicEntryNames: readonly string[];
    foreignOperations: readonly HostedOperation[];
    hostedNames: ReadonlyMap<string, HostedName>;
    bindings: BindingFileInput | undefined;
}): {
    exports: {
        definition: string;
        loc: { sourceId: string; span: { start: number; end: number } };
    }[];
    bindings: BindingFileInput | undefined;
} {
    const { root, contract, config, checked, adapter, entryNames } = input;
    const { foreignOperations, hostedNames } = input;
    const exports = entryNames.map((name) => {
        const definition = checked.rootScope.values.get(name);
        if (!definition) fail(root, 'missing-entry', `No application root entry ${name}`);
        return { definition, loc: { sourceId: root.id, span: { start: 0, end: 1 } } };
    });
    let bindings = input.bindings;
    if (!bindings) {
        const symbols = foreignSymbols(config, checked, adapter, [
            ...foreignOperations.map((op) => {
                const named = hostedNames.get(op.id)!;
                const { alias } = named;
                return {
                    ...named,
                    loc: alias ? { sourceId: contract.id, span: idSpan(alias) } : op.loc!,
                };
            }),
            ...input.publicEntryNames.map((name) => ({
                name,
                loc: { sourceId: config.id, span: { start: 0, end: 1 } },
            })),
        ]);
        bindings = {
            kind: 'parsed',
            source: config,
            file: {
                schemaVersion: 1,
                abiVersion: adapter.abiVersion,
                hosted: foreignOperations.map((op, i) => ({
                    operation: op.id,
                    symbol: symbols[i]!,
                })),
                exports: exports.map((entry, i) => ({
                    definition: entry.definition,
                    symbol: symbols[foreignOperations.length + i]!,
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
