import { analyzeDefaultPlatformForEditor } from '../default-platform.ts';
import { analyzePlatformProjectForEditor } from '../platform/prepare.ts';
import { existsSync, readdirSync, realpathSync, readFileSync } from 'node:fs';
import { dirname, basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CompileSession } from '../cache-types.ts';
import { isCProfile, type BoundaryProfile } from '../boundary/types.ts';
import { analyzeDefaultPlatform } from '../default-platform.ts';
import { CompileError } from '../core/errors.ts';
import { isHeader } from '../frontend/ast.ts';
import { packageSourceId } from '../frontend/identity.ts';
import { structureKey } from '../keys.ts';
import { createFilesystemModuleHost } from '../module-filesystem.ts';
import { toModulePath, typeIdentifier } from '../module-path.ts';
import { packageLoader, readLocalPlatformApplication } from '../platform-project.ts';
import { analyzePlatformProject } from '../platform/prepare.ts';
import {
    analyzePlatformPackage,
    analyzePlatformPackageForEditor,
    validatePlatformPackage,
} from '../platform/check-package.ts';
import { defaultPlatformId, selectPlatformAdapter } from '../platform/manifest.ts';
import { parseSource } from '../parse.ts';
import {
    createFileContextResolver,
    type FileContextResolver,
    type PlatformPackageContext,
} from '../file-context.ts';
import { SourceRegistry, type SourceUnit } from '../sources.ts';
import type { SourceOriginMap } from '../source-origin.ts';
import { analyzeDocument, type DocumentAnalysis, type ProjectCheck } from './analyze.ts';
import type { DocumentSnapshot } from './documents.ts';

export type InlayHintsConfiguration = Readonly<{
    bindings?: boolean;
    parameters?: boolean;
}>;

export type WorkspaceConfiguration = Readonly<{
    revision?: number;
    workspaceRoot?: string;
    /** An explicit root takes precedence over discovery. Relative paths are workspace-relative. */
    application?: string;
    /** Directory slash-path imports resolve against, as with the CLI's source root. */
    sourceRoot?: string;
    profile?: BoundaryProfile;
    defaultPlatform?: boolean;
    /** Check application roots as single-file teaching syntax, as with the CLI's `--pure`. */
    pure?: boolean;
    /** Inlay hint groups; `false` disables all hints. */
    inlayHints?: false | InlayHintsConfiguration;
}>;

type ResolverEnvironment = {
    files: Map<string, DocumentSnapshot>;
    openEntries: Map<string, Set<string>>;
    canonical(path: string): string;
    realpath: (path: string) => string;
    exists(path: string): boolean;
    read(path: string): string;
    readdir(path: string): string[];
};

type ResolverEntry = {
    resolver: FileContextResolver;
    environment: ResolverEnvironment;
    session?: CompileSession;
    overlayKey?: string;
};

export type FileAnalysisState = {
    resolvers: Map<string, ResolverEntry>;
};

export function createFileAnalysisState(): FileAnalysisState {
    return { resolvers: new Map() };
}

/** Drop cached context and workspace-index data after a disk or overlay change. */
export function invalidateFileAnalysisState(state: FileAnalysisState, path?: string): void {
    for (const entry of state.resolvers.values()) entry.resolver.invalidate(path);
}

/** Canonicalize existing ancestors as well as files that only exist in open buffers. */
function canonical(path: string): string {
    try {
        return realpathSync(path);
    } catch {
        const parent = dirname(path);
        return parent === path ? path : join(canonical(parent), basename(path));
    }
}

export function fileDocumentPath(uri: string): string | undefined {
    try {
        return canonical(fileURLToPath(uri));
    } catch {
        // Windows rejects drive-less file URLs such as file:///virtual/main.lm, which editors
        // and tests use for unsaved virtual documents. Keep the POSIX path as a local path.
        try {
            const url = new URL(uri);
            if (url.protocol !== 'file:') return undefined;
            if (url.hostname && url.hostname.toLowerCase() !== 'localhost') return undefined;
            const pathname = decodeURIComponent(url.pathname);
            if (!pathname.startsWith('/')) return undefined;
            return canonical(pathname);
        } catch {
            return undefined;
        }
    }
}

function rootFor(path: string): string {
    let directory = dirname(path);
    while (
        !existsSync(join(directory, '.git')) &&
        !existsSync(join(directory, 'laminar.lock.json'))
    ) {
        const parent = dirname(directory);
        if (parent === directory) return dirname(path);
        directory = parent;
    }
    return directory;
}

function samePath(left: string, right: string): boolean {
    return toModulePath(canonical(left)) === toModulePath(canonical(right));
}

function environmentFor(): ResolverEnvironment {
    const environment: ResolverEnvironment = {
        files: new Map(),
        openEntries: new Map(),
        canonical,
        realpath: canonical,
        exists(path) {
            const key = canonical(path);
            return this.files.has(key) || this.openEntries.has(key) || existsSync(path);
        },
        read(path) {
            const key = canonical(path);
            return this.files.get(key)?.text ?? readFileSync(path, 'utf8');
        },
        readdir(path) {
            const key = canonical(path);
            const open = this.openEntries.get(key);
            try {
                return [...new Set([...readdirSync(path), ...(open ?? [])])];
            } catch (error) {
                if (!open) throw error;
                return [...open];
            }
        },
    };
    return environment;
}

function syncEnvironment(
    environment: ResolverEnvironment,
    files: Map<string, DocumentSnapshot>,
): void {
    environment.files = files;
    const openEntries = new Map<string, Set<string>>();
    for (const file of files.keys()) {
        for (
            let child = file, parent = dirname(child);
            child !== parent;
            child = parent, parent = dirname(parent)
        ) {
            const entries = openEntries.get(parent) ?? new Set();
            entries.add(basename(child));
            openEntries.set(parent, entries);
        }
    }
    environment.openEntries = openEntries;
}

function normalizeOrigins(
    origins: SourceOriginMap | undefined,
    root: SourceUnit,
): SourceOriginMap | undefined {
    if (!origins) return origins;
    return {
        ...origins,
        regions: origins.regions.map((region) => {
            if (region.kind !== 'source' || region.source.id === root.id) return region;
            const canonicalPath = canonical(region.source.path);
            return {
                ...region,
                source: {
                    ...region.source,
                    id: canonicalPath,
                    path: toModulePath(canonicalPath),
                },
            };
        }),
    };
}

function noApplicationError(
    entry: SourceUnit,
    packageRoot: string,
    application?: string,
): CompileError {
    return CompileError.inSources(new SourceRegistry([entry]), [
        {
            stage: 'usage',
            code: 'platform/no-application',
            message: application
                ? `Entry fragment ${entry.path} needs an application selecting its platform ${packageRoot}; ${application} does not select it`
                : `Entry fragment ${entry.path} needs an application selecting its platform ${packageRoot}; add an app header selecting this package or set the application setting`,
            primary: { sourceId: entry.id, span: { start: 0, end: 1 } },
            related: [],
            help: [],
        },
    ]);
}

function manifestId(text: string): string | undefined {
    try {
        const parsed = JSON.parse(text) as { id?: unknown };
        return typeof parsed.id === 'string' ? parsed.id : undefined;
    } catch {
        return undefined;
    }
}

function mergeAnalyses(results: readonly DocumentAnalysis[]): DocumentAnalysis {
    if (results.length === 1) return results[0]!;
    const first = results[0]!;
    const diagnostics = new Map<string, DocumentAnalysis['diagnostics'][number]>();
    for (const result of results)
        for (const diagnostic of result.diagnostics)
            diagnostics.set(
                structureKey([
                    diagnostic.stage,
                    diagnostic.code,
                    diagnostic.message,
                    diagnostic.primary,
                    diagnostic.related,
                ]),
                diagnostic,
            );
    const units = new Map<string, DocumentAnalysis['units'][number]>();
    const declarations = new Map<string, DocumentAnalysis['declarations'][number]>();
    const occurrences = new Map<string, DocumentAnalysis['occurrences'][number]>();
    const visible = new Map<string, DocumentAnalysis['visible'][number]>();
    for (const result of results) {
        for (const unit of result.units) if (!units.has(unit.id)) units.set(unit.id, unit);
        for (const declaration of result.declarations)
            declarations.set(
                `${declaration.id}\0${declaration.sourceId}\0${declaration.selection.start}\0${declaration.selection.end}`,
                declaration,
            );
        for (const occurrence of result.occurrences)
            occurrences.set(
                `${occurrence.sourceId}\0${occurrence.span.start}\0${occurrence.span.end}\0${occurrence.target}`,
                occurrence,
            );
        for (const name of result.visible)
            visible.set(`${name.sourceId}\0${name.name}\0${name.namespace}\0${name.target}`, name);
    }
    return {
        ...first,
        units: [...units.values()],
        diagnostics: [...diagnostics.values()],
        omittedDiagnostics: results.reduce((sum, result) => sum + result.omittedDiagnostics, 0),
        declarations: [...declarations.values()],
        occurrences: [...occurrences.values()],
        visible: [...visible.values()],
    };
}

function analyzeFileDocumentWith(
    document: DocumentSnapshot,
    openDocuments: readonly DocumentSnapshot[],
    config: WorkspaceConfiguration,
    session: CompileSession | undefined,
    state: FileAnalysisState,
    includeIndex: boolean,
): DocumentAnalysis {
    const path = fileDocumentPath(document.uri);
    if (!path) throw new TypeError('The filesystem adapter requires a file URI');
    const workspace = config.workspaceRoot
        ? canonical(resolve(config.workspaceRoot))
        : rootFor(path);
    const sourceRoot = config.sourceRoot
        ? toModulePath(canonical(resolve(workspace, config.sourceRoot)))
        : undefined;
    const files = new Map<string, DocumentSnapshot>();
    for (const snapshot of [...openDocuments, document]) {
        const file = fileDocumentPath(snapshot.uri);
        if (file) files.set(file, snapshot);
    }
    const resolverKey = `${toModulePath(workspace)}\0${sourceRoot ?? ''}\0${config.profile ?? ''}`;
    let entry = state.resolvers.get(resolverKey);
    if (!entry || entry.session !== session) {
        const environment = environmentFor();
        const resolver = createFileContextResolver({
            filesystem: environment,
            workspaceRoot: workspace,
            sourceRoot: config.sourceRoot,
            profile: config.profile,
            session,
        });
        entry = { resolver, environment, session };
        state.resolvers.set(resolverKey, entry);
    }
    const environment = entry.environment;
    syncEnvironment(environment, files);
    const platformFiles = {
        exists: (file: string) => environment.exists(file),
        realpath: canonical,
        read: (file: string) => environment.read(file),
    };
    const host = createFilesystemModuleHost({
        readdir: (directory) => environment.readdir(directory),
        readFile: (file) => environment.read(file),
        realpath: canonical,
    });
    // Open documents that match disk do not change the effective filesystem; keeping them out of
    // the resolver overlay lets repeated clean-document analyses reuse the context index.
    const overlay = new Map<string, string>();
    for (const [file, snapshot] of files) {
        let disk: string | undefined;
        try {
            disk = readFileSync(file, 'utf8');
        } catch {
            disk = undefined;
        }
        if (disk !== snapshot.text) overlay.set(file, snapshot.text);
    }
    const overlayKey = [...overlay.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([file, text]) => `${file}\0${text}`)
        .join('\0');
    if (entry.overlayKey !== overlayKey) {
        entry.resolver.setOverlay(overlay);
        entry.overlayKey = overlayKey;
    }
    const resolver = entry.resolver;

    // Merge only actual directory entries and the exact spellings of open files. The compiler's
    // regular module host can still reject mis-cased paths, even on a case-insensitive disk.
    const read = (file: string) => environment.read(file);
    const analyze = (
        prepareProject: (
            root: SourceUnit,
            parse: ReturnType<typeof parseSource>,
        ) => ProjectCheck | undefined,
        application?: SourceUnit,
        sourceIdentity?: Omit<SourceUnit, 'text'>,
    ) =>
        analyzeDocument({
            document,
            source: sourceIdentity ?? { id: path, path: toModulePath(path) },
            application,
            configurationRevision: config.revision,
            sourceRoot,
            session,
            host,
            pure: config.pure,
            includeIndex,
            documentForSource: (source) =>
                files.get(canonical(source.path)) ?? files.get(canonical(source.id)),
            displaySourceId: (unit) => {
                try {
                    return environment.exists(unit.path) ? canonical(unit.path) : unit.id;
                } catch {
                    return unit.id;
                }
            },
            prepareProject,
        });
    const sourceAt = (filename: string): SourceUnit => {
        const canonicalPath = canonical(filename);
        return { id: canonicalPath, path: toModulePath(canonicalPath), text: read(canonicalPath) };
    };
    const packageSource = (packageRoot: string, name: string): SourceUnit => {
        const filename = `${packageRoot.replace(/\/$/, '')}/${name}`;
        const canonicalPath = canonical(filename);
        return { id: canonicalPath, path: toModulePath(canonicalPath), text: read(canonicalPath) };
    };
    const prepareLocalApp = (
        root: SourceUnit,
        parse: ReturnType<typeof parseSource>,
    ): ProjectCheck | undefined => {
        const header = parse.items.flatMap((item) =>
            item.kind === 'valid' && item.value.type === 'app-header' ? [item.value] : [],
        )[0];
        if (
            header?.path === defaultPlatformId ||
            (!header &&
                config.defaultPlatform &&
                !typeIdentifier.test(basename(path, '.lm')) &&
                !parse.items.some((item) => item.kind === 'valid' && isHeader(item.value)))
        ) {
            const options = {
                host,
                sourceRoot,
                session,
                profile: config.profile,
                pure: config.pure,
            };
            return {
                generated: true,
                check: () => analyzeDefaultPlatform(root, options).checked,
                checkPartial: () => analyzeDefaultPlatformForEditor(root, options),
            };
        }
        if (!header) return undefined;
        const {
            contract,
            config: manifest,
            configured,
            linkSource,
        } = readLocalPlatformApplication(root, platformFiles, session?.parse ?? parseSource);
        // An editor builds nothing, so any adapter will do: C, or the first the platform has.
        const [first] = configured.adapters;
        const preferred = configured.adapters.find(({ profile }) => isCProfile(profile));
        const profile = config.profile ?? preferred?.profile ?? first?.profile ?? 'c-native';
        const adapter = selectPlatformAdapter(configured, manifest, profile);
        const entries = adapter.entries ?? configured.entries;
        const linked = linkSource(entries);
        const origins = normalizeOrigins(linked.sourceOrigins, root);
        const options = {
            root: linked.root,
            contract,
            config: manifest,
            host,
            loadPackage: packageLoader(platformFiles),
            sourceRoot,
            session,
            pure: config.pure,
            profile: adapter.profile,
            linkedModules: configured.linkImports,
            linkStart: linked.linkStart,
            sourceOrigins: origins,
        };
        return {
            insertion: linked.insertion,
            generated: true,
            sourceOrigins: origins,
            check: () => analyzePlatformProject(options).checked,
            checkPartial: () => analyzePlatformProjectForEditor(options),
        };
    };

    const preparePackage = (context: PlatformPackageContext): ProjectCheck => {
        const contract = packageSource(context.packageRoot, 'platform.lm');
        const manifest = packageSource(context.packageRoot, 'platform.json');
        const packageId = manifestId(manifest.text);
        const moduleFile = `${context.module}.lm`;
        const checkerId = packageId ? packageSourceId(packageId, moduleFile) : path;
        const origins: SourceOriginMap = {
            hostId: checkerId,
            regions: [
                {
                    kind: 'source',
                    start: 0,
                    end: document.text.length,
                    source: { id: path, path: toModulePath(path), text: document.text },
                    sourceStart: 0,
                },
            ],
        };
        const input = () => ({
            contract,
            config: manifest,
            module: context.module!,
            host,
            loadPackage: packageLoader(platformFiles),
            session,
            sourceRoot,
            profile: config.profile,
            pure: config.pure,
        });
        return {
            checkerId,
            sourceOrigins: origins,
            check: () => analyzePlatformPackage(input()).checked,
            checkPartial: () => analyzePlatformPackageForEditor(input()),
        };
    };

    const prepareContract = (context: PlatformPackageContext): ProjectCheck => {
        const contract = packageSource(context.packageRoot, 'platform.lm');
        const manifest = packageSource(context.packageRoot, 'platform.json');
        return {
            validate: () => {
                validatePlatformPackage({
                    contract,
                    config: manifest,
                    host,
                    loadPackage: packageLoader(platformFiles),
                    session,
                });
            },
        };
    };

    const explicit = config.application;
    const resolved = resolver.resolve(path, explicit);
    let context = resolved;
    let explicitApplicationPath: string | undefined;
    if (
        explicit !== undefined &&
        resolved.kind === 'application' &&
        !samePath(resolved.path, path)
    ) {
        const base = resolver.resolve(path);
        if (base.kind === 'platform-package') {
            context = base;
            explicitApplicationPath = canonical(resolved.path);
        }
    }

    if (context.kind === 'platform-package') {
        if (context.role === 'contract') return analyze(() => prepareContract(context));
        if (context.role === 'module') return analyze(() => preparePackage(context));
        const entrySource: SourceUnit = {
            id: path,
            path: toModulePath(path),
            text: document.text,
        };
        const parse = session?.parse ?? parseSource;
        const selects = (applicationPath: string, text: string): boolean => {
            const header = parse(text).items.find(
                (item) => item.kind === 'valid' && item.value.type === 'app-header',
            );
            if (!header || header.kind !== 'valid' || header.value.type !== 'app-header')
                return false;
            const platformPath = header.value.path;
            if (!platformPath.startsWith('./') && !platformPath.startsWith('../')) return false;
            const selected = canonical(join(dirname(applicationPath), platformPath));
            return samePath(selected, context.packageRoot);
        };
        let applicationPath = explicitApplicationPath;
        if (applicationPath !== undefined) {
            if (!selects(applicationPath, read(applicationPath)))
                return analyze(() => ({
                    validate: () => {
                        throw noApplicationError(entrySource, context.packageRoot, applicationPath);
                    },
                }));
        } else {
            const selecting = resolver.applicationsSelecting(context.packageRoot);
            if (!selecting.length)
                return analyze(() => ({
                    validate: () => {
                        throw noApplicationError(entrySource, context.packageRoot);
                    },
                }));
            applicationPath = canonical(selecting[0]!);
        }
        return analyze(prepareLocalApp, sourceAt(applicationPath!));
    }

    if (context.kind === 'application') {
        return analyze(
            prepareLocalApp,
            samePath(context.path, path) ? undefined : sourceAt(canonical(context.path)),
        );
    }

    if (context.applications.length) {
        const results = context.applications.map((applicationPath) =>
            analyze(prepareLocalApp, sourceAt(canonical(applicationPath))),
        );
        return mergeAnalyses(results);
    }
    return analyze(prepareLocalApp);
}

/** Node adapter for full reanalysis against the immutable set of open files supplied by the editor. */
export function analyzeFileDocument(
    document: DocumentSnapshot,
    openDocuments: readonly DocumentSnapshot[] = [],
    config: WorkspaceConfiguration = {},
    session?: CompileSession,
    state: FileAnalysisState = createFileAnalysisState(),
): DocumentAnalysis {
    return analyzeFileDocumentWith(document, openDocuments, config, session, state, true);
}

/** Reanalysis for diagnostics-only consumers, skipping declaration/occurrence indexing. */
export function analyzeFileDocumentDiagnostics(
    document: DocumentSnapshot,
    openDocuments: readonly DocumentSnapshot[] = [],
    config: WorkspaceConfiguration = {},
    session?: CompileSession,
    state: FileAnalysisState = createFileAnalysisState(),
): DocumentAnalysis {
    return analyzeFileDocumentWith(document, openDocuments, config, session, state, false);
}
