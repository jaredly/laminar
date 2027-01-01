// What the checker worker does for each request, free of `self` so a test can call it directly.
import { CompileError } from '../src/frontend.ts';
import { replayReplLedger } from '../src/repl.ts';
import { cachedChecker, type CachedChecker } from './checker-cache.ts';
import type {
    CheckerCheckRequest,
    CheckerInspectRequest,
    CheckerReplyBody,
    CheckerRequestBody,
} from './checker-protocol.ts';
import { browserPlatform, defaultPlatformId } from './browser-platforms.ts';
import { checkedRunOf } from './checked-run.ts';
import { inspectSource } from './inspect.ts';
import {
    checkPlaygroundDocument,
    checkPlaygroundSource,
    playgroundPromptChecker,
} from './platform.ts';

/**
 * How many whole check results the worker keeps. It is only a short-circuit for an identical
 * re-request: the inspection of a document and the strict check Run makes of it, a repeated Run,
 * and the one document's two modes when it is not clean. Everything else, an edit or a return to
 * an earlier document, is the item cache's job, which keeps the checked items rather than whole
 * documents.
 */
export const checkerCacheEntries = 2;

export type Checker = {
    handle(request: CheckerRequestBody): CheckerReplyBody;
    /** The cached `checkPlaygroundSource` every request goes through. */
    readonly check: CachedChecker<ReturnType<typeof checkPlaygroundSource>>;
};

/** `checkSource` is a parameter so a test can count how often a document is really checked. */
export function createChecker(
    checkSource: typeof checkPlaygroundSource = checkPlaygroundSource,
): Checker {
    const check = cachedChecker(checkSource, checkerCacheEntries);
    const inspect = (request: CheckerInspectRequest): CheckerReplyBody => ({
        kind: 'inspected',
        inspection: inspectSource(request.source, request.backend, true, request.path, {
            check,
            pure: request.pure,
            overlay: request.overlay,
        }),
    });
    /**
     * Check the candidate strictly on its own, then replay the retained fragments on top of it.
     * Neither step runs any code, and the candidate is never adopted here; the client decides
     * whether to apply the survivors. A candidate that fails its own check is a rejection, not a
     * proposal, so the old document stays usable.
     */
    const prepare = (request: CheckerCheckRequest): CheckerReplyBody => {
        const candidate = checkPlaygroundDocument(
            request.source,
            request.path,
            check,
            request.args,
            request.pure,
            request.overlay,
        );
        if (!candidate.ok) return { kind: 'prepare-rejected', message: candidate.message };
        // The same deferred mode under which cells were accepted; the document's own strict
        // check above is what guarantees its types before any fragment is replayed.
        const checker = playgroundPromptChecker(request.source, {
            typeErrors: 'defer',
            path: request.path,
            pure: request.pure,
            overlay: request.overlay,
        });
        const replay = replayReplLedger(request.accepted, checker);
        if (replay.kind === 'aborted') return { kind: 'failed', message: replay.message };
        const document = {
            ...candidate.document,
            runnable:
                browserPlatform(candidate.document.platform ?? defaultPlatformId) !== undefined,
        };
        return {
            kind: 'prepared',
            document,
            // Only something that will run needs the program; a scope-only reload does not.
            // A document that runs its expressions as cells is checked by the runner in that shape;
            // the strict check here covered only its declarations, so it has no program to adopt.
            ...(document.entry && document.runnable && candidate.checked.cells.length === 0
                ? { checked: checkedRunOf(candidate.checked, document) }
                : {}),
            survivors: replay.survivors,
            declared: replay.declared,
            drops: replay.drops,
        };
    };
    return {
        check,
        handle(request) {
            try {
                return request.kind === 'inspect' ? inspect(request) : prepare(request);
            } catch (error) {
                return {
                    kind: 'failed',
                    message:
                        error instanceof CompileError
                            ? error.render()
                            : error instanceof Error
                              ? error.message
                              : String(error),
                };
            }
        },
    };
}
