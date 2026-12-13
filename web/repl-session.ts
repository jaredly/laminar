// The client side of the web REPL, free of React and of the `Worker` global so it can be tested
// with a fake worker. It owns the active document revision, the accepted declaration ledger, the
// transcript and one execution slot shared by document runs and prompt cells. `ReplDriver` owns
// the worker, output, input/key ownership, Stop and file synchronization; this session decides
// what is in scope and what the transcript records.
import { CompileError } from '../src/frontend.ts';
import {
    checkReplCell,
    defaultReplLimits,
    describeReplPrelude,
    type ReplDeclared,
    type ReplFragment,
    type ReplOutcome,
    type ReplPrelude,
} from '../src/repl.ts';
import { parseSource } from '../src/parse.ts';
import { checkPlaygroundSource, playgroundPromptChecker } from './platform.ts';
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

export type ReplState = {
    entries: readonly ReplEntry[];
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
    | { kind: 'rejected'; message: string }
    | { kind: 'busy' };

type InFlightCell = {
    entry: ReplCellEntry;
    settle: (result: SubmitResult) => void;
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

/** Authored type declarations, which the executable item list does not describe. */
function parseTypeItems(source: string): ReplScopeItem[] {
    const items: ReplScopeItem[] = [];
    for (const item of parseSource(source).items) {
        if (item.kind !== 'valid') continue;
        const value = item.value;
        if (value.type === 'type-alias' || value.type === 'nominal')
            items.push({ name: value.name.text, kind: 'type', type: value.name.text });
    }
    return items;
}

/** A document has something to run when it authored an expression or a `main`. */
const documentHasEntry = (items: readonly ReplScopeItem[]) =>
    items.some(
        (item) => item.kind === 'entry' || (item.kind === 'function' && item.name === 'main'),
    );

/** Render a checked source's diagnostics when it reports them instead of throwing. */
function renderDiagnostics(
    source: string,
    checked: ReturnType<typeof checkPlaygroundSource>,
): string {
    try {
        const sources = checked.sources;
        const error =
            typeof sources === 'string'
                ? CompileError.of(source, checked.diagnostics)
                : CompileError.inSources(sources, checked.diagnostics);
        return error.render();
    } catch {
        return checked.diagnostics.map((one) => one.message).join('\n');
    }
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
                message: end.kind === 'document' ? end.result : end.message,
            };
        }
        this.#replaceEntry(entry, result);
        this.#publish(accepted ? `Cell ${entry.cell} finished` : `Cell ${entry.cell} did not run`);
        flight?.settle(accepted ? 'accepted' : 'rejected');
    }

    /**
     * Snapshot the editor, check it strictly, then check every retained prompt fragment on top.
     * Only when both pass is the snapshot activated; a declarations-only document just changes
     * scope. With `execute: false` the caller runs the entry (the compiled TypeScript adapter).
     */
    runDocument(source: string, options: { execute?: boolean } = {}): ReplRunResult {
        const execute = options.execute !== false;
        if (this.#driver.getState().status !== 'idle') return { kind: 'busy' };

        const entry: ReplDocumentEntry = {
            kind: 'document',
            key: this.#nextKey++,
            text: 'main.lm',
            ran: false,
            size: source.length,
        };
        const reject = (message: string, announcement: string): ReplRunResult => {
            this.#runError = message;
            entry.result = { kind: 'rejected', message };
            this.#entries = [...this.#entries, entry];
            this.#trim();
            this.#publish(announcement);
            return { kind: 'rejected', message };
        };

        const document = this.#checkDocument(source);
        if (!document.ok)
            return reject(document.message, 'Run rejected: the document did not check');

        const ledger = this.#checkLedger(source);
        if (!ledger.ok)
            return reject(
                ledger.message,
                'Run rejected: an existing prompt definition would be invalid',
            );

        // Both checks passed: activate the snapshot atomically, before anything runs.
        this.#activeSource = source;
        this.#documentItems = document.items;
        this.#documentImports = parseImports(source);
        this.#promptDeclared = ledger.declared;
        this.#runError = undefined;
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
        return { kind: 'activated', entry: document.entry };
    }

    #endDocument(entry: ReplDocumentEntry, end: ReplDriverEnd) {
        if (end.kind === 'cell') return;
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

    /** Strictly check a candidate document; a module host or platform mismatch is a rejection. */
    #checkDocument(
        source: string,
    ): { ok: true; items: ReplScopeItem[]; entry: boolean } | { ok: false; message: string } {
        try {
            const checked = checkPlaygroundSource(source, { typeErrors: 'strict' });
            if (checked.diagnostics.length)
                return { ok: false, message: renderDiagnostics(source, checked) };
            // The `entry` kind and the implicit `main` are executable; everything else is scope.
            const items: ReplScopeItem[] = checked.items.map((item) => ({
                name: item.name,
                kind: item.kind,
                type: item.type,
            }));
            // Executable items do not describe type aliases, so read those from the source.
            const known = new Set(items.map((item) => `${item.kind}:${item.name}`));
            for (const item of parseTypeItems(source))
                if (!known.has(`${item.kind}:${item.name}`)) items.push(item);
            return { ok: true, items, entry: documentHasEntry(items) };
        } catch (error) {
            const message =
                error instanceof CompileError
                    ? error.render()
                    : error instanceof Error
                      ? error.message
                      : String(error);
            return { ok: false, message };
        }
    }

    /** Phase 3 is all-or-nothing: any retained fragment that no longer checks rejects the Run. */
    #checkLedger(
        source: string,
    ): { ok: true; declared: ReplDeclared[] } | { ok: false; message: string } {
        if (!this.#ledger.length) return { ok: true, declared: [] };
        // The same deferred mode the worker uses to accept cells, so anything retained is
        // rechecked under the rules that admitted it.
        const checker = playgroundPromptChecker(source, { typeErrors: 'defer' });
        let accepted: ReplFragment[] = [];
        const declared: ReplDeclared[] = [];
        for (const fragment of this.#ledger) {
            const outcome = checkReplCell(
                accepted,
                { id: fragment.id, text: fragment.text },
                { check: checker },
            );
            if (outcome.kind === 'error')
                return {
                    ok: false,
                    message: [
                        `Prompt cell ${fragment.id} would no longer check against the editor:`,
                        ...outcome.diagnostics.map((one) => `${one.code}: ${one.message}`),
                    ].join('\n'),
                };
            if (outcome.kind === 'checked') declared.push(...outcome.declared);
            accepted = [...accepted, fragment];
        }
        return { ok: true, declared };
    }

    /** Terminate the running operation. A checked scope is kept. */
    stop = () => {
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
        this.#driver.reset();
        flight?.settle('rejected');
        this.#generation++;
        this.#ledger = [];
        this.#promptDeclared = [];
        this.#promptImports = [];
        this.#entries = [];
        this.#omitted = 0;
        this.#nextCell = 1;
        this.#runError = undefined;
        this.#publish('Session reset');
    }

    /** Release the worker (on unmount) without changing the scope. */
    dispose() {
        const flight = this.#cell;
        this.#cell = undefined;
        this.#unsubscribe();
        this.#driver.dispose();
        flight?.settle('rejected');
    }
}
