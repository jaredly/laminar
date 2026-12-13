// Local platform packages the playground can host. The browser has no filesystem, so a package's
// source files are registered up front (see `bundled-platform-files.ts`) and checked through an
// in-memory module host, exactly as the CLI checks the same directory on disk.
import { tsTarget } from '../src/backend/target.ts';
import { assemblePromptRoot, type PromptSource } from '../src/default-platform.ts';
import { decodeDeclarationIdentity } from '../src/frontend/identity.ts';
import { MemoryModuleHost } from '../src/modules.ts';
import { parseSource } from '../src/parse.ts';
import {
    headerItems,
    loadPlatformConfig,
    preparePlatformProject,
    selectPlatformAdapter,
} from '../src/platform.ts';
import type { CompileError, TypeErrorMode } from '../src/frontend.ts';
import type { SourceUnit } from '../src/sources.ts';

/** A package's files by name relative to its directory: `platform.json`, `Console.lm`, … */
export type PlatformFiles = Readonly<Record<string, string>>;

/** Where application sources sit in the playground; `./platforms/<name>` resolves from here. */
export const playgroundRoot = '/playground';
const registry = new Map<string, PlatformFiles>();

/** Make a package available to apps that name `platform "./platforms/<name>"`. */
export function registerBundledPlatform(name: string, files: PlatformFiles) {
    registry.set(name, files);
}

/** The registered files of a package, as the playground would check it. */
export const bundledPlatformFiles = (name: string) => registry.get(name);

/** The bundled package a header path names, if any. */
export function bundledPlatformName(path: string): string | undefined {
    const name = /^\.\/platforms\/([^/]+)\/?$/.exec(path)?.[1];
    return name !== undefined && registry.has(name) ? name : undefined;
}

/** The bundled package this source's `app` header selects. */
export function selectedBundledPlatform(text: string): string | undefined {
    const report = parseSource(text);
    for (const item of report.items)
        if (item.kind === 'valid' && item.value.type === 'app-header')
            return bundledPlatformName(item.value.path);
    return undefined;
}

/**
 * The prepared root of a bundled application with a prompt, before it is checked. A checker uses
 * this to know where the document, the prompt imports and the prompt body land even when
 * checking throws.
 */
export function assembleBundledPrompt(application: SourceUnit, name: string, prompt: PromptSource) {
    const files = registry.get(name)!;
    const config: SourceUnit = {
        id: `${playgroundRoot}/platforms/${name}/platform.json`,
        path: `${playgroundRoot}/platforms/${name}/platform.json`,
        text: files['platform.json']!,
    };
    const configured = loadPlatformConfig(config);
    const header = headerItems(application).find((h) => h.type === 'app-header')!;
    const linkImports = (configured.link?.imports ?? [])
        .map((m) => `import ${header.alias.text}.${m}\n`)
        .join('');
    return { ...assemblePromptRoot(application, prompt, linkImports), linkImports };
}

export function prepareBundledPlatform(
    application: SourceUnit,
    name: string,
    options: {
        typeErrors?: TypeErrorMode;
        onTypeErrors?: (errors: CompileError) => void;
        /** Prompt source checked on top of the document, but not part of its runnable program. */
        prompt?: PromptSource;
    } = {},
) {
    const files = registry.get(name)!;
    const packageRoot = `${playgroundRoot}/platforms/${name}`;
    const unit = (file: string): SourceUnit => {
        const path = `${packageRoot}/${file}`;
        return { id: path, path, text: files[file]! };
    };
    const config = unit('platform.json');
    const configured = loadPlatformConfig(config);
    // The reference evaluator and the compiled TypeScript run in-process; both use ts-node's
    // operation names, as the CLI's reference target does.
    const profile = 'ts-node';
    const adapter = selectPlatformAdapter(configured, config, profile);

    // `link.imports`, the prompt's imports and `link.source` are injected into the root, as the
    // CLI does. The prompt body follows the authored document so every document name stays
    // visible, and the link comes last.
    const assembled = assembleBundledPrompt(application, name, options.prompt ?? {});
    const text = assembled.text;
    const link = configured.link ? files[configured.link.source]! : '';
    // The in-process runners execute the root's final expression, so call the entry there; native
    // hosts reach the same entry through their own `main`.
    const entry = configured.entries?.[0];
    const root = {
        ...application,
        text: text + (link ? `\n${link}\n` : '') + (entry ? `${entry}()\n` : ''),
    };

    const host = new MemoryModuleHost(
        Object.fromEntries(
            Object.entries(files)
                .filter(([file]) => file.endsWith('.lm'))
                .map(([file, source]) => [`${packageRoot}/${file}`, source]),
        ),
    );
    return {
        ...preparePlatformProject({
            root,
            contract: unit('platform.lm'),
            config,
            host,
            profile,
            adapterId: adapter.id,
            target: tsTarget(name),
            typeErrors: options.typeErrors,
            onTypeErrors: options.onTypeErrors,
            linkedModules: configured.link?.imports ?? [],
            // An implicit `main` folds only the authored document's expressions.
            linkStart: assembled.layout.bodyStart,
        }),
        root,
        promptLayout: assembled.layout,
    };
}

/** The canonical definition identity of each hosted operation, by qualified name. */
export function hostedDefinitions(operations: readonly { id: string }[]): Map<string, string> {
    const found = new Map<string, string>();
    for (const operation of operations) {
        const encoded = operation.id.split('/definition/')[1];
        const declaration = encoded && decodeDeclarationIdentity(decodeURIComponent(encoded));
        if (declaration) found.set(declaration.path.join('.'), operation.id);
    }
    return found;
}
