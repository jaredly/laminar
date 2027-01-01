import type { ProjectOverlay } from '../src/project-files.ts';
import type { ReplDeclared, ReplFragment, ReplReplayDrop } from '../src/repl.ts';
import type { Backend } from './backends.ts';
import type { Inspection } from './inspect.ts';
import type { CheckedRun } from './checked-run.ts';
import type { PlaygroundDocumentSummary } from './platform.ts';

/**
 * Messages between the page and `checker.worker.ts`, the one long-lived worker that checks. Every
 * request carries an `id` that its reply echoes, so the client can drop a reply whose request has
 * been replaced. The worker keeps a result cache, so an inspection and a check of the same
 * document check it once.
 */

/** The inspection views of a document (the compiler panes). */
export type CheckerInspectRequest = {
    kind: 'inspect';
    source: string;
    backend: Backend;
    /** The document's authored virtual path; omitted for custom source (`/playground/main.lm`). */
    path?: string;
    overlay?: ProjectOverlay;
    pure?: boolean;
    /**
     * The picker example the document is, if it is one: a hint that lets the worker fetch the
     * example's precompiled items before it checks. It never changes what is found.
     */
    example?: string;
};

/**
 * Check a candidate document strictly on its own, then replay the retained fragments on top of
 * it, without running either. The answer is a reload proposal or the reason it was rejected.
 */
export type CheckerCheckRequest = {
    kind: 'check';
    source: string;
    path?: string;
    overlay?: ProjectOverlay;
    pure?: boolean;
    /** The retained ledger snapshot to recheck, in submission order. */
    accepted: ReplFragment[];
    /**
     * The view's input for the run this check prepares. It reaches the platform's entry call, so
     * the checked program is only the one to run when it was checked with the same input.
     */
    args?: unknown;
};

export type CheckerRequestBody = CheckerInspectRequest | CheckerCheckRequest;
export type CheckerRequest = CheckerRequestBody & { id: number };

/**
 * Serve the language server on `port`, which is transferred with the message, in place of any
 * earlier connection. JSON-RPC runs on the port and shares nothing with the requests above.
 */
export type CheckerConnectRequest = { kind: 'lsp-connect'; port: MessagePort };

/** Everything the page posts to the checker worker. */
export type CheckerMessage = CheckerRequest | CheckerConnectRequest;

/** The kinds a client keeps one newest request of. */
export type CheckerRequestKind = CheckerRequestBody['kind'];

export type CheckerInspectedReply = { kind: 'inspected'; inspection: Inspection };

/** A candidate document passed; the fragments that survive and those it drops. No code ran. */
export type CheckerPreparedReply = {
    kind: 'prepared';
    document: PlaygroundDocumentSummary;
    survivors: ReplFragment[];
    /** The survivors' declarations, with types refreshed from the candidate check. */
    declared: ReplDeclared[];
    drops: ReplReplayDrop[];
    /**
     * The checked program, for a runner to adopt instead of checking the document again. Absent
     * when there is nothing to run (no entry, or a platform with no browser host).
     */
    checked?: CheckedRun;
};

/** The candidate document itself failed its strict check; the old document stays active. */
export type CheckerRejectedReply = { kind: 'prepare-rejected'; message: string };

/** An unexpected failure outside the language, such as the worker's runtime throwing. */
export type CheckerFailedReply = { kind: 'failed'; message: string };

export type CheckerReplyBody =
    | CheckerInspectedReply
    | CheckerPreparedReply
    | CheckerRejectedReply
    | CheckerFailedReply;
export type CheckerReply = CheckerReplyBody & { id: number };
