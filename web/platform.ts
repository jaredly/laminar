import type { ProjectOverlay } from '../src/project-files.ts';
// The playground's document checker: `src/document-checker.ts` with this build's compiler version
// and the browser's platform hosts. It checks the files that `bundled-platform-files.ts` mounts.
//
// This module must stay free of React and evaluator imports: the checker worker uses it.
import { createDocumentChecker } from '../src/document-checker.ts';
import { browserPlatform } from './browser-platforms.ts';
import { compilerBuildVersion } from './build-version.ts';

export {
    missingImportMessage,
    type DocumentCheckOptions as PlaygroundCheckOptions,
    type DocumentItem as PlaygroundDocumentItem,
    type DocumentSummary as PlaygroundDocumentSummary,
} from '../src/document-checker.ts';

const checker = createDocumentChecker({
    version: compilerBuildVersion,
    platformHost: browserPlatform,
    // The bundled platforms are mounted once, so the editor and inspection share one checked program.
    fixedModules: true,
});

/** The playground worker's item cache, for tests and benchmarks that read its statistics. */
export const playgroundItemCache = checker.itemCache;

/** The worker's cache as the session it checks, lowers, optimizes and emits with. */
export const playgroundSession = checker.session;

/** Forget every kept item. Tests use it to compare cached and uncached checks. */
export function clearPlaygroundItemCache(): void {
    checker.itemCache.clear();
}

export function checkPlaygroundSource(
    ...args: Parameters<typeof checker.checkSource>
): ReturnType<typeof checker.checkSource> {
    return checker.checkSource(...args);
}

export const playgroundDocumentSummary = checker.documentSummary;

/** `checkDocument` checking with `checkPlaygroundSource`, unless the caller brings its own. */
export function checkPlaygroundDocument(
    source: string,
    path?: string,
    check: typeof checkPlaygroundSource = checkPlaygroundSource,
    args?: unknown,
    pure?: boolean,
    overlay?: ProjectOverlay,
): ReturnType<typeof checker.checkDocument> {
    return checker.checkDocument(source, path, check, args, pure, overlay);
}

export const playgroundPromptChecker = checker.promptChecker;
