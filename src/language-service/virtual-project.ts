// The browser's project adapter: the editor's counterpart of `filesystem.ts` for the playground's
// virtual tree (`project-files.ts`). It selects a document's project as `document-checker.ts`
// does, so that the editor and Run agree. It runs in a worker, so it must not reach `node:*`.
import type { CompileSession } from '../cache-types.ts';
import {
    analyzeDefaultPlatform,
    analyzeDefaultPlatformForEditor,
    defaultPlatformSelection,
    usesDefaultPlatform,
} from '../default-platform.ts';
import type { DocumentPlatformHost } from '../document-checker.ts';
import { parseSource } from '../parse.ts';
import { analyzePlatformProject, analyzePlatformProjectForEditor } from '../platform/prepare.ts';
import {
    bundledPlatformId,
    bundledPlatformInput,
    selectedBundledPlatform,
} from '../project-files.ts';
import { analyzeDocument, type DocumentAnalysis, type ProjectCheck } from './analyze.ts';
import type { DocumentSnapshot } from './documents.ts';

const virtualOrigin = 'laminar://files';

/** The URI of a file in the virtual tree, by its absolute virtual path. */
export function virtualUri(path: string): string {
    return virtualOrigin + encodeURI(path).replace(/[?#]/g, encodeURIComponent);
}

/** The virtual path a URI names, or undefined for a URI outside the virtual tree. */
export function virtualPath(uri: string): string | undefined {
    if (!uri.startsWith(`${virtualOrigin}/`)) return undefined;
    try {
        return decodeURIComponent(uri.slice(virtualOrigin.length));
    } catch {
        return undefined;
    }
}

export type VirtualAnalysisOptions = {
    pure?: boolean;
    session?: CompileSession;
    /** Whether a document without a header uses the default platform; it does unless disabled. */
    defaultPlatform?: boolean;
    /** The browser hosts by manifest id, which supply the entry call a check is made with. */
    platformHost?: (platform: string) => DocumentPlatformHost | undefined;
    configurationRevision?: number;
    /** Build declarations, occurrences and visible names; diagnostics-only callers may skip it. */
    includeIndex?: boolean;
};

/** Analyze one virtual document, whose text takes the place of any registered file at its path. */
export function analyzeVirtualDocument(
    document: DocumentSnapshot,
    {
        pure,
        session,
        defaultPlatform = true,
        platformHost,
        configurationRevision,
        includeIndex,
    }: VirtualAnalysisOptions = {},
): DocumentAnalysis {
    const path = virtualPath(document.uri);
    if (!path) throw new TypeError(`The virtual adapter requires a ${virtualOrigin} URI`);
    const parse = session?.parse ?? parseSource;
    const bundled = selectedBundledPlatform(document.text, path, parse);
    const usesDefault =
        bundled === undefined && usesDefaultPlatform(document.text, defaultPlatform, parse);

    const prepareProject = (root: {
        id: string;
        path: string;
        text: string;
    }): ProjectCheck | undefined => {
        if (bundled !== undefined) {
            const { input } = bundledPlatformInput(root, bundled, {
                pure,
                session,
                entryCall: platformHost?.(bundledPlatformId(bundled))?.entryCall?.(undefined),
            });
            return {
                generated: true,
                sourceOrigins: input.sourceOrigins,
                check: () => analyzePlatformProject(input).checked,
                checkPartial: () => analyzePlatformProjectForEditor(input),
            };
        }
        if (!usesDefault) return undefined;
        const options = { pure, session, profile: 'ts-browser' } as const;
        return {
            generated: true,
            check: () => analyzeDefaultPlatform(root, options).checked,
            checkPartial: () => analyzeDefaultPlatformForEditor(root, options),
        };
    };

    return analyzeDocument({
        document,
        source: { id: path, path },
        configurationRevision,
        session,
        pure,
        includeIndex,
        prepareProject,
        ...(bundled === undefined && !usesDefault && { platform: defaultPlatformSelection() }),
    });
}
