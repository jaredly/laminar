// The bundled package is a source snapshot, not a directory searched at runtime. The same
// contract and declarations are available to the CLI, compiled distributions and the browser.
import type { TargetConfig } from './backend/target.ts';
import { tsTarget } from './backend/target.ts';
import type { BoundaryProfile } from './boundary/types.ts';
import type { Mode } from './frontend/mode.ts';
import type { CompileError, TypeErrorMode } from './frontend.ts';
import { MemoryModuleHost, type ModuleHost } from './modules.ts';
import { parseSource } from './parse.ts';
import { isHeader } from './frontend/ast.ts';
import {
    defaultPlatformId,
    defaultPlatformRoot,
    loadPlatformConfig,
    preparePlatformProject,
    selectPlatformAdapter,
    type PlatformAdapter,
} from './platform.ts';
import type { SourceUnit } from './sources.ts';

/** An authored platform always takes precedence over the caller's fallback policy. */
export function usesDefaultPlatform(text: string, fallback = false): boolean {
    const headers = parseSource(text).items.flatMap((item) =>
        item.kind === 'valid' && isHeader(item.value) ? [item.value] : [],
    );
    const app = headers.find((header) => header.type === 'app-header');
    return app ? app.path === defaultPlatformId : fallback && headers.length === 0;
}

const contract = `platform "${defaultPlatformId}"
requires { main :: () ={Console.Error, !Console.Stdout}> () }
exposes [Console]
`;
const consoleModule = `type Console := {}
impl Console {
    effect Stdout
    type Error = [IoError({message: String, operation: String, resource: String})]
    hosted print :: (String) ={Error, !Stdout}> ()
    hosted write :: (String) ={Error, !Stdout}> ()
}
`;

const driverModule = `import Console

type Driver := {}
impl Driver {
    run :: (() ={Console.Error, !Console.Stdout}> ()) ={!Console.Stdout}> Int
    fn run(entry) {
        try {
            entry()
            0
        } catch {
            IoError(_) -> 74
        }
    }
}
`;

const runtimeServices = {
    schemaVersion: 1,
    operations: {
        'Console.print': { service: 'runtime.print', version: 1, effects: ['Console.Stdout'] },
        'Console.write': { service: 'runtime.write', version: 1, effects: ['Console.Stdout'] },
    },
} as const;

const wasmConsole = { 'Console.print': 'host_print', 'Console.write': 'host_write' };

const adapters = {
    'c-native': { symbol: 'app_run', assembly: { sources: ['host/c/main.c'] } },
    'emscripten-node': {
        symbol: 'app_run',
        operations: wasmConsole,
        assembly: { sources: ['host/c/wasm32.c'] },
    },
    'go-native': { symbol: 'Run', assembly: { module: 'host/go' } },
    'ts-node': { symbol: 'run', assembly: { module: 'host/ts-node', entry: 'index.ts' } },
    'ts-browser': { symbol: 'run', assembly: { module: 'host/ts-browser', entry: 'index.ts' } },
    'wasm-browser': {
        symbol: 'app_run',
        operations: wasmConsole,
        assembly: {
            sources: ['host/c/wasm-browser.c'],
            module: 'host/wasm-browser',
            entry: 'index.js',
        },
    },
} satisfies Record<
    BoundaryProfile,
    { symbol: string; operations?: Record<string, string>; assembly: object }
>;

const source = (name: string, text: string): SourceUnit => {
    const path = `${defaultPlatformRoot}/${name}`;
    return { id: path, path, text };
};

export function prepareDefaultPlatform(
    application: SourceUnit,
    options: {
        profile?: BoundaryProfile;
        target?: TargetConfig;
        resolveTarget?: (profile: BoundaryProfile) => TargetConfig;
        adapterId?: string;
        host?: ModuleHost;
        sourceRoot?: string;
        ints?: 'default' | 'exact';
        mode?: Mode;
        typeErrors?: TypeErrorMode;
        onTypeErrors?: (errors: CompileError) => void;
    } = {},
) {
    // Append instead of prepending a synthetic header or imports; authored spans stay intact.
    let entry = 'laminarDefaultRun';
    while (application.text.includes(entry)) entry += 'Internal';
    const driver = `DefaultDriver${entry}`;
    const link = `fn ${entry}() { ${driver}.run(main) }
${entry}()
`;
    const root = { ...application, text: `${application.text}\n${link}` };
    const platformConfig = {
        schemaVersion: 1,
        id: defaultPlatformId,
        root: '.',
        modules: ['Console', 'Driver'],
        entries: [entry],
        adapters: Object.entries(adapters).map(([profile, adapter]): PlatformAdapter => ({
            id: `${defaultPlatformId}/${profile}`,
            profile: profile as BoundaryProfile,
            abiVersion: 1,
            ...('operations' in adapter ? { operations: adapter.operations } : { runtimeServices }),
            exports: { [entry]: adapter.symbol },
            assembly: adapter.assembly,
        })),
    };
    const packageHost = new MemoryModuleHost({
        [`${defaultPlatformRoot}/Console.lm`]: consoleModule,
        [`${defaultPlatformRoot}/Driver.lm`]: driverModule,
    });
    const config = source('platform.json', JSON.stringify(platformConfig));
    const profile = options.profile ?? 'ts-node';
    if (options.resolveTarget)
        // Match the local-package path: refuse an unsupported adapter before probing tools.
        selectPlatformAdapter(loadPlatformConfig(config), config, profile, options.adapterId);

    const prepared = preparePlatformProject({
        root,
        bundledDefault: { linkImports: new Map([['Driver', driver]]) },
        contract: source('platform.lm', contract),
        config,
        profile,
        target:
            options.target ??
            options.resolveTarget?.(profile) ??
            (profile === 'ts-browser'
                ? tsTarget('default-platform', { features: ['browser'] })
                : tsTarget('default-platform')),
        adapterId: options.adapterId,
        sourceRoot: options.sourceRoot,
        ints: options.ints,
        mode: options.mode,
        typeErrors: options.typeErrors,
        onTypeErrors: options.onTypeErrors,
        host: {
            load(request) {
                return request.sourceRoot !== defaultPlatformRoot && options.host
                    ? options.host.load(request)
                    : packageHost.load(request);
            },
        },
        linkStart: application.text.length,
    });
    return {
        ...prepared,
        root,
        packageRoot: defaultPlatformRoot,
        packageContents: { contract, consoleModule, driverModule, platformConfig, link },
    };
}
