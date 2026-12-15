// The client side of the web REPL, free of React and of the `Worker` global so it can be tested
// with a fake worker. It owns the active document revision, the accepted declaration ledger, the
// latest document outcome and a bounded history of prompt cells. `ReplDriver` owns the shared
// worker slot, output, input/key ownership, Stop and platform state.
import {
    defaultReplLimits,
    describeReplPrelude,
    type ReplDeclared,
    type ReplFragment,
    type ReplOutcome,
    type ReplPrelude,
    type ReplReplayDrop,
} from '../src/repl.ts';
import { parseSource } from '../src/parse.ts';
import { type PlaygroundDocumentSummary } from './platform.ts';
import type { ReplCellEngine, ReplDocumentOutcome, ReplSuspensionToken } from './repl-protocol.ts';
import { defaultPlatformId } from '../src/platform.ts';
import { noBrowserHostMessage } from './browser-platform-state.ts';
import {
    ReplDriver,
    type ReplDriverEnd,
    type ReplDriverOptions,
    type ReplDriverState,
    type ReplDriverStatus,
    type ReplDriverWorker,
} from './repl-driver.ts';

/** The part of `Worker` the session uses. */
export type ReplWorkerLike = ReplDriverWorker;

/** One entry's result, for a prompt cell. */
export type ReplEntryResult =
    | { kind: 'outcome'; outcome: ReplOutcome }
    | { kind: 'stopped'; reason: 'stop' | 'timeout' }
    | { kind: 'failed'; message: string };

export type ReplCellEntry = {
    /** Unique for the life of the session object, for React keys. */
    key: number;
    /** The cell's ID within the session; diagnostics name cells by it. */
    cell: string;
    text: string;
    /** Absent while the cell is in flight. */
    result?: ReplEntryResult;
    /** Rough retained size, for the transcript bound. */
    size: number;
};

/** The latest document attempt, never part of cell history. */
export type ReplDocumentState = {
    result: ReplDocumentOutcome | null;
    typeErrors: string;
    status: 'idle' | 'preparing' | 'running' | 'finished' | 'failed' | 'stopped';
};

const emptyDocument: ReplDocumentState = {
    result: null,
    typeErrors: '',
    status: 'idle',
};

/** A checked definition or import the active scope exposes. */
export type ReplScopeItem = {
    name: string;
    kind: 'function' | 'constant' | 'type' | 'entry';
    type: string;
};
export type ReplScopeImport = { name: string; from: string };
export type ReplScope = {
    prelude: ReplPrelude;
    /** Authored definitions of the active document. */
    document: ReplScopeItem[];
    /** Imported aliases, from the document and the prompt ledger. */
    imports: ReplScopeImport[];
    /** Declarations accepted from prompt cells, on top of the document. */
    prompt: ReplDeclared[];
};

/**
 * A prepared reload awaiting Continue or Cancel. It holds the whole candidate: the document, the
 * surviving fragments, their refreshed declarations and the cells it would remove. It is tagged
 * with the editor revision and ledger version it was checked against, so confirmation can reject
 * anything that changed meanwhile. It runs no code.
 */
export type ReplProposal = {
    /** The candidate document that would be activated. */
    source: string;
    /** The editor revision the candidate was checked against. */
    editorRevision: number;
    /** The ledger version the fragments were replayed against. */
    ledgerVersion: number;
    document: PlaygroundDocumentSummary;
    survivors: ReplFragment[];
    /** The survivors' declarations, with types refreshed from the candidate check. */
    declared: ReplDeclared[];
    drops: ReplReplayDrop[];
    /** The engine Continue runs the entry on, captured when the reload was requested. */
    engine: ReplCellEngine;
    /** The candidate's authored virtual path. */
    path?: string;
    args?: unknown;
    /** Whether the proposal came from an editor edit, so its run should not take focus. */
    automatic: boolean;
};

export type ReplState = {
    document: ReplDocumentState;
    cells: readonly ReplCellEntry[];
    /** The prompt draft. Cancel and reload never clear it; only a successful submit or Reset. */
    draft: string;
    /** Older cells dropped to stay within the transcript limits. */
    omitted: number;
    running: boolean;
    /** Characters of source retained by the session, and its limit. */
    sessionChars: number;
    sessionLimit: number;
    /** Plain text for a status live region: running, finished, stopped, failed. */
    announcement: string;
    /** The platform console's screen, streamed from the worker. */
    output: string;
    /** The execution slot's state: idle, computing, or waiting for input or a key. */
    status: ReplDriverStatus;
    platform: string;
    platformState: unknown;
    operation?: number;
    suspension: ReplDriverState['suspension'];
    /**
     * The engine of the latest document run or prompt cell, or `undefined` when the selected
     * backend has no in-browser runner.
     */
    engine: ReplCellEngine | undefined;
    /**
     * Whether the running document entry was started by an editor edit rather than an explicit
     * Run. An automatic run never takes focus from someone typing in the source editor.
     */
    runAutomatic: boolean;
    /** Definitions and imports in scope, derived from the active document and ledger. */
    scope: ReplScope;
    /** A reload awaiting Continue / Cancel, when it would drop prompt fragments. */
    proposal?: ReplProposal;
    /** The source activated by the last successful Run, if there has been one. */
    activeSource?: string;
    /**
     * Set when the active document's platform has no browser host: it checks and compiles but
     * cannot run, so Run and the prompt are disabled with this message.
     */
    hostMessage?: string;
};

export type ReplSessionOptions = {
    createWorker: () => ReplWorkerLike;
    platformReducer?: ReplDriverOptions['platformReducer'];
    /** Wall-clock limit on one compute stretch, paused while waiting for input. */
    timeoutMs?: number;
    maxOutputChars?: number;
    maxEntries?: number;
    maxTranscriptChars?: number;
    /**
     * How long an editor edit rests before it is prepared for auto-reload. A later edit resets
     * the timer, so only the newest snapshot is ever prepared.
     */
    debounceMs?: number;
};

/** `accepted`: the cell succeeded, so a draft can be cleared. `rejected`: keep it for editing. */
export type SubmitResult = 'accepted' | 'rejected';

/** What an explicit Run did. `entry` says whether the authored entry will run. */
export type ReplRunResult =
    | { kind: 'activated'; entry: boolean }
    /** Reloading would drop prompt fragments; the proposal is in the state for confirmation. */
    | { kind: 'proposed' }
    | { kind: 'rejected'; message: string }
    | { kind: 'busy' };

type InFlightCell = {
    entry: ReplCellEntry;
    settle: (result: SubmitResult) => void;
};

/** A preparation in flight, with the versions it must still match when it returns. */
type Preparing = {
    source: string;
    editorRevision: number;
    ledgerVersion: number;
    engine: ReplCellEngine;
    path?: string;
    args?: unknown;
    /** Whether the preparation came from an editor edit rather than Run. */
    automatic: boolean;
    resolve: (result: ReplRunResult) => void;
};

export const defaultMaxTranscriptEntries = 200;
export const defaultMaxTranscriptChars = 400_000;
export const defaultReloadDebounceMs = 500;

const retainedChars = (ledger: readonly ReplFragment[]) =>
    ledger.reduce((n, f) => n + f.text.length + 1, 0);

/** Aliases a source imports, by their final path segment unless an alias names them. */
function parseImports(source: string): ReplScopeImport[] {
    const imports: ReplScopeImport[] = [];
    for (const item of parseSource(source).items) {
        if (item.kind !== 'valid' || item.value.type !== 'import') continue;
        const { path, alias } = item.value;
        imports.push({ name: alias?.text ?? path.split('.').at(-1) ?? path, from: path });
    }
    return imports;
}

export class ReplSession {
    readonly #options: Required<Omit<ReplSessionOptions, 'timeoutMs' | 'platformReducer'>>;
    readonly #driver: ReplDriver;
    readonly #unsubscribe: () => void;
    readonly #prelude: ReplPrelude;
    #listeners = new Set<() => void>();
    #state: ReplState;
    #ledger: ReplFragment[] = [];
    #promptDeclared: ReplDeclared[] = [];
    #promptImports: ReplScopeImport[] = [];
    #documentImports: ReplScopeImport[] = [];
    #documentItems: ReplScopeItem[] = [];
    #activeSource: string | undefined;
    /** The authored virtual path of the active document; `undefined` for custom source. */
    #activePath: string | undefined;
    /** The authored virtual path the editor's source belongs to. */
    #path: string | undefined;
    /** Why the active document cannot run, when its platform has no browser host. */
    #hostMessage: string | undefined;
    #document = emptyDocument;
    #generation = 0;
    #nextCell = 1;
    #nextKey = 1;
    #cells: ReplCellEntry[] = [];
    #omitted = 0;
    #announcement = '';
    #cell?: InFlightCell;
    #draft = '';
    /** Bumped by the UI on every editor source change; a proposal checked against an old one is stale. */
    #editorRevision = 0;
    /** The last editor source the UI reported, so an unchanged report schedules nothing. */
    #editorSource: string | undefined;
    /** The debounce timer for the newest editor revision. */
    #debounceTimer: ReturnType<typeof setTimeout> | undefined;
    /**
     * The newest revision that arrived while the execution slot was busy. Only one is kept: the
     * latest edit wins, and it is prepared as soon as the slot is idle again.
     */
    #pendingAuto: { source: string; revision: number; engine: ReplCellEngine } | undefined;
    /** A revision the user cancelled, so an unchanged edit is not offered again. */
    #dismissedRevision: number | undefined;
    /** Whether the running document entry came from an editor edit. */
    #automaticRun = false;
    /**
     * The engine of the latest operation, or `undefined` when the selected backend has no
     * in-browser runner. Operations capture their engine with the call, so this only records
     * what ran last and what queued automatic work may still follow.
     */
    #engine: ReplCellEngine | undefined = 'reference';
    /** Bumped when the ledger gains or loses a fragment, and on Reset. */
    #ledgerVersion = 0;
    #proposal: ReplProposal | undefined;
    #preparing: Preparing | undefined;

    constructor(options: ReplSessionOptions) {
        this.#options = {
            maxOutputChars: 1_000_000,
            maxEntries: defaultMaxTranscriptEntries,
            maxTranscriptChars: defaultMaxTranscriptChars,
            debounceMs: defaultReloadDebounceMs,
            ...options,
        };
        this.#prelude = describeReplPrelude();
        this.#driver = new ReplDriver({
            createWorker: options.createWorker,
            platformReducer: options.platformReducer,
            timeoutMs: options.timeoutMs,
            maxOutputChars: this.#options.maxOutputChars,
        });
        this.#state = this.#snapshot();
        this.#unsubscribe = this.#driver.subscribe(() => this.#publish());
    }

    // Arrow functions so they can be passed straight to `useSyncExternalStore`.
    subscribe = (listener: () => void) => {
        this.#listeners.add(listener);
        return () => void this.#listeners.delete(listener);
    };
    getState = () => this.#state;

    #scope(): ReplScope {
        return {
            prelude: this.#prelude,
            document: this.#documentItems,
            imports: [...this.#documentImports, ...this.#promptImports],
            prompt: this.#promptDeclared,
        };
    }

    #snapshot(): ReplState {
        const driver = this.#driver.getState();
        return {
            document: this.#document,
            cells: this.#cells,
            draft: this.#draft,
            omitted: this.#omitted,
            running: driver.status !== 'idle',
            sessionChars: retainedChars(this.#ledger),
            sessionLimit: defaultReplLimits.maxSessionChars,
            announcement: this.#announcement,
            output: driver.output,
            status: driver.status,
            platform: driver.platform,
            platformState: driver.platformState,
            operation: driver.operation,
            suspension: driver.suspension,
            engine: this.#engine,
            runAutomatic: this.#automaticRun,
            scope: this.#scope(),
            ...(this.#proposal !== undefined ? { proposal: this.#proposal } : {}),
            ...(this.#activeSource !== undefined ? { activeSource: this.#activeSource } : {}),
            ...(this.#hostMessage !== undefined ? { hostMessage: this.#hostMessage } : {}),
        };
    }
    #publish(announcement?: string) {
        if (announcement !== undefined) this.#announcement = announcement;
        this.#state = this.#snapshot();
        for (const listener of [...this.#listeners]) listener();
    }

    /** The accepted declarations, for tests and display. */
    get ledger(): readonly ReplFragment[] {
        return this.#ledger;
    }
    get generation() {
        return this.#generation;
    }
    get editorRevision() {
        return this.#editorRevision;
    }
    get ledgerVersion() {
        return this.#ledgerVersion;
    }

    /**
     * The UI calls this on every editor source change, whether or not the text checks: typing,
     * Autoformat, and example selection all come through here. Only the newest revision survives
     * the debounce, and it is prepared as soon as the execution slot is idle. The engine is
     * captured with the revision: changing the selector alone never runs or re-queues anything.
     */
    setEditorSource(source: string, engine: ReplCellEngine = 'reference') {
        if (source === this.#editorSource) return;
        this.#editorSource = source;
        this.#editorRevision++;
        // Another edit clears a cancelled revision: the user is asking about something new.
        this.#dismissedRevision = undefined;
        // A newer edit makes any visible proposal stale; replace it rather than leave a
        // Continue button that can only reject.
        this.#proposal = undefined;
        this.#scheduleAuto(source, this.#editorRevision, engine);
        this.#publish();
    }

    /**
     * Record the engine the UI has selected for future operations. Switching never reruns,
     * discards or re-queues anything already running or already prepared, and the session keeps
     * its ledger. A queued automatic reload is dropped when the new selection has no in-browser
     * runner; one held under a runnable engine keeps the engine its edit captured.
     */
    setEngine = (engine: ReplCellEngine | undefined) => {
        if (engine === this.#engine) return;
        this.#engine = engine;
        if (engine === undefined) {
            // Nothing can run on the selected backend: a debounced or held automatic reload
            // has no engine to wait for.
            this.#cancelDebounce();
            this.#pendingAuto = undefined;
        }
        this.#publish();
    };

    /**
     * Record the virtual path the editor's document belongs to (an example's authored path).
     * Relative platform headers resolve against it, so a new path is a new editor revision;
     * call it before `setEditorSource` for the same selection.
     */
    setDocumentPath(path: string | undefined) {
        if (path === this.#path) return;
        this.#path = path;
        this.#editorSource = undefined;
        this.#proposal = undefined;
        this.noteEditorChange();
    }

    /** Record an editor revision without a snapshot (tests, and callers that only have a token). */
    noteEditorChange() {
        this.#editorRevision++;
        this.#dismissedRevision = undefined;
        this.#publish();
    }

    #cancelDebounce() {
        if (this.#debounceTimer === undefined) return;
        clearTimeout(this.#debounceTimer);
        this.#debounceTimer = undefined;
    }

    #scheduleAuto(source: string, revision: number, engine: ReplCellEngine) {
        this.#cancelDebounce();
        this.#debounceTimer = setTimeout(() => {
            this.#debounceTimer = undefined;
            this.#considerAutoReload(source, revision, engine);
        }, this.#options.debounceMs);
    }

    /** Whether the one execution slot is occupied. */
    #busy() {
        return this.#driver.getState().status !== 'idle';
    }

    /**
     * Prepare the newest editor snapshot only if it is still current and the slot is free. While
     * the slot is busy the revision is held, not applied: an edit never interrupts a run or a
     * pending input/key wait.
     */
    #considerAutoReload(source: string, revision: number, engine: ReplCellEngine) {
        if (revision !== this.#editorRevision || source !== this.#editorSource) return;
        if (revision === this.#dismissedRevision) return;
        if (this.#busy()) {
            this.#pendingAuto = { source, revision, engine };
            return;
        }
        // An explicit Run may already have activated this exact document.
        if (source === this.#activeSource) return;
        void this.#prepare({
            source,
            path: this.#path,
            editorRevision: revision,
            engine,
            automatic: true,
        });
    }

    /** Prepare the newest held revision once the slot is idle. */
    #drainAuto() {
        const pending = this.#pendingAuto;
        if (!pending || this.#busy()) return;
        this.#pendingAuto = undefined;
        this.#considerAutoReload(pending.source, pending.revision, pending.engine);
    }

    /** Update the prompt draft; the session owns it so Cancel can leave it untouched. */
    setDraft(text: string) {
        if (text === this.#draft) return;
        this.#draft = text;
        this.#publish();
    }

    #trimCells() {
        let chars = this.#cells.reduce((n, cell) => n + cell.size, 0);
        let first = 0;
        // Never drop the newest cell: it may be in flight.
        while (
            this.#cells.length - first > 1 &&
            (this.#cells.length - first > this.#options.maxEntries ||
                chars > this.#options.maxTranscriptChars)
        ) {
            chars -= this.#cells[first++]!.size;
        }
        if (first) {
            this.#cells = this.#cells.slice(first);
            this.#omitted += first;
        }
    }

    #finishCell(entry: ReplCellEntry, result: ReplEntryResult) {
        const size = entry.text.length + JSON.stringify(result).length;
        this.#cells = this.#cells.map((cell) =>
            cell.key === entry.key ? { ...entry, result, size } : cell,
        );
        this.#trimCells();
    }

    #appendFragment(fragment: ReplFragment, declared: readonly ReplDeclared[]) {
        this.#ledger = [...this.#ledger, fragment];
        this.#ledgerVersion++;
        if (declared.length) this.#promptDeclared = [...this.#promptDeclared, ...declared];
        this.#promptImports = parseImports(this.#ledger.map((one) => one.text).join('\n'));
    }

    /**
     * Submit one cell. Resolves when it settles. Nothing is retained unless the operation's own
     * success outcome arrives; a document is checked against the active revision when there is one.
     */
    submit(text: string, engine: ReplCellEngine = 'reference'): Promise<SubmitResult> {
        if (this.#busy() || text.trim() === '' || this.#hostMessage !== undefined)
            return Promise.resolve('rejected');
        this.#automaticRun = false;
        // The cell runs on the engine chosen at submission, even if the selector changes later.
        this.#engine = engine;
        const cell = String(this.#nextCell++);
        const entry: ReplCellEntry = {
            key: this.#nextKey++,
            cell,
            text,
            size: text.length,
        };
        this.#cells = [...this.#cells, entry];
        this.#trimCells();
        this.#publish(`Running cell ${cell}`);
        return new Promise<SubmitResult>((settle) => {
            this.#cell = { entry, settle };
            try {
                this.#driver.startCell(
                    {
                        accepted: this.#ledger,
                        cell: { id: cell, text },
                        engine,
                        ...(this.#activeSource !== undefined
                            ? { document: this.#activeSource }
                            : {}),
                        ...(this.#activePath !== undefined
                            ? { documentPath: this.#activePath }
                            : {}),
                    },
                    (end) => this.#endCell(entry, end),
                );
            } catch (error) {
                this.#endCell(entry, {
                    kind: 'failed',
                    message: error instanceof Error ? error.message : String(error),
                });
            }
        });
    }

    #endCell(entry: ReplCellEntry, end: ReplDriverEnd) {
        const flight = this.#cell;
        this.#cell = undefined;
        let result: ReplEntryResult;
        let accepted = false;
        if (end.kind === 'cell') {
            const { outcome } = end;
            if (outcome.kind === 'declared' || outcome.kind === 'value') {
                if (outcome.fragment) this.#appendFragment(outcome.fragment, outcome.declared);
            }
            result = { kind: 'outcome', outcome };
            accepted = outcome.kind !== 'error';
        } else if (end.kind === 'stopped') {
            result = { kind: 'stopped', reason: end.reason };
        } else {
            result = {
                kind: 'failed',
                message:
                    end.kind === 'failed'
                        ? end.message
                        : 'The worker returned an unexpected result.',
            };
        }
        this.#finishCell(entry, result);
        this.#publish(accepted ? `Cell ${entry.cell} finished` : `Cell ${entry.cell} did not run`);
        flight?.settle(accepted ? 'accepted' : 'rejected');
        this.#drainAuto();
    }

    /**
     * Prepare a Run: the candidate document is checked strictly on its own and every retained
     * fragment is then replayed on top, off the main thread. Preparation never runs candidate
     * code. With no drops the snapshot is activated and its entry started; with drops the state
     * carries a proposal for Continue / Cancel. The entry runs on `engine`, which a proposal
     * remembers for Continue.
     */
    runDocument(
        source: string,
        options: { engine?: ReplCellEngine; args?: unknown } = {},
    ): Promise<ReplRunResult> {
        // An explicit Run bypasses the debounce and supersedes anything automatic in flight.
        this.#cancelDebounce();
        this.#pendingAuto = undefined;
        this.#dismissedRevision = undefined;
        // A newer Run supersedes any proposal still waiting for confirmation.
        this.#proposal = undefined;
        if (this.#preparing?.automatic) this.#driver.stop();
        if (this.#busy()) return Promise.resolve({ kind: 'busy' });
        return this.#prepare({
            source,
            path: this.#path,
            editorRevision: this.#editorRevision,
            engine: options.engine ?? 'reference',
            args: options.args,
            automatic: false,
        });
    }

    /**
     * Start one check-only preparation on the shared slot, replacing the previous document block.
     * The caller supplies the versions the result must still match.
     */
    #prepare(request: {
        source: string;
        path?: string;
        editorRevision: number;
        engine: ReplCellEngine;
        args?: unknown;
        automatic: boolean;
    }): Promise<ReplRunResult> {
        const preparing: Preparing = {
            ...request,
            ledgerVersion: this.#ledgerVersion,
            resolve: () => {},
        };
        return new Promise<ReplRunResult>((resolve) => {
            preparing.resolve = resolve;
            this.#preparing = preparing;
            this.#document = { ...emptyDocument, status: 'preparing' };
            this.#publish('Preparing the document');
            try {
                this.#driver.startPrepare(
                    {
                        source: preparing.source,
                        ...(preparing.path !== undefined ? { path: preparing.path } : {}),
                        accepted: this.#ledger,
                    },
                    (end) => this.#endPrepare(preparing, end),
                );
            } catch (error) {
                this.#endPrepare(preparing, {
                    kind: 'failed',
                    message: error instanceof Error ? error.message : String(error),
                });
            }
        });
    }

    /** Settle one preparation, applying it only if the versions it checked still hold. */
    #endPrepare(preparing: Preparing, end: ReplDriverEnd) {
        if (this.#preparing !== preparing) return;
        this.#preparing = undefined;

        const reject = (
            message: string,
            announcement: string,
            status: 'failed' | 'stopped' = 'failed',
        ): void => {
            // An obsolete automatic check describes a source the editor no longer has.
            if (preparing.automatic && preparing.editorRevision !== this.#editorRevision) {
                this.#document = emptyDocument;
                this.#publish();
            } else {
                this.#document = {
                    result: { kind: 'error', message },
                    typeErrors: '',
                    status,
                };
                this.#publish(announcement);
            }
            preparing.resolve({ kind: 'rejected', message });
            this.#drainAuto();
        };

        if (end.kind === 'stopped' || end.kind === 'failed') {
            // A timeout or an internal failure aborts the whole proposal, not one fragment.
            const message =
                end.kind === 'failed'
                    ? `Preparing the document failed: ${end.message}`
                    : end.reason === 'timeout'
                      ? 'Preparing the document timed out; the previous scope is unchanged.'
                      : 'Preparation was stopped; the previous scope is unchanged.';
            reject(
                message,
                'Run aborted: the document was not reloaded',
                end.kind === 'stopped' ? 'stopped' : 'failed',
            );
            return;
        }
        if (end.kind !== 'prepare') {
            reject('The worker returned an unexpected result.', 'Run aborted');
            return;
        }
        if (end.prepare.kind === 'rejected') {
            // The candidate itself did not check: not a proposal, so the old scope stays usable.
            reject(end.prepare.message, 'Run rejected: the document did not check');
            return;
        }
        // A newer edit or a changed ledger invalidates the proposal before it is ever shown.
        if (preparing.editorRevision !== this.#editorRevision) {
            reject(
                'The editor changed while the document was being prepared; Run again.',
                'Run rejected: the editor changed while preparing',
            );
            return;
        }
        if (preparing.ledgerVersion !== this.#ledgerVersion) {
            reject(
                'The session changed while the document was being prepared; Run again.',
                'Run rejected: the session changed while preparing',
            );
            return;
        }
        this.#document = emptyDocument;
        const { document, survivors, declared, drops } = end.prepare;
        if (!drops.length) {
            // Compatible: apply it directly. This starts the entry exactly once.
            const entry = this.#applyReload(
                preparing.source,
                document,
                survivors,
                declared,
                preparing.engine,
                preparing.automatic,
                preparing.args,
                preparing.path,
            );
            preparing.resolve({ kind: 'activated', entry });
            this.#drainAuto();
            return;
        }
        // A revision the user already cancelled is never offered again on its own.
        if (preparing.automatic && preparing.editorRevision === this.#dismissedRevision) {
            preparing.resolve({
                kind: 'rejected',
                message: 'This reload was cancelled; edit again or Run to retry.',
            });
            this.#drainAuto();
            return;
        }
        this.#proposal = {
            source: preparing.source,
            editorRevision: preparing.editorRevision,
            ledgerVersion: preparing.ledgerVersion,
            document,
            survivors,
            declared,
            drops,
            engine: preparing.engine,
            ...(preparing.path !== undefined ? { path: preparing.path } : {}),
            args: preparing.args,
            automatic: preparing.automatic,
        };
        this.#publish(
            `Reload ready: ${drops.length} prompt ${drops.length === 1 ? 'cell' : 'cells'} would be removed`,
        );
        preparing.resolve({ kind: 'proposed' });
        this.#drainAuto();
    }

    /** Atomically adopt a checked document and ledger, or only its scope. */
    #applyReload(
        source: string,
        document: PlaygroundDocumentSummary,
        survivors: readonly ReplFragment[],
        declared: readonly ReplDeclared[],
        engine: ReplCellEngine,
        automatic: boolean,
        args?: unknown,
        path?: string,
    ): boolean {
        this.#activeSource = source;
        this.#activePath = path;
        this.#documentItems = document.items;
        this.#documentImports = parseImports(source);
        this.#ledger = [...survivors];
        this.#promptDeclared = [...declared];
        this.#promptImports = parseImports(survivors.map((one) => one.text).join('\n'));
        this.#automaticRun = automatic && document.entry;
        this.#document = document.entry ? { ...emptyDocument, status: 'running' } : emptyDocument;
        this.#driver.setPlatform(document.platform ?? defaultPlatformId);
        if (document.runnable === false) {
            // Compile-only: the scope is checked and loaded, but nothing can run or be prompted.
            this.#hostMessage = noBrowserHostMessage(document.platform ?? defaultPlatformId);
            this.#automaticRun = false;
            this.#document = emptyDocument;
            this.#driver.clearConsole();
            this.#publish(this.#hostMessage);
            return false;
        }
        this.#hostMessage = undefined;
        if (document.entry) {
            this.#engine = engine;
            this.#publish(automatic ? 'Running the edited document' : 'Running the document');
            this.#driver.startDocument(source, (end) => this.#endDocument(end), engine, args, path);
        } else {
            this.#driver.clearConsole();
            this.#publish('Document scope loaded; it has no entry to run');
        }
        return document.entry;
    }

    /** Why a proposal can no longer be applied, if the editor or ledger changed. */
    #staleReason(proposal: ReplProposal): string | undefined {
        if (proposal.editorRevision !== this.#editorRevision)
            return 'The editor changed since this reload was prepared; Run again.';
        if (proposal.ledgerVersion !== this.#ledgerVersion)
            return 'The session changed since this reload was prepared; Run again.';
        return undefined;
    }

    /** Confirm a prepared reload. Versions are checked again here, not just when it opened. */
    continueProposal(): ReplRunResult {
        const proposal = this.#proposal;
        if (!proposal)
            return { kind: 'rejected', message: 'There is no reload proposal to continue.' };
        const stale = this.#staleReason(proposal);
        if (stale) {
            this.#proposal = undefined;
            this.#document = {
                result: { kind: 'error', message: stale },
                typeErrors: '',
                status: 'failed',
            };
            this.#publish('Reload not applied: the proposal was out of date');
            return { kind: 'rejected', message: stale };
        }
        if (this.#driver.getState().status !== 'idle') return { kind: 'busy' };
        this.#proposal = undefined;
        // Replacing the ledger with the survivors removes at least one fragment.
        this.#ledgerVersion++;
        const entry = this.#applyReload(
            proposal.source,
            proposal.document,
            proposal.survivors,
            proposal.declared,
            proposal.engine,
            proposal.automatic,
            proposal.args,
            proposal.path,
        );
        return { kind: 'activated', entry };
    }

    /** Dismiss a prepared reload without changing the scope, draft or transcript. */
    cancelProposal() {
        if (!this.#proposal) return;
        // Remember this revision: auto-reload must not reopen the same popover until the user
        // edits again or asks to Run.
        this.#dismissedRevision = this.#proposal.editorRevision;
        this.#proposal = undefined;
        this.#publish('Reload cancelled; the session is unchanged');
        this.#drainAuto();
    }

    #endDocument(end: ReplDriverEnd) {
        // A runtime failure never rolls back the checked scope.
        this.#automaticRun = false;
        if (end.kind === 'document') {
            this.#document = {
                result: end.result,
                typeErrors: end.typeErrors,
                status: end.result.kind === 'error' ? 'failed' : 'finished',
            };
        } else {
            this.#document = {
                result: {
                    kind: 'error',
                    message:
                        end.kind === 'stopped' || end.kind === 'failed'
                            ? end.message
                            : 'The worker returned an unexpected result.',
                },
                typeErrors: '',
                status: end.kind === 'stopped' ? 'stopped' : 'failed',
            };
        }
        this.#publish(
            this.#document.status === 'finished'
                ? 'The document run finished'
                : this.#document.status === 'stopped'
                  ? 'The document run was stopped'
                  : 'The document run failed',
        );
        // The slot is free: prepare only the newest edit that arrived while it was busy.
        this.#drainAuto();
    }

    /** Terminate the running operation and dismiss any proposal. A checked scope is kept. */
    stop = () => {
        if (this.#proposal) {
            this.#dismissedRevision = this.#proposal.editorRevision;
            this.#proposal = undefined;
            this.#publish('Reload cancelled; the session is unchanged');
        }
        this.#driver.stop();
        // Stop ends the operation, so any revision held during it may now be prepared.
        this.#drainAuto();
    };

    getPlatformState = (id: string) => this.#driver.getPlatformState(id);
    dispatchPlatform = (id: string, event: unknown) => this.#driver.dispatchPlatform(id, event);
    send = (token: ReplSuspensionToken, value: unknown) => this.#driver.send(token, value);

    /** Answer a `getInput` in the running program. */
    sendLine = (line: string) => this.#driver.sendLine(line);
    /** Answer a `waitKey`; keys pressed before the request are buffered. */
    sendKey = (key: string, operation?: number) => this.#driver.sendKey(key, operation);

    /** Forget the ledger, transcript and terminal; the active document and scope stay. */
    reset() {
        const flight = this.#cell;
        this.#cell = undefined;
        const preparing = this.#preparing;
        this.#preparing = undefined;
        this.#cancelDebounce();
        this.#pendingAuto = undefined;
        this.#dismissedRevision = undefined;
        this.#automaticRun = false;
        this.#driver.reset();
        flight?.settle('rejected');
        preparing?.resolve({
            kind: 'rejected',
            message: 'The session was reset while the document was being prepared.',
        });
        this.#proposal = undefined;
        this.#generation++;
        this.#ledger = [];
        this.#ledgerVersion++;
        this.#promptDeclared = [];
        this.#promptImports = [];
        this.#cells = [];
        this.#omitted = 0;
        this.#nextCell = 1;
        this.#draft = '';
        this.#document = emptyDocument;
        this.#publish('Session reset');
    }

    /** Release the worker (on unmount) without changing the scope. */
    dispose() {
        const flight = this.#cell;
        this.#cell = undefined;
        const preparing = this.#preparing;
        this.#preparing = undefined;
        this.#cancelDebounce();
        this.#pendingAuto = undefined;
        this.#proposal = undefined;
        this.#unsubscribe();
        this.#driver.dispose();
        flight?.settle('rejected');
        preparing?.resolve({ kind: 'rejected', message: 'The session was disposed.' });
    }
}
