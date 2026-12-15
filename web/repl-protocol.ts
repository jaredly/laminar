import type {
    ReplCell,
    ReplDeclared,
    ReplFragment,
    ReplOutcome,
    ReplReplayDrop,
} from '../src/repl.ts';
import type { PlaygroundDocumentSummary } from './platform.ts';

/**
 * Messages between a REPL client and `repl.worker.ts`. Every request runs one operation on one
 * fresh worker, and every reply carries that operation's ID, so a client can drop anything from an
 * operation it has stopped. A pending `getInput` or `waitKey` also carries its own request ID: the
 * worker accepts exactly one reply for it and ignores duplicates or late ones.
 */

/** One operation's in-memory files, by path. The client owns the authoritative copy. */
export type ReplFileSnapshot = Readonly<Record<string, Uint8Array>>;

/** Engines that can run a prompt cell. Prepare and reply messages never name an engine. */
export type ReplCellEngine = 'reference' | 'wasm';

/** Engines that can run a playground document. Compiled TypeScript has no prompt-cell mode. */
export type ReplDocumentEngine = ReplCellEngine | 'compiled';

/** Run the playground document and its platform entry on one engine. */
export type ReplDocumentRequest = {
    kind: 'document';
    engine: ReplDocumentEngine;
    operation: number;
    source: string;
    /** The authoritative file state at the moment the operation starts. */
    files: ReplFileSnapshot;
};

/** Check and run one prompt cell, optionally against a playground document. */
export type ReplCellRequest = {
    kind: 'cell';
    /** The engine that runs the cell's expression; checking is the same on both. */
    engine: ReplCellEngine;
    operation: number;
    accepted: ReplFragment[];
    cell: ReplCell;
    /** The document whose platform, policy and definitions the cell inherits. */
    document?: string;
    files?: ReplFileSnapshot;
};

/**
 * Check a candidate document and replay the retained fragments on top of it, without running
 * either. The answer is a reload proposal, or the reason the candidate itself was rejected.
 */
export type ReplPrepareRequest = {
    kind: 'prepare';
    operation: number;
    /** The candidate document, checked strictly on its own before anything is replayed. */
    source: string;
    /** The retained ledger snapshot to recheck, in submission order. */
    accepted: ReplFragment[];
};

export type ReplRunRequest = ReplDocumentRequest | ReplCellRequest | ReplPrepareRequest;

/** Resume the matching suspension with one line of input or one key (`""` times out `waitKey`). */
export type ReplReplyRequest = {
    kind: 'reply';
    operation: number;
    request: number;
    value: string;
};

export type ReplWorkerRequest = ReplRunRequest | ReplReplyRequest;

/** A chunk of stdout. A large write is split, so no single message is unbounded. */
export type ReplOutputMessage = {
    kind: 'output';
    operation: number;
    text: string;
};

/** A file the program completed writing (or deleting), reported as it happens. */
export type ReplFileMessage = {
    kind: 'file';
    operation: number;
    path: string;
    bytes?: Uint8Array;
};

/** The program paused for the host; `request` names this particular pause. */
export type ReplSuspendedMessage = {
    kind: 'suspended';
    operation: number;
    request: number;
    suspension: 'input' | 'key';
    /** For `key`: how long the terminal waits before resuming with `""`. */
    milliseconds?: number;
};

export type ReplDocumentCompleteMessage = {
    kind: 'document-complete';
    operation: number;
    /** The final value, or the error that ended the run. */
    result: string;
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
    | ReplFileMessage
    | ReplSuspendedMessage
    | ReplDocumentCompleteMessage
    | ReplCellCompleteMessage
    | ReplPreparedMessage
    | ReplPrepareRejectedMessage
    | ReplFailedMessage;
