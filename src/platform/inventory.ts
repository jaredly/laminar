import { ModuleHostError, type ModuleHost } from '../modules.ts';
import type { GraphOptions } from '../check-options.ts';
import type { CompileSession } from '../cache-types.ts';
import { moduleDirectory } from '../module-path.ts';
import type { SourceUnit } from '../sources.ts';
import { platformModuleOptions, type PlatformModuleOptions } from './module-options.ts';
import { fail, failAt, type BundledDefault } from './manifest.ts';
import type { ResolvedPlatformContract } from './contract.ts';
import { headerItems } from './link.ts';
import type { LoadedModule, ModuleRef } from './packages.ts';

const refKey = ({ owner, name }: ModuleRef): string => `${owner.id}\0${name}`;

/** The module graph a platform application is checked in, with the platform's modules. */
export type PlatformGraph = {
    parts: PlatformModuleOptions;
    graph: GraphOptions;
    /** The selected package's own inventory, then every module its `uses` lists. */
    declared: readonly LoadedModule[];
    /** Module name -> the compiler-only alias contract type names resolve through. */
    contractAliases: ReadonlyMap<string, string>;
};

/**
 * Build the graph options for one platform selection: module authority, the complete
 * inventory and every module `uses` lists as additional sources, and the root imports that name the contract's modules
 * independently of application spelling.
 */
export function platformGraph(
    input: {
        root: SourceUnit;
        contract: SourceUnit;
        config: SourceUnit;
        host: ModuleHost;
        sourceRoot?: string;
        linkedModules?: readonly string[];
        linkStart?: number;
        session?: CompileSession;
        bundledDefault?: BundledDefault;
    },
    resolved: ResolvedPlatformContract,
): PlatformGraph {
    const { alias, bundled, platform, packages, modules } = resolved;
    const { selected } = packages;
    const main = resolved.requirementItems.find(
        (r) => r.kind === 'value' && r.name.text === 'main',
    );
    const mainType = main?.kind === 'value' && main.ann.type === 'fn' ? main.ann : undefined;
    const typeText = (type: unknown): string => {
        const { loc = 0, end } = type as { loc?: number; end?: number };
        return input.contract.text.slice(loc, end);
    };
    const parts = platformModuleOptions(
        platform,
        alias,
        input.sourceRoot ?? moduleDirectory(input.root.path),
        input.host,
        {
            packages,
            linkedModules: input.linkedModules,
            linkedImporter: input.root.id,
            entry: mainType && {
                contract: {
                    signature: typeText(mainType),
                    result: typeText(mainType.body),
                    arity: mainType.args.length,
                    unitResult: mainType.body.type === 'tuple' && mainType.body.items.length === 0,
                },
                linkStart: input.linkStart ?? input.root.text.length,
                allowEmpty: bundled,
            },
            applicationImports: bundled ? 'filesystem' : 'package',
        },
    );
    const graph = parts.graph;
    const loadOr = <T>(load: () => T, failed: (error: ModuleHostError) => never): T => {
        try {
            return load();
        } catch (error) {
            if (error instanceof ModuleHostError) failed(error);
            throw error;
        }
    };
    const own = modules.map((name): LoadedModule => ({
        owner: selected,
        name,
        source: loadOr(
            () => parts.loadModule({ owner: selected, name }, input.contract),
            (error) => fail(input.config, error.code, error.message),
        ),
    }));
    const listed = new Map<string, LoadedModule>();
    for (const used of selected.uses.values())
        for (const { written, ...ref } of used.listed.values())
            listed.set(refKey(ref), {
                ...ref,
                source: loadOr(
                    () => parts.loadModule(ref, input.contract, used),
                    (error) =>
                        failAt(
                            input.contract,
                            { start: written.loc, end: written.loc + written.text.length },
                            error.code,
                            error.message,
                        ),
                ),
            });
    // The complete own inventory and every listed module are loaded, imported or not. Private
    // ones are still invisible to source outside their package.
    const declared = [...own, ...listed.values()];
    graph.additionalSources = declared.map(({ source }) => source);
    graph.validateHeaders = (source, found) => {
        if (source.id !== input.root.id || found.length !== 1 || found[0]?.type !== 'app-header')
            failAt(
                source,
                { start: found[0]!.loc, end: found[0]!.loc + 1 },
                'header-context',
                'Only the application root may select a platform',
            );
        headerItems(source, input.session?.parse);
    };
    // Contract type names resolve in the platform scope, independently of application
    // spelling. Fresh compiler-only aliases cannot be named by application source.
    let contractPrefix = 'PlatformContract';
    while (input.root.text.includes(contractPrefix)) contractPrefix += 'Internal';
    type RootImport = NonNullable<GraphOptions['rootImports']>[number];
    const rootImports = own.flatMap(({ name, source }, i) => {
        const imports: RootImport[] = [{ source, alias: `${contractPrefix}${i}` }];
        if (bundled && platform.exposes.includes(name))
            imports.push({ source, alias: name, defaultImport: true });
        const linkedAlias = bundled ? input.bundledDefault!.linkImports.get(name) : undefined;
        if (linkedAlias) imports.push({ source, alias: linkedAlias });
        return imports;
    });
    const contractAliases = new Map(modules.map((name, i) => [name, `${contractPrefix}${i}`]));
    // Signatures also see what the contract exposes from other packages, by its exposed name.
    for (const [name, ref] of selected.exposed) {
        if (ref.owner === selected) continue;
        const alias = `${contractPrefix}${contractAliases.size}`;
        contractAliases.set(name, alias);
        rootImports.push({ source: listed.get(refKey(ref))!.source, alias });
    }
    graph.rootImports = rootImports;
    return { parts, graph, declared, contractAliases };
}
