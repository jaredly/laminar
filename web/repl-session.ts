import { sameOverlay, type ProjectOverlay } from '../src/project-files.ts';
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
import { noBrowserHostMessage } from './browser-platforms.ts';
import type { CheckedRun } from './checked-run.ts';
import { type PlaygroundDocumentSummary } from './platform.ts';
import type { PlatformSchema } from '../src/browser-platform.ts';
import type { ReplCellEngine, ReplDocumentOutcome, ReplSuspensionToken } from './repl-protocol.ts';
import { attachesEngine } from '../src/repl-engine-traits.ts';
import { defaultPlatformId } from '../src/platform/manifest.ts';
import {
    ReplDriver,
    type ReplDriverEnd,
    type ReplDriverOptions,
    type ReplDriverState,
    type ReplDriverStatus,
    type ReplDriverWorker,
} from './repl-driver.ts';
import { HotDriver, type HotDriverEnd, type HotDriverWorker } from './hot-driver.ts';
import type { HotCellChange, HotCellSwap, HotDisagreement } from '../src/hot/protocol.ts';
import { gameHostPlatform } from './host-draft.ts';
import { describeCellChanges } from '../src/document-cells.ts';

/** The part of `Worker` the session uses. */
export type ReplWorkerLike = ReplDriverWorker;

type RebuiltHost = { worker: ReplDriverWorker; revision: number };
export type ReplRunOptions = {
    engine?: ReplCellEngine;
    args?: unknown;
    overlay?: ProjectOverlay;
    rebuiltHost?: RebuiltHost;
};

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
    /**
     * Set for a cell the document ran (its top-level expressions), not one typed at the prompt.
     * `line` is where the expression starts in the document.
     */
    origin?: { kind: 'document'; line: number };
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

/** What a hot swap announces: the definitions, and the document cells it replaced. */
const reloadedAnnouncement = (cells: HotCellSwap | undefined): string => {
    const changes = describeCellChanges(cells?.changes ?? []);
    return changes ? `Definitions reloaded; document cells ${changes}` : 'Definitions reloaded';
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
    /**
     * How a hot proposal is confirmed. `hot-drop` applies the checked definitions while the
     * program keeps running; `hot-full` restarts and discards live state. Absent for a plain
     * reload, which replaces the document and restarts it.
     */
    kind?: 'hot-drop' | 'hot-full';
    /** The checked candidate a `hot-drop` applies. */
    token?: number;
    /** Why a `hot-full` candidate cannot hot-swap; each names the state's old and new type. */
    disagreements?: HotDisagreement[];
    /** The document expressions the candidate edits, adds or removes (their cells follow). */
    cells?: HotCellChange[];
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
    overlay?: ProjectOverlay;
    args?: unknown;
    /** The checker's program for `args`, handed to the runner when Continue starts it. */
    checked?: CheckedRun;
    /** Whether the proposal came from an editor edit, so its run should not take focus. */
    automatic: boolean;
    rebuiltHost?: RebuiltHost;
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
    hostRevision?: number;
    platformState: unknown;
    /**
     * The active document's `derives schema` descriptors and encoders, for the platform view's
     * input form. Empty when the platform requires none.
     */
    platformSchemas: readonly PlatformSchema[];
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
    /** Whether a live hot session exists on a persistent reference worker. */
    hot: boolean;
    /**
     * Whether a prompt cell is in flight. A running program is not busy: cells and automatic
     * edits proceed against the live session.
     */
    cellBusy: boolean;
    /** Definitions and imports in scope, derived from the active document and ledger. */
    scope: ReplScope;
    /** A reload awaiting Continue / Cancel, when it would drop prompt fragments. */
    proposal?: ReplProposal;
    /** The source activated by the last successful Run, if there has been one. */
    activeSource?: string;
    projectOutOfSync?: boolean;
    /**
     * Set when the active document's platform has no browser host: it checks and compiles but
     * cannot run, so Run and the prompt are disabled with this message.
     */
    hostMessage?: string;
    /**
     * Set when an editor edit cannot hot-reload the active program on the selected backend
     * (Direct Wasm): nothing restarts, and Run is the explicit way to reload it.
     */
    hotUnsupported?: string;
};

export type ReplSessionOptions = {
    pure?: boolean;
    createWorker: () => ReplWorkerLike;
    /** What checks a candidate document for a run or reload; see `ReplDriverOptions`. */
    createPreparer: () => ReplWorkerLike;
    /**
     * A persistent worker for the reference engine's live program. When absent, every run and
     * cell keeps the one-worker-per-operation behavior.
     */
    createHotWorker?: () => HotDriverWorker;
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
    overlay?: ProjectOverlay;
    args?: unknown;
    /**
     * The arguments the checker was asked to check with. An explicit Run's own; an automatic
     * reload's best guess, the remembered ones. A checked program is only handed to the runner
     * when the arguments finally chosen are these.
     */
    checkArgs?: unknown;
    rebuiltHost?: RebuiltHost;
    /** Whether the preparation came from an editor edit rather than Run. */
    automatic: boolean;
    resolve: (result: ReplRunResult) => void;
};

export const defaultMaxTranscriptEntries = 200;
export const defaultMaxTranscriptChars = 400_000;
export const defaultReloadDebounceMs = 500;

const retainedChars = (ledger: readonly ReplFragment[]) =>
    ledger.reduce((n, f) => n + f.text.length + 1, 0);

function parseImports(source: string): ReplScopeImport[] {
    const imports: ReplScopeImport[] = [];
    for (const item of parseSource(source).items) {
        if (item.kind !== 'valid' || item.value.type !== 'import') continue;
        const { path, alias } = item.value;
        imports.push({ name: alias?.text ?? path.split('.').at(-1) ?? path, from: path });
    }
    return imports;
}

/** Structural equality of the plain JSON data a schema descriptor is made of. */
function sameDescriptor(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (typeof left !== 'object' || typeof right !== 'object' || !left || !right) return false;
    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length)
            return false;
        return left.every((value, index) => sameDescriptor(value, right[index]));
    }
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    return keys.every(
        (key) =>
            Object.hasOwn(right, key) &&
            sameDescriptor(
                (left as Record<string, unknown>)[key],
                (right as Record<string, unknown>)[key],
            ),
    );
}

/** Whether two documents require the same schemas, by name and descriptor (never by runtime). */
function sameSchemaDescriptors(
    left: readonly PlatformSchema[],
    right: readonly PlatformSchema[],
): boolean {
    if (left.length !== right.length) return false;
    return left.every(
        (schema, index) =>
            schema.name === right[index]!.name &&
            sameDescriptor(schema.descriptor, right[index]!.descriptor),
    );
}

export class ReplSession {
    readonly #options: Required<
        Omit<ReplSessionOptions, 'timeoutMs' | 'platformReducer' | 'createHotWorker'>
    > & { createHotWorker?: () => HotDriverWorker };
    readonly #platformReducer: ReplDriverOptions['platformReducer'];
    readonly #driver: ReplDriver;
    #replacementPreparer?: ReplDriver;
    #hostRevision?: number;
    readonly #unsubscribe: () => void;
    /** The persistent reference session; created lazily on the first runnable reference entry. */
    #hot?: HotDriver;
    #hotUnsubscribe?: () => void;
    /** A live hot session exists, so program operations route to it. */
    #hotLive = false;
    /** A hot apply or reload is in flight; no new operation may change the tables meanwhile. */
    #hotBusy = false;
    /** Held while releasing a hot session, whose settles must not start a held automatic reload. */
    #suppressDrain = false;
    /** A prompt cell is in flight against either driver. */
    #cellBusy = false;
    readonly #prelude: ReplPrelude;
    #listeners = new Set<() => void>();
    #state: ReplState;
    #ledger: ReplFragment[] = [];
    #promptDeclared: ReplDeclared[] = [];
    #promptImports: ReplScopeImport[] = [];
    #documentImports: ReplScopeImport[] = [];
    #documentItems: ReplScopeItem[] = [];
    /** The active document's schema descriptors, kept beside its scope items. */
    #platformSchemas: readonly PlatformSchema[] = [];
    /**
     * The arguments of the last explicit `runDocument`. An automatic reload supplies none, so it
     * replays these against the same platform and schema. Reset, a document-path change and a
     * platform or descriptor change clear them: stale bytes cannot be decoded by a new schema.
     */
    #lastArgs: unknown;
    /** The platform and descriptors the remembered arguments were encoded against. */
    #lastArgsContext: { platform: string; schemas: readonly PlatformSchema[] } | undefined;
    #activeSource: string | undefined;
    #activeOverlay: ProjectOverlay | undefined;
    /** The authored virtual path of the active document; `undefined` for custom source. */
    #activePath: string | undefined;
    /** The authored virtual path the editor's source belongs to. */
    #path: string | undefined;
    /** Why the active document cannot run, when its platform has no browser host. */
    #hostMessage: string | undefined;
    /** Why an editor edit cannot hot-reload the active program on this backend. */
    #hotUnsupported: string | undefined;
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
    #editorOverlay: ProjectOverlay | undefined;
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
    /** The document's cells in source order, for placing a replaced cell's result. */
    #documentOrder = new Map<string, number>();
    #proposal: ReplProposal | undefined;
    #preparing: Preparing | undefined;

    constructor(options: ReplSessionOptions) {
        this.#options = {
            pure: false,
            maxOutputChars: 1_000_000,
            maxEntries: defaultMaxTranscriptEntries,
            maxTranscriptChars: defaultMaxTranscriptChars,
            debounceMs: defaultReloadDebounceMs,
            ...options,
        };
        this.#prelude = describeReplPrelude();
        this.#platformReducer = options.platformReducer;
        this.#driver = new ReplDriver({
            createWorker: options.createWorker,
            createPreparer: options.createPreparer,
            platformReducer: options.platformReducer,
            timeoutMs: options.timeoutMs,
            maxOutputChars: this.#options.maxOutputChars,
            pure: this.#options.pure,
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

    /** Whether program operations route to the live hot session. */
    #hotActive(): boolean {
        return this.#hotLive && this.#hot !== undefined;
    }

    /** Lazily create the persistent hot driver and subscribe to it. */
    #ensureHot(): HotDriver | undefined {
        const createWorker = this.#options.createHotWorker;
        if (!createWorker) return undefined;
        if (!this.#hot) {
            this.#hot = new HotDriver({
                createWorker,
                ...(this.#platformReducer !== undefined
                    ? { platformReducer: this.#platformReducer }
                    : {}),
                maxOutputChars: this.#options.maxOutputChars,
                pure: this.#options.pure,
            });
        }
        // A stopped session keeps its last screen but drops its subscription; a new Run
        // reattaches to the same driver.
        if (!this.#hotUnsubscribe)
            this.#hotUnsubscribe = this.#hot.subscribe(() => this.#publish());
        return this.#hot;
    }

    /** Whether a run of this document can keep a live hot session (reference or TS). */
    #hotEligible(document: PlaygroundDocumentSummary, engine: ReplCellEngine): boolean {
        return (
            this.#options.createHotWorker !== undefined &&
            attachesEngine(engine) &&
            document.entry &&
            document.runnable !== false
        );
    }

    /** Stop and release the hot session; display falls back to the shared one-shot driver. */
    #forgetHot() {
        const hot = this.#hot;
        if (!hot) return;
        this.#suppressDrain = true;
        try {
            if (this.#hotLive) hot.stop();
            this.#hotUnsubscribe?.();
            this.#hotUnsubscribe = undefined;
            hot.dispose();
            this.#hot = undefined;
            this.#hotLive = false;
            this.#hotBusy = false;
        } finally {
            this.#suppressDrain = false;
        }
    }

    /**
     * Stop the live hot program but keep its last screen for display, so Stop leaves the console
     * output and scope visible. A later non-hot operation releases the view.
     */
    #stopHotForDisplay() {
        const hot = this.#hot;
        if (!hot) return;
        this.#suppressDrain = true;
        try {
            hot.stop();
            this.#hotUnsubscribe?.();
            this.#hotUnsubscribe = undefined;
            hot.dispose();
            this.#hotLive = false;
            this.#hotBusy = false;
        } finally {
            this.#suppressDrain = false;
        }
    }

    /** Take a document summary's scope and schema descriptors as the active ones. */
    #adoptSummary(summary: PlaygroundDocumentSummary) {
        this.#documentItems = summary.items;
        this.#platformSchemas = summary.schemas ?? [];
    }

    #clearRememberedArgs() {
        this.#lastArgs = undefined;
        this.#lastArgsContext = undefined;
    }

    /**
     * The arguments a run should start with. An explicit run keeps its own; an automatic reload
     * replays the last explicit run's arguments only while the platform and the schema
     * descriptors still match, and otherwise drops them rather than decode stale bytes.
     */
    #runArgs(document: PlaygroundDocumentSummary, automatic: boolean, args: unknown): unknown {
        const platform = document.platform ?? defaultPlatformId;
        if (!automatic) {
            // Record what the explicit run's arguments were encoded against.
            this.#lastArgsContext =
                this.#lastArgs === undefined
                    ? undefined
                    : { platform, schemas: document.schemas ?? [] };
            return args;
        }
        if (this.#lastArgs === undefined) return undefined;
        const context = this.#lastArgsContext;
        if (
            !context ||
            context.platform !== platform ||
            !sameSchemaDescriptors(context.schemas, document.schemas ?? [])
        ) {
            this.#clearRememberedArgs();
            return undefined;
        }
        return this.#lastArgs;
    }

    /** Adopt a checked document's scope and surviving ledger without running anything. */
    #applyHotScope(
        source: string,
        document: PlaygroundDocumentSummary,
        survivors: readonly ReplFragment[],
        declared: readonly ReplDeclared[],
        path: string | undefined,
        automatic: boolean,
        overlay?: ProjectOverlay,
    ) {
        this.#activeOverlay = overlay;
        this.#activeSource = source;
        this.#activePath = path;
        this.#adoptSummary(document);
        this.#documentImports = parseImports(source);
        this.#ledger = [...survivors];
        this.#promptDeclared = [...declared];
        this.#promptImports = parseImports(survivors.map((one) => one.text).join('\n'));
        this.#automaticRun = automatic && document.entry;
        this.#hostMessage = undefined;
    }

    /** Replace the running program with a fresh hot worker that replays the survivors. */
    #restartHot(
        source: string,
        document: PlaygroundDocumentSummary,
        survivors: readonly ReplFragment[],
        declared: readonly ReplDeclared[],
        engine: ReplCellEngine,
        automatic: boolean,
        args: unknown,
        path: string | undefined,
        checked?: CheckedRun,
        overlay?: ProjectOverlay,
    ) {
        const hot = this.#hot;
        if (!hot) return;
        this.#applyHotScope(source, document, survivors, declared, path, automatic, overlay);
        this.#dropDocumentCells();
        this.#engine = engine;
        this.#document = { ...emptyDocument, status: 'running' };
        hot.setPlatform(document.platform ?? defaultPlatformId);
        this.#publish(automatic ? 'Running the edited document' : 'Reloaded and restarted');
        this.#hotBusy = true;
        void hot
            .reload(
                source,
                survivors,
                {
                    ...(path !== undefined ? { path } : {}),
                    engine,
                    args,
                    ...(checked !== undefined ? { checked } : {}),
                    ...(overlay !== undefined ? { overlay } : {}),
                },
                (end) => this.#endHotDocument(end),
            )
            .then((result) => {
                this.#hotBusy = false;
                if (this.#hot !== hot || !this.#hotLive) return;
                if (!result.ok) {
                    this.#failDocument(result.message);
                    this.#drainAuto();
                    return;
                }
                this.#adoptReload(source, document, path, result);
                this.#publish('Reloaded and restarted');
                this.#drainAuto();
            });
    }

    /** Take a full reload's replayed ledger and refreshed scope after its worker replies. */
    #adoptReload(
        source: string,
        document: PlaygroundDocumentSummary,
        path: string | undefined,
        result: {
            survivors: ReplFragment[];
            declared: ReplDeclared[];
            document?: PlaygroundDocumentSummary;
        },
    ) {
        this.#ledger = [...result.survivors];
        this.#promptDeclared = [...result.declared];
        this.#promptImports = parseImports(result.survivors.map((one) => one.text).join('\n'));
        const summary = result.document ?? document;
        this.#adoptSummary(summary);
        this.#documentImports = parseImports(source);
        this.#automaticRun = this.#automaticRun && summary.entry;
        // The restarted entry reports its own end through `#endHotDocument`, which may already
        // have run; only a document without an entry has nothing to report.
        if (!summary.entry && this.#document.status === 'running') this.#document = emptyDocument;
        this.#activeSource = source;
        this.#activePath = path;
        this.#hostMessage = undefined;
    }

    #failDocument(message: string) {
        this.#document = {
            result: { kind: 'error', message },
            typeErrors: '',
            status: 'failed',
        };
        this.#publish('Reload failed');
    }

    #snapshot(): ReplState {
        const driver = this.#hot !== undefined ? this.#hot.getState() : this.#driver.getState();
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
            hostRevision: this.#hostRevision,
            platformState: driver.platformState,
            platformSchemas: this.#platformSchemas,
            operation: driver.operation,
            suspension: driver.suspension,
            engine: this.#engine,
            runAutomatic: this.#automaticRun,
            hot: this.#hotActive(),
            cellBusy: this.#cellBusy,
            scope: this.#scope(),
            ...(this.#proposal !== undefined ? { proposal: this.#proposal } : {}),
            ...(this.#activeSource !== undefined && {
                activeSource: this.#activeSource,
                projectOutOfSync:
                    this.#activePath !== this.#path ||
                    !sameOverlay(this.#activeOverlay, this.#editorOverlay),
            }),
            ...(this.#hostMessage !== undefined ? { hostMessage: this.#hostMessage } : {}),
            ...(this.#hotUnsupported !== undefined ? { hotUnsupported: this.#hotUnsupported } : {}),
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
    setEditorSource(
        source: string,
        engine: ReplCellEngine = 'reference',
        overlay?: ProjectOverlay,
    ) {
        if (source === this.#editorSource && sameOverlay(overlay, this.#editorOverlay)) return;
        this.#editorSource = source;
        this.#editorOverlay = overlay;
        this.#editorRevision++;
        // Another edit clears a cancelled revision: the user is asking about something new.
        this.#dismissedRevision = undefined;
        // A newer edit makes any visible proposal stale; replace it rather than leave a
        // Continue button that can only reject.
        this.#clearProposal();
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
        if (attachesEngine(engine)) this.#hotUnsupported = undefined;
        if (!attachesEngine(engine) && this.#hot !== undefined) {
            // The live program runs only on reference or TS: stop it and let the old path take over.
            this.#forgetHot();
        }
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
        this.#editorOverlay = undefined;
        this.#clearProposal();
        // The remembered bytes belong to the document they were encoded for.
        this.#clearRememberedArgs();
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

    /** Whether an operation owns the session. A running hot program does not. */
    #busy() {
        if (this.#preparing !== undefined) return true;
        if (this.#hotActive())
            return this.#cell !== undefined || this.#preparing !== undefined || this.#hotBusy;
        return this.#driver.getState().status !== 'idle';
    }

    /**
     * Prepare the newest editor snapshot only if it is still current and the slot is free. While
     * the slot is busy the revision is held, not applied: an edit never interrupts a run or a
     * pending input/key wait.
     */
    #considerAutoReload(source: string, revision: number, engine: ReplCellEngine) {
        if (revision !== this.#editorRevision || source !== this.#editorSource) return;
        if (revision === this.#dismissedRevision || this.#hostRevision !== undefined) return;
        if (
            this.#options.createHotWorker !== undefined &&
            !attachesEngine(engine) &&
            this.#activeSource !== undefined
        ) {
            // A non-hot backend has no live program to edit: never restart one behind the user's
            // back. Only an explicit Run reloads it.
            this.#hotUnsupported =
                'Direct Wasm has no hot reload; an edit does not reload the running program. Press Run to restart and discard its state.';
            this.#publish();
            return;
        }
        if (this.#busy()) {
            this.#pendingAuto = { source, revision, engine };
            return;
        }
        // An explicit Run may already have activated this exact document.
        if (
            source === this.#activeSource &&
            this.#path === this.#activePath &&
            sameOverlay(this.#editorOverlay, this.#activeOverlay)
        )
            return;
        void this.#prepare({
            source,
            path: this.#path,
            overlay: this.#editorOverlay,
            editorRevision: revision,
            engine,
            automatic: true,
        });
    }

    /** Prepare the newest held revision once the slot is idle. */
    #drainAuto() {
        if (this.#suppressDrain) return;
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

    /**
     * After a swap: the results of edited or removed expressions no longer describe the document,
     * so their entries go (an edited expression's replacement arrives when it runs), and the ones
     * that stay follow their expressions' new lines and order.
     */
    #applyCellSwap(swap: HotCellSwap | undefined) {
        if (!swap) return;
        const stale = new Set(swap.stale);
        const lines = new Map(swap.layout.map((one) => [one.id, one.line]));
        this.#documentOrder = new Map(swap.layout.map((one, index) => [one.id, index]));
        if (!this.#cells.some((entry) => entry.origin)) return;
        this.#cells = this.#cells
            .filter((entry) => !(entry.origin && stale.has(entry.cell)))
            .map((entry) => {
                const line = entry.origin ? lines.get(entry.cell) : undefined;
                return line === undefined
                    ? entry
                    : { ...entry, origin: { kind: 'document', line } };
            });
    }

    /** The document's cells restart with it, so the results of the last run go. */
    #dropDocumentCells() {
        this.#documentOrder = new Map();
        if (this.#cells.some((entry) => entry.origin))
            this.#cells = this.#cells.filter((entry) => !entry.origin);
    }

    /**
     * A document cell's result goes where its expression sits among the document's other results,
     * so a replaced cell takes its predecessor's place; otherwise it follows the transcript.
     */
    #insertDocumentCell(entry: ReplCellEntry) {
        const order = this.#documentOrder.get(entry.cell);
        const later =
            order === undefined
                ? -1
                : this.#cells.findIndex(
                      (one) =>
                          one.origin !== undefined &&
                          (this.#documentOrder.get(one.cell) ?? -1) > order,
                  );
        this.#cells =
            later < 0
                ? [...this.#cells, entry]
                : [...this.#cells.slice(0, later), entry, ...this.#cells.slice(later)];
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
        if (
            this.#busy() ||
            text.trim() === '' ||
            this.#hostMessage !== undefined ||
            // A hot proposal holds a checked token; changing the ledger underneath it is unsafe.
            (this.#hotActive() && this.#proposal !== undefined)
        )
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
        this.#cellBusy = true;
        this.#publish(`Running cell ${cell}`);
        return new Promise<SubmitResult>((settle) => {
            this.#cell = { entry, settle };
            try {
                if (this.#hotActive() && attachesEngine(engine)) {
                    // Evaluated against the live program and its platform host.
                    this.#hot!.evalCell(this.#ledger, { id: cell, text }, (end) =>
                        this.#endCell(entry, end),
                    );
                    return;
                }
                // Any other engine needs the one-worker-per-operation path; the live program
                // cannot run it, so it is stopped rather than left behind.
                this.#forgetHot();
                this.#driver.startCell(
                    {
                        accepted: this.#ledger,
                        cell: { id: cell, text },
                        engine,
                        ...(this.#activeSource !== undefined
                            ? {
                                  document: this.#activeSource,
                                  ...(this.#activeOverlay !== undefined
                                      ? { overlay: this.#activeOverlay }
                                      : {}),
                              }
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

    #endCell(entry: ReplCellEntry, end: ReplDriverEnd | HotDriverEnd) {
        const flight = this.#cell;
        this.#cell = undefined;
        this.#cellBusy = false;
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
            // The hot driver's Stop carries no reason; the one-shot driver distinguishes a
            // stop from a timeout.
            result = { kind: 'stopped', reason: 'reason' in end ? end.reason : 'stop' };
        } else if (end.kind === 'failed') {
            result = { kind: 'failed', message: end.message };
        } else {
            result = { kind: 'failed', message: 'The worker returned an unexpected result.' };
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
    runDocument(source: string, options: ReplRunOptions = {}): Promise<ReplRunResult> {
        // An explicit Run bypasses the debounce and supersedes anything automatic in flight.
        this.#cancelDebounce();
        this.#pendingAuto = undefined;
        this.#dismissedRevision = undefined;
        // Running is how the user asks for a restart the backend could not do by swap.
        this.#hotUnsupported = undefined;
        // A newer Run supersedes any proposal still waiting for confirmation.
        this.#clearProposal();
        // A hot-path automatic check cannot be cancelled the same way; it settles quickly and
        // the busy check below holds the Run until it does.
        if (this.#preparing?.automatic && !this.#hotSwapEligible(this.#preparing))
            this.#driver.stop();
        if (this.#busy() && !this.#canReplaceRun(options.rebuiltHost)) {
            options.rebuiltHost?.worker.terminate();
            return Promise.resolve({ kind: 'busy' });
        }
        // An automatic reload supplies no arguments of its own; it replays these.
        this.#lastArgs = options.args;
        this.#lastArgsContext = undefined;
        return this.#prepare({
            source,
            path: this.#path,
            overlay: options.overlay ?? this.#editorOverlay,
            editorRevision: this.#editorRevision,
            engine: options.engine ?? 'reference',
            args: options.args,
            rebuiltHost: options.rebuiltHost,
            automatic: false,
        });
    }

    #canReplaceRun(rebuiltHost: RebuiltHost | undefined) {
        return (
            (rebuiltHost !== undefined || this.#hostRevision !== undefined) &&
            this.#preparing === undefined &&
            this.#cell === undefined &&
            !this.#hotBusy &&
            this.#document.status === 'running'
        );
    }

    #getReplacementPreparer() {
        return (this.#replacementPreparer ??= new ReplDriver({
            pure: this.#options.pure,
            createWorker: this.#options.createWorker,
            createPreparer: this.#options.createPreparer,
        }));
    }

    /**
     * Start one check-only preparation on the shared slot, replacing the previous document block.
     * The caller supplies the versions the result must still match.
     */
    #prepare(request: {
        source: string;
        path?: string;
        overlay?: ProjectOverlay;
        editorRevision: number;
        engine: ReplCellEngine;
        args?: unknown;
        rebuiltHost?: RebuiltHost;
        automatic: boolean;
    }): Promise<ReplRunResult> {
        const preparing: Preparing = {
            ...request,
            checkArgs: request.automatic ? this.#lastArgs : request.args,
            ledgerVersion: this.#ledgerVersion,
            resolve: () => {},
        };
        return new Promise<ReplRunResult>((resolve) => {
            preparing.resolve = resolve;
            this.#preparing = preparing;
            if (this.#hotSwapEligible(preparing)) {
                // The live program checks and applies an automatic edit itself; no prepare worker.
                void this.#hotSwap(preparing);
                return;
            }
            const replacement =
                !preparing.automatic &&
                (preparing.rebuiltHost !== undefined || this.#hostRevision !== undefined);
            if (!replacement) this.#document = { ...emptyDocument, status: 'preparing' };
            this.#publish('Preparing the document');
            try {
                const preparer = replacement ? this.#getReplacementPreparer() : this.#driver;
                preparer.startPrepare(
                    {
                        source: preparing.source,
                        ...(preparing.path !== undefined ? { path: preparing.path } : {}),
                        ...(preparing.overlay !== undefined ? { overlay: preparing.overlay } : {}),
                        accepted: this.#ledger,
                        args: preparing.checkArgs,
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

    /** Whether this preparation checks and applies against the live program. */
    #hotSwapEligible(preparing: Preparing): boolean {
        return (
            preparing.automatic &&
            this.#hotActive() &&
            attachesEngine(preparing.engine) &&
            this.#options.createHotWorker !== undefined
        );
    }

    /**
     * Check an automatic edit against the live program and apply it without restarting. This is
     * the hot counterpart of `#endPrepare`: the same version checks decide whether the candidate
     * is still current, and the same proposal surface asks before anything destructive.
     */
    async #hotSwap(preparing: Preparing): Promise<void> {
        const hot = this.#hot;
        if (!hot) {
            this.#preparing = undefined;
            preparing.resolve({ kind: 'rejected', message: 'No running program to reload.' });
            return;
        }
        const check = await hot.checkSwap(
            preparing.source,
            preparing.path,
            this.#ledger,
            preparing.overlay,
        );
        if (this.#preparing !== preparing) {
            preparing.resolve({ kind: 'rejected', message: 'Superseded by a newer reload.' });
            return;
        }
        this.#preparing = undefined;
        if (!this.#hotActive() || this.#hot !== hot) {
            // Stop, Reset or an engine switch ended the session while the check ran.
            preparing.resolve({
                kind: 'rejected',
                message: 'The running program ended while the document was being checked.',
            });
            this.#drainAuto();
            return;
        }
        if (preparing.editorRevision !== this.#editorRevision) {
            preparing.resolve({
                kind: 'rejected',
                message: 'The editor changed while the document was being checked; edit again.',
            });
            this.#drainAuto();
            return;
        }
        if (preparing.ledgerVersion !== this.#ledgerVersion) {
            preparing.resolve({
                kind: 'rejected',
                message: 'The session changed while the document was being checked; edit again.',
            });
            this.#drainAuto();
            return;
        }
        if (!check.ok) {
            this.#document = {
                result: { kind: 'error', message: check.message },
                typeErrors: '',
                status: 'failed',
            };
            this.#publish('Reload rejected: the document did not check');
            preparing.resolve({ kind: 'rejected', message: check.message });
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
        const document = check.document ?? {
            items: [],
            entry: true,
            platform: this.#hot?.getState().platform ?? defaultPlatformId,
            runnable: true,
        };
        // An automatic edit replays the last explicit run's arguments when the schema agrees.
        const args = this.#runArgs(document, preparing.automatic, preparing.args);
        if (check.disagreements.length) {
            const restart: ReplProposal = {
                kind: 'hot-full',
                source: preparing.source,
                editorRevision: preparing.editorRevision,
                ledgerVersion: preparing.ledgerVersion,
                document,
                survivors: check.survivors,
                declared: check.declared,
                drops: check.drops,
                disagreements: check.disagreements,
                ...(check.cells ? { cells: check.cells } : {}),
                engine: preparing.engine,
                ...(preparing.path !== undefined ? { path: preparing.path } : {}),
                ...(preparing.overlay !== undefined ? { overlay: preparing.overlay } : {}),
                args,
                automatic: preparing.automatic,
            };
            // A finished program (idle: nothing suspended) has no live state to discard, so the
            // restart needs no confirmation. Dropped prompt cells still ask, and #continueHotFull
            // announces the restart in the transcript.
            if (hot.getState().status === 'idle' && check.drops.length === 0) {
                preparing.resolve({ kind: 'activated', entry: document.entry });
                this.#continueHotFull(restart);
                this.#drainAuto();
                return;
            }
            this.#proposal = restart;
            this.#publish(
                `Reload ready: ${check.disagreements.length} live ${
                    check.disagreements.length === 1 ? 'type disagrees' : 'types disagree'
                }`,
            );
            preparing.resolve({ kind: 'proposed' });
            this.#drainAuto();
            return;
        }
        if (check.drops.length) {
            this.#proposal = {
                kind: 'hot-drop',
                token: check.token,
                source: preparing.source,
                editorRevision: preparing.editorRevision,
                ledgerVersion: preparing.ledgerVersion,
                document,
                survivors: check.survivors,
                declared: check.declared,
                drops: check.drops,
                ...(check.cells ? { cells: check.cells } : {}),
                engine: preparing.engine,
                ...(preparing.path !== undefined ? { path: preparing.path } : {}),
                ...(preparing.overlay !== undefined ? { overlay: preparing.overlay } : {}),
                args,
                automatic: preparing.automatic,
            };
            this.#publish(
                `Reload ready: ${check.drops.length} prompt ${
                    check.drops.length === 1 ? 'cell' : 'cells'
                } would be removed`,
            );
            preparing.resolve({ kind: 'proposed' });
            this.#drainAuto();
            return;
        }
        this.#hotBusy = true;
        const applied = await hot.applySwap(check.token);
        this.#hotBusy = false;
        if (!this.#hotActive() || this.#hot !== hot) {
            preparing.resolve({
                kind: 'rejected',
                message: 'The running program ended while the reload was being applied.',
            });
            return;
        }
        if (!applied.ok) {
            this.#failDocument(applied.message);
            preparing.resolve({ kind: 'rejected', message: applied.message });
            this.#drainAuto();
            return;
        }
        this.#applyHotScope(
            preparing.source,
            document,
            applied.survivors,
            applied.declared,
            preparing.path,
            preparing.automatic,
            preparing.overlay,
        );
        hot.setPlatform(document.platform ?? defaultPlatformId);
        this.#document =
            hot.getState().status === 'idle'
                ? this.#document
                : { ...emptyDocument, status: 'running' };
        this.#applyCellSwap(applied.cells);
        this.#publish(reloadedAnnouncement(applied.cells));
        preparing.resolve({ kind: 'activated', entry: true });
        this.#drainAuto();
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
            preparing.rebuiltHost?.worker.terminate();
            if (!preparing.automatic && this.#document.status === 'running') {
                this.#publish(message);
                preparing.resolve({ kind: 'rejected', message });
                return;
            }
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
        const { document, survivors, declared, drops } = end.prepare;
        if (preparing.rebuiltHost && (document.platform !== gameHostPlatform || !document.entry)) {
            reject('The rebuilt host requires a game-2d entry.', 'Run rejected');
            return;
        }
        if (this.#document.status !== 'running') this.#document = emptyDocument;
        // An explicit Run keeps its own arguments; an automatic edit replays the remembered ones
        // while the platform and schema descriptors agree.
        const args = this.#runArgs(document, preparing.automatic, preparing.args);
        // The checker's program carries the arguments it was checked with in its entry call.
        // Dropped remembered arguments leave nothing to adopt, so the runner checks for itself.
        const checked = args === preparing.checkArgs ? end.prepare.checked : undefined;
        if (!drops.length) {
            // An explicit Run on a live reference program is a restart: a fresh worker replays
            // the surviving prompt cells, and the console starts over.
            if (
                !preparing.rebuiltHost &&
                this.#hotActive() &&
                this.#hotEligible(document, preparing.engine)
            ) {
                this.#restartHot(
                    preparing.source,
                    document,
                    survivors,
                    declared,
                    preparing.engine,
                    preparing.automatic,
                    args,
                    preparing.path,
                    checked,
                    preparing.overlay,
                );
                preparing.resolve({ kind: 'activated', entry: true });
                this.#drainAuto();
                return;
            }
            // Compatible: apply it directly. This starts the entry exactly once.
            const entry = this.#applyReload(
                preparing.source,
                document,
                survivors,
                declared,
                preparing.engine,
                preparing.automatic,
                args,
                preparing.path,
                checked,
                preparing.overlay,
                preparing.rebuiltHost,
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
            ...(preparing.overlay !== undefined ? { overlay: preparing.overlay } : {}),
            args,
            ...(checked !== undefined ? { checked } : {}),
            automatic: preparing.automatic,
            rebuiltHost: preparing.rebuiltHost,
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
        checked?: CheckedRun,
        overlay?: ProjectOverlay,
        rebuiltHost?: RebuiltHost,
    ): boolean {
        this.#hostRevision = rebuiltHost?.revision;
        this.#activeOverlay = overlay;
        this.#activeSource = source;
        this.#activePath = path;
        this.#adoptSummary(document);
        this.#documentImports = parseImports(source);
        this.#ledger = [...survivors];
        this.#promptDeclared = [...declared];
        this.#promptImports = parseImports(survivors.map((one) => one.text).join('\n'));
        this.#automaticRun = automatic && document.entry;
        this.#document = document.entry ? { ...emptyDocument, status: 'running' } : emptyDocument;
        this.#driver.setPlatform(document.platform ?? defaultPlatformId);
        if (document.runnable === false) {
            // Compile-only: the scope is checked and loaded, but nothing can run or be prompted.
            this.#forgetHot();
            this.#hostMessage = noBrowserHostMessage(document.platform ?? defaultPlatformId);
            this.#automaticRun = false;
            this.#document = emptyDocument;
            this.#driver.clearConsole();
            this.#publish(this.#hostMessage);
            return false;
        }
        this.#hostMessage = undefined;
        // A reload was actually applied, so the backend's "edit cannot reload" note is stale.
        this.#hotUnsupported = undefined;
        if (document.entry) {
            this.#engine = engine;
            if (!rebuiltHost && this.#hotEligible(document, engine)) {
                // The program keeps one worker and one runtime: cells and edits attach to it.
                if (this.#driver.getState().status !== 'idle') this.#driver.stop();
                const hot = this.#ensureHot()!;
                hot.setPlatform(document.platform ?? defaultPlatformId);
                this.#dropDocumentCells();
                this.#hotLive = true;
                this.#document = { ...emptyDocument, status: 'running' };
                this.#publish(automatic ? 'Running the edited document' : 'Running the document');
                hot.start(source, (end) => this.#endHotDocument(end), {
                    ...(path !== undefined ? { path } : {}),
                    engine,
                    args,
                    ...(checked !== undefined ? { checked } : {}),
                    ...(overlay !== undefined ? { overlay } : {}),
                });
                return true;
            }
            this.#forgetHot();
            this.#publish(automatic ? 'Running the edited document' : 'Running the document');
            this.#driver.startDocument(
                source,
                (end) => this.#endDocument(end),
                engine,
                args,
                path,
                checked,
                overlay,
                rebuiltHost?.worker,
            );
        } else {
            this.#forgetHot();
            this.#driver.clearConsole();
            this.#publish('Document scope loaded; it has no entry to run');
        }
        return document.entry;
    }

    #clearProposal() {
        this.#proposal?.rebuiltHost?.worker.terminate();
        this.#proposal = undefined;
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
            this.#clearProposal();
            this.#document = {
                result: { kind: 'error', message: stale },
                typeErrors: '',
                status: 'failed',
            };
            this.#publish('Reload not applied: the proposal was out of date');
            return { kind: 'rejected', message: stale };
        }
        if (this.#busy() && !this.#canReplaceRun(proposal.rebuiltHost)) return { kind: 'busy' };
        this.#proposal = undefined;
        if (proposal.kind === 'hot-drop') {
            // The program keeps running; the checked definitions replace the old ones.
            this.#continueHotDrop(proposal);
            return { kind: 'activated', entry: true };
        }
        if (proposal.kind === 'hot-full') {
            // Continuing discards the running program's state and restarts it fresh.
            this.#continueHotFull(proposal);
            return { kind: 'activated', entry: proposal.document.entry };
        }
        // A plain proposal on a live reference program is an explicit restart.
        if (
            !proposal.rebuiltHost &&
            this.#hotActive() &&
            this.#hotEligible(proposal.document, proposal.engine)
        ) {
            this.#ledgerVersion++;
            this.#restartHot(
                proposal.source,
                proposal.document,
                proposal.survivors,
                proposal.declared,
                proposal.engine,
                proposal.automatic,
                proposal.args,
                proposal.path,
                proposal.checked,
                proposal.overlay,
            );
            return { kind: 'activated', entry: true };
        }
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
            proposal.checked,
            proposal.overlay,
            proposal.rebuiltHost,
        );
        return { kind: 'activated', entry };
    }

    /** Apply a checked hot candidate that only drops prompt cells; keep the program running. */
    #continueHotDrop(proposal: ReplProposal) {
        const hot = this.#hot;
        const token = proposal.token;
        if (!hot || token === undefined) {
            this.#failDocument('There is no checked candidate to apply.');
            return;
        }
        this.#hotBusy = true;
        void hot.applySwap(token).then((applied) => {
            this.#hotBusy = false;
            if (this.#hot !== hot || !this.#hotLive) return;
            if (!applied.ok) {
                this.#failDocument(applied.message);
                this.#drainAuto();
                return;
            }
            const document = applied.document ?? proposal.document;
            this.#applyHotScope(
                proposal.source,
                document,
                applied.survivors,
                applied.declared,
                proposal.path,
                proposal.automatic,
                proposal.overlay,
            );
            this.#ledgerVersion++;
            hot.setPlatform(document.platform ?? defaultPlatformId);
            this.#document =
                hot.getState().status === 'idle'
                    ? this.#document
                    : { ...emptyDocument, status: 'running' };
            this.#applyCellSwap(applied.cells);
            this.#publish(reloadedAnnouncement(applied.cells));
            this.#drainAuto();
        });
    }

    /** Restart a hot program from the proposal's candidate, discarding live state. */
    #continueHotFull(proposal: ReplProposal) {
        const hot = this.#hot;
        if (!hot) {
            this.#failDocument('There is no running program to reload.');
            return;
        }
        this.#ledgerVersion++;
        this.#applyHotScope(
            proposal.source,
            proposal.document,
            proposal.survivors,
            proposal.declared,
            proposal.path,
            proposal.automatic,
            proposal.overlay,
        );
        this.#dropDocumentCells();
        this.#engine = proposal.engine;
        this.#document = proposal.document.entry
            ? { ...emptyDocument, status: 'running' }
            : emptyDocument;
        hot.setPlatform(proposal.document.platform ?? defaultPlatformId);
        this.#publish('Reloaded and restarted');
        this.#hotBusy = true;
        void hot
            .reload(
                proposal.source,
                proposal.survivors,
                {
                    ...(proposal.path !== undefined ? { path: proposal.path } : {}),
                    engine: proposal.engine,
                    args: proposal.args,
                    ...(proposal.overlay !== undefined ? { overlay: proposal.overlay } : {}),
                },
                (end) => this.#endHotDocument(end),
            )
            .then((result) => {
                this.#hotBusy = false;
                if (this.#hot !== hot || !this.#hotLive) return;
                if (!result.ok) {
                    this.#failDocument(result.message);
                    this.#drainAuto();
                    return;
                }
                this.#adoptReload(proposal.source, proposal.document, proposal.path, result);
                this.#publish('Reloaded and restarted');
                this.#drainAuto();
            });
    }

    /** Dismiss a prepared reload without changing the scope, draft or transcript. */
    cancelProposal() {
        if (!this.#proposal) return;
        // Remember this revision: auto-reload must not reopen the same popover until the user
        // edits again or asks to Run.
        this.#dismissedRevision = this.#proposal.editorRevision;
        this.#clearProposal();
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

    /** The live program's entry ended, failed, or was stopped. The scope stays checked. */
    #endHotDocument(end: HotDriverEnd) {
        if (end.kind === 'document-cell') {
            // A document cell is a transcript entry of its own; the document is still running.
            const { cell, outcome } = end;
            const entry: ReplCellEntry = {
                key: this.#nextKey++,
                cell: cell.id,
                text: cell.text,
                origin: { kind: 'document', line: cell.line },
                result: { kind: 'outcome', outcome },
                size: cell.text.length + JSON.stringify(outcome).length,
            };
            this.#insertDocumentCell(entry);
            this.#trimCells();
            this.#publish();
            return;
        }
        this.#automaticRun = false;
        if (end.kind === 'document') {
            this.#document = {
                result: end.result,
                typeErrors: end.typeErrors,
                status: end.result.kind === 'error' ? 'failed' : 'finished',
            };
        } else if (end.kind === 'failed') {
            this.#document = {
                result: { kind: 'error', message: end.message },
                typeErrors: '',
                status: 'failed',
            };
        } else if (end.kind === 'stopped') {
            this.#document = {
                result: { kind: 'error', message: 'Stopped' },
                typeErrors: '',
                status: 'stopped',
            };
        } else {
            // A cell settle never ends the document.
            return;
        }
        this.#publish(
            this.#document.status === 'finished'
                ? 'The document run finished'
                : this.#document.status === 'stopped'
                  ? 'The document run was stopped'
                  : 'The document run failed',
        );
        this.#drainAuto();
    }

    /** Abandon a rebuilt-host proposal or preparation without interrupting the current run. */
    cancelRebuild = () => {
        if (this.#proposal?.rebuiltHost) {
            this.#clearProposal();
            this.#publish();
        }
        if (this.#preparing?.rebuiltHost) this.#replacementPreparer?.stop();
    };

    /** Terminate the running operation and dismiss any proposal. A checked scope is kept. */
    stop = () => {
        if (this.#proposal) {
            this.#dismissedRevision = this.#proposal.editorRevision;
            this.#clearProposal();
            this.#publish('Reload cancelled; the session is unchanged');
        }
        if (this.#hotActive()) {
            // Stop the program but keep its last screen and scope. The next non-hot operation
            // releases the view and the shared driver takes over.
            this.#stopHotForDisplay();
            this.#document = { ...this.#document, status: 'stopped' };
            this.#publish('The program was stopped');
        }
        this.#replacementPreparer?.stop();
        this.#driver.stop();
        // Stop ends the operation, so any revision held during it may now be prepared.
        this.#drainAuto();
    };

    getPlatformState = (id: string) =>
        this.#hotActive() ? this.#hot!.getPlatformState(id) : this.#driver.getPlatformState(id);
    dispatchPlatform = (id: string, event: unknown) =>
        this.#hotActive()
            ? this.#hot!.dispatchPlatform(id, event)
            : this.#driver.dispatchPlatform(id, event);
    send = (token: ReplSuspensionToken, value: unknown) =>
        this.#hotActive() ? this.#hot!.send(token, value) : this.#driver.send(token, value);

    /** Answer a `getInput` in the running program. */
    sendLine = (line: string) =>
        this.#hotActive() ? this.#hot!.sendLine(line) : this.#driver.sendLine(line);
    /** Answer a `waitKey`; keys pressed before the request are buffered. */
    sendKey = (key: string, operation?: number) =>
        this.#hotActive()
            ? this.#hot!.sendKey(key, operation)
            : this.#driver.sendKey(key, operation);

    /** Select another project and release all state bound to the previous entry. */
    resetProject() {
        this.#activeSource = undefined;
        this.#activeOverlay = undefined;
        this.#activePath = undefined;
        this.#editorSource = undefined;
        this.#editorOverlay = undefined;
        this.#editorRevision++;
        this.#documentItems = [];
        this.#documentImports = [];
        this.#platformSchemas = [];
        this.#hostMessage = undefined;
        this.#hotUnsupported = undefined;
        this.reset();
    }

    /** Forget the ledger, transcript and terminal; the active document and scope stay. */
    reset() {
        const flight = this.#cell;
        this.#cell = undefined;
        this.#cellBusy = false;
        const preparing = this.#preparing;
        this.#preparing = undefined;
        preparing?.rebuiltHost?.worker.terminate();
        this.#replacementPreparer?.dispose();
        this.#replacementPreparer = undefined;
        this.#hostRevision = undefined;
        this.#cancelDebounce();
        this.#pendingAuto = undefined;
        this.#dismissedRevision = undefined;
        this.#automaticRun = false;
        this.#clearRememberedArgs();
        this.#hot?.reset();
        this.#hotUnsubscribe?.();
        this.#hotUnsubscribe = undefined;
        this.#hot?.dispose();
        this.#hot = undefined;
        this.#hotLive = false;
        this.#hotBusy = false;
        this.#driver.reset();
        flight?.settle('rejected');
        preparing?.resolve({
            kind: 'rejected',
            message: 'The session was reset while the document was being prepared.',
        });
        this.#clearProposal();
        this.#generation++;
        this.#ledger = [];
        this.#ledgerVersion++;
        this.#promptDeclared = [];
        this.#promptImports = [];
        this.#cells = [];
        this.#documentOrder = new Map();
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
        this.#cellBusy = false;
        const preparing = this.#preparing;
        this.#preparing = undefined;
        preparing?.rebuiltHost?.worker.terminate();
        this.#replacementPreparer?.dispose();
        this.#replacementPreparer = undefined;
        this.#hostRevision = undefined;
        this.#cancelDebounce();
        this.#pendingAuto = undefined;
        this.#clearProposal();
        this.#hotUnsubscribe?.();
        this.#hotUnsubscribe = undefined;
        this.#hot?.dispose();
        this.#hot = undefined;
        this.#hotLive = false;
        this.#hotBusy = false;
        this.#unsubscribe();
        this.#driver.dispose();
        flight?.settle('rejected');
        preparing?.resolve({ kind: 'rejected', message: 'The session was disposed.' });
    }
}
