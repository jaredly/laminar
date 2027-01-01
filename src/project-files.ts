// The in-memory file tree a document is checked in, and the platform packages found in it. The
// playground mounts compiler inputs from `web/bundled-platform-files.ts`; the CLI mounts the
// document's own directory. Availability in this tree does not imply that a platform has a runtime.
import { tsTarget } from './backend/target.ts';
import { assemblePromptRoot, promptSourceRegions, type PromptSource } from './default-platform.ts';
import { moduleDirectory, normalizeModulePath } from './module-path.ts';
import type { BoundaryProfile } from './boundary/types.ts';
import { MemoryModuleHost } from './modules.ts';
import { parseSource, type Parse } from './parse.ts';
import { headerItems } from './platform/link.ts';
import {
    loadPlatformConfig,
    platformEntryFile,
    selectPlatformAdapter,
} from './platform/manifest.ts';
import { preparePlatformProject, type PlatformCheckInput } from './platform/prepare.ts';
import type { LoadPackage } from './platform/packages.ts';
import { contractCheckTarget } from './platform-target.ts';
import type { CheckOptions } from './check-options.ts';
import type { SourceUnit } from './sources.ts';
import type { CompileSession } from './cache-types.ts';

/** A package's files by name relative to its directory: `platform.json`, `Console.lm`, … */
export type PlatformFiles = Readonly<Record<string, string>>;

export const playgroundRoot = '/playground';
export const playgroundMainPath = `${playgroundRoot}/main.lm`;
const examplesPlatformRoot = `${playgroundRoot}/platforms/`;
const files = new Map<string, string>();
const platformRoots = new Map<string, string>();
let moduleHost: MemoryModuleHost | undefined;
const platformIds = new Map<string, string>();

/** Map an example catalog ID to its authored path, or use main.lm for a starter/custom source. */
export function playgroundSourcePath(exampleId?: string): string {
    const [group, ...parts] = exampleId?.split('/') ?? [];
    const directory =
        group === 'examples'
            ? playgroundRoot
            : group === 'benchmarks'
              ? `${playgroundRoot}/bench/algorithms/laminar`
              : undefined;
    if (!directory || !parts.length) return playgroundMainPath;
    const path = normalizeModulePath(`${directory}/${parts.join('/')}`);
    return path.startsWith(`${directory}/`) ? path : playgroundMainPath;
}

function platformName(packageRoot: string): string {
    if (packageRoot.startsWith(examplesPlatformRoot))
        return packageRoot.slice(examplesPlatformRoot.length);
    // A tree mounted at its real path (the CLI's) is named by the whole directory.
    return packageRoot.startsWith(`${playgroundRoot}/`)
        ? packageRoot.slice(playgroundRoot.length + 1)
        : packageRoot;
}

/** Mount the generated inventory by absolute virtual path. */
export function registerPlaygroundFiles(inventory: PlatformFiles) {
    for (const [file, text] of Object.entries(inventory)) {
        const path = normalizeModulePath(file);
        files.set(path, text);
        if (path.endsWith('/platform.json')) {
            const directory = moduleDirectory(path);
            const name = platformName(directory);
            if (platformRoots.get(name) !== directory) platformIds.delete(name);
            platformRoots.set(name, directory);
        }
    }
    moduleHost = undefined;
}

/** Add a package at `./platforms/<name>` (used by hosted test fixtures). */
export function registerBundledPlatform(name: string, packageFiles: PlatformFiles) {
    const prefix = `${examplesPlatformRoot}${name}/`;
    registerPlaygroundFiles(
        Object.fromEntries(
            Object.entries(packageFiles).map(([file, text]) => [prefix + file, text]),
        ),
    );
}

/** The registered files inside a package directory, by package-relative path. */
export function bundledPlatformFiles(name: string): PlatformFiles | undefined {
    const directory = platformRoots.get(name);
    if (directory === undefined) return undefined;
    const prefix = `${directory}/`;
    return Object.fromEntries(
        [...files]
            .filter(([path]) => path.startsWith(prefix))
            .map(([path, text]) => [path.slice(prefix.length), text]),
    );
}

/** Source modules across the whole playground tree, including app-side siblings. */
export function playgroundModuleHost(): MemoryModuleHost {
    return (moduleHost ??= new MemoryModuleHost(
        Object.fromEntries([...files].filter(([path]) => path.endsWith('.lm'))),
    ));
}

/**
 * The package at a directory of the bundle, for the `uses` entries of a composite. It reads the same
 * registered files as `bundledPlatformProject`, so a composite needs no copy of what it uses.
 */
const bundledLoadPackage: LoadPackage = (directory) => {
    const unit = (name: string) => {
        const path = `${directory}/${name}`;
        const text = files.get(path);
        return text === undefined ? undefined : { id: path, path, text };
    };
    const contract = unit('platform.lm');
    const config = unit('platform.json');
    return contract && config ? { contract, config } : undefined;
};

/** The bundled package a local header path names, relative to the authored document. */
export function bundledPlatformName(
    path: string,
    applicationPath = playgroundMainPath,
): string | undefined {
    if (!path.startsWith('./') && !path.startsWith('../')) return undefined;
    const directory = normalizeModulePath(`${moduleDirectory(applicationPath)}/${path}`);
    const name = platformName(directory);
    return platformRoots.get(name) === directory ? name : undefined;
}

/** The bundled package an application's header names, relative to its authored path. */
export function selectedBundledPlatform(
    text: string,
    applicationPath = playgroundMainPath,
    parse: Parse = parseSource,
): string | undefined {
    const report = parse(text);
    for (const item of report.items) {
        if (item.kind !== 'valid' || item.value.type !== 'app-header') continue;
        return bundledPlatformName(item.value.path, applicationPath);
    }
    return undefined;
}

/** Compiler inputs for a discovered package, independent of any backend or browser host. */
export function bundledPlatformProject(name: string) {
    const packageRoot = platformRoots.get(name);
    if (packageRoot === undefined) throw new Error(`Unknown bundled platform: ${name}`);
    const source = (file: string): SourceUnit => {
        const path = normalizeModulePath(`${packageRoot}/${file}`);
        const text = path.startsWith(`${packageRoot}/`) ? files.get(path) : undefined;
        if (text === undefined) throw new Error(`Missing bundled platform file: ${path}`);
        return { id: path, path, text };
    };
    return {
        packageRoot,
        source,
        config: source('platform.json'),
        contract: source('platform.lm'),
        host: playgroundModuleHost(),
    };
}

/** The manifest id of a discovered package; cached until a later registration moves the package. */
export function bundledPlatformId(name: string): string {
    let id = platformIds.get(name);
    if (id === undefined) {
        id = loadPlatformConfig(bundledPlatformProject(name).config).id;
        platformIds.set(name, id);
    }
    return id;
}

/**
 * The prepared root of a bundled application with a prompt, before it is checked. A checker uses
 * this to know where the document, the prompt imports and the prompt body land even when
 * checking throws.
 */
export function assembleBundledPrompt(
    application: SourceUnit,
    name: string,
    prompt: PromptSource,
    parse?: Parse,
) {
    const { config } = bundledPlatformProject(name);
    const configured = loadPlatformConfig(config);
    const header = headerItems(application, parse).find((h) => h.type === 'app-header')!;
    const linkImports = configured.linkImports
        .map((m) => `import ${header.alias.text}.${m}\n`)
        .join('');
    return { ...assemblePromptRoot(application, prompt, linkImports, parse), linkImports };
}

export type BundledPlatformOptions = Pick<CheckOptions, 'typeErrors' | 'onTypeErrors'> & {
    pure?: boolean;
    /** Prompt source checked on top of the document, but not part of its runnable program. */
    prompt?: PromptSource;
    /**
     * The boundary profile to select an adapter for. The default is what the in-process
     * runners use (`ts-node`), then `ts-browser` for a platform with no such adapter, then
     * the package's first adapter: the program is then only checked and inspected, never
     * run. Any other profile prepares the program as the CLI would for that target, to emit
     * its source text.
     */
    profile?: BoundaryProfile;
    /**
     * A Laminar call expression the platform's browser host supplies for this run. It
     * replaces the default `${entries[0]}()` and is appended even when the selected profile
     * is `ts-browser`; without one, a `ts-browser` root stays entry-free so its entry need
     * not take zero arguments.
     */
    entryCall?: string;
    /** A long-lived host's cache for this project; see `CompileSession`. */
    session?: CompileSession;
};

/**
 * What a bundled application is checked from: the linked root and the package's compiler inputs.
 * `prepareBundledPlatform` prepares it for running; an editor only analyzes it.
 */
export function bundledPlatformInput(
    application: SourceUnit,
    name: string,
    options: BundledPlatformOptions = {},
) {
    const { config, contract, host, source } = bundledPlatformProject(name);
    const configured = loadPlatformConfig(config);
    // The reference evaluator and the compiled TypeScript run in-process; both use ts-node's
    // operation names, as the CLI's reference target does. A browser-only package gets its
    // `ts-browser` operation symbols instead.
    const profile =
        options.profile ??
        (configured.adapters.some((a) => a.profile === 'ts-node')
            ? 'ts-node'
            : configured.adapters.some((a) => a.profile === 'ts-browser')
              ? 'ts-browser'
              : (configured.adapters[0]?.profile ?? 'ts-node'));
    const inProcess = profile === 'ts-node';
    const adapter = selectPlatformAdapter(configured, config, profile);
    const entries = adapter.entries ?? configured.entries;

    // `linkImports`, the prompt's imports and `entry.lm` are injected into the root, as the
    // CLI does. The prompt body follows the authored document so every document name stays
    // visible, and the link comes last.
    const assembled = assembleBundledPrompt(
        application,
        name,
        options.prompt ?? {},
        options.session?.parse,
    );
    const text = assembled.text;
    const linkSource = entries?.length ? source(platformEntryFile) : undefined;
    const link = linkSource?.text ?? '';
    // The in-process runners execute the root's final expression, so call the entry there; native
    // hosts reach the same entry through their own `main`. A view-supplied call replaces the
    // default and is the only way a `ts-browser` root gets one.
    const defaultEntry = entries?.[0];
    const entry =
        options.entryCall ??
        (inProcess && defaultEntry !== undefined ? `${defaultEntry}()` : undefined);
    const root = {
        ...application,
        text:
            text +
            (link ? `\n${link}\n` : '') +
            (entry ? (entry.endsWith('\n') ? entry : `${entry}\n`) : ''),
    };
    const regions = promptSourceRegions(application, assembled.layout);
    if (linkSource && link)
        regions.push({
            kind: 'source',
            start: text.length + 1,
            end: text.length + 1 + link.length,
            source: linkSource,
            sourceStart: 0,
        });
    const input = {
        root,
        sourceOrigins: { hostId: application.id, regions },
        contract,
        config,
        host,
        profile,
        pure: options.pure,
        typeErrors: options.typeErrors,
        onTypeErrors: options.onTypeErrors,
        session: options.session,
        linkedModules: configured.linkImports,
        loadPackage: bundledLoadPackage,
        // An implicit `main` folds only the authored document's expressions.
        linkStart: assembled.layout.bodyStart,
    } satisfies PlatformCheckInput;

    return {
        input,
        root,
        promptLayout: assembled.layout,
        /** The platform's linked entry call is part of the prepared root. */
        entry: entry !== undefined,
    };
}

export function prepareBundledPlatform(
    application: SourceUnit,
    name: string,
    options: BundledPlatformOptions = {},
) {
    const { input, ...project } = bundledPlatformInput(application, name, options);
    const target =
        input.profile === 'ts-node' ? tsTarget(name) : contractCheckTarget(input.profile);
    return { ...preparePlatformProject({ ...input, target }), ...project };
}
