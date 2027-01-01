import type { ProjectOverlay } from '../src/project-files.ts';
import type { BrowserPlatformSuspension, ReplCellEngine } from '../src/browser-platform.ts';
import type {
    ReplCell,
    ReplDeclared,
    ReplFragment,
    ReplOutcome,
    ReplReplayDrop,
} from '../src/repl.ts';
import type { CheckedRun } from './checked-run.ts';
import type { PlaygroundDocumentSummary } from './platform.ts';

/**
 * Messages between a REPL client and `repl.worker.ts`. Every request runs one operation on one
 * fresh worker (preparing a reload is not one of them: that is the checker's),  and every reply carries that operation's ID, so a client can drop anything from an
 * operation it has stopped. A pending host suspension also carries its own request ID: the
 * worker accepts exactly one reply for it and ignores duplicates or late ones.
 */

/** Platform-owned, structured-clone snapshots keyed by canonical manifest ID. */
export type ReplPlatformSnapshots = ReadonlyMap<string, unknown>;

// Engines that can run both prompt cells and documents are declared with the platform contract.
export type { ReplCellEngine };

/** Run the playground document and its platform entry on one engine. */
export type ReplDocumentRequest = {
    kind: 'document';
    pure?: boolean;
    engine: ReplCellEngine;
    operation: number;
    source: string;
    /** The document's authored virtual path; omitted for custom source. */
    path?: string;
    overlay?: ProjectOverlay;
    snapshots?: ReplPlatformSnapshots;
    /** Opaque platform startup arguments supplied by the view. */
    args?: unknown;
    /**
     * The checker's strict check of this source with these arguments. When present the worker
     * runs it without checking `source` again.
     */
    checked?: CheckedRun;
};

/** Check and run one prompt cell, optionally against a playground document. */
export type ReplCellRequest = {
    kind: 'cell';
    pure?: boolean;
    /** The engine that runs the cell's expression; checking is engine-independent. */
    engine: ReplCellEngine;
    operation: number;
    accepted: ReplFragment[];
    cell: ReplCell;
    /** The document whose platform, policy and definitions the cell inherits. */
    document?: string;
    /** The authored virtual path of `document`. */
    documentPath?: string;
    overlay?: ProjectOverlay;
    snapshots?: ReplPlatformSnapshots;
};

/**
 * Check a candidate document and replay the retained fragments on top of it, without running
 * either. The answer is a reload proposal, or the reason the candidate itself was rejected. The
 * checker worker (`checker.worker.ts`) answers it, never a run worker; the driver speaks this
 * shape to its preparer and the replies reuse the messages below.
 */
export type ReplPrepareRequest = {
    kind: 'prepare';
    pure?: boolean;
    operation: number;
    /** The candidate document, checked strictly on its own before anything is replayed. */
    source: string;
    /** The candidate's authored virtual path; omitted for custom source. */
    path?: string;
    overlay?: ProjectOverlay;
    /** The retained ledger snapshot to recheck, in submission order. */
    accepted: ReplFragment[];
    /** The input of the run this prepares, which the checked program is built with. */
    args?: unknown;
};

export type ReplRunRequest = ReplDocumentRequest | ReplCellRequest;

/** Resume the matching suspension with a platform-owned value. */
export type ReplReplyRequest = {
    kind: 'reply';
    operation: number;
    request: number;
    value: unknown;
};

/**
 * What a driver posts to a worker. A prepare is answered by the checker (through `checkerPreparer`),
 * never by a run worker.
 */
export type ReplWorkerRequest = ReplRunRequest | ReplPrepareRequest | ReplReplyRequest;

/** A chunk of stdout. A large write is split, so no single message is unbounded. */
export type ReplOutputMessage = {
    kind: 'output';
    operation: number;
    text: string;
};

/** The checked program's canonical platform, even if it has no browser host. */
export type ReplPlatformSelectedMessage = {
    kind: 'platform-selected';
    operation: number;
    platform: string;
};

/** A platform-owned event (structured-cloneable). */
export type ReplPlatformMessage = {
    kind: 'platform';
    operation: number;
    event: unknown;
};

export type ReplSuspensionToken = { operation: number; request: number };

/** The program paused for the host; the token names this particular pause. */
export type ReplSuspendedMessage = ReplSuspensionToken & {
    kind: 'suspended';
    suspension: BrowserPlatformSuspension;
};

/** A platform entry reports its exit status separately through platform events. */
export type ReplDocumentOutcome =
    | { kind: 'platform' }
    | { kind: 'unit' }
    | { kind: 'value'; value: string }
    | { kind: 'error'; message: string };

export type ReplDocumentCompleteMessage = {
    kind: 'document-complete';
    operation: number;
    result: ReplDocumentOutcome;
    /** Deferred type errors reported while checking. */
    typeErrors: string;
};

export type ReplCellCompleteMessage = {
    kind: 'cell-complete';
    operation: number;
    outcome: ReplOutcome;
};

/** A candidate document passed; the fragments that survive and those it drops. No code ran. */
export type ReplPreparedMessage = {
    kind: 'prepared';
    operation: number;
    document: PlaygroundDocumentSummary;
    survivors: ReplFragment[];
    /** The survivors' declarations, with types refreshed from the candidate check. */
    declared: ReplDeclared[];
    drops: ReplReplayDrop[];
    /** The checked program for the run, when there is one; see `CheckerPreparedReply`. */
    checked?: CheckedRun;
};

/** The candidate document itself failed its strict check; the old document stays active. */
export type ReplPrepareRejectedMessage = {
    kind: 'prepare-rejected';
    operation: number;
    message: string;
};

/** An unexpected failure outside the language, such as the worker's runtime throwing. */
export type ReplFailedMessage = {
    kind: 'failed';
    operation: number;
    message: string;
};

export type ReplWorkerMessage =
    | ReplOutputMessage
    | ReplPlatformSelectedMessage
    | ReplPlatformMessage
    | ReplSuspendedMessage
    | ReplDocumentCompleteMessage
    | ReplCellCompleteMessage
    | ReplPreparedMessage
    | ReplPrepareRejectedMessage
    | ReplFailedMessage;
