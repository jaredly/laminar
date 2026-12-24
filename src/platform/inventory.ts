import { ModuleHostError, type ModuleHost } from '../modules.ts';
import type { GraphOptions } from '../check-options.ts';
import type { CompileSession } from '../cache-types.ts';
import { moduleDirectory } from '../module-path.ts';
import type { SourceUnit } from '../sources.ts';
import { platformModuleOptions, type PlatformModuleOptions } from './module-options.ts';
import { fail } from './manifest.ts';
import type { ResolvedPlatformContract } from './contract.ts';
import { headerItems } from './link.ts';

/** The module graph a platform application is checked in, with the package's own sources. */
export type PlatformGraph = {
    parts: PlatformModuleOptions;
    graph: GraphOptions;
    /** The inventory modules' sources, parallel to the contract's module inventory. */
    extras: readonly SourceUnit[];
    /** Module name -> the compiler-only alias contract type names resolve through. */
    contractAliases: ReadonlyMap<string, string>;
};

/**
 * Build the graph options for one platform selection: module authority, the complete module
 * inventory as additional sources, and the root imports that name the contract's modules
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
        bundledDefault?: { linkImports: ReadonlyMap<string, string> };
    },
    resolved: ResolvedPlatformContract,
): PlatformGraph {
    const { alias, bundled, expectedRoot, platform, modules } = resolved;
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
        [input.contract],
        input.linkedModules,
        input.root.id,
        mainType
            ? {
                  contract: {
                      signature: typeText(mainType),
                      result: typeText(mainType.body),
                      arity: mainType.args.length,
                      unitResult:
                          mainType.body.type === 'tuple' && mainType.body.items.length === 0,
                  },
                  linkStart: input.linkStart ?? input.root.text.length,
                  allowEmpty: bundled,
              }
            : undefined,
        bundled ? 'filesystem' : 'package',
    );
    const graph = parts.graph;
    const extras = modules.map((name) => {
        try {
            return graph.resolveImport!({
                path: `${alias}.${name}`,
                importer: input.contract,
                sourceRoot: expectedRoot,
            })!;
        } catch (error) {
            if (error instanceof ModuleHostError) fail(input.config, error.code, error.message);
            throw error;
        }
    });
    // Private inventory modules are loaded with compiler package authority, independently of
    // application imports. They are still invisible to source outside this package.
    graph.additionalSources = extras;
    graph.validateHeaders = (source, found) => {
        if (source.id !== input.root.id || found.length !== 1 || found[0]?.type !== 'app-header')
            fail(source, 'header-context', 'Only the application root may select a platform');
        headerItems(source, input.session?.parse);
    };
    // Contract type names resolve in the platform scope, independently of application
    // spelling. Fresh compiler-only aliases cannot be named by application source.
    let contractPrefix = 'PlatformContract';
    while (input.root.text.includes(contractPrefix)) contractPrefix += 'Internal';
    graph.rootImports = extras.flatMap((source, i) => {
        const name = modules[i]!;
        const imports: NonNullable<GraphOptions['rootImports']>[number][] = [
            { source, alias: `${contractPrefix}${i}` },
        ];
        if (bundled && platform.exposes.includes(name))
            imports.push({ source, alias: name, defaultImport: true });
        const linkedAlias = bundled ? input.bundledDefault!.linkImports.get(name) : undefined;
        if (linkedAlias) imports.push({ source, alias: linkedAlias });
        return imports;
    });
    const contractAliases = new Map(modules.map((name, i) => [name, `${contractPrefix}${i}`]));
    return { parts, graph, extras, contractAliases };
}
