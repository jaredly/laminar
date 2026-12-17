import type { ReplDeclared, ReplFragment, ReplReplayDrop } from '../src/repl.ts';
import type { Backend } from './backends.ts';
import type { Inspection } from './inspect.ts';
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
};

/**
 * Check a candidate document strictly on its own, then replay the retained fragments on top of
 * it, without running either. The answer is a reload proposal or the reason it was rejected.
 */
export type CheckerCheckRequest = {
    kind: 'check';
    source: string;
    path?: string;
    /** The retained ledger snapshot to recheck, in submission order. */
    accepted: ReplFragment[];
};

export type CheckerRequestBody = CheckerInspectRequest | CheckerCheckRequest;
export type CheckerRequest = CheckerRequestBody & { id: number };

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
