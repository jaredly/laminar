// The bundled package is a source snapshot, not a directory searched at runtime. The same
// contract and declarations are available to the CLI, compiled distributions and the browser.
import type { TargetConfig } from './backend/target.ts';
import { tsTarget } from './backend/target.ts';
import type { BoundaryProfile } from './boundary/types.ts';
import type { CheckOptions, GraphOptions } from './check-options.ts';
import { MemoryModuleHost } from './modules.ts';
import { parseSource, type Parse } from './parse.ts';
import { isHeader } from './frontend/ast.ts';
import {
    defaultPlatformId,
    defaultPlatformRoot,
    loadPlatformConfig,
    selectPlatformAdapter,
} from './platform/manifest.ts';
import { importInsertionPoint } from './platform/link.ts';
import {
    analyzePlatformProject,
    analyzePlatformProjectForEditor,
    preparePlatformProject,
    type PlatformCheckInput,
} from './platform/prepare.ts';
import type { SourceUnit } from './sources.ts';
import type { SourceOriginMap, SourceOriginRegion } from './source-origin.ts';
import type { CompileSession } from './cache-types.ts';
import type { ResolvedPlatformSelection } from './runtime-services.ts';

/** Extra source a checker appends to an application: hoisted imports and prompt declarations. */
export type PromptSource = { imports?: string; body?: string };

/** Where each prompt region sits in the prepared application root. */
export type PromptLayout = {
    /** End of the authored document (after injected imports), before the prompt body. */
    bodyStart: number;
    bodyEnd: number;
    /** Where prompt imports were inserted into the authored document, and the insertion size. */
    insertionAt: number;
    insertionLength: number;
    /** Offset and length of the prompt imports within the insertion. */
    importOffset: number;
    importLength: number;
    /** The original authored document's length. */
    documentLength: number;
};

/**
 * Build the root text an application is checked from when an extra prompt source follows the
 * document and precedes the platform link. Prompt imports are hoisted to the root's import
 * region; prompt declarations stay after the authored document, so every document definition
 * and imported alias is visible under its original name.
 */
export function assemblePromptRoot(
    application: SourceUnit,
    prompt: PromptSource,
    linkImports = '',
    parse?: Parse,
): { text: string; layout: PromptLayout } {
    const document = application.text;
    const imports = prompt.imports ?? '';
    const importsText = imports && !imports.endsWith('\n') ? `${imports}\n` : imports;
    const body = prompt.body ?? '';
    let text = document;
    let insertionAt = document.length;
    let insertionLength = 0;
    let importOffset = 0;
    if (importsText || linkImports) {
        const where = importInsertionPoint(application, parse);
        const separator = where.needsNewline ? '\n' : '';
        const inserted = `${separator}${linkImports}${importsText}`;
        insertionAt = where.at;
        insertionLength = inserted.length;
        importOffset = separator.length + linkImports.length;
        text = document.slice(0, where.at) + inserted + document.slice(where.at);
    }
    const lead = body && !text.endsWith('\n') ? '\n' : '';
    const bodyStart = text.length + lead.length;
    return {
        text: `${text}${lead}${body}`,
        layout: {
            bodyStart,
            bodyEnd: bodyStart + body.length,
            insertionAt,
            insertionLength,
            importOffset,
            importLength: importsText.length,
            documentLength: document.length,
        },
    };
}

/**
 * Where the authored parts of an assembled root came from: the document around the inserted
 * imports. The imports are generated; the prompt body and any appended link are left unmapped.
 */
export function promptSourceRegions(
    application: SourceUnit,
    layout: PromptLayout,
): SourceOriginRegion[] {
    const { insertionAt, insertionLength, documentLength } = layout;
    const inserted = insertionAt + insertionLength;
    const regions: SourceOriginRegion[] = [];
    if (insertionAt > 0)
        regions.push({
            kind: 'source',
            start: 0,
            end: insertionAt,
            source: application,
            sourceStart: 0,
        });
    if (insertionLength > 0) regions.push({ kind: 'generated', start: insertionAt, end: inserted });
    if (documentLength + insertionLength > inserted)
        regions.push({
            kind: 'source',
            start: inserted,
            end: documentLength + insertionLength,
            source: application,
            sourceStart: insertionAt,
        });
    return regions;
}

/** An authored platform always takes precedence over the caller's fallback policy. */
export function usesDefaultPlatform(
    text: string,
    fallback = false,
    parse: Parse = parseSource,
): boolean {
    const headers = parse(text).items.flatMap((item) =>
        item.kind === 'valid' && isHeader(item.value) ? [item.value] : [],
    );
    const app = headers.find((header) => header.type === 'app-header');
    return app ? app.path === defaultPlatformId : fallback && headers.length === 0;
}

const contract = `platform "${defaultPlatformId}"
requires { main :: () ={Console.Error, !Console.Stdout}> () }
exposes [Console]
`;
const consoleModule = `type Console = {}
impl Console {
    effect Stdout
    alias Error = [IoError({message: String, operation: String, resource: String})]
    hosted print :: (String) ={Error, !Stdout}> ()
    hosted write :: (String) ={Error, !Stdout}> ()
}
`;

const driverModule = `import Console

type Driver = {}
impl Driver {
    run :: (mut () ={Console.Error, !Console.Stdout}> ()) ={!Console.Stdout}> Int
    fn run(mut entry) {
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

const adapters = {
    'c-native': {
        runtimeServices,
        assembly: { sources: ['host/c/main.c', 'host/c/stack-guard.c'] },
    },
    'go-native': { runtimeServices, assembly: { module: 'host/go' } },
    'ts-node': { runtimeServices, assembly: { module: 'host/ts-node', entry: 'index.ts' } },
    'ts-browser': {
        runtimeServices,
        assembly: { module: 'host/ts-browser', entry: 'index.ts', page: 'index.html' },
    },
    // The console is a hosted operation here, implemented by the host's own `operations.mjs`.
    'wasm-direct-node': {
        assembly: {
            module: 'host/wasm-direct-node',
            entry: 'index.mjs',
            operations: 'operations.mjs',
        },
    },
    // `wasm-direct-browser` has no bundled host: the default platform's console driver needs a
    // synchronous stdout/stdin, which a page product does not have. Use an explicit platform.
} satisfies Record<Exclude<BoundaryProfile, 'wasm-direct-browser' | 'c-android'>, object>;

const source = (name: string, text: string): SourceUnit => {
    const path = `${defaultPlatformRoot}/${name}`;
    return { id: path, path, text };
};

type DefaultPlatformCheckOptions = Pick<GraphOptions, 'host' | 'sourceRoot' | 'pure'> &
    Pick<CheckOptions, 'ints' | 'typeErrors' | 'onTypeErrors'> & {
        profile?: BoundaryProfile;
        /** Prompt source checked on top of the document, but not part of its runnable program. */
        prompt?: PromptSource;
        /** A long-lived host's cache for this project; see `CompileSession`. */
        session?: CompileSession;
    };

function defaultPlatformInput(application: SourceUnit, options: DefaultPlatformCheckOptions) {
    // Append instead of prepending a synthetic header or imports; authored spans stay intact.
    const assembled = assemblePromptRoot(
        application,
        options.prompt ?? {},
        '',
        options.session?.parse,
    );
    let entry = 'laminarDefaultRun';
    while (assembled.text.includes(entry)) entry += 'Internal';
    const driver = `DefaultDriver${entry}`;
    const link = `fn ${entry}() { ${driver}.run(main) }
${entry}()
`;
    const root = { ...application, text: `${assembled.text}\n${link}` };
    const platformConfig = {
        schemaVersion: 2,
        id: defaultPlatformId,
        modules: ['Console', 'Driver'],
        entries: [entry],
        adapters,
    };
    const packageHost = new MemoryModuleHost({
        [`${defaultPlatformRoot}/Console.lm`]: consoleModule,
        [`${defaultPlatformRoot}/Driver.lm`]: driverModule,
    });
    const config = source('platform.json', JSON.stringify(platformConfig));
    const profile = options.profile ?? 'ts-node';
    const regions = promptSourceRegions(application, assembled.layout);
    const sourceOrigins: SourceOriginMap | undefined = regions.length
        ? { hostId: application.id, regions }
        : undefined;
    const input = {
        root,
        sourceOrigins,
        bundledDefault: {
            linkImports: new Map([['Driver', driver]]),
            entryName: 'platformRun',
        },
        contract: source('platform.lm', contract),
        config,
        profile,
        sourceRoot: options.sourceRoot,
        ints: options.ints,
        pure: options.pure,
        typeErrors: options.typeErrors,
        onTypeErrors: options.onTypeErrors,
        session: options.session,
        host: {
            load(request) {
                return request.sourceRoot !== defaultPlatformRoot && options.host
                    ? options.host.load(request)
                    : packageHost.load(request);
            },
        },
        // An implicit `main` folds only the authored document's expressions: the prompt body
        // starts at the boundary and must remain its own executable root.
        linkStart: assembled.layout.bodyStart,
        generatedStart: assembled.text.length,
    } satisfies PlatformCheckInput;
    return {
        input,
        root,
        linkStart: assembled.layout.bodyStart,
        promptLayout: assembled.layout,
        packageRoot: defaultPlatformRoot,
        packageContents: { contract, consoleModule, driverModule, platformConfig, link },
    };
}

export function prepareDefaultPlatform(
    application: SourceUnit,
    options: DefaultPlatformCheckOptions & {
        target?: TargetConfig;
        resolveTarget?: (profile: BoundaryProfile) => TargetConfig;
    } = {},
) {
    const { input, ...project } = defaultPlatformInput(application, options);
    const { config, profile } = input;
    if (options.resolveTarget)
        // Match the local-package path: refuse an unsupported adapter before probing tools.
        selectPlatformAdapter(loadPlatformConfig(config), config, profile);
    const target =
        options.target ??
        options.resolveTarget?.(profile) ??
        (profile === 'ts-browser'
            ? tsTarget('default-platform', { features: ['browser'] })
            : tsTarget('default-platform'));
    return { ...preparePlatformProject({ ...input, target }), ...project };
}

export function analyzeDefaultPlatform(
    application: SourceUnit,
    options: DefaultPlatformCheckOptions = {},
) {
    return analyzePlatformProject(defaultPlatformInput(application, options).input);
}

export function analyzeDefaultPlatformForEditor(
    application: SourceUnit,
    options: DefaultPlatformCheckOptions = {},
) {
    return analyzePlatformProjectForEditor(defaultPlatformInput(application, options).input);
}

let selection: ResolvedPlatformSelection | undefined;

/**
 * The bundled platform's compiler authority, for compiler APIs that compile a source outside an
 * application project (`check --published`, library exports, concrete IR, external-runtime TS).
 */
export function defaultPlatformSelection(): ResolvedPlatformSelection {
    return (selection ??= prepareDefaultPlatform(
        { id: '/default-selection/main.lm', path: '/default-selection/main.lm', text: '' },
        { profile: 'ts-node' },
    ).selection);
}
