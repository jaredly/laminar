import { analyzeDefaultPlatformForEditor } from '../default-platform.ts';
import { analyzePlatformProjectForEditor } from '../platform/prepare.ts';
import { existsSync, readdirSync, realpathSync, readFileSync } from 'node:fs';
import { dirname, basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CompileSession } from '../cache-types.ts';
import type { BoundaryProfile } from '../boundary/types.ts';
import { analyzeDefaultPlatform } from '../default-platform.ts';
import { isHeader } from '../frontend/ast.ts';
import { createFilesystemModuleHost } from '../module-filesystem.ts';
import { packageLoader, readLocalPlatformApplication } from '../platform-project.ts';
import { analyzePlatformProject } from '../platform/prepare.ts';
import { defaultPlatformId, selectPlatformAdapter } from '../platform/manifest.ts';
import { parseSource } from '../parse.ts';
import type { SourceUnit } from '../sources.ts';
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
    /** Inlay hint groups; `false` disables all hints. */
    inlayHints?: false | InlayHintsConfiguration;
}>;

function within(root: string, path: string): boolean {
    const child = relative(root, path);
    return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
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
        return undefined;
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

function hasApplication(text: string): boolean {
    return parseSource(text).items.some(
        (item) => item.kind === 'valid' && item.value.type === 'app-header',
    );
}

/** Node adapter for full reanalysis against the immutable set of open files supplied by the editor. */
export function analyzeFileDocument(
    document: DocumentSnapshot,
    openDocuments: readonly DocumentSnapshot[] = [],
    config: WorkspaceConfiguration = {},
    session?: CompileSession,
): DocumentAnalysis {
    const path = fileDocumentPath(document.uri);
    if (!path) throw new TypeError('The filesystem adapter requires a file URI');
    const workspace = config.workspaceRoot
        ? canonical(resolve(config.workspaceRoot))
        : rootFor(path);
    const sourceRoot = config.sourceRoot
        ? canonical(resolve(workspace, config.sourceRoot))
        : undefined;
    const files = new Map<string, DocumentSnapshot>();
    for (const snapshot of [...openDocuments, document]) {
        const file = fileDocumentPath(snapshot.uri);
        if (file) files.set(file, snapshot);
    }

    // Merge only actual directory entries and the exact spellings of open files. The compiler's
    // regular module host can still reject mis-cased paths, even on a case-insensitive disk.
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
    const readdir = (directory: string): string[] => {
        const open = openEntries.get(directory);
        try {
            return [...new Set([...readdirSync(directory), ...(open ?? [])])];
        } catch (error) {
            if (!open) throw error;
            return [...open];
        }
    };
    const read = (file: string) => files.get(canonical(file))?.text ?? readFileSync(file, 'utf8');
    const exists = (file: string) =>
        files.has(canonical(file)) || openEntries.has(canonical(file)) || existsSync(file);
    const platformFiles = { exists, realpath: canonical, read };
    const host = createFilesystemModuleHost({ readdir, readFile: read, realpath: canonical });

    const analyze = (application?: SourceUnit) =>
        analyzeDocument({
            document,
            source: { id: path, path },
            application,
            configurationRevision: config.revision,
            sourceRoot,
            session,
            host,
            documentForSource: (source) => files.get(source.id),
            prepareProject(root, parse): ProjectCheck | undefined {
                const header = parse.items.flatMap((item) =>
                    item.kind === 'valid' && item.value.type === 'app-header' ? [item.value] : [],
                )[0];
                if (
                    header?.path === defaultPlatformId ||
                    (!header &&
                        config.defaultPlatform &&
                        !parse.items.some((item) => item.kind === 'valid' && isHeader(item.value)))
                ) {
                    const options = { host, sourceRoot, session, profile: config.profile };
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
                } = readLocalPlatformApplication(root, platformFiles);
                // An editor builds nothing, so any adapter will do: C, or the first the platform has.
                const [first] = configured.adapters;
                const profile =
                    config.profile ??
                    (first && configured.adapters.every(({ profile }) => profile !== 'c-native')
                        ? first.profile
                        : 'c-native');
                const adapter = selectPlatformAdapter(configured, manifest, profile);
                const entries = adapter.entries ?? configured.entries;
                const linked = linkSource(entries);
                const options = {
                    root: linked.root,
                    contract,
                    config: manifest,
                    host,
                    loadPackage: packageLoader(platformFiles),
                    sourceRoot,
                    session,
                    profile: adapter.profile,
                    linkedModules: configured.linkImports,
                    linkStart: linked.linkStart,
                };
                return {
                    insertion: linked.insertion,
                    generated: true,
                    check: () => analyzePlatformProject(options).checked,
                    checkPartial: () => analyzePlatformProjectForEditor(options),
                };
            },
        });
    const sourceAt = (filename: string): SourceUnit => {
        const canonicalPath = canonical(filename);
        return { id: canonicalPath, path: canonicalPath, text: read(canonicalPath) };
    };

    if (config.application) return analyze(sourceAt(resolve(workspace, config.application)));
    if (hasApplication(document.text)) return analyze();
    // Only a platform application that actually loaded the document owns it. In directories
    // with multiple applications, callers can select the intended one explicitly.
    for (
        let directory = dirname(path);
        within(workspace, directory);
        directory = dirname(directory)
    ) {
        const candidates = readdir(directory)
            .filter((name) => name.endsWith('.lm'))
            .sort();
        for (const candidate of candidates) {
            const filename = join(directory, candidate);
            if (canonical(filename) === path) continue;
            let source: SourceUnit;
            try {
                source = sourceAt(filename);
            } catch {
                continue;
            }
            if (!hasApplication(source.text)) continue;
            const result = analyze(source);
            if (result.units.some((unit) => unit.id === path && unit.loaded)) return result;
        }
        if (directory === workspace) break;
    }
    return analyze();
}
