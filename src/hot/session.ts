/**
 * A transport-neutral hot session for the reference evaluator (docs/plans/hot-reload.md).
 *
 * The session owns the program definition table, the REPL table layered above it, the live
 * tracker and the pending swap. A host drives the running program through `advance`/`resume`;
 * every suspension and every `poll` is a safe point at which the host may check and apply a swap
 * or evaluate a cell. Nothing here imports Node or web APIs: a worker, a test or the CLI supplies
 * the document loader, the host operations and the output channel.
 */
import { BackendDiagnostic } from '../backend/target.ts';
import {
    startTypedProgram,
    type Execution,
    type ForeignOperation,
    type LiveTracker,
} from '../eval-typed.ts';
import type { HostRequest } from '../eval-tasks.ts';
import { decodeDeclarationIdentity } from '../frontend/identity.ts';
import {
    checkReplCell,
    defaultReplLimits,
    prepareReplCell,
    replayReplLedger,
    type ReplCell,
    type ReplCheckedItem,
    type ReplChecker,
    type ReplDeclared,
    type ReplFragment,
    type ReplLimits,
    type ReplOutcome,
    type ReplReplayDrop,
} from '../repl.ts';
import type { SourceRegistry } from '../sources.ts';
import { locate } from '../diagnostics.ts';
import { matchDocumentCells, type DocumentCell } from '../document-cells.ts';
import type { IRUnit, IRScheme, TypedProgram } from '../typed-ir/typed-ir.ts';
import {
    collectTypeFingerprintTypes,
    collectTypeFingerprints,
    definitionDisplayName,
    programDefinitionFingerprints,
    readableSignature,
    readableType,
    referencedDefinitions,
    schemeFingerprint,
} from '../runtime/fingerprint.ts';
import type {
    HotCellChange,
    HotCellSwap,
    HotDisagreement,
    HotStatus,
    HotSuspension,
} from './protocol.ts';
import { DefinitionTable } from '../runtime/definition-table.ts';

/** What a checked document gives the session. */
export type HotProgramInfo = {
    program: TypedProgram;
    /** Where the program's origins live, for a checker that reports positions. */
    sources?: string | SourceRegistry;
    platform?: string;
    /** The hosted operations a platform document links, so their schemes join the contract. */
    hosted?: {
        platform: string;
        operations: readonly { id: string }[];
        /** Hosted definition id -> adapter symbol, for a compiled engine that binds a host record. */
        hostOperations?: ReadonlyMap<string, string>;
    };
    /** Whether the document has an entry expression to run; defaults to whether it has one. */
    entry?: boolean;
    /**
     * An opaque, structured-cloneable summary of the checked document, for a client's scope
     * display. The session only carries it; adapters build and interpret it.
     */
    summary?: unknown;
    /**
     * The document's top-level expressions, when it runs them as REPL cells instead of an entry.
     * They run in source order once the document is loaded, each as its own cell; a failing cell
     * is reported and the rest still run. The program then holds only the document's
     * declarations, and its own entry (the platform's empty `main`) is not run.
     */
    cells?: readonly DocumentCell[];
    /**
     * The text cells and the REPL are checked on top of, when it is not the document itself: the
     * declarations with each expression blanked at its authored offset. Defaults to the document.
     */
    checkSource?: string;
};

/** Opens (or re-opens) one document for the session. */
export type HotDocumentLoader = (
    source: string,
    path?: string,
) => { ok: true; info: HotProgramInfo } | { ok: false; message: string };

export type HotSessionOptions = {
    loadDocument: HotDocumentLoader;
    /**
     * A checker that sees the document as well as the ledger and the cell. The web playground
     * supplies its prompt checker; without one a cell is checked as standalone source.
     */
    makeCellChecker?: (source: string, path?: string) => ReplChecker | undefined;
    /** Host implementations of selected platform operations, by canonical identity. */
    foreign?: ReadonlyMap<string, ForeignOperation>;
    stdout?: (text: string) => void;
    limits?: Partial<ReplLimits>;
    /** In hot mode, how many evaluator instructions may pass between safe points. */
    pollEvery?: number;
};

/** What one `advance` or `resume` did. */
export type HotStep =
    /** A safe point: the host may do work, then call `advance` again. */
    | { kind: 'poll' }
    | { kind: 'suspended'; request: number; suspension: HotSuspension }
    | { kind: 'complete'; value: unknown }
    /**
     * A document cell finished, however it ended. Its failure does not stop the cells after it:
     * the next `advance` runs the next cell. `cell.span` locates it in the document.
     */
    | { kind: 'cell'; cell: DocumentCell; outcome: ReplOutcome }
    | { kind: 'error'; message: string; diagnostic?: unknown }
    | { kind: 'idle' };

/** The outcome of checking a candidate without changing the running system. */
export type HotSwapCheck =
    | {
          ok: true;
          token: number;
          changed: string[];
          drops: ReplReplayDrop[];
          disagreements: HotDisagreement[];
          survivors: ReplFragment[];
          declared: ReplDeclared[];
          /**
           * How the candidate's expressions differ from the document's cells: edited and removed
           * ones replace theirs, added ones are queued. Absent when neither document has cells.
           */
          cells?: HotCellChange[];
          /** The candidate's opaque document summary, when its loader supplied one. */
          summary?: unknown;
      }
    | { ok: false; message: string };

/** The outcome of committing the last checked candidate or a full reload. */
export type HotSwapApply =
    | {
          ok: true;
          changed: string[];
          survivors: ReplFragment[];
          declared: ReplDeclared[];
          /** What the swap did to the document's cells; absent when it has none. */
          cells?: HotCellSwap;
          /** The adopted document's opaque summary, when its loader supplied one. */
          summary?: unknown;
      }
    | { ok: false; message: string };

export type HotFullReload =
    | {
          ok: true;
          status: HotStatus;
          survivors: ReplFragment[];
          declared: ReplDeclared[];
          drops: ReplReplayDrop[];
          /** The reloaded document's opaque summary, when its loader supplied one. */
          summary?: unknown;
      }
    | { ok: false; message: string };

export type HotSession = {
    readonly currentSource: string | undefined;
    readonly currentPath: string | undefined;
    /** The current document source (the same value as `currentSource`). */
    readonly source: string | undefined;
    readonly program: TypedProgram | undefined;
    readonly platform: string | undefined;
    /** The current document's opaque summary, when its loader supplied one. */
    readonly summary: unknown;
    /** Load and register a document. The entry, if any, runs from the next `advance`. */
    start(
        source: string,
        path?: string,
    ): { ok: true; status: HotStatus } | { ok: false; message: string };
    /** Drive the running program to its next safe point, suspension or end. */
    advance(answer?: unknown): HotStep;
    /** Answer a suspension by request id. */
    resume(request: number, value: unknown): HotStep;
    /** A safe point for a host that owns a queue; no queue exists yet in this landing. */
    poll(): HotStep | undefined;
    /** Check and, when it has an expression, run a cell against the live tables. */
    evalCell(accepted: readonly ReplFragment[], cell: ReplCell): ReplOutcome;
    /** Check a candidate and report agreement and REPL drops without mutating anything. */
    checkSwap(
        source: string,
        path: string | undefined,
        accepted: readonly ReplFragment[],
    ): HotSwapCheck;
    /** Register the last checked candidate; the running program keeps its frames and state. */
    applySwap(token: number): HotSwapApply;
    /** Discard state, load a document fresh, and replay the REPL ledger's survivors. */
    fullReload(
        source: string,
        path: string | undefined,
        accepted: readonly ReplFragment[],
    ): HotFullReload;
    status(): HotStatus;
    /** Drop the running program. */
    stop(): void;
    /** Clear the tables and all session state. */
    reset(): void;
};

export type HostedFingerprints = {
    platform: string;
    operations: Map<string, { fingerprint: string; scheme: IRScheme }>;
};

type PendingSwap = {
    token: number;
    source: string;
    path?: string;
    program: TypedProgram;
    platform?: string;
    fingerprints: Map<string, string>;
    units: Map<string, IRUnit>;
    hosted?: HostedFingerprints;
    changed: string[];
    drops: ReplReplayDrop[];
    disagreements: HotDisagreement[];
    survivors: ReplFragment[];
    declared: ReplDeclared[];
    summary?: unknown;
    checkSource?: string;
    /** The candidate's cells, matched against the running document's; absent without cells. */
    cellPlan?: CellPlan;
};

/** A candidate's expressions reconciled with the document's cells (see `#planCells`). */
type CellPlan = {
    /** The candidate's cells: a kept one carries its old id, a new one a fresh id. */
    cells: DocumentCell[];
    /** The ids that have started, among the candidate's cells. */
    started: Set<string>;
    /** Started cells whose results no longer describe the document. */
    stale: string[];
    changes: HotCellChange[];
    /** The next fresh id after this plan's. */
    serial: number;
};

const messageOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

const unitMap = (program: TypedProgram): Map<string, IRUnit> => {
    const units = new Map<string, IRUnit>();
    for (const unit of program.units) if (unit.definition) units.set(unit.definition, unit);
    return units;
};

/** The hosted operations' scheme fingerprints, matched against the program's imports. */
export function hostedFingerprints(info: HotProgramInfo): HostedFingerprints | undefined {
    const platform = info.hosted?.platform ?? info.platform;
    if (!platform && !info.hosted) return undefined;
    const operations = new Map<string, { fingerprint: string; scheme: IRScheme }>();
    for (const operation of info.hosted?.operations ?? []) {
        const scheme = info.program.imports.find((entry) => entry.definition === operation.id);
        if (scheme)
            operations.set(operation.id, { fingerprint: schemeFingerprint(scheme), scheme });
    }
    return { platform: platform ?? '', operations };
}

/** `Console.print` for a hosted operation's canonical identity, or its last path segment. */
export function hostedDisplayName(definition: string): string {
    const encoded = definition.split('/definition/')[1];
    if (encoded) {
        try {
            const declaration = decodeDeclarationIdentity(decodeURIComponent(encoded));
            if (declaration) return declaration.path.join('.');
        } catch {
            // An identity this module cannot decode still has a short name.
        }
    }
    return definitionDisplayName(definition);
}

/**
 * The standalone default: check the ledger and the cell as one source. `checkReplCell` reports a
 * session outcome rather than a host checker result, so this adapter carries the declaration and
 * expression inventory across; the outer check recomputes its ledger from those items.
 */
export const standaloneReplChecker: ReplChecker = (request) => {
    const checked = checkReplCell(request.accepted, request.cell);
    if (checked.kind === 'error')
        return { program: emptyProgram(), items: [], diagnostics: [...checked.diagnostics] };
    if (checked.kind === 'noop') return { program: emptyProgram(), items: [], diagnostics: [] };
    const items: ReplCheckedItem[] = checked.declared.map((declared) => ({
        name: declared.name,
        kind: declared.kind,
        type: declared.type ?? '',
        loc: Number.MAX_SAFE_INTEGER,
    }));
    if (checked.expression)
        items.push({
            name: 'entry',
            kind: 'entry',
            type: checked.expression.type,
            loc: Number.MAX_SAFE_INTEGER,
        });
    return {
        program: checked.program,
        items,
        diagnostics: [],
        sources: checked.sources,
        ...(checked.hosted ? { hosted: checked.hosted } : {}),
    };
};

const emptyProgram = (): TypedProgram => ({
    schemaVersion: 1,
    phase: 'checked',
    imports: [],
    units: [],
});

const addToSet = <K, V>(map: Map<K, Set<V>>, key: K, value: V): void => {
    const set = map.get(key);
    if (set) set.add(value);
    else map.set(key, new Set([value]));
};

class ReferenceHotSession implements HotSession {
    readonly #options: HotSessionOptions;
    readonly #limits: ReplLimits;
    readonly #pollEvery: number;
    readonly #tracker: LiveTracker;

    #programTable = new DefinitionTable();
    #replTable = this.#programTable.overlay();
    #unitFingerprints = new WeakMap<IRUnit, ReadonlyMap<string, string>>();
    #liveDefinitions = new Map<string, Set<string>>();
    #liveTypes = new Map<string, Set<string>>();

    #currentProgram: TypedProgram | undefined;
    #currentSource: string | undefined;
    #currentPath: string | undefined;
    #currentFingerprints = new Map<string, string>();
    #currentUnits = new Map<string, IRUnit>();
    #currentHosted: HostedFingerprints | undefined;
    #platform: string | undefined;
    #summary: unknown;
    #entry = false;
    /** What the REPL and document cells are checked on top of (see `HotProgramInfo`). */
    #checkSource: string | undefined;
    /** The document's expressions, in source order. Their ids stay stable across swaps. */
    #cells: readonly DocumentCell[] = [];
    /** Whether the document runs its expressions as cells (rather than an entry). */
    #cellMode = false;
    /** The cells that have started; the rest are queued, in source order. */
    #started = new Set<string>();
    /** The number the next fresh cell id takes. */
    #cellSerial = 0;
    #cellsEnded = false;
    /** The document cell being run, and how to report its fate. */
    #cellRun:
        | {
              cell: DocumentCell;
              finish: (value: unknown) => ReplOutcome;
              fault: (error: unknown) => ReplOutcome;
              /** A swap edited or removed it while it ran: its result describes no cell. */
              superseded: boolean;
          }
        | undefined;

    #execution: Execution | undefined;
    #pendingRequest: number | undefined;
    #pending: PendingSwap | undefined;
    #requestCounter = 0;
    #tokenCounter = 0;
    #loading = false;
    #status: HotStatus = { kind: 'idle', entry: false };

    constructor(options: HotSessionOptions) {
        this.#options = options;
        this.#limits = { ...defaultReplLimits, ...options.limits };
        this.#pollEvery = options.pollEvery ?? 1_000;
        this.#tracker = {
            enter: (definition, unit, generation) =>
                this.#recordLiveDefinition(definition, unit, generation),
            leave: () => {},
            closure: (definition, unit, generation) =>
                this.#recordLiveDefinition(definition, unit, generation),
            type: (scope, fingerprint) => this.#recordLiveType(scope, fingerprint),
        };
    }

    get currentSource(): string | undefined {
        return this.#currentSource;
    }
    get currentPath(): string | undefined {
        return this.#currentPath;
    }
    get source(): string | undefined {
        return this.#currentSource;
    }
    get program(): TypedProgram | undefined {
        return this.#currentProgram;
    }
    get platform(): string | undefined {
        return this.#platform;
    }
    get summary(): unknown {
        return this.#summary;
    }

    start(
        source: string,
        path?: string,
    ): { ok: true; status: HotStatus } | { ok: false; message: string } {
        const loaded = this.#options.loadDocument(source, path);
        if (!loaded.ok) return { ok: false, message: loaded.message };
        const info = loaded.info;

        this.#resetState();
        this.#currentProgram = info.program;
        this.#currentSource = source;
        this.#currentPath = path;
        this.#entry = info.entry ?? info.program.units.some((unit) => !unit.definition);
        this.#currentFingerprints = programDefinitionFingerprints(info.program);
        this.#currentUnits = unitMap(info.program);
        this.#currentHosted = hostedFingerprints(info);
        this.#platform = info.hosted?.platform ?? info.platform;
        this.#summary = info.summary;
        this.#checkSource = info.checkSource;
        this.#cells = info.cells ?? [];
        this.#cellSerial = this.#cells.length;
        this.#registerDefinitions(info.program);

        if (this.#cells.length) {
            // The cells are the document's entry; each starts when the one before it ends.
            this.#entry = true;
            this.#cellMode = true;
            this.#status = this.#statusOf('running');
        } else if (this.#entry) {
            this.#execution = this.#startProgram(info.program, new Set());
            this.#status = this.#statusOf('running');
        } else {
            this.#status = this.#statusOf('idle');
        }
        return { ok: true, status: this.status() };
    }

    advance(answer?: unknown): HotStep {
        this.#pendingRequest = undefined;
        if (!this.#execution) {
            const started = this.#startDocumentCell();
            if (started) return started;
        }
        const execution = this.#execution;
        if (!execution) return { kind: 'idle' };
        let resume = answer;
        for (;;) {
            let step: IteratorResult<HostRequest, unknown>;
            try {
                step = execution.next(resume);
            } catch (error) {
                this.#execution = undefined;
                const run = this.#cellRun;
                if (run) {
                    // A cell's failure is that cell's outcome; the document goes on.
                    this.#cellRun = undefined;
                    if (run.superseded) return this.advance();
                    return { kind: 'cell', cell: run.cell, outcome: run.fault(error) };
                }
                this.#status = this.#statusOf('failed', messageOf(error));
                return { kind: 'error', message: messageOf(error), diagnostic: error };
            }
            resume = undefined;
            if (step.done) {
                this.#execution = undefined;
                const run = this.#cellRun;
                if (run) {
                    this.#cellRun = undefined;
                    if (run.superseded) return this.advance();
                    return { kind: 'cell', cell: run.cell, outcome: run.finish(step.value) };
                }
                this.#status = this.#statusOf('exited');
                return { kind: 'complete', value: step.value };
            }
            const request = step.value;
            // A safe point. Returning to the host lets it process messages or queued work; the
            // next `advance` continues the same program.
            if (request.op === 'poll') return { kind: 'poll' };
            const id = ++this.#requestCounter;
            this.#pendingRequest = id;
            const suspension: HotSuspension =
                request.op === 'platform'
                    ? {
                          kind: request.kind,
                          ...(request.payload !== undefined ? { payload: request.payload } : {}),
                      }
                    : { kind: request.op };
            this.#status = this.#statusOf(
                request.op === 'input' ? 'input' : request.op === 'key' ? 'key' : 'suspended',
            );
            return { kind: 'suspended', request: id, suspension };
        }
    }

    resume(request: number, value: unknown): HotStep {
        if (this.#pendingRequest !== request)
            return {
                kind: 'error',
                message: `No pending request ${request}; the program is not waiting for it`,
            };
        return this.advance(value);
    }

    poll(): HotStep | undefined {
        // Adapters own their queues in this landing; a future phase will drain one here.
        return undefined;
    }

    /**
     * Start the next document cell, or end the document after the last. A cell that cannot even
     * start is reported as that cell's outcome. Returns nothing when a cell is now running.
     */
    #startDocumentCell(): HotStep | undefined {
        if (!this.#cellMode) return undefined;
        const cell = this.#cells.find((one) => !this.#started.has(one.id));
        if (!cell) {
            if (this.#cellsEnded) return { kind: 'idle' };
            this.#cellsEnded = true;
            this.#status = this.#statusOf('exited');
            return { kind: 'complete', value: undefined };
        }
        this.#started.add(cell.id);
        const check = this.#checker(
            this.#checkSource ?? this.#currentSource ?? '',
            this.#currentPath,
        );
        const prepared = prepareReplCell(
            [],
            { id: cell.id, text: cell.text },
            { check, limits: this.#limits },
        );
        if (prepared.kind === 'done') return { kind: 'cell', cell, outcome: prepared.outcome };
        try {
            // Unlike a prompt cell, a document cell may wait for input and has no step budget:
            // it is the document's own entry.
            this.#execution = this.#startCell(prepared, false);
        } catch (error) {
            return { kind: 'cell', cell, outcome: prepared.fault(error) };
        }
        this.#cellRun = {
            cell,
            finish: prepared.finish,
            fault: prepared.fault,
            superseded: false,
        };
        return undefined;
    }

    #startCell(
        prepared: Extract<ReturnType<typeof prepareReplCell>, { kind: 'expression' }>,
        limited: boolean,
    ): Execution {
        // Everything in this program that is not part of the document is the accepted ledger
        // plus this cell's declarations.
        const definitions = this.#cellDefinitions(prepared.program);
        return startTypedProgram(prepared.program, {
            link: {
                table: this.#replTable,
                definitions,
                unitFingerprints: this.#unitFingerprints,
                live: this.#tracker,
            },
            ...(limited ? { maxSteps: this.#limits.maxSteps } : {}),
            pollEvery: this.#pollEvery,
            ...(this.#options.stdout ? { stdout: this.#options.stdout } : {}),
            ...(this.#options.foreign ? { foreign: this.#options.foreign } : {}),
        });
    }

    evalCell(accepted: readonly ReplFragment[], cell: ReplCell): ReplOutcome {
        const check = this.#checker(
            this.#checkSource ?? this.#currentSource ?? '',
            this.#currentPath,
        );
        const prepared = prepareReplCell(accepted, cell, { check, limits: this.#limits });
        if (prepared.kind === 'done') return prepared.outcome;
        // A declaration-only cell has no program of its own, so its definitions are registered
        // by the next expression cell that includes the ledger.
        let execution: Execution;
        try {
            execution = this.#startCell(prepared, true);
        } catch (error) {
            return prepared.fault(error);
        }
        for (;;) {
            let step;
            try {
                step = execution.next();
            } catch (error) {
                return prepared.fault(error);
            }
            if (step.done) return prepared.finish(step.value);
            if (step.value.op === 'poll') continue;
            // The program owns input and key; a cell that would wait would hang the session.
            return prepared.fault(
                new BackendDiagnostic(
                    'hot-cell-suspends',
                    'A REPL cell cannot wait for input; the running program owns input',
                ),
            );
        }
    }

    checkSwap(
        source: string,
        path: string | undefined,
        accepted: readonly ReplFragment[],
    ): HotSwapCheck {
        const loaded = this.#options.loadDocument(source, path);
        if (!loaded.ok) return { ok: false, message: loaded.message };
        const info = loaded.info;
        const fingerprints = programDefinitionFingerprints(info.program);
        const units = unitMap(info.program);
        const hosted = hostedFingerprints(info);
        const disagreements = this.#disagreements(fingerprints, units, hosted);

        const changed: string[] = [];
        const identities = new Set([...this.#currentFingerprints.keys(), ...fingerprints.keys()]);
        for (const definition of identities)
            if (this.#currentFingerprints.get(definition) !== fingerprints.get(definition))
                changed.push(definitionDisplayName(definition));
        changed.sort();

        const replay = replayReplLedger(
            accepted,
            this.#checker(info.checkSource ?? source, path),
            this.#limits,
        );
        if (replay.kind === 'aborted') return { ok: false, message: replay.message };

        const cellPlan = this.#planCells(source, info.cells ?? []);
        const token = ++this.#tokenCounter;
        this.#pending = {
            token,
            source,
            path,
            program: info.program,
            platform: info.hosted?.platform ?? info.platform,
            fingerprints,
            units,
            hosted,
            changed,
            drops: replay.drops,
            disagreements,
            survivors: replay.survivors,
            declared: replay.declared,
            summary: info.summary,
            ...(info.checkSource !== undefined ? { checkSource: info.checkSource } : {}),
            ...(cellPlan ? { cellPlan } : {}),
        };
        return {
            ok: true,
            token,
            changed,
            drops: replay.drops,
            disagreements,
            survivors: replay.survivors,
            declared: replay.declared,
            ...(cellPlan?.changes.length ? { cells: cellPlan.changes } : {}),
            summary: info.summary,
        };
    }

    applySwap(token: number): HotSwapApply {
        const pending = this.#pending;
        if (!pending || pending.token !== token)
            return { ok: false, message: `No checked candidate ${token} to apply` };
        this.#pending = undefined;

        // Register the candidate's definitions while nothing new is live: the running frames
        // keep the fingerprints they were compiled against.
        this.#registerDefinitions(pending.program);
        this.#currentProgram = pending.program;
        this.#currentSource = pending.source;
        this.#currentPath = pending.path;
        this.#currentFingerprints = pending.fingerprints;
        this.#currentUnits = pending.units;
        this.#currentHosted = pending.hosted;
        this.#platform = pending.platform;
        this.#summary = pending.summary;
        this.#checkSource = pending.checkSource;
        this.#refreshRepl(pending.checkSource ?? pending.source, pending.path, pending.survivors);
        const cells = pending.cellPlan
            ? this.#adoptCells(pending.cellPlan, pending.source)
            : undefined;

        return {
            ok: true,
            changed: pending.changed,
            survivors: pending.survivors,
            declared: pending.declared,
            ...(cells ? { cells } : {}),
            summary: pending.summary,
        };
    }

    fullReload(
        source: string,
        path: string | undefined,
        accepted: readonly ReplFragment[],
    ): HotFullReload {
        const started = this.start(source, path);
        if (!started.ok) return started;
        const checkSource = this.#checkSource ?? source;
        const replay = replayReplLedger(accepted, this.#checker(checkSource, path), this.#limits);
        if (replay.kind === 'aborted') return { ok: false, message: replay.message };
        this.#refreshRepl(checkSource, path, replay.survivors);
        return {
            ok: true,
            status: this.status(),
            survivors: replay.survivors,
            declared: replay.declared,
            drops: replay.drops,
            summary: this.#summary,
        };
    }

    status(): HotStatus {
        return { ...this.#status };
    }

    stop(): void {
        // A stopped document runs no further cells, and a later swap does not revive them.
        this.#cells = [];
        this.#cellMode = false;
        this.#cellRun = undefined;
        this.#execution = undefined;
        this.#pendingRequest = undefined;
        this.#status = this.#statusOf(this.#entry ? 'exited' : 'idle');
    }

    reset(): void {
        this.#resetState();
    }

    /**
     * Reconcile a candidate's expressions with the document's cells without changing anything. An
     * unchanged expression is the same cell (and has run or not as before); an edited one replaces
     * its cell, and an added one joins the queue. Returns nothing when the document does not run
     * its expressions as cells and the candidate has none to start: a program with an entry keeps
     * running as it is.
     */
    #planCells(source: string, candidate: readonly DocumentCell[]): CellPlan | undefined {
        if (!this.#cellMode && (this.#entry || !candidate.length)) return undefined;
        const old = this.#cells;
        const match = matchDocumentCells(old, candidate);
        const cells: (DocumentCell | undefined)[] = new Array(candidate.length);
        const oldSource = this.#currentSource ?? '';
        const line = (text: string, cell: DocumentCell): number =>
            locate(text, cell.span.start).line;
        const started = new Set<string>();
        for (const [from, to] of match.kept) {
            const id = old[from]!.id;
            cells[to] = { ...candidate[to]!, id };
            if (this.#started.has(id)) started.add(id);
        }
        let serial = this.#cellSerial;
        const fresh = (to: number): void => {
            cells[to] = { ...candidate[to]!, id: `doc-${serial++}` };
        };
        const changes: HotCellChange[] = [];
        const stale: string[] = [];
        const drop = (from: number): void => {
            if (this.#started.has(old[from]!.id)) stale.push(old[from]!.id);
        };
        for (const [from, to] of match.edited) {
            fresh(to);
            drop(from);
            changes.push({
                kind: 'edited',
                text: candidate[to]!.text,
                oldText: old[from]!.text,
                line: line(source, candidate[to]!),
            });
        }
        for (const to of match.added) {
            fresh(to);
            changes.push({
                kind: 'added',
                text: candidate[to]!.text,
                line: line(source, candidate[to]!),
            });
        }
        for (const from of match.removed) {
            drop(from);
            changes.push({
                kind: 'removed',
                text: old[from]!.text,
                line: line(oldSource, old[from]!),
            });
        }
        changes.sort((a, b) => a.line - b.line);
        return { cells: cells as DocumentCell[], started, stale, changes, serial };
    }

    /**
     * Adopt a plan: the candidate's expressions are the document's cells, the ones that have not
     * run are queued, and a document that had finished starts again for them. An edited cell that
     * is running now finishes unreported. Its output was already written, and its replacement is
     * queued.
     */
    #adoptCells(plan: CellPlan, source: string): HotCellSwap {
        this.#cells = plan.cells;
        this.#started = plan.started;
        this.#cellSerial = plan.serial;
        const run = this.#cellRun;
        if (run && !plan.cells.some((cell) => cell.id === run.cell.id)) run.superseded = true;
        const queued = plan.cells.some((cell) => !plan.started.has(cell.id));
        const wasCells = this.#cellMode;
        let resumed = false;
        if (plan.cells.length) {
            this.#cellMode = true;
            this.#entry = true;
        }
        // A document that had finished (or had nothing to run) starts again for the queue.
        if (queued && (this.#cellsEnded || !wasCells)) {
            resumed = true;
            this.#cellsEnded = false;
        }
        if (queued && !this.#execution) this.#status = this.#statusOf('running');
        return {
            changes: plan.changes,
            stale: plan.stale,
            layout: plan.cells.map((cell) => ({
                id: cell.id,
                line: locate(source, cell.span.start).line,
            })),
            resumed,
        };
    }

    #statusOf(kind: HotStatus['kind'], detail?: string): HotStatus {
        return {
            kind,
            ...(this.#platform ? { platform: this.#platform } : {}),
            entry: this.#entry,
            ...(detail !== undefined ? { detail } : {}),
        };
    }

    #checker(source: string, path: string | undefined): ReplChecker {
        return this.#options.makeCellChecker?.(source, path) ?? standaloneReplChecker;
    }

    #startProgram(program: TypedProgram, definitions: ReadonlySet<string>): Execution {
        return startTypedProgram(program, {
            link: {
                table: this.#programTable,
                definitions,
                unitFingerprints: this.#unitFingerprints,
                live: this.#tracker,
            },
            pollEvery: this.#pollEvery,
            ...(this.#options.stdout ? { stdout: this.#options.stdout } : {}),
            ...(this.#options.foreign ? { foreign: this.#options.foreign } : {}),
        });
    }

    /** Every definition in a cell's program that is not part of the current document. */
    #cellDefinitions(program: TypedProgram): Set<string> {
        const definitions = new Set<string>();
        for (const unit of program.units)
            if (unit.definition && !this.#currentFingerprints.has(unit.definition))
                definitions.add(unit.definition);
        return definitions;
    }

    /** Evaluate a program's definitions into a table, ignoring live events while loading. */
    #registerDefinitions(program: TypedProgram, table = this.#programTable): void {
        const previous = this.#loading;
        this.#loading = true;
        try {
            this.#drain(
                startTypedProgram(program, {
                    link: {
                        table,
                        definitionsOnly: true,
                        unitFingerprints: this.#unitFingerprints,
                        live: this.#tracker,
                    },
                    maxSteps: this.#limits.maxSteps,
                }),
                'A definition suspended while loading',
            );
        } finally {
            this.#loading = previous;
        }
    }

    /**
     * Rebuild the REPL table above the (possibly new) program table. Survivors are re-checked
     * against the candidate and their definitions registered, so a later cell resolves them at
     * the candidate's fingerprints. The old table and its entries are left behind unread.
     */
    #refreshRepl(
        source: string,
        path: string | undefined,
        survivors: readonly ReplFragment[],
    ): void {
        this.#replTable = this.#programTable.overlay();
        const check = this.#options.makeCellChecker?.(source, path);
        const prior: ReplFragment[] = [];
        for (const fragment of survivors) {
            const prepared = prepareReplCell(
                prior,
                { id: fragment.id, text: fragment.text },
                { ...(check ? { check } : {}), limits: this.#limits },
            );
            prior.push(fragment);
            if (prepared.kind === 'done') continue;
            this.#drain(
                startTypedProgram(prepared.program, {
                    link: {
                        table: this.#replTable,
                        definitions: this.#cellDefinitions(prepared.program),
                        definitionsOnly: true,
                        unitFingerprints: this.#unitFingerprints,
                        live: this.#tracker,
                    },
                    maxSteps: this.#limits.maxSteps,
                }),
                'A REPL definition suspended while loading',
            );
        }
    }

    /** Every reason the candidate cannot replace the running definitions. */
    #disagreements(
        fingerprints: Map<string, string>,
        units: Map<string, IRUnit>,
        hosted: HostedFingerprints | undefined,
    ): HotDisagreement[] {
        const found: HotDisagreement[] = [];
        const add = (disagreement: HotDisagreement): void => {
            if (
                found.some(
                    (one) =>
                        one.kind === disagreement.kind &&
                        one.name === disagreement.name &&
                        one.oldType === disagreement.oldType &&
                        one.newType === disagreement.newType,
                )
            )
                return;
            found.push(disagreement);
        };

        for (const [definition, live] of this.#liveDefinitions) {
            const next = fingerprints.get(definition);
            // Removing a live definition is allowed: old code keeps its old entry.
            if (next === undefined) continue;
            for (const old of live) {
                if (old === next) continue;
                const oldUnit = this.#currentUnits.get(definition);
                const newUnit = units.get(definition);
                add({
                    kind: 'definition',
                    name: definitionDisplayName(definition),
                    ...(oldUnit ? { oldType: readableSignature(oldUnit.signature) } : {}),
                    ...(newUnit ? { newType: readableSignature(newUnit.signature) } : {}),
                });
            }
        }

        for (const [scope, live] of this.#liveTypes) {
            const oldUnit = this.#currentUnits.get(scope);
            const newUnit = units.get(scope);
            // Only definition scopes: an expression unit has no counterpart to compare with.
            if (!oldUnit || !newUnit) continue;
            const universe = collectTypeFingerprints(newUnit);
            const oldTypes = collectTypeFingerprintTypes(oldUnit);
            for (const old of live) {
                if (universe.has(old)) continue;
                const type = oldTypes.get(old);
                add({
                    kind: 'type',
                    name: definitionDisplayName(scope),
                    ...(type ? { oldType: readableType(type, oldUnit.signature.quantified) } : {}),
                });
            }
        }

        const current = this.#currentHosted;
        if (!current || !hosted || current.platform !== hosted.platform) {
            if ((current?.platform ?? undefined) !== (hosted?.platform ?? undefined))
                add({
                    kind: 'platform',
                    name: 'platform',
                    ...(current ? { oldType: current.platform } : {}),
                    ...(hosted ? { newType: hosted.platform } : {}),
                });
        } else {
            for (const [operation, old] of current.operations) {
                const next = hosted.operations.get(operation);
                if (!next) {
                    add({
                        kind: 'definition',
                        name: hostedDisplayName(operation),
                        oldType: readableSignature(old.scheme),
                    });
                    continue;
                }
                if (next.fingerprint === old.fingerprint) continue;
                add({
                    kind: 'definition',
                    name: hostedDisplayName(operation),
                    oldType: readableSignature(old.scheme),
                    newType: readableSignature(next.scheme),
                });
            }
        }
        return found;
    }

    #recordLiveDefinition(
        definition: string,
        unit?: IRUnit,
        generation?: ReadonlyMap<string, string>,
    ): void {
        if (this.#loading) return;
        // The caller's generation is authoritative: an old frame still runs the version it was
        // compiled against, even if the live program has already been swapped.
        const at = (name: string) => generation?.get(name) ?? this.#currentFingerprints.get(name);
        const fingerprint = at(definition);
        if (fingerprint === undefined) return;
        addToSet(this.#liveDefinitions, definition, fingerprint);
        // A live frame may resolve any definition its code names on the next iteration.
        const running = unit ?? this.#currentUnits.get(definition);
        if (!running) return;
        for (const reference of referencedDefinitions(running)) {
            const referenced = at(reference);
            if (referenced !== undefined) addToSet(this.#liveDefinitions, reference, referenced);
        }
    }

    #recordLiveType(scope: string, fingerprint: string): void {
        if (this.#loading) return;
        addToSet(this.#liveTypes, scope, fingerprint);
    }

    /** Run a definitions-only program to completion; polls continue, anything else is an error. */
    #drain(execution: Execution, message: string): unknown {
        let step = execution.next();
        while (!step.done) {
            if (step.value.op !== 'poll')
                throw new BackendDiagnostic('hot-definition-suspends', message);
            step = execution.next(undefined);
        }
        return step.value;
    }

    #resetState(): void {
        this.#programTable = new DefinitionTable();
        this.#replTable = this.#programTable.overlay();
        this.#unitFingerprints = new WeakMap();
        this.#liveDefinitions = new Map();
        this.#liveTypes = new Map();
        this.#currentProgram = undefined;
        this.#currentSource = undefined;
        this.#currentPath = undefined;
        this.#currentFingerprints = new Map();
        this.#currentUnits = new Map();
        this.#currentHosted = undefined;
        this.#platform = undefined;
        this.#summary = undefined;
        this.#entry = false;
        this.#checkSource = undefined;
        this.#cells = [];
        this.#cellMode = false;
        this.#started = new Set();
        this.#cellSerial = 0;
        this.#cellsEnded = false;
        this.#cellRun = undefined;
        this.#execution = undefined;
        this.#pendingRequest = undefined;
        this.#pending = undefined;
        this.#requestCounter = 0;
        this.#tokenCounter = 0;
        this.#loading = false;
        this.#status = { kind: 'idle', entry: false };
    }
}

/** Create a hot session. Only the reference engine is hot in this landing. */
export function createHotSession(options: HotSessionOptions): HotSession {
    return new ReferenceHotSession(options);
}
