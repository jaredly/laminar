// The client side of the web REPL, free of React and of the `Worker` global so it can be tested
// with a fake worker. It owns the active document revision, the accepted declaration ledger, the
// transcript and one execution slot shared by document runs and prompt cells. `ReplDriver` owns
// the worker, output, input/key ownership, Stop and file synchronization; this session decides
// what is in scope and what the transcript records.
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
import { MemoryFiles } from './demo-io-host.ts';
import {
    ReplDriver,
    type ReplDriverEnd,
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

/** What a Run recorded in the transcript. */
export type ReplDocumentResult =
    | ReplEntryResult
    /** The document activated, but has no authored entry to run. */
    | { kind: 'scope' }
    /** The document activated; a caller's compiled adapter will run its entry. */
    | { kind: 'loaded' }
    | { kind: 'done'; result: string; typeErrors: string }
    | { kind: 'rejected'; message: string };

export type ReplCellEntry = {
    kind: 'cell';
    /** Unique for the life of the session object, for React keys. */
    key: number;
    /** The cell's ID within the session; diagnostics name cells by it. */
    cell: string;
    text: string;
    /** Absent while the cell is in flight. */
    result?: ReplEntryResult;
    /** Names this cell declared that a confirmed reload removed from the session. */
    removed?: string[];
    /** Rough retained size, for the transcript bound. */
    size: number;
};

export type ReplDocumentEntry = {
    kind: 'document';
    key: number;
    /** A short label; the transcript never repeats the whole document. */
    text: string;
    /** Whether the authored entry was started. */
    ran: boolean;
    /** Absent while the document's entry is running. */
    result?: ReplDocumentResult;
    size: number;
};

export type ReplEntry = ReplCellEntry | ReplDocumentEntry;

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
    /** Whether Continue should start the document entry (`false` for the compiled adapter). */
    execute: boolean;
};

export type ReplState = {
    entries: readonly ReplEntry[];
    /** The prompt draft. Cancel and reload never clear it; only a successful submit or Reset. */
    draft: string;
    /** Older entries dropped to stay within the transcript limits. */
    omitted: number;
    running: boolean;
    /** Characters of source retained by the session, and its limit. */
    sessionChars: number;
    sessionLimit: number;
    /** Plain text for a status live region: running, finished, stopped, failed. */
    announcement: string;
    /** The active terminal, streamed from the worker. */
    output: string;
    /** The last operation's final value or error. */
    result: string;
    /** Deferred type errors from the last document run. */
    typeErrors: string;
    /** The execution slot's state: idle, computing, or waiting for input or a key. */
    status: ReplDriverStatus;
    /** Definitions and imports in scope, derived from the active document and ledger. */
    scope: ReplScope;
    /** A reload awaiting Continue / Cancel, when it would drop prompt fragments. */
    proposal?: ReplProposal;
    /** The source activated by the last successful Run, if there has been one. */
    activeSource?: string;
    /** Why the last Run was rejected, if it was. */
    runError?: string;
};

export type ReplSessionOptions = {
    createWorker: () => ReplWorkerLike;
    /** The one authoritative file store, shown in the Files panel. */
    files?: MemoryFiles;
    /** Wall-clock limit on one compute stretch, paused while waiting for input. */
    timeoutMs?: number;
    maxOutputChars?: number;
    maxEntries?: number;
    maxTranscriptChars?: number;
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
    execute: boolean;
    resolve: (result: ReplRunResult) => void;
};

export const defaultReplTimeoutMs = 20_000;
export const defaultMaxTranscriptEntries = 200;
export const defaultMaxTranscriptChars = 400_000;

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
    readonly #options: Required<ReplSessionOptions>;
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
    #runError: string | undefined;
    #generation = 0;
    #nextCell = 1;
    #nextKey = 1;
    #entries: ReplEntry[] = [];
    #omitted = 0;
    #announcement = '';
    #cell?: InFlightCell;
    #draft = '';
    /** Bumped by the UI on every editor source change; a proposal checked against an old one is stale. */
    #editorRevision = 0;
    /** Bumped when the ledger gains or loses a fragment, and on Reset. */
    #ledgerVersion = 0;
    #proposal: ReplProposal | undefined;
    #preparing: Preparing | undefined;

    constructor(options: ReplSessionOptions) {
        this.#options = {
            files: new MemoryFiles(),
            timeoutMs: defaultReplTimeoutMs,
            maxOutputChars: 1_000_000,
            maxEntries: defaultMaxTranscriptEntries,
            maxTranscriptChars: defaultMaxTranscriptChars,
            ...options,
        };
        this.#prelude = describeReplPrelude();
        this.#driver = new ReplDriver({
            createWorker: options.createWorker,
            files: this.#options.files,
            timeoutMs: this.#options.timeoutMs,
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
            entries: this.#entries,
            draft: this.#draft,
            omitted: this.#omitted,
            running: driver.status !== 'idle',
            sessionChars: retainedChars(this.#ledger),
            sessionLimit: defaultReplLimits.maxSessionChars,
            announcement: this.#announcement,
            output: driver.output,
            result: driver.result,
            typeErrors: driver.typeErrors,
            status: driver.status,
            scope: this.#scope(),
            ...(this.#proposal !== undefined ? { proposal: this.#proposal } : {}),
            ...(this.#activeSource !== undefined ? { activeSource: this.#activeSource } : {}),
            ...(this.#runError !== undefined ? { runError: this.#runError } : {}),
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

    /** The UI calls this on every editor source change, whether or not the text checks. */
    noteEditorChange() {
        this.#editorRevision++;
        this.#publish();
    }

    /** Update the prompt draft; the session owns it so Cancel can leave it untouched. */
    setDraft(text: string) {
        if (text === this.#draft) return;
        this.#draft = text;
        this.#publish();
    }

    #trim() {
        let chars = this.#entries.reduce((n, e) => n + e.size, 0);
        let entries = this.#entries;
        // Never drop the newest entry: it may be in flight.
        while (
            entries.length > 1 &&
            (entries.length > this.#options.maxEntries || chars > this.#options.maxTranscriptChars)
        ) {
            chars -= entries[0]!.size;
            entries = entries.slice(1);
            this.#omitted++;
        }
        this.#entries = entries;
    }

    #replaceEntry(entry: ReplEntry, result: ReplEntryResult | ReplDocumentResult) {
        const size = entry.text.length + JSON.stringify(result).length;
        const next = { ...entry, result, size } as ReplEntry;
        this.#entries = this.#entries.map((e) => (e.key === entry.key ? next : e));
        this.#trim();
        return next;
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
    submit(text: string): Promise<SubmitResult> {
        if (this.#driver.getState().status !== 'idle' || text.trim() === '')
            return Promise.resolve('rejected');
        const cell = String(this.#nextCell++);
        const entry: ReplCellEntry = {
            kind: 'cell',
            key: this.#nextKey++,
            cell,
            text,
            size: text.length,
        };
        this.#entries = [...this.#entries, entry];
        this.#trim();
        this.#publish(`Running cell ${cell}`);
        return new Promise<SubmitResult>((settle) => {
            this.#cell = { entry, settle };
            try {
                this.#driver.startCell(
                    {
                        accepted: this.#ledger,
                        cell: { id: cell, text },
                        ...(this.#activeSource !== undefined
                            ? { document: this.#activeSource }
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
                    end.kind === 'document'
                        ? end.result
                        : end.kind === 'prepare'
                          ? 'The worker returned an unexpected result.'
                          : end.message,
            };
        }
        this.#replaceEntry(entry, result);
        this.#publish(accepted ? `Cell ${entry.cell} finished` : `Cell ${entry.cell} did not run`);
        flight?.settle(accepted ? 'accepted' : 'rejected');
    }

    /**
     * Prepare a Run: the candidate document is checked strictly on its own and every retained
     * fragment is then replayed on top, off the main thread. Preparation never runs candidate
     * code. With no drops the snapshot is activated and its entry started; with drops the state
     * carries a proposal for Continue / Cancel. With `execute: false` the caller runs the entry
     * (the compiled TypeScript adapter).
     */
    runDocument(source: string, options: { execute?: boolean } = {}): Promise<ReplRunResult> {
        const execute = options.execute !== false;
        if (this.#driver.getState().status !== 'idle') return Promise.resolve({ kind: 'busy' });
        // A newer Run supersedes any proposal still waiting for confirmation.
        this.#proposal = undefined;
        const preparing: Preparing = {
            source,
            editorRevision: this.#editorRevision,
            ledgerVersion: this.#ledgerVersion,
            execute,
            resolve: () => {},
        };
        return new Promise<ReplRunResult>((resolve) => {
            preparing.resolve = resolve;
            this.#preparing = preparing;
            this.#publish('Preparing the document');
            try {
                this.#driver.startPrepare({ source, accepted: this.#ledger }, (end) =>
                    this.#endPrepare(preparing, end),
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

        const reject = (message: string, announcement: string): void => {
            this.#runError = message;
            this.#appendRejectedDocument(preparing.source, message);
            this.#publish(announcement);
            preparing.resolve({ kind: 'rejected', message });
        };

        if (end.kind === 'stopped' || end.kind === 'failed') {
            // A timeout or an internal failure aborts the whole proposal, not one fragment.
            const message =
                end.kind === 'failed'
                    ? `Preparing the document failed: ${end.message}`
                    : end.reason === 'timeout'
                      ? 'Preparing the document timed out; the previous scope is unchanged.'
                      : 'Preparation was stopped; the previous scope is unchanged.';
            reject(message, 'Run aborted: the document was not reloaded');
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
        const { document, survivors, declared, drops } = end.prepare;
        if (!drops.length) {
            // Compatible: apply it directly. This starts the entry exactly once.
            const entry = this.#applyReload(
                preparing.source,
                document,
                survivors,
                declared,
                preparing.execute,
            );
            preparing.resolve({ kind: 'activated', entry });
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
            execute: preparing.execute,
        };
        this.#runError = undefined;
        this.#publish(
            `Reload ready: ${drops.length} prompt ${drops.length === 1 ? 'cell' : 'cells'} would be removed`,
        );
        preparing.resolve({ kind: 'proposed' });
    }

    /** Atomically adopt a checked document and ledger, or only its scope. */
    #applyReload(
        source: string,
        document: PlaygroundDocumentSummary,
        survivors: readonly ReplFragment[],
        declared: readonly ReplDeclared[],
        execute: boolean,
    ): boolean {
        this.#activeSource = source;
        this.#documentItems = document.items;
        this.#documentImports = parseImports(source);
        this.#ledger = [...survivors];
        this.#promptDeclared = [...declared];
        this.#promptImports = parseImports(survivors.map((one) => one.text).join('\n'));
        this.#runError = undefined;

        const entry: ReplDocumentEntry = {
            kind: 'document',
            key: this.#nextKey++,
            text: 'main.lm',
            ran: false,
            size: source.length,
        };
        entry.ran = execute && document.entry;
        this.#entries = [...this.#entries, entry];
        this.#trim();

        if (execute && document.entry) {
            this.#publish('Running the document');
            this.#driver.startDocument(source, (end) => this.#endDocument(entry, end));
        } else {
            entry.result = document.entry ? { kind: 'loaded' } : { kind: 'scope' };
            this.#publish(
                document.entry
                    ? 'Document loaded'
                    : 'Document scope loaded; it has no entry to run',
            );
        }
        return document.entry;
    }

    /** Record a rejected Run in the transcript. */
    #appendRejectedDocument(source: string, message: string) {
        const entry: ReplDocumentEntry = {
            kind: 'document',
            key: this.#nextKey++,
            text: 'main.lm',
            ran: false,
            result: { kind: 'rejected', message },
            size: source.length + message.length,
        };
        this.#entries = [...this.#entries, entry];
        this.#trim();
    }

    /** Mark the transcript cells whose declarations a confirmed reload removed. */
    #markRemoved(drops: readonly ReplReplayDrop[]) {
        if (!drops.length) return;
        const names = new Map(drops.map((drop) => [drop.cell, drop.names]));
        this.#entries = this.#entries.map((entry) =>
            entry.kind === 'cell' && names.has(entry.cell)
                ? { ...entry, removed: names.get(entry.cell)! }
                : entry,
        );
        this.#trim();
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
            this.#runError = stale;
            this.#publish('Reload not applied: the proposal was out of date');
            return { kind: 'rejected', message: stale };
        }
        if (this.#driver.getState().status !== 'idle') return { kind: 'busy' };
        this.#proposal = undefined;
        // Replacing the ledger with the survivors removes at least one fragment.
        this.#ledgerVersion++;
        this.#markRemoved(proposal.drops);
        const entry = this.#applyReload(
            proposal.source,
            proposal.document,
            proposal.survivors,
            proposal.declared,
            proposal.execute,
        );
        return { kind: 'activated', entry };
    }

    /** Dismiss a prepared reload without changing the scope, draft or transcript. */
    cancelProposal() {
        if (!this.#proposal) return;
        this.#proposal = undefined;
        this.#publish('Reload cancelled; the session is unchanged');
    }

    #endDocument(entry: ReplDocumentEntry, end: ReplDriverEnd) {
        if (end.kind === 'cell' || end.kind === 'prepare') return;
        const result: ReplDocumentResult =
            end.kind === 'document'
                ? { kind: 'done', result: end.result, typeErrors: end.typeErrors }
                : end.kind === 'stopped'
                  ? { kind: 'stopped', reason: end.reason }
                  : { kind: 'failed', message: end.message };
        // A runtime failure never rolls back the checked scope.
        this.#replaceEntry(entry, result);
        this.#publish(
            end.kind === 'document'
                ? 'The document run finished'
                : end.kind === 'stopped'
                  ? 'The document run was stopped'
                  : 'The document run failed',
        );
    }

    /** Terminate the running operation and dismiss any proposal. A checked scope is kept. */
    stop = () => {
        if (this.#proposal) {
            this.#proposal = undefined;
            this.#publish('Reload cancelled; the session is unchanged');
        }
        this.#driver.stop();
    };

    /** Answer a `getInput` in the running program. */
    sendLine = (line: string) => this.#driver.sendLine(line);
    /** Answer a `waitKey`; keys pressed before the request are buffered. */
    sendKey = (key: string) => this.#driver.sendKey(key);

    /** Forget the ledger, transcript and terminal; the active document and scope stay. */
    reset() {
        const flight = this.#cell;
        this.#cell = undefined;
        const preparing = this.#preparing;
        this.#preparing = undefined;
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
        this.#entries = [];
        this.#omitted = 0;
        this.#nextCell = 1;
        this.#draft = '';
        this.#runError = undefined;
        this.#publish('Session reset');
    }

    /** Release the worker (on unmount) without changing the scope. */
    dispose() {
        const flight = this.#cell;
        this.#cell = undefined;
        const preparing = this.#preparing;
        this.#preparing = undefined;
        this.#proposal = undefined;
        this.#unsubscribe();
        this.#driver.dispose();
        flight?.settle('rejected');
        preparing?.resolve({ kind: 'rejected', message: 'The session was disposed.' });
    }
}
