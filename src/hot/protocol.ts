import type { ProjectOverlay } from '../project-files.ts';
/**
 * Transport-neutral hot-reload messages (docs/plans/hot-reload.md).
 *
 * A browser worker carries these over `postMessage`; the CLI drives the same session directly.
 * Nothing here names a transport, a DOM type or a Node module. Every request carries a `request`
 * id, and events report what the session did without echoing it: the client correlates a reply to
 * a suspension by the suspension's own request id.
 */
import type { ReplCell, ReplDeclared, ReplFragment, ReplOutcome, ReplReplayDrop } from '../repl.ts';

/** The engine a session runs. Only `reference` is hot in this landing. */
export type HotEngine = 'reference' | 'ts' | 'wasm';

/**
 * A transport-neutral summary of a checked document, for a client's scope display. It carries no
 * compiler types so a worker can post it as-is.
 */
export type HotDocumentSummary = {
    items: { name: string; kind: 'function' | 'constant' | 'type' | 'entry'; type: string }[];
    /** Whether the document has an entry expression to run. */
    entry: boolean;
    /** The selected platform's canonical ID. */
    platform?: string;
    /** Whether the platform has a browser host; absent when the client does not know. */
    runnable?: boolean;
};

/**
 * What a running program is waiting for. `input` and `key` are the evaluator's built-in host
 * requests; any other kind is a platform operation the embedding host must complete.
 */
export type HotSuspension = { kind: string; payload?: unknown };

/** Where a session is, as a client displays it. */
export type HotStatus = {
    kind: 'idle' | 'running' | 'input' | 'key' | 'suspended' | 'exited' | 'failed';
    /** The selected platform's id, when the document has one. */
    platform?: string;
    /** Whether the document has an entry expression to run. */
    entry: boolean;
    /** A message for `failed` (and any future diagnostic detail). */
    detail?: string;
};

/** One reason a candidate document cannot be hot-swapped onto the running program. */
export type HotDisagreement = {
    kind: 'definition' | 'type' | 'platform';
    /** The definition, hosted operation or platform a message should name. */
    name: string;
    /** What the running program has, rendered for a person. */
    oldType?: string;
    /** What the candidate would install, rendered for a person. */
    newType?: string;
};

/** Open a document, or restart one from scratch. */
export type HotLoadRequest = {
    request: number;
    kind: 'load';
    pure?: boolean;
    source: string;
    path?: string;
    overlay?: ProjectOverlay;
    /** True when this replaces a running document and discards its state. */
    full?: boolean;
    /** The REPL ledger a full reload replays into the new runtime. */
    accepted?: ReplFragment[];
    /** Arguments for a document entry that takes them, when an adapter supplies any. */
    args?: unknown;
    /**
     * Structured-cloneable platform snapshots, keyed by canonical platform ID. The adapter
     * reads the selected platform's entry to seed its host.
     */
    snapshots?: unknown;
    /**
     * A document a browser checker already checked with these `args`, in that client's own
     * cloneable shape. A worker that understands it runs it without checking `source` again;
     * every other consumer ignores it.
     */
    checked?: unknown;
    /** The engine to run; only `reference` is hot in this landing. */
    engine?: HotEngine;
};

/** Check a candidate document against the running program without changing anything. */
export type HotSwapCheckRequest = {
    request: number;
    kind: 'swap-check';
    source: string;
    path?: string;
    overlay?: ProjectOverlay;
    accepted: ReplFragment[];
};

/** Commit the last checked candidate. */
export type HotSwapApplyRequest = { request: number; kind: 'swap-apply'; token: number };

/** Check and run one REPL cell against the live program and its platform. */
export type HotEvalRequest = {
    request: number;
    kind: 'eval';
    accepted: ReplFragment[];
    cell: ReplCell;
};

/** Answer a suspension. `request` is the id the `suspended` event carried. */
export type HotReplyRequest = { request: number; kind: 'reply'; value: unknown };

export type HotStatusRequest = { request: number; kind: 'status' };
export type HotStopRequest = { request: number; kind: 'stop' };
export type HotResetRequest = { request: number; kind: 'reset' };

/** Every client-to-session message. */
export type HotRequest =
    | HotLoadRequest
    | HotSwapCheckRequest
    | HotSwapApplyRequest
    | HotEvalRequest
    | HotReplyRequest
    | HotStatusRequest
    | HotStopRequest
    | HotResetRequest;

/** A session that has a document and may be run. */
export type HotReadyEvent = {
    kind: 'ready';
    request: number;
    platform?: string;
    entry: boolean;
    status: HotStatus;
    /** The loaded document's scope summary. */
    document?: HotDocumentSummary;
};

/** How a document entry ended, as a client displays it. */
export type HotProgramOutcome =
    | { kind: 'platform' }
    | { kind: 'unit' }
    | { kind: 'value'; value: string }
    | { kind: 'error'; message: string };

/** The program wrote to its stdout. `cell` names the REPL cell when a cell wrote it. */
export type HotOutputEvent = { kind: 'output'; text: string; cell?: string };

/** The checker selected a platform for the document. */
export type HotPlatformSelectedEvent = { kind: 'platform-selected'; platform: string };

/** A platform operation event the embedding host should observe or forward. */
export type HotPlatformEvent = { kind: 'platform'; event: unknown };

/** The running program paused at a safe point and needs an answer. */
export type HotSuspendedEvent = {
    kind: 'suspended';
    request: number;
    suspension: HotSuspension;
};

/**
 * How an edited document's expressions differ from the ones the session has (docs/plans/
 * repl-feedback.md, D3). `line` is where the expression starts in the document the change is
 * read from: the candidate's for an addition or edit, the running document's for a removal.
 */
export type HotCellChange = {
    kind: 'added' | 'edited' | 'removed';
    text: string;
    /** The expression an edit replaces. */
    oldText?: string;
    line: number;
};

/** What adopting a candidate did to the document's cells, for the transcript. */
export type HotCellSwap = {
    changes: HotCellChange[];
    /** The cells whose earlier results no longer describe the document (edited or removed). */
    stale: string[];
    /** Every cell of the adopted document with its current line, in source order. */
    layout: { id: string; line: number }[];
    /** The document had finished and now has cells to run again; its end will be reported again. */
    resumed: boolean;
};

/** A candidate was checked: what changed, what would drop, and every disagreement. */
export type HotSwapCheckedEvent = {
    kind: 'swap-checked';
    request: number;
    token: number;
    changed: string[];
    drops: ReplReplayDrop[];
    disagreements: HotDisagreement[];
    survivors: ReplFragment[];
    declared: ReplDeclared[];
    /** How the candidate's expressions differ from the running document's cells. */
    cells?: HotCellChange[];
    /** The candidate's scope summary. */
    document?: HotDocumentSummary;
};

/** A candidate was committed while the program kept running. */
export type HotSwappedEvent = {
    kind: 'swapped';
    request: number;
    token: number;
    changed: string[];
    survivors: ReplFragment[];
    declared: ReplDeclared[];
    /** What the swap did to the document's cells, when it has any. */
    cells?: HotCellSwap;
    /** The adopted document's scope summary. */
    document?: HotDocumentSummary;
};

/** The candidate did not check, or its replay failed; nothing was adopted. */
export type HotSwapRejectedEvent = { kind: 'swap-rejected'; request: number; message: string };

/** One REPL cell finished, however it ended. */
export type HotCellCompleteEvent = {
    kind: 'cell-complete';
    request: number;
    /** The cell the outcome belongs to. */
    cell?: string;
    outcome: ReplOutcome;
};

/**
 * One of a main-less document's expressions finished, however it ended (docs/plans/repl-feedback.md,
 * D2). `line` is where the expression starts in the document. The outcome's diagnostics already
 * name document positions.
 */
export type HotDocumentCellEvent = {
    kind: 'document-cell';
    cell: { id: string; text: string; line: number };
    outcome: ReplOutcome;
};

/** The document's entry returned or threw, for adapters that report a program outcome. */
export type HotDocumentCompleteEvent = {
    kind: 'document-complete';
    /** The load request that started this document. */
    request: number;
    result: HotProgramOutcome;
    /** Whether the document is a platform application rather than a standalone value. */
    platform: boolean;
    /** Deferred type errors the run accepted, rendered; empty when there were none. */
    typeErrors: string;
};

/** A full reload was adopted: a fresh runtime replayed the surviving REPL fragments. */
export type HotReloadedEvent = {
    kind: 'reloaded';
    request: number;
    survivors: ReplFragment[];
    declared: ReplDeclared[];
    drops: ReplReplayDrop[];
    /** The reloaded document's scope summary. */
    document?: HotDocumentSummary;
};

/** The program stopped. */
export type HotExitEvent = { kind: 'exit'; status?: number };

/** The session's current status, in reply to a `status` request. */
export type HotStatusEvent = { kind: 'status'; status: HotStatus };

/**
 * The session could not carry out a request. `request` names the failed operation when there is
 * one; an adapter-level failure with no operation fails the current document.
 */
export type HotFailedEvent = { kind: 'failed'; request?: number; message: string };

/** Every session-to-client message. */
export type HotEvent =
    | HotReadyEvent
    | HotOutputEvent
    | HotPlatformSelectedEvent
    | HotPlatformEvent
    | HotSuspendedEvent
    | HotSwapCheckedEvent
    | HotSwappedEvent
    | HotSwapRejectedEvent
    | HotCellCompleteEvent
    | HotDocumentCellEvent
    | HotDocumentCompleteEvent
    | HotReloadedEvent
    | HotExitEvent
    | HotStatusEvent
    | HotFailedEvent;
